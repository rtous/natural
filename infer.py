"""MiniMax H3 inference with LoRA, sized for a Colab T4: Ref2VA (reference -> video + audio, the
default) or, with MODE=fl2va, FL2VA (first/last frame -> video + audio).

Backend: DiffSynth-Studio's MiniMaxH3Pipeline, by default with the NF4 checkpoints from
DiffSynth-Studio/MiniMax-H3-NF4. Weights stream from disk to the GPU on demand,
so the 12 GB system RAM / 15 GB VRAM of a free Colab T4 is enough (slowly).
--precision int8|fp8|bf16 loads larger, more precise weights instead (for bigger servers).

For many images/prompts in one go, use run_batch.py (loads the model once).

The MODE environment variable picks the model (default ref2va; see MODES in download_models.py).
It is set once per machine, like GPU_TYPE: only that mode's files are downloaded and loaded.
  ref2va: --image/--video/--audio are references the model re-stages ("the woman in image 1 ...").
  fl2va:  the first --image is the video's first frame, a second one its last frame; no --image:
          text -> video. No --video/--audio.

Examples
--------
# Reference image + prompt, with the lightx2v 4-step Ref2VA turbo LoRA (default)
python infer.py --image ref.png --prompt "The woman in image 1 waves and says 'hello!'"

# lora1 is applied by default (loras/lora1.safetensors, strength 1.0). Another LoRA instead
# (local file, a name in LORA_DIR, or hf repo:file), with a strength; or none
python infer.py --image ref.png --prompt "..." --lora my_lora.safetensors:0.8
python infer.py --image ref.png --prompt "..." --no-lora

# Portrait output at native 768p (big GPU only)
GPU_TYPE=big python infer.py --image ref.png --prompt "..." --size large --aspect-ratio portrait

# 8-bit weights on an 80 GB GPU (download first: download_models.py --precision int8)
GPU_TYPE=huge python infer.py --image ref.png --prompt "..." --precision int8

# Full sampling without the turbo LoRA (30 steps -- ~76 s/step on a T4); --steps 50 for more
python infer.py --image ref.png --prompt "..." --quality full

# FL2VA: the video starts from first.png (download first: MODE=fl2va python download_models.py)
MODE=fl2va python infer.py --image first.png --prompt "She turns and walks away"   # video in the image's shape
"""

import argparse
import json
import os
import subprocess
import time

import torch

from download_models import (MODES, OFFICIAL_REPO, PRECISIONS, TURBO_FILES, TURBO_REPO, get_mode, model_files,
                             processor_pattern)

# --quality: the turbo LoRA file and step count. turbo4/turbo8 always run 4/8 steps (the turbo LoRA
# files are distilled for exactly that); full runs without turbo, 30 steps unless --steps is given.
QUALITIES = {
    "turbo4": dict(no_turbo=False, turbo_steps=4, steps=4),
    "turbo8": dict(no_turbo=False, turbo_steps=8, steps=8),
    "full": dict(no_turbo=True, turbo_steps=None, steps=30),
}
# The LoRA(s) applied when none is given (--lora replaces them, --no-lora / `lora: []` removes them).
# lora1 is the user's LoRA, fetched by download_models.py into loras/; names are looked up in
# LORA_DIR (default <repo>/loras).
DEFAULT_LORAS = ["lora1.safetensors:1.0"]
# Options fixed when the models are loaded; everything else can change per generation.
PIPELINE_OPTIONS = ("precision", "pruned", "offload", "dtype", "attention")

