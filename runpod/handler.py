"""RunPod serverless worker: Ref2VA (or, with MODE=fl2va, FL2VA) video generation with the models
on a network volume. One endpoint runs one mode; for both, create two endpoints.

The models load once per worker (cold start); each job then only generates. See runpod/README.md (the API) and runpod/DEPLOY.md (deployment).

Job input (JSON), all keys optional except prompt and at least one reference:
{
  "prompt": "The robot in image 1 waves.",
  "images": ["https://.../ref.jpg", "data:image/png;base64,..."],   # URL, data URI or plain base64
                                         # MODE=fl2va: first frame (and last frame); none: text -> video
  "video": "https://...",  "audio": "https://...",                  # optional references (ref2va only)
  "lora": ["lora1.safetensors:1.0"],     # the default (lora1) when absent; [] for none. Names are
                                         # looked up in LORA_DIR; "repo_id:file" also works
  "size": "medium", "aspect_ratio": "portrait", "frames": 22, "seed": 42, ...   # aspect_ratio "image": the image's shape
  "match_composition": true   # pad each reference image to the output's shape (default); false: send it whole
}
Any other infer.py option can be given by its long name with '_' (e.g. "quality": "full",
"steps": 50, "ref_short_edge": 1024). The GPU type and the model-load options (precision, pruned,
offload, dtype, attention) are set per worker with environment variables instead.

Output: {"video": <URL or base64 mp4>, "preview": <URL or base64 png>, "encoding": "url"|"base64",
         "meta": {...settings and timing...}}
With "still_frame": N (0 the first frame, -1 the last), a still image instead, as the image
endpoint's (image_generation/runpod): {"image": <URL or base64 png>, "encoding", "meta"}; the
frame at full size, uploaded as <job id>/image.png. The video itself isn't uploaded then.

Environment variables (defaults in brackets):
  VOLUME [/runpod-volume]                      network volume mount point
  DIFFSYNTH_MODEL_BASE_PATH [$VOLUME/models]   where download_models.py put the weights
  LORA_DIR [$VOLUME/loras]                     where LoRA names in "lora" are looked up
  MODE [ref2va]                                ref2va or fl2va: which model this endpoint runs
                                               (its files must be on the volume)
  GPU_TYPE [big], PRECISION [nf4], PRUNED [0], OFFLOAD, DTYPE, ATTENTION
                                               model-load options (see infer.py)
  BUCKET_ENDPOINT_URL, BUCKET_ACCESS_KEY_ID, BUCKET_SECRET_ACCESS_KEY, BUCKET_NAME
                                               if set, results are uploaded and returned as URLs
  Per-job limits, so no request can run for ever or run out of memory (refused before generating):
  MAX_PIXELS [1032192]                         output height x width: 768x1344, the large size
  MAX_ASPECT [3.0]                             output long side / short side
                                               (both + 6%: rounding to multiples of 32 can go over)
  MAX_FRAMES [243]                             frames, after rounding up to 17k+5 (243 ~ 10.1 s, the webapp's longest)
  MAX_STEPS [50]                               steps, with quality full
  MAX_INPUT_MB [50]                            each downloaded or base64 input file
"""

import base64
import mimetypes
import os
import shutil
import sys
import tempfile
import time
import traceback
import urllib.parse
import urllib.request

VOLUME = os.environ.get("VOLUME", "/runpod-volume")
os.environ.setdefault("GPU_TYPE", "big")  # read by infer.apply_defaults
os.environ.setdefault("DIFFSYNTH_MODEL_BASE_PATH", os.path.join(VOLUME, "models"))
os.environ.setdefault("DIFFSYNTH_SKIP_DOWNLOAD", "true")  # a missing file fails instead of downloading 35 GB
os.environ.setdefault("LORA_DIR", os.path.join(VOLUME, "loras"))  # where infer looks up LoRA names

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import infer as ir  # noqa: E402
import runpod  # noqa: E402

# Keys handled by the handler itself, or fixed per worker.
RESERVED = set(ir.PIPELINE_OPTIONS) | {"output", "from_latents", "image", "video", "audio", "lora"}

