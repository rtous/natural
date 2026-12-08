"""Download every model file the generators need, ahead of time.

infer_ref2va.py / run_batch.py download missing weights on first use; this script does the same
downloads up front, into the same places, so a later generation starts straight away:

  ./models/DiffSynth-Studio/MiniMax-H3-NF4/   the mode's DiT (17 GB, or 10.5 GB with --pruned),
                                              text encoder (15 GB), video and audio VAEs
  ./models/MiniMaxAI/MiniMax-H3/Ref2VA/processor/   (FL2VA/processor/ with MODE=fl2va)
  ./models/Comfy-Org/MiniMax-H3/, ./models/MiniMaxAI/MiniMax-H3/   with --precision int8/fp8/bf16 (see PRECISIONS)
  ./models/lightx2v/Minimax-h3-Turbo/         the mode's turbo LoRA (4-step by default)
  ./loras/lora1.safetensors                   lora1, from its public Google Drive link

Only the files of one mode are downloaded: MODE=ref2va (default) or MODE=fl2va, the environment
variable the generators read too (see MODES below). Files already present are skipped, so it is safe to re-run (e.g. after an interrupted download).

A Hugging Face token is optional (the repos are public) but avoids rate limits; it is read from
the HF_TOKEN environment variable or, in Colab, from the HF_TOKEN notebook secret.

Examples
--------
python download_models.py                    # everything for Ref2VA (default DiT, 4-step turbo, lora1)
MODE=fl2va python download_models.py         # everything for FL2VA instead (first/last frame -> video)
python download_models.py --pruned           # the smaller pruned DiT instead
python download_models.py --precision int8   # 8-bit weights instead of NF4 (~72 GB; see PRECISIONS)
python download_models.py --turbo-steps 4 8  # both turbo LoRAs
python download_models.py --dry-run          # list what would be downloaded
"""

import argparse
import os
import subprocess
import sys

# MODE: which MiniMax H3 model this machine runs, from the MODE environment variable (default
# ref2va). Like GPU_TYPE it describes the machine (Colab session, RunPod endpoint), so it is set
# once, not per run, and only that mode's files are downloaded and loaded:
#   ref2va: reference(s) -> video + audio. References (images, video, audio) are content the
#           model re-stages freely ("the woman in image 1 ...").
#   fl2va:  first (and optionally last) frame -> video + audio: the video starts from the image.
#           With no image, text -> video.
MODES = ("ref2va", "fl2va")


def get_mode():
    """The mode from the MODE environment variable (default ref2va)."""
    name = os.environ.get("MODE", "ref2va").strip().lower()
    if name not in MODES:
        raise ValueError(f"MODE must be one of {list(MODES)}, got {name!r}")
    return name


NF4_REPO = "DiffSynth-Studio/MiniMax-H3-NF4"
COMFY_REPO = "Comfy-Org/MiniMax-H3"
# The official repo, by its Hugging Face name. DiffSynth's examples call it "MiniMax/MiniMax-H3"
# and redirect that when downloading, but not with DIFFSYNTH_SKIP_DOWNLOAD=true.
OFFICIAL_REPO = "MiniMaxAI/MiniMax-H3"
_FOLDERS = {"ref2va": "Ref2VA", "fl2va": "FL2VA"}  # folders of the official repo