# GPU types, chosen with the GPU_TYPE environment variable (default t4): it describes the machine,
# so it is set once per machine (Colab cell, shell profile, RunPod endpoint), not per run.
# "defaults": defaults for those options (an option given explicitly always wins).
# "precisions": the --precision values allowed, each with the --pruned values allowed for it.
# Anything else is refused: it wouldn't fit in memory. All types default to --precision nf4.
#   t4:   free Colab T4 (15 GB VRAM, 12 GB RAM); see docs/TECHNICAL_NOTES.md sections 1-2.
#   big:  a 48 GB GPU (A6000, L40S...) with ~64 GB+ system RAM: nf4, or the pruned int8 (~55 GB in RAM).
#   huge: an 80 GB GPU (A100 80GB, H100...) with 150 GB+ system RAM: every precision.
_SERVER_DEFAULTS = dict(offload="cpu", ref_short_edge=1024, ref_video_short_edge=768, tile_decode_batch=32)
GPU_TYPES = {
    "t4": dict(defaults=dict(offload="disk", ref_short_edge=512, ref_video_short_edge=384, tile_decode_batch=4),
               precisions={"nf4": (False, True)}),
    "big": dict(defaults=_SERVER_DEFAULTS,
                precisions={"nf4": (False, True), "int8": (True,)}),
    "huge": dict(defaults=_SERVER_DEFAULTS,
                 precisions={"nf4": (False, True), "int8": (False, True), "fp8": (True,), "bf16": (False, True)}),
}
# Output dimensions (per generation, independent of the GPU type): --size x --aspect-ratio
# picks (height, width) from this table. All values are multiples of 32 (DIM_MULTIPLE). The
# reference size (--ref-short-edge) depends only on the GPU type, not on the size. Small used 384-px references until tests2 (2026-12-08) showed
# 512 as fast and closer to the reference. --height/--width, given together, override the table.
# Every aspect ratio of a size shares the same short side (768, 480, 320 px).
# Tested on a T4 (docs/TESTS.md): small and medium are clean in all 3 shapes. A 160p "tiny" size was
# removed after those tests: its square came out blocky, its portrait had seams, and it saved little time.
ASPECT_RATIOS = ("landscape", "portrait", "square", "image")
# "image": the output takes the shape of the first image (image 1 / the first frame) at the size's
# pixel count (its landscape width x height), in multiples of 32. The default with MODE=fl2va and an
# image: FL2VA copies its frames exactly, so padding them to another shape gives black bars in every
# frame (docs/TESTS.md round 3). Shapes beyond 3:1 are clamped to 3:1.
IMAGE_ASPECT_MAX = 3.0
SIZES = {
    # 768p, the model's and turbo LoRA's native resolution; needs a big GPU, not a T4
    "large": {"landscape": (768, 1344), "portrait": (1344, 768), "square": (768, 768)},
    # 480p, used by all of DiffSynth's Ref2VA examples
    "medium": {"landscape": (480, 832), "portrait": (832, 480), "square": (480, 480)},
    # experimental: below what the model was trained on
    "small": {"landscape": (320, 544), "portrait": (544, 320), "square": (320, 320)},
}
DIM_MULTIPLE = 32  # the model's total downsample: VAE 16 x DiT patch 2


# ----------------------------------------------------------------------------- CLI

