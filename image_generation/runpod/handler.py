"""RunPod serverless worker: text -> image with Wan 2.2 T2V-A14B (low-noise expert) and LoRAs, with
the models on a network volume. The models load once per worker (cold start); each job then only
generates. See runpod/README.md (the API) and runpod/DEPLOY.md (deployment).

Job input (JSON), all keys optional except prompt:
{
  "prompt": "A red fox in the snow at dawn, photo",
  "quality": "full",                         # or "turbo4"
  "size": "medium", "aspect_ratio": "portrait", "seed": 42, ...
}
Any other infer.py option can be given by its long name with '_' (e.g. "steps": 40, "cfg": 5,
"negative_prompt": "..."). The GPU type, the model-load options (precision, dtype) and the LoRAs
are set per worker with environment variables instead: every image uses the LoRAs of LORAS.

Output: {"image": <URL or base64 png>, "encoding": "url"|"base64", "meta": {...settings and timing...}}

Environment variables (defaults in brackets):
  VOLUME [/runpod-volume]                        network volume mount point
  MODELS_DIR [$VOLUME/image_generation/models]   where download_models.py put the weights
  LORA_DIR [$VOLUME/image_generation/loras]      where the LoRA files of LORAS are
  LORAS [T2V_14B_LOW.safetensors:1.0]            the LoRAs of every image, name[:strength], comma-separated;
                                                 loaded with the turbo LoRA before the worker is ready
  GPU_TYPE [big], PRECISION [q8], DTYPE [bf16]   model-load options (see infer.py)
  PRELOAD [1]                                    load the models and LoRAs at worker start, not on the first job
  BUCKET_ENDPOINT_URL, BUCKET_ACCESS_KEY_ID, BUCKET_SECRET_ACCESS_KEY, BUCKET_NAME
                                                 if set, images are uploaded and returned as URLs
  BUCKET_PREFIX [images]                         folder in the bucket: <prefix>/<job id>/image.png
  Per-job limits (refused before generating):
  MAX_PIXELS [921600]                            height x width: 1280x720, the large size
  MAX_ASPECT [3.0]                               long side / short side
  MAX_STEPS [50]                                 steps, with quality full
"""

import base64
import os
import shutil
import sys
import tempfile
import time
import traceback

VOLUME = os.environ.get("VOLUME", "/runpod-volume")
os.environ.setdefault("GPU_TYPE", "big")  # read by infer.apply_defaults
os.environ.setdefault("MODELS_DIR", os.path.join(VOLUME, "image_generation", "models"))
os.environ.setdefault("LORA_DIR", os.path.join(VOLUME, "image_generation", "loras"))
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import infer as ir  # noqa: E402
import runpod  # noqa: E402

# Keys handled by the handler itself, or fixed per worker.
RESERVED = set(ir.PIPELINE_OPTIONS) | {"output", "lora", "no_lora"}

# The LoRAs of every image. Loading one takes minutes, so they are all loaded (with the turbo LoRA)
# before the worker reports ready, and requests can't change them.
LORAS = [s.strip() for s in os.environ.get("LORAS", ",".join(ir.DEFAULT_LORAS)).split(",") if s.strip()]

MAX_PIXELS = int(os.environ.get("MAX_PIXELS", 1280 * 720))
MAX_ASPECT = float(os.environ.get("MAX_ASPECT", 3.0))
MAX_STEPS = int(os.environ.get("MAX_STEPS", 50))

PARSER = ir.build_parser()
GEN = None
WORKER_ARGS = None


def worker_args():
    """Model-load options from the environment."""
    argv = []
    for env, flag in (("PRECISION", "--precision"), ("DTYPE", "--dtype")):
        if os.environ.get(env):
            argv += [flag, os.environ[env]]
    args = PARSER.parse_args(argv)
    for k in ("prompt", "quality"):  # model-load options only (see infer.apply_defaults)
        delattr(args, k)
    return ir.apply_defaults(args)


def get_generator():
    global GEN, WORKER_ARGS
    if GEN is None:
        WORKER_ARGS = worker_args()
        t0 = time.time()
        gen = ir.Generator(WORKER_ARGS, offline=True)  # a missing file fails instead of downloading 30 GB
        gen.encode([" "])  # loads the text encoder (kept on a big GPU)
        gen.load()
        gen.preload_loras(LORAS, turbo=True)  # a missing LoRA file fails here, at worker start
        print(f"Worker ready in {time.time() - t0:.0f}s")
        GEN = gen
    return GEN


