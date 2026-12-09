"""RunPod serverless worker: Ref2VA (or, with MODE=fl2va, FL2VA) video generation with the models
on a network volume. One endpoint runs one mode; for both, create two endpoints.

The models load once per worker (cold start); each job then only generates. See runpod/README.md.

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
Any other infer_ref2va.py option can be given by its long name with '_' (e.g. "quality": "full",
"steps": 50, "ref_short_edge": 1024). The GPU type and the model-load options (precision, pruned,
offload, dtype, attention) are set per worker with environment variables instead.

Output: {"video": <URL or base64 mp4>, "preview": <URL or base64 png>, "encoding": "url"|"base64",
         "meta": {...settings and timing...}}

Environment variables (defaults in brackets):
  VOLUME [/runpod-volume]                      network volume mount point
  DIFFSYNTH_MODEL_BASE_PATH [$VOLUME/models]   where download_models.py put the weights
  LORA_DIR [$VOLUME/loras]                     where LoRA names in "lora" are looked up
  MODE [ref2va]                                ref2va or fl2va: which model this endpoint runs
                                               (its files must be on the volume)
  GPU_TYPE [big], PRECISION [nf4], PRUNED [0], OFFLOAD, DTYPE, ATTENTION
                                               model-load options (see infer_ref2va.py)
  BUCKET_ENDPOINT_URL, BUCKET_ACCESS_KEY_ID, BUCKET_SECRET_ACCESS_KEY, BUCKET_NAME
                                               if set, results are uploaded and returned as URLs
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
os.environ.setdefault("GPU_TYPE", "big")  # read by infer_ref2va.apply_defaults
os.environ.setdefault("DIFFSYNTH_MODEL_BASE_PATH", os.path.join(VOLUME, "models"))
os.environ.setdefault("DIFFSYNTH_SKIP_DOWNLOAD", "true")  # a missing file fails instead of downloading 35 GB
os.environ.setdefault("LORA_DIR", os.path.join(VOLUME, "loras"))  # also read by infer_ref2va (default LoRA)
LORA_DIR = os.environ["LORA_DIR"]

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import infer_ref2va as ir  # noqa: E402
import runpod  # noqa: E402

# Keys handled by the handler itself, or fixed per worker.
RESERVED = set(ir.PIPELINE_OPTIONS) | {"output", "from_latents", "image", "video", "audio", "lora"}

PARSER = ir.build_parser()
PIPE = None
WORKER_ARGS = None


def worker_args():
    """Model-load options from the environment."""
    argv = []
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
    if src.startswith(("http://", "https://")):
        req = urllib.request.Request(src, headers={"User-Agent": "natural-runpod-worker"})
        with urllib.request.urlopen(req, timeout=60) as r, open(path, "wb") as f:
            shutil.copyfileobj(r, f)
    else:
        data = src.split(",", 1)[1] if src.startswith("data:") else src
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))
    return path


def resolve_lora(spec):
    """'name.safetensors[:strength]' -> path in LORA_DIR when it exists there; else unchanged."""
    strength = ""
    head, _, tail = spec.rpartition(":")
    if head and ir._is_float(tail):
        spec, strength = head, ":" + tail
    if not os.path.isabs(spec) and os.path.exists(os.path.join(LORA_DIR, spec)):
        spec = os.path.join(LORA_DIR, spec)
    return spec + strength


def build_args(job_input, workdir):
    args = PARSER.parse_args([])
    if "fit" in job_input:
        raise ValueError("'fit' was replaced by 'match_composition': true (pad to the output's shape, the default) "
                         "or false (send references whole); cropping is no longer offered")
    unknown = [k for k in job_input if not hasattr(args, k) and k != "images"]
    if unknown:
        raise ValueError(f"Unknown input keys: {unknown} (see python infer_ref2va.py --help)")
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
    if "lora" in job_input:  # absent: the default LoRA (infer_ref2va.DEFAULT_LORAS); []: none
        loras = job_input["lora"] or []
        args.lora = [resolve_lora(s) for s in ([loras] if isinstance(loras, str) else loras)]
    args.output = os.path.join(workdir, "out.mp4")

    if not args.prompt:
        raise ValueError("'prompt' is required")
    if ir.get_mode() == "ref2va" and not (args.image or args.video or args.audio):
        raise ValueError("give at least one reference: 'images', 'video' or 'audio'")
    ir.apply_defaults(args)
    return args



def deliver(path, job_id, name):
    """Upload to the bucket if one is configured, else return base64."""
    if os.environ.get("BUCKET_ENDPOINT_URL"):
        from runpod.serverless.utils.rp_upload import upload_file_to_bucket
        return upload_file_to_bucket(name, path, bucket_name=os.environ.get("BUCKET_NAME"), prefix=job_id), "url"
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode(), "base64"


def handler(job):
    t0 = time.time()
    workdir = tempfile.mkdtemp(prefix="job_")
    try:
        pipe = get_pipe()
        args = build_args(job.get("input") or {}, workdir)
        meta = ir.generate(pipe, args)
        base = os.path.splitext(args.output)[0]
        video, encoding = deliver(args.output, job.get("id", "local"), "video.mp4")
        preview = deliver(base + ".png", job.get("id", "local"), "preview.png")[0] if os.path.exists(base + ".png") else None
        meta = {k: v for k, v in meta.items() if k not in ("image", "video", "audio", "output")}
        meta["worker_seconds"] = round(time.time() - t0, 1)
        return {"video": video, "preview": preview, "encoding": encoding, "meta": meta}
    except Exception as e:
        traceback.print_exc()
        return {"error": f"{type(e).__name__}: {e}"}
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    if os.environ.get("PRELOAD", "1") == "1":
        get_pipe()  # load at worker start, not on the first job
    runpod.serverless.start({"handler": handler})