def build_parser():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--prompt")
    p.add_argument("--negative-prompt", default=" ")
    p.add_argument("--image", action="append", default=[],
                   help="Reference image (repeatable: image 1, image 2, ...). MODE=fl2va: the first frame, "
                        "and a second --image is the last frame")
    p.add_argument("--video", help="Reference video (silent; not with MODE=fl2va)")
    p.add_argument("--audio", help="Reference audio / voice (not with MODE=fl2va)")
    p.add_argument("--lora", action="append", default=None,
                   help="LoRA: local.safetensors[:strength], a file name in LORA_DIR (default ./loras) or "
                        "repo_id:file.safetensors[:strength] (repeatable). Default: lora1.safetensors:1.0 "
                        "(DEFAULT_LORAS); giving --lora replaces it")
    p.add_argument("--no-lora", action="store_true", help="No LoRA (besides the turbo LoRA of --quality)")
    p.add_argument("--quality", choices=list(QUALITIES), default="turbo4",
                   help="turbo4: lightx2v turbo LoRA, 4 steps (fastest). turbo8: 8-step turbo LoRA, ~2x slower "
                        "(download it with download_models.py --turbo-steps 4 8). full: no turbo LoRA, 30 steps "
                        "(--steps sets another count, e.g. 50), ~7x slower than turbo4")
    p.add_argument("--turbo-strength", type=float, default=1.0)
    p.add_argument("--no-lora-alpha", action="store_true",
                   help="Ignore alpha in LoRA metadata (DiffSynth's behaviour; 16x too strong for lightx2v turbo)")
    p.add_argument("--steps", type=int, default=None,
                   help="Sampling steps with --quality full (default 30; 50 is DiffSynth's default). "
                        "The turbo qualities fix it at 4 or 8")
    p.add_argument("--cfg", type=float, default=1.0, help="CFG scale (turbo LoRAs expect 1.0)")
    p.add_argument("--flow-shift", type=float, default=None,
                   help="Default 12 (LightX2V's ref2av 4-step config, DiffSynth's default); with MODE=fl2va and a "
                        "turbo quality 6, as in DiffSynth's FL2VA-Turbo example")
    p.add_argument("--size", choices=list(SIZES), default="medium",
                   help="Output size. large: 768p, the model's native resolution (1344x768 landscape; needs a big "
                        "GPU, not a T4). medium: 480p (832x480). small: 320p (544x320), "
                        "experimental: the model was trained at 768p")
    p.add_argument("--aspect-ratio", choices=ASPECT_RATIOS, default=None,
                   help="Shape of the output video: landscape (~16:9), portrait (~9:16), square, or image: the "
                        "first image's own shape at --size's pixel count (multiples of 32). Default: image with "
                        "MODE=fl2va and an image (frames are then center-cropped by the rounding, not padded), "
                        "landscape otherwise; see docs/TESTS.md")
    p.add_argument("--height", type=int, default=None,
                   help="Explicit height; with --width, overrides --size/--aspect-ratio. "
                        "Must be a multiple of 32 (VAE 16 x patch 2)")
    p.add_argument("--width", type=int, default=None, help="Explicit width; see --height")
    p.add_argument("--frames", type=int, default=22,
                   help="Snapped up to 17k+5: 22 (~0.9 s, minimum), 39, 56 (~2.3 s), ... at 24 fps")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--still-frame", type=int, default=None,
                   help="Also save this frame, at full size, as <output>.still.png (0 the first, -1 the "
                        "last): a still image made with the video model. The RunPod worker then returns it")
    p.add_argument("--ref-short-edge", type=int, default=None,
                   help="Reference images are resized to this short edge (GPU_TYPE t4: 512, big/huge 1024; "
                        "DiffSynth default 2048 OOMs on a T4)")
    p.add_argument("--match-composition", action=argparse.BooleanOptionalAction, default=True,
                   help="Pad each reference image to the output's aspect ratio (never cropped), so the model "
                        "keeps its composition instead of reframing it (default). --no-match-composition "
                        "passes references whole. A portrait reference into a landscape video gets wide borders. "
                        "Ref2VA only: MODE=fl2va always fits its frames to the output's shape (see --aspect-ratio)")
    p.add_argument("--pad-fill", default="black",
                   help="Border fill for --match-composition: a colour, black by default (the model copies the borders, "
                        "so the video gets black bars), or 'blur' (a blurred copy of the image: soft blurred bands)")
    p.add_argument("--ref-video-short-edge", type=int, default=None,
                   help="Reference video short edge (GPU_TYPE t4: 384, big/huge 768; DiffSynth default 768)")
    p.add_argument("--precision", choices=list(PRECISIONS), default="nf4",
                   help="Which weights to load (the file table is in download_models.py). nf4: 4-bit, ~34 GB, "
                        "the only one that fits a T4. Which ones are allowed depends on GPU_TYPE. int8: 8-bit integer, ~72 GB. fp8: 8-bit float, pruned DiT "
                        "only, ~98 GB, fast only on Ada/Hopper (L4, L40S, H100). bf16: full precision, ~144 GB. "
                        "int8 and fp8 need `pip install comfy-kitchen`. Not to be confused with --dtype, the "
                        "computation dtype")
    p.add_argument("--pruned", action="store_true", help="Use the ~20B AdaLN-pruned DiT (smaller download)")
    p.add_argument("--offload", choices=["disk", "cpu", "gpu"], default=None,
                   help="disk: fits 12 GB RAM (GPU_TYPE t4). cpu: faster, needs system RAM for all the weights "
                        "(GPU_TYPE big/huge): ~35 GB with nf4, more with --precision int8/fp8/bf16. "
                        "gpu: every model stays on the GPU, no moves between stages: same videos, faster; "
                        "needs a 48 GB+ GPU (docs/TESTS.md round 4)")
    p.add_argument("--dtype", choices=["bf16", "fp16"], default="bf16",
                   help="T4 has no native bf16 (emulated); fp16 may overflow -> NaN/black output")
    p.add_argument("--attention", default=None,
                   help="Attention backend override (torch, xformers, sage_attention...)")
    p.add_argument("--tile-decode-batch", type=int, default=None,
                   help="VAE decode tiles per batch (GPU_TYPE t4: 4, big/huge 32; DiffSynth default 32 OOMs on a T4 at 480x832)")
    p.add_argument("--tile-size", type=int, default=256)
    p.add_argument("--from-latents", help="Skip sampling; decode a saved *.latents.pt (e.g. after a decode crash)")
    p.add_argument("--output", default=None, help="Output mp4 (default outputs/<MODE>.mp4)")
    return p


def gpu_type():
    """The GPU type from the GPU_TYPE environment variable (default t4)."""
    name = os.environ.get("GPU_TYPE", "t4").strip().lower()
    if name not in GPU_TYPES:
        raise ValueError(f"GPU_TYPE must be one of {list(GPU_TYPES)}, got {name!r}")
    return name