MAX_PIXELS = int(os.environ.get("MAX_PIXELS", 768 * 1344))
MAX_ASPECT = float(os.environ.get("MAX_ASPECT", ir.IMAGE_ASPECT_MAX))
MAX_FRAMES = int(os.environ.get("MAX_FRAMES", 243))
MAX_STEPS = int(os.environ.get("MAX_STEPS", 50))
MAX_INPUT_BYTES = int(float(os.environ.get("MAX_INPUT_MB", 50)) * 1024 * 1024)
# Shapes taken from an image (aspect_ratio "image", or the webapp's "reference image's size") round
# each side to 32 px, which lands up to 5.6% above the size's pixel count (large: 1792x608) and up
# to 3.14:1 past the 3:1 clamp (224x704). Allow that, so whatever the sizes give is accepted.
ROUNDING_TOLERANCE = 1.06

PARSER = ir.build_parser()
PIPE = None
WORKER_ARGS = None


def worker_args():
    """Model-load options from the environment. --no-lora: LoRAs are per job, so a missing default
    LoRA fails the jobs that use it (with a clear message), not the worker's start."""
    argv = ["--no-lora"]
    if os.environ.get("PRUNED", "0").lower() in ("1", "true", "yes"):
        argv.append("--pruned")
    for env, flag in (("PRECISION", "--precision"), ("OFFLOAD", "--offload"), ("DTYPE", "--dtype"),
                      ("ATTENTION", "--attention")):
        if os.environ.get(env):
            argv += [flag, os.environ[env]]
    return ir.apply_defaults(PARSER.parse_args(argv))


def get_pipe():
    global PIPE, WORKER_ARGS
    if PIPE is None:
        WORKER_ARGS = worker_args()
        ir.setup_env(WORKER_ARGS)
        PIPE = ir.load_models(WORKER_ARGS)
    return PIPE


def fetch(src, workdir, name, default_ext):
    """Save a URL, data URI or plain base64 string to a file and return its path.
    The extension comes from the URL or the data URI's type (the video/audio readers use it)."""
    ext = None
    if src.startswith(("http://", "https://")):
        ext = os.path.splitext(urllib.parse.urlparse(src).path)[1] or None
    elif src.startswith("data:"):
        ext = mimetypes.guess_extension(src[5:].split(";", 1)[0].split(",", 1)[0])
    path = os.path.join(workdir, name + (ext or default_ext))
    too_big = ValueError(f"'{name}' is larger than {MAX_INPUT_BYTES / (1024 * 1024):g} MB (MAX_INPUT_MB)")
    if src.startswith(("http://", "https://")):
        req = urllib.request.Request(src, headers={"User-Agent": "natural-runpod-worker"})
        with urllib.request.urlopen(req, timeout=60) as r, open(path, "wb") as f:
            if int(r.headers.get("Content-Length") or 0) > MAX_INPUT_BYTES:
                raise too_big
            # The header can be missing or wrong: count while copying, too.
            total = 0
            while chunk := r.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_INPUT_BYTES:
                    raise too_big
                f.write(chunk)
    else:
        data = src.split(",", 1)[1] if src.startswith("data:") else src
        if len(data) * 3 // 4 > MAX_INPUT_BYTES:
            raise too_big
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))
    return path


def check_limits(args):
    """Refuse jobs above the per-job limits (see the docstring), once the output size is known."""
    h, w = args.height, args.width
    if h <= 0 or w <= 0:
        raise ValueError(f"height and width must be positive, got {h}x{w}")
    if h * w > MAX_PIXELS * ROUNDING_TOLERANCE:
        raise ValueError(f"output {w}x{h} is above the limit of {MAX_PIXELS} pixels (768x1344, the large size)")
    if max(h, w) / min(h, w) > MAX_ASPECT * ROUNDING_TOLERANCE:
        raise ValueError(f"output {w}x{h} is more elongated than {MAX_ASPECT:g}:1")
    if ir.align_frame_count(args.frames) > MAX_FRAMES:
        raise ValueError(f"frames={args.frames} is above the limit of {MAX_FRAMES}")
    if args.steps and args.steps > MAX_STEPS:
        raise ValueError(f"steps={args.steps} is above the limit of {MAX_STEPS}")