def _precisions(mode):
    """The model files for each --precision, for one mode. Both modes publish the same files
    under the same names, with ref2va / Ref2VA replaced by fl2va / FL2VA, and the same sizes.
    "dit" maps pruned (False/True) to (repo, file pattern); a missing key means that combination
    isn't published. The combinations follow DiffSynth-Studio's examples
    (examples/minimax_h3/model_inference/MiniMax-H3-*-Ref2VA.py and *-FL2VA.py)."""
    m, f = mode, _FOLDERS[mode]
    official_vaes = {"video_vae": (OFFICIAL_REPO, f"{f}/video_vae/source/model.safetensors"),  # 10.4 GB
                     "audio_vae": (OFFICIAL_REPO, f"{f}/audio_vae/model.safetensors")}         # 0.6 GB
    return {
        # 4-bit (bitsandbytes). The default and the only one that fits a T4. ~34 GB (pruned ~28 GB).
        # The text encoder and VAEs are the same files in both modes.
        "nf4": dict(
            dit={False: (NF4_REPO, f"minimax-h3-{m}-nf4.safetensors"),                        # 17.2 GB
                 True: (NF4_REPO, f"minimax-h3-{m}-pruned-nf4.safetensors")},                 # 10.5 GB
            text_encoder=(NF4_REPO, "minimax-h3-text-encoder-nf4.safetensors"),               # 15.3 GB
            video_vae=(NF4_REPO, "video_vae_nf4.safetensors"),
            audio_vae=(NF4_REPO, "audio_vae_nf4.safetensors"),
        ),
        # 8-bit integer (ComfyUI int8_convrot, needs comfy-kitchen). ~72 GB (pruned ~59 GB)
        "int8": dict(
            dit={False: (COMFY_REPO, f"diffusion_models/minimax_h3_{m}_int8_convrot.safetensors"),         # 34 GB
                 True: (COMFY_REPO, f"diffusion_models/minimax_h3_{m}_pruned_int8_convrot.safetensors")},  # 21 GB
            text_encoder=(COMFY_REPO, "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors"),   # 27 GB
            **official_vaes,
        ),
        # 8-bit float (ComfyUI fp8_scaled, needs comfy-kitchen), pruned DiT only; the text encoder is
        # the official bf16 one, as in DiffSynth's example. ~98 GB
        "fp8": dict(
            dit={True: (COMFY_REPO, f"diffusion_models/minimax_h3_{m}_pruned_fp8_scaled.safetensors")},    # 21 GB
            text_encoder=(OFFICIAL_REPO, f"{f}/text_encoder/model*.safetensors"),                        # 67 GB
            **official_vaes,
        ),
        # Full precision, the official weights. ~144 GB (pruned ~118 GB)
        "bf16": dict(
            dit={False: (OFFICIAL_REPO, f"{f}/transformer/model*.safetensors"),                          # 66 GB
                 True: (COMFY_REPO, f"diffusion_models/minimax_h3_{m}_pruned_bf16.safetensors")},          # 40 GB
            text_encoder=(OFFICIAL_REPO, f"{f}/text_encoder/model*.safetensors"),                        # 67 GB
            **official_vaes,
        ),
    }


# infer_ref2va.py imports these tables, so the two scripts always agree; they live here because
# this file must run without torch (download_local.sh).
PRECISIONS_BY_MODE = {m: _precisions(m) for m in MODES}
PRECISIONS = PRECISIONS_BY_MODE["ref2va"]  # the --precision names (the same in every mode)


def model_files(precision, pruned, mode=None):
    """[(repo, pattern)] for DiT, text encoder, video VAE, audio VAE; ValueError if not published."""
    spec = PRECISIONS_BY_MODE[mode or get_mode()][precision]
    if pruned not in spec["dit"]:
        raise ValueError(f"precision {precision!r} is only published for the pruned DiT: add --pruned"
                         if pruned is False else f"precision {precision!r} has no pruned DiT: drop --pruned")
    return [spec["dit"][pruned], spec["text_encoder"], spec["video_vae"], spec["audio_vae"]]


def processor_pattern(mode=None):
    """The official repo's processor folder for the mode (tokenizer/image processor configs)."""
    return f"{_FOLDERS[mode or get_mode()]}/processor/"