def apply_defaults(args):
    """Fill options left unset (None) from the size, then the GPU type (GPU_TYPE); set height/width
    from --size and --aspect-ratio unless both were given. Safe to call more than once.
    Also sets args.gpu_type and args.mode, so they are recorded in each generation's .json."""
    size_name = getattr(args, "size", "medium")
    aspect = getattr(args, "aspect_ratio", None)
    if aspect is None:
        aspect = "image" if get_mode() == "fl2va" and getattr(args, "image", None) else "landscape"
        if hasattr(args, "aspect_ratio"):
            args.aspect_ratio = aspect  # recorded in the .json
    if size_name not in SIZES:
        raise ValueError(f"size must be one of {list(SIZES)}, got {size_name!r}")
    if aspect not in ASPECT_RATIOS:
        raise ValueError(f"aspect_ratio must be one of {list(ASPECT_RATIOS)}, got {aspect!r}")
    dims = SIZES[size_name]
    args.gpu_type = gpu_type()
    args.mode = get_mode()
    gpu = GPU_TYPES[args.gpu_type]
    for k, v in gpu["defaults"].items():
        if getattr(args, k, None) is None:
            setattr(args, k, v)
    if hasattr(args, "output") and args.output is None:
        args.output = f"outputs/{args.mode}.mp4"
    height, width = getattr(args, "height", None), getattr(args, "width", None)
    if (height is None) != (width is None):
        raise ValueError("height and width must be given together (or neither: use size/aspect_ratio)")
    if height is not None and (height % DIM_MULTIPLE or width % DIM_MULTIPLE):
        raise ValueError(f"height and width must be multiples of {DIM_MULTIPLE}, got {height}x{width}")
    if height is None and aspect == "image":
        if not getattr(args, "image", None):
            raise ValueError("aspect_ratio image takes the output's shape from the first image: give an image "
                             "(or choose landscape, portrait or square)")
        args.height, args.width = dims_from_image(args.image[0], *dims["landscape"])
    elif height is None:
        args.height, args.width = dims[aspect]
    _apply_quality(args)
    _apply_lora_default(args)
    if getattr(args, "flow_shift", None) is None:
        args.flow_shift = 6.0 if args.mode == "fl2va" and not args.no_turbo else 12.0
    model_files(getattr(args, "precision", "nf4"), getattr(args, "pruned", False), args.mode)  # fail early on e.g. fp8 without --pruned
    _check_gpu_type(args, gpu)
    _check_mode_inputs(args)
    return args


# --- Image fitting: the output's shape, at the image's own resolution (the pipeline resizes) ---

def load_image(path):
    """Open an image upright (phone photos: apply the EXIF rotation) as RGB."""
    from PIL import Image, ImageOps
    return ImageOps.exif_transpose(Image.open(path)).convert("RGB")


def crop_to_aspect(img, tw, th):
    """Largest centered part of img with the aspect ratio tw:th, at img's own resolution."""
    w, h = img.size
    target = tw / th
    if w / h > target:  # too wide -> crop width
        cw = round(h * target)
        x = (w - cw) // 2
        return img.crop((x, 0, x + cw, h))
    ch = round(w / target)  # too tall -> crop height
    y = (h - ch) // 2
    return img.crop((0, y, w, y + ch))