def build_args(job_input, workdir):
    args = PARSER.parse_args([])
    unknown = [k for k in job_input if not hasattr(args, k) and k != "images"]
    if unknown:
        raise ValueError(f"Unknown input keys: {unknown} (see python infer.py --help)")
    for k, v in job_input.items():
        if k in RESERVED or k == "images":
            continue
        setattr(args, k, v)
    for k in ir.PIPELINE_OPTIONS:  # fixed per worker
        setattr(args, k, getattr(WORKER_ARGS, k))

    images = job_input.get("images") or job_input.get("image") or []
    if isinstance(images, str):
        images = [images]
    args.image = [fetch(src, workdir, f"ref{i}", ".png") for i, src in enumerate(images)]
    if job_input.get("video"):
        args.video = fetch(job_input["video"], workdir, "ref_video", ".mp4")
    if job_input.get("audio"):
        args.audio = fetch(job_input["audio"], workdir, "ref_audio", ".wav")
    if "lora" in job_input:  # absent: the default LoRA (infer.DEFAULT_LORAS); []: none
        loras = job_input["lora"] or []
        args.lora = [loras] if isinstance(loras, str) else list(loras)  # names: looked up in LORA_DIR
    args.output = os.path.join(workdir, "out.mp4")

    if not args.prompt:
        raise ValueError("'prompt' is required")
    if ir.get_mode() == "ref2va" and not (args.image or args.video or args.audio):
        raise ValueError("give at least one reference: 'images', 'video' or 'audio'")
    ir.apply_defaults(args)
    check_limits(args)
    return args


def deliver(path, job_id, name):
    """Upload to the bucket if one is configured, else return base64."""
    if os.environ.get("BUCKET_ENDPOINT_URL"):
        from runpod.serverless.utils.rp_upload import upload_file_to_bucket
        return upload_file_to_bucket(name, path, bucket_name=os.environ.get("BUCKET_NAME"), prefix=job_id), "url"
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode(), "base64"


# Where each stage puts the overall progress (0..1). Sampling runs from SAMPLING_START to
# SAMPLING_END, one equal part per step. Measured with OFFLOAD=gpu (turbo4 / medium / 22 frames, A40):
# ~14 s of worker time around the generation (inputs, mp4, upload), 16 s sampling, 5 s otherwise.
SAMPLING_START, SAMPLING_END, UPLOAD_START = 0.10, 0.85, 0.95


def progress_reporter(job):
    """report(stage, progress, **extra): sends {"stage", "progress", ...} as the job's progress
    (shown as "output" by /status while IN_PROGRESS) and prints it. Updates go out from background
    threads, so one can overtake another: readers should keep the highest progress. Not sent when
    run locally (no RunPod URL to send to)."""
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
    pipe = None
    try:
        report("loading" if PIPE is None else "preparing", 0.0)
        pipe = get_pipe()
        args = build_args(job.get("input") or {}, workdir)
        report("preparing", 0.02)
        steps = args.steps

        def on_step(i):
            done = min(i + 1, steps)
            frac = SAMPLING_START + (SAMPLING_END - SAMPLING_START) * done / steps
            # After the last step the pipeline decodes the video and audio, then the mp4 is written.
            report("sampling" if done < steps else "decoding", frac, step=done, steps=steps)

        pipe._on_step = on_step
        report("sampling", SAMPLING_START, step=0, steps=steps)
        meta = ir.generate(pipe, args)
        base = os.path.splitext(args.output)[0]
        report("uploading", UPLOAD_START)
        meta = {k: v for k, v in meta.items() if k not in ("image", "video", "audio", "output")}
        if args.still_frame is not None:
            image, encoding = deliver(base + ".still.png", job.get("id", "local"), "image.png")
            meta["worker_seconds"] = round(time.time() - t0, 1)
            return {"image": image, "encoding": encoding, "meta": meta}
        video, encoding = deliver(args.output, job.get("id", "local"), "video.mp4")
        preview = deliver(base + ".png", job.get("id", "local"), "preview.png")[0] if os.path.exists(base + ".png") else None
        meta["worker_seconds"] = round(time.time() - t0, 1)
        return {"video": video, "preview": preview, "encoding": encoding, "meta": meta}
    except Exception as e:
        traceback.print_exc()
        return {"error": f"{type(e).__name__}: {e}"}
    finally:
        if pipe is not None:
            pipe._on_step = None  # the pipeline outlives the job
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    if os.environ.get("PRELOAD", "1") == "1":
        get_pipe()  # load at worker start, not on the first job
    runpod.serverless.start({"handler": handler})