# lightx2v's turbo (step-distilled) LoRAs, per mode and step count. ref2va: the only 768p 4-step
# file, and the newest 8-step one. fl2va: the 4-step file DiffSynth's FL2VA-Turbo example uses
# (v1.0; v1.1-v1.3 also exist, untested here) and the newest 8-step one.
TURBO_REPO = "lightx2v/Minimax-h3-Turbo"
TURBO_FILES = {
    "ref2va": {4: "minimax_h3_ref2v_turbo_4step_v1.0_768p_bf16.safetensors",
               8: "minimax_h3_ref2v_turbo_8step_v1.1_768p_bf16.safetensors"},
    "fl2va": {4: "minimax_h3_fl2v_turbo_4step_v1.0_768p_bf16.safetensors",
              8: "minimax_h3_fl2v_turbo_8step_v1.2_768p_bf16.safetensors"},
}
LORA1_DRIVE_ID = "1_puBlcsTmIACrbOb9BpRd8BnqYoI3YsV"


def get_hf_token():
    token = os.environ.get("HF_TOKEN")
    if token:
        return token
    try:  # Colab notebook secret (key icon in the left sidebar)
        from google.colab import userdata
        return userdata.get("HF_TOKEN")
    except Exception:
        return None


def hf_jobs(args):
    """(repo_id, pattern) pairs, laid out as DiffSynth expects under models_dir/<repo_id>/."""
    # snapshot_download patterns: a folder needs a trailing "*"
    mode = get_mode()
    jobs = list(model_files(args.precision, args.pruned, mode))
    jobs.append((OFFICIAL_REPO, processor_pattern(mode) + "*"))
    if not args.no_turbo:
        jobs += [(TURBO_REPO, TURBO_FILES[mode][s]) for s in args.turbo_steps]
    return jobs


def download_hf(repo, pattern, models_dir, token):
    from huggingface_hub import snapshot_download
    local_dir = os.path.join(models_dir, repo)
    print(f"\n==> {repo} : {pattern}")
    snapshot_download(repo, local_dir=local_dir, allow_patterns=pattern, token=token)


def download_lora1(path):
    print(f"\n==> lora1 -> {path}")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        print("    already present, skipping")
        return
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    subprocess.run(["gdown", LORA1_DRIVE_ID, "-O", path], check=True)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--models-dir", default=os.environ.get("DIFFSYNTH_MODEL_BASE_PATH", "./models"),
                   help="Where DiffSynth looks for weights (default ./models, relative to the repo)")
    p.add_argument("--precision", choices=list(PRECISIONS), default="nf4",
                   help="Which weights to fetch (use the same --precision when generating). "
                        "nf4 ~34 GB, int8 ~72 GB, fp8 ~98 GB (pruned only), bf16 ~144 GB")
    p.add_argument("--pruned", action="store_true", help="Download the pruned DiT (use with --pruned when generating)")
    p.add_argument("--turbo-steps", type=int, nargs="+", choices=[4, 8], default=[4],
                   help="Which turbo LoRAs to fetch (default 4): 4 for --quality turbo4, 8 for turbo8")
    p.add_argument("--no-turbo", action="store_true", help="Skip the turbo LoRA")
    p.add_argument("--no-lora1", action="store_true", help="Skip lora1")
    p.add_argument("--lora1-path", default="loras/lora1.safetensors")
    p.add_argument("--dry-run", action="store_true", help="Only list what would be downloaded")
    args = p.parse_args()

    try:
        jobs = hf_jobs(args)
    except ValueError as e:
        p.error(str(e))
    print(f"MODE={get_mode()} (set the MODE environment variable for the other mode: {', '.join(MODES)})")
    if args.dry_run:
        for repo, pattern in jobs:
            print(f"{os.path.join(args.models_dir, repo)}/{pattern}")
        if not args.no_lora1:
            print(f"{args.lora1_path}  (Google Drive {LORA1_DRIVE_ID})")
        return

    token = get_hf_token()
    print(f"Hugging Face token: {'found' if token else 'none (anonymous; may be rate-limited)'}")
    # hf_transfer speeds up large files a lot when installed; harmless otherwise.
    try:
        import hf_transfer  # noqa: F401
        os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "1")
    except ImportError:
        pass

    for repo, pattern in jobs:
        download_hf(repo, pattern, args.models_dir, token)
    if not args.no_lora1:
        download_lora1(args.lora1_path)
    print("\nAll model files are in place.")


if __name__ == "__main__":
    sys.exit(main())