def pad_to_aspect(img, tw, th, fill="black"):
    """The whole img on the smallest canvas of the aspect ratio tw:th that contains it unscaled,
    borders filled with a colour or 'blur' (a blurred, stretched copy of the image)."""
    from PIL import Image, ImageFilter
    w, h = img.size
    if w / h > tw / th:
        tw, th = w, max(1, round(w * th / tw))
    else:
        tw, th = max(1, round(h * tw / th)), h
    if (tw, th) == (w, h):
        return img
    if fill == "blur":
        # Blur a small copy (radius 1/20 of the long side, as at full size) and scale it up: same
        # look, but fast on large photos.
        k = min(1.0, 256 / max(tw, th))
        small = (max(1, round(tw * k)), max(1, round(th * k)))
        bg = (img.resize(small, Image.LANCZOS).filter(ImageFilter.GaussianBlur(radius=max(small) / 20))
              .resize((tw, th), Image.BICUBIC))
    else:
        bg = Image.new("RGB", (tw, th), fill)
    bg.paste(img, ((tw - w) // 2, (th - h) // 2))
    return bg


def dims_from_image(path, budget_h, budget_w, multiple=DIM_MULTIPLE):
    """(height, width) with the image's aspect ratio (clamped to IMAGE_ASPECT_MAX), about
    budget_h x budget_w pixels, in multiples of `multiple` (VAE 16 x patch 2)."""
    if not os.path.exists(path):
        raise ValueError(f"aspect_ratio image: file not found: {path}")
    w, h = load_image(path).size
    r = min(max(w / h, 1 / IMAGE_ASPECT_MAX), IMAGE_ASPECT_MAX)
    height = max(multiple, round((budget_h * budget_w / r) ** 0.5 / multiple) * multiple)
    width = max(multiple, round(height * r / multiple) * multiple)
    return height, width


def _apply_lora_default(args):
    """--lora unset -> DEFAULT_LORAS; --no-lora -> none. Fails early if the default file is missing."""
    if not hasattr(args, "lora"):  # e.g. run_batch.py's model-load options
        return
    if getattr(args, "no_lora", False):
        args.lora = []
    elif args.lora is None:
        args.lora = list(DEFAULT_LORAS)
        if getattr(args, "from_latents", None):  # decoding only: no LoRA is loaded
            return
        for spec in args.lora:
            name = spec.rpartition(":")[0] if _is_float(spec.rpartition(":")[2]) else spec
            if not (os.path.exists(name) or os.path.exists(os.path.join(lora_dir(), name))):
                raise ValueError(f"The default LoRA {name} isn't in {lora_dir()}: download it "
                                 "(python download_models.py) or run without it (--no-lora, or lora: [] in a "
                                 "jobs file / request)")


def _check_mode_inputs(args):
    """Refuse inputs the mode can't use (before the slow model load)."""
    if args.mode != "fl2va":
        return
    if getattr(args, "video", None) or getattr(args, "audio", None):
        raise ValueError("MODE=fl2va takes no --video/--audio references, only a first (and last) frame image")
    if len(getattr(args, "image", None) or []) > 2:
        raise ValueError("MODE=fl2va takes at most 2 images: the first frame and the last frame")
    if getattr(args, "image", None) and getattr(args, "match_composition", True) is False:
        raise ValueError("MODE=fl2va needs its frames in the output's shape, so it always fits them: "
                         "drop --no-match-composition (with --aspect-ratio image, the default, they are only cropped "
                         "by the rounding to multiples of 32; with landscape/portrait/square they are padded)")


def _apply_quality(args):
    """Set no_turbo / turbo_steps / steps from --quality."""
    quality = getattr(args, "quality", "turbo4")
    if quality not in QUALITIES:
        raise ValueError(f"quality must be one of {list(QUALITIES)}, got {quality!r}")
    q = QUALITIES[quality]
    steps = getattr(args, "steps", None)
    if not q["no_turbo"] and steps not in (None, q["steps"]):
        raise ValueError(f"steps={steps} with quality {quality}: the turbo LoRA always runs {q['steps']} steps. "
                         "For another step count use quality full")
    args.quality, args.no_turbo, args.turbo_steps = quality, q["no_turbo"], q["turbo_steps"]
    args.steps = steps or q["steps"]


def _allowed_precisions(gpu):
    out = []
    for p, pruned in gpu["precisions"].items():
        out.append(p if len(pruned) == 2 else f"{p} (only with --pruned)" if pruned[0] else f"{p} (not --pruned)")
    return ", ".join(out)


def _check_gpu_type(args, gpu):
    """Refuse a --precision / --pruned that GPU_TYPES doesn't allow for this GPU type."""
    precision, pruned = getattr(args, "precision", "nf4"), bool(getattr(args, "pruned", False))
    if pruned not in gpu["precisions"].get(precision, ()):
        what = f"--precision {precision}" + (" --pruned" if pruned else "")
        bigger = [g for g, s in GPU_TYPES.items() if pruned in s["precisions"].get(precision, ())]
        raise ValueError(f"{what} isn't allowed on GPU_TYPE={args.gpu_type} (it needs more memory). "
                         f"Allowed there: {_allowed_precisions(gpu)}."
                         + (f" It is allowed on GPU_TYPE {', '.join(bigger)}." if bigger else ""))


def setup_env(args):
    # DiffSynth downloads from ModelScope by default; Hugging Face is faster from Colab.
    os.environ.setdefault("DIFFSYNTH_DOWNLOAD_SOURCE", "huggingface")
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    if args.attention:
        os.environ["DIFFSYNTH_ATTENTION_IMPLEMENTATION"] = args.attention
    if args.precision in ("int8", "fp8"):
        try:  # DiffSynth would only say so after starting to load
            import comfy_kitchen  # noqa: F401
        except ImportError:
            raise SystemExit(f"--precision {args.precision} needs comfy-kitchen: pip install comfy-kitchen")
    # Import the writer (needs `av`) up front: fail in seconds, not after a long generation.
    from diffsynth.utils.data.audio_video import write_video_audio  # noqa: F401


# ----------------------------------------------------------------------------- helpers

def lora_dir():
    """Where bare LoRA file names are looked up: LORA_DIR, default <repo>/loras."""
    return os.environ.get("LORA_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "loras"))


def parse_lora(spec):
    """`path[:strength]`, `name.safetensors[:strength]` (in LORA_DIR) or
    `hf_repo/name:file.safetensors[:strength]`."""
    strength = 1.0
    head, _, tail = spec.rpartition(":")
    if head and _is_float(tail):
        spec, strength = head, float(tail)
    if os.path.exists(spec):
        return spec, None, strength
    if not os.path.isabs(spec) and os.path.exists(os.path.join(lora_dir(), spec)):
        return os.path.join(lora_dir(), spec), None, strength
    if ":" in spec:  # repo:file
        repo, file = spec.split(":", 1)
        return None, (repo, file), strength
    raise ValueError(f"LoRA '{spec}' is neither a local file nor 'repo_id:filename'")


def _is_float(s):
    try:
        float(s)
        return True
    except ValueError:
        return False


MIN_FRAMES = 22  # 5 frames samples fine, but the video VAE's chunked decoder needs >= 3 latent frames


def align_frame_count(n):
    """MiniMax H3 needs 17k+5 frames (22, 39, 56, ..., 124); 5 can't be decoded by the video VAE."""
    if int(n) < MIN_FRAMES:
        print(f"Note: {n} frames can't be decoded by the H3 video VAE; using {MIN_FRAMES}")
    n = max(int(n), MIN_FRAMES)
    while n % 17 != 5:
        n += 1
    return n


def _resolve(cfg):
    cfg.download_if_necessary()
    return cfg.path[0] if isinstance(cfg.path, (list, tuple)) else cfg.path


def lora_metadata_scale(path):
    """alpha/rank from the safetensors *metadata* (e.g. lightx2v turbo LoRAs: alpha=8, rank=128).

    LightX2V merges W + (alpha/rank)*B@A, but DiffSynth only honours alpha stored as a *tensor*
    and otherwise applies B@A unscaled, which is 16x too strong for the turbo LoRAs."""
    from safetensors import safe_open
    with safe_open(path, "pt") as f:
        keys = list(f.keys())
        if any(k.endswith(".alpha") for k in keys):
            return 1.0  # DiffSynth applies tensor alphas itself
        alpha = (f.metadata() or {}).get("alpha")
        down = next((k for k in keys if ".lora_A." in k or ".lora_down." in k), None)
        if alpha is None or down is None:
            return 1.0
        return float(alpha) / f.get_slice(down).get_shape()[0]


# ----------------------------------------------------------------------------- pipeline

def load_models(args):
    from diffsynth.pipelines.minimax_h3_audio_video import MiniMaxH3Pipeline, ModelConfig

    dtype = torch.float16 if args.dtype == "fp16" else torch.bfloat16
    if args.offload == "disk":
        # Weights stay on disk and are streamed straight to the GPU: needed for 12 GB system RAM.
        vram_config = dict(
            offload_dtype="disk", offload_device="disk",
            onload_dtype="disk", onload_device="disk",
            preparing_dtype="disk", preparing_device="disk",
            computation_dtype=dtype, computation_device="cuda",
        )
        vram_limit = 0
    elif args.offload == "gpu":
        # Every model stays on the GPU: DiffSynth's per-stage offload (load_models_to_device) then
        # moves nothing. VRAM management stays enabled because LoRA hot-loading needs it.
        vram_config = dict(
            offload_dtype=dtype, offload_device="cuda",
            onload_dtype=dtype, onload_device="cuda",
            preparing_dtype=dtype, preparing_device="cuda",
            computation_dtype=dtype, computation_device="cuda",
        )
        vram_limit = None
    else:
        # Keep weights in CPU RAM (needs system RAM for all of them: ~35 GB with nf4, more otherwise).
        vram_config = dict(
            offload_dtype=dtype, offload_device="cpu",
            onload_dtype=dtype, onload_device="cpu",
            preparing_dtype=dtype, preparing_device="cuda",
            computation_dtype=dtype, computation_device="cuda",
        )
        vram_limit = torch.cuda.mem_get_info("cuda")[1] / 1024**3 - 5

    mode = get_mode()
    files = model_files(args.precision, args.pruned, mode)  # DiT, text encoder, video VAE, audio VAE
    print(f"MODE={mode}, GPU: {torch.cuda.get_device_name(0)}, "
          f"{torch.cuda.mem_get_info()[1] / 1024**3:.1f} GB VRAM, precision={args.precision}"
          f"{' (pruned)' if args.pruned else ''}, dtype={args.dtype}, offload={args.offload}")
    t0 = time.time()
    pipe = MiniMaxH3Pipeline.from_pretrained(
        torch_dtype=dtype,
        device="cuda",
        model_configs=[ModelConfig(model_id=repo, origin_file_pattern=pattern, **vram_config)
                       for repo, pattern in files],
        processor_config=ModelConfig(model_id=OFFICIAL_REPO, origin_file_pattern=processor_pattern(mode)),
        vram_limit=vram_limit,
    )
    _install_latent_saver(pipe)
    pipe._lora_signature = ()
    print(f"Models loaded in {time.time() - t0:.0f}s")
    return pipe


def lora_signature(args):
    turbo = () if args.no_turbo else (("turbo", args.turbo_steps, args.turbo_strength),)
    return turbo + tuple(args.lora) + (("no_alpha",) if args.no_lora_alpha else ())


def apply_loras(pipe, args):
    """Hot-load the LoRAs `args` asks for; does nothing if they are already loaded."""
    from diffsynth.pipelines.minimax_h3_audio_video import ModelConfig

    sig = lora_signature(args)
    if sig == pipe._lora_signature:
        return
    if pipe._lora_signature:
        pipe.clear_lora()

    def load(cfg, strength, label):
        path = cfg if isinstance(cfg, str) else _resolve(cfg)
        scale = 1.0 if args.no_lora_alpha else lora_metadata_scale(path)
        print(f"Loading LoRA {label}: strength={strength}, metadata alpha/rank scale={scale:g} -> {strength * scale:g}")
        pipe.load_lora(pipe.dit, path, alpha=strength * scale)

    if not args.no_turbo:
        turbo = TURBO_FILES[get_mode()][args.turbo_steps]
        load(ModelConfig(model_id=TURBO_REPO, origin_file_pattern=turbo), args.turbo_strength, turbo)
    for spec in args.lora:
        path, repo_file, strength = parse_lora(spec)
        cfg = path if path else ModelConfig(model_id=repo_file[0], origin_file_pattern=repo_file[1])
        load(cfg, strength, spec)
    pipe._lora_signature = sig


def build_pipeline(args):
    pipe = load_models(args)
    apply_loras(pipe, args)
    return pipe


def build_references(args, pipe, num_frames):
    refs = []
    for path in args.image:
        img = load_image(path)  # upright (EXIF rotation), RGB
        if getattr(args, "match_composition", True):
            # Same shape as the output, whole image, at its own resolution: the pipeline then
            # resizes it to --ref-short-edge.
            padded = pad_to_aspect(img, args.width, args.height, fill=getattr(args, "pad_fill", "black"))
            if padded.size != img.size:
                print(f"Reference {os.path.basename(path)}: {img.width}x{img.height} -> "
                      f"{padded.width}x{padded.height} (padded to the output's shape)")
            img = padded
        refs.append({"type": "image", "image": img})
    if args.video:
        from diffsynth.utils.data import VideoData
        video = VideoData(args.video)  # no height/width: frames keep their resolution
        n_src = len(video)
        src_fps = float(video.data.reader.get_meta_data()["fps"])
        # The pipeline expects 24 fps frames; resample, reading only the frames used. Center-crop
        # each to the output's aspect ratio (as DiffSynth's training does for reference videos);
        # the pipeline then resizes them to --ref-video-short-edge.
        out = []
        for k in range(num_frames):
            idx = int(round(k * src_fps / 24))
            if idx >= n_src:
                break
            out.append(crop_to_aspect(video[idx], args.width, args.height))
        refs.append({"type": "video", "video": out})
    if args.audio:
        from diffsynth.utils.data.audio import read_audio
        audio, sr = read_audio(args.audio, duration=num_frames / 24, resample=True,
                               resample_rate=pipe.audio_vae.sample_rate)
        refs.append({"type": "audio", "audio": audio, "sample_rate": sr})
    if not refs:
        raise ValueError("Give at least one reference: image, video or audio")
    return refs


def build_keyframes(args):
    """MODE=fl2va: the first (and last) frame fitted to the output's shape; the pipeline then resizes
    them to exactly --width x --height (it would stretch them otherwise). With --aspect-ratio image
    (the default) the output already has the first frame's shape, so frames are center-cropped (by the
    rounding to multiples of 32; a last frame of another shape loses more). With landscape/portrait/
    square they are padded (--pad-fill), and the borders stay in every frame of the video.
    Returns pipe() keyword arguments."""
    if not args.image:
        return {}  # text -> video
    crop = getattr(args, "aspect_ratio", None) == "image"
    frames = []
    for path in args.image:
        img = load_image(path)
        if crop:
            fitted = crop_to_aspect(img, args.width, args.height)
        else:
            fitted = pad_to_aspect(img, args.width, args.height, fill=getattr(args, "pad_fill", "black"))
        if fitted.size != img.size:
            how = "center-cropped" if crop else "padded"
            lost = f", {1 - fitted.width * fitted.height / (img.width * img.height):.0%} cut" if crop else ""
            print(f"Frame {os.path.basename(path)}: {img.width}x{img.height} -> "
                  f"{fitted.width}x{fitted.height} ({how} to the output's shape{lost})")
        frames.append(fitted)
    return {"keyframes": frames, "keyframe_indices": [0, -1][:len(frames)]}


def _install_latent_saver(pipe):
    """Wrap pipe.step so the denoised video+audio latents are written to `pipe._latents_path`
    after every step. A crash in VAE decode (or a Colab disconnect) then doesn't lose the sampling.
    Also calls `pipe._on_step(progress_id)` (0-based) when a step is done, if set: the RunPod handler
    reports progress with it. Each step runs the video scheduler, then the audio one."""
    orig_step = pipe.step
    state = {}

    def step(scheduler, latents, progress_id, *a, **k):
        out = orig_step(scheduler, latents, progress_id, *a, **k)
        key = "audio_latents" if scheduler is pipe.scheduler_audio else "video_latents"
        state[key] = out.detach().cpu()
        state["step"] = progress_id
        if key == "audio_latents":
            if getattr(pipe, "_latents_path", None):
                torch.save(state, pipe._latents_path)
            on_step = getattr(pipe, "_on_step", None)
            if on_step:
                try:
                    on_step(progress_id)
                except Exception as e:  # progress must never fail a generation
                    print(f"Progress callback failed: {type(e).__name__}: {e}")
        return out

    pipe.step = step


def decode_latents(pipe, latents, args):
    pipe.load_models_to_device(["video_vae"])
    frames = pipe.video_vae.decode_video(
        latents["video_latents"].to(pipe.device), dtype=pipe.torch_dtype, tiled=True,
        tile_size=args.tile_size, tile_overlap=64, tile_decode_batch_size=args.tile_decode_batch)
    video = pipe.vae_output_to_video(frames, min_value=0, max_value=1)
    pipe.load_models_to_device(["audio_vae"])
    waveform = pipe.audio_vae.decode_audio(latents["audio_latents"].to(pipe.device), dtype=pipe.torch_dtype)
    return video, pipe.output_audio_format_check(waveform)


def save_preview(video, path, n=3, width=320):
    """First / middle / last frame side by side, for a quick look without playing the mp4."""
    from PIL import Image
    idx = sorted({0, len(video) // 2, len(video) - 1})[:n]
    frames = [video[i].resize((width, round(video[i].height * width / video[i].width))) for i in idx]
    sheet = Image.new("RGB", (sum(f.width for f in frames), frames[0].height))
    x = 0
    for f in frames:
        sheet.paste(f, (x, 0))
        x += f.width
    sheet.save(path)


def save_still(video, path, index):
    """One frame at full size: index 0 is the first, -1 the last (clamped to the video's length)."""
    n = len(video)
    i = max(-n, min(int(index), n - 1))
    video[i].save(path)


def write_outputs(video, audio, output, still_frame=None):
    from diffsynth.utils.data.audio_video import write_video_audio
    base = os.path.splitext(output)[0]
    if still_frame is not None:
        save_still(video, base + ".still.png", still_frame)
        print(f"Saved frame {still_frame} as {base}.still.png")
    try:
        write_video_audio(video=video, audio=audio, output_path=output, fps=24, audio_sample_rate=32000)
    except Exception:
        torch.save({"video": video, "audio": audio}, base + ".raw.pt")
        print(f"Writing {output} failed; raw frames/audio saved to {base}.raw.pt")
        raise
    save_preview(video, base + ".png")
    print(f"Saved {output} (+ preview {base}.png)")


def _git_rev():
    try:
        return subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], text=True,
                                       cwd=os.path.dirname(os.path.abspath(__file__))).strip()
    except Exception:
        return None


def generate(pipe, args):
    """Run one generation described by `args`; writes <output>.mp4/.png/.json/.latents.pt.
    Returns the metadata dict (also saved as <output>.json)."""
    if not args.prompt:
        raise ValueError("prompt is required")
    os.makedirs(os.path.dirname(args.output) or ".", exist_ok=True)
    apply_loras(pipe, args)

    steps = args.steps  # set by apply_defaults from --quality
    num_frames = align_frame_count(args.frames)
    base = os.path.splitext(args.output)[0]
    pipe._latents_path = base + ".latents.pt"

    if get_mode() == "fl2va":
        conditioning = build_keyframes(args)
    else:
        conditioning = dict(
            references=build_references(args, pipe, num_frames),
            ref_image_short_edge=args.ref_short_edge,
            ref_video_short_edge=args.ref_video_short_edge,
            ref_video_max_pixels=args.ref_video_short_edge * args.ref_video_short_edge * 16 // 9,
        )
    t0 = time.time()
    video, audio = pipe(
        tiled=True, tile_size=args.tile_size, tile_decode_batch_size=args.tile_decode_batch,
        prompt=args.prompt,
        negative_prompt=args.negative_prompt,
        height=args.height, width=args.width, num_frames=num_frames,
        num_inference_steps=steps, cfg_scale=args.cfg, flow_shift=args.flow_shift,
        seed=args.seed, **conditioning,
    )
    seconds = time.time() - t0
    print(f"Generated in {seconds:.0f}s")
    write_outputs(video, audio, args.output, args.still_frame)

    meta = {k: v for k, v in vars(args).items() if k != "from_latents"}
    meta.update(steps_used=steps, frames_used=num_frames, seconds=round(seconds, 1),
                gpu=torch.cuda.get_device_name(0), git=_git_rev(),
                finished=time.strftime("%Y-%m-%d %H:%M:%S"))
    with open(base + ".json", "w") as f:
        json.dump(meta, f, indent=2)
    return meta


def main():
    args = apply_defaults(build_parser().parse_args())
    setup_env(args)
    pipe = load_models(args)
    if args.from_latents:
        video, audio = decode_latents(pipe, torch.load(args.from_latents), args)
        write_outputs(video, audio, args.output, args.still_frame)
        return
    if not args.prompt:
        raise SystemExit("--prompt is required (unless --from-latents)")
    generate(pipe, args)


if __name__ == "__main__":
    main()