def check_limits(args):
    h, w = args.height, args.width
    if h <= 0 or w <= 0:
        raise ValueError(f"height and width must be positive, got {h}x{w}")
    if h * w > MAX_PIXELS:
        raise ValueError(f"output {w}x{h} is above the limit of {MAX_PIXELS} pixels (1280x720, the large size)")
    if max(h, w) / min(h, w) > MAX_ASPECT:
        raise ValueError(f"output {w}x{h} is more elongated than {MAX_ASPECT:g}:1")
    if args.steps > MAX_STEPS:
        raise ValueError(f"steps={args.steps} is above the limit of {MAX_STEPS}")


def build_args(job_input, workdir):
    args = PARSER.parse_args([])
    unknown = [k for k in job_input if not hasattr(args, k)]
    if unknown:
        raise ValueError(f"Unknown input keys: {unknown} (see python infer.py --help)")
    for k, v in job_input.items():
        if k in RESERVED:
            raise ValueError(f"'{k}' can't be set in a request")
        setattr(args, k, v)
    for k in ir.PIPELINE_OPTIONS:  # fixed per worker
        setattr(args, k, getattr(WORKER_ARGS, k))
    args.lora, args.no_lora = list(LORAS), not LORAS  # fixed per worker
    if not isinstance(args.prompt, str) or not args.prompt.strip():
        raise ValueError("'prompt' is required")
    args.output = os.path.join(workdir, "image.png")
    ir.apply_defaults(args)
    check_limits(args)
    return args


def deliver(path, job_id, name):
    """Upload to the bucket if one is configured, else return base64."""
    if os.environ.get("BUCKET_ENDPOINT_URL"):
        from runpod.serverless.utils.rp_upload import upload_file_to_bucket
        prefix = f"{os.environ.get('BUCKET_PREFIX', 'images').strip('/')}/{job_id}"
        return upload_file_to_bucket(name, path, bucket_name=os.environ.get("BUCKET_NAME"), prefix=prefix), "url"
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode(), "base64"


# Where each stage puts the overall progress (0..1); sampling runs from SAMPLING_START to
# SAMPLING_END, one equal part per step.
SAMPLING_START, SAMPLING_END, UPLOAD_START = 0.05, 0.90, 0.95


def progress_reporter(job):
    """report(stage, progress, **extra): sends {"stage", "progress", ...} as the job's progress
    (shown as "output" by /status while IN_PROGRESS) and prints it. Updates go out from background
    threads, so one can overtake another: readers should keep the highest progress. Not sent when
    run locally."""
    send = bool(os.environ.get("RUNPOD_WEBHOOK_POST_OUTPUT")) and "id" in job

    def report(stage, progress, **extra):
        update = {"stage": stage, "progress": round(progress, 3), **extra}
        print(f"Progress: {update}")
        if send:
            try:
                runpod.serverless.progress_update(job, update)
            except Exception as e:  # progress must never fail a job
                print(f"Progress update failed: {type(e).__name__}: {e}")
    return report


def handler(job):
    t0 = time.time()
    workdir = tempfile.mkdtemp(prefix="job_")
    report = progress_reporter(job)
    gen = None
    try:
        report("loading" if GEN is None else "preparing", 0.0)
        gen = get_generator()
        args = build_args(job.get("input") or {}, workdir)

        def on_step(done, steps):
            frac = SAMPLING_START + (SAMPLING_END - SAMPLING_START) * done / steps
            report("sampling" if done < steps else "decoding", frac, step=done, steps=steps)

        gen.on_step = on_step
        report("sampling", SAMPLING_START, step=0, steps=args.steps)
        meta = gen.generate(args)
        report("uploading", UPLOAD_START)
        image, encoding = deliver(args.output, job.get("id", "local"), "image.png")
        meta = {k: v for k, v in meta.items() if k not in ("output", "no_lora")}
        meta["worker_seconds"] = round(time.time() - t0, 1)
        return {"image": image, "encoding": encoding, "meta": meta}
    except Exception as e:
        traceback.print_exc()
        return {"error": f"{type(e).__name__}: {e}"}
    finally:
        if gen is not None:
            gen.on_step = None  # the generator outlives the job
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    if os.environ.get("PRELOAD", "1") == "1":
        get_generator()  # load at worker start, not on the first job
    runpod.serverless.start({"handler": handler})
