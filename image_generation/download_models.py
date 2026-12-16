"""Download every model file the image generator needs, ahead of time.

infer.py / run_batch.py download missing files on first use; this script does the same downloads
up front, into the same places (under --models-dir, default image_generation/models):

  Wan-AI/Wan2.2-T2V-A14B-Diffusers/   text encoder (UMT5-XXL, 11.4 GB), tokenizer, VAE (0.5 GB),
                                      scheduler and transformer configs
  QuantStack/Wan2.2-T2V-A14B-GGUF/    the low-noise expert, --precision q4 (9.7 GB) or q8 (15.4 GB)
  Comfy-Org/Wan_2.2_ComfyUI_Repackaged/   the low-noise expert, --precision fp16 (28.6 GB)
  lightx2v/Wan2.2-Lightning/          the 4-step turbo LoRA for --quality turbo4 (1.2 GB)

Only Wan 2.2 T2V-A14B's *low-noise* expert is used: for a single frame it gives clean images on
its own, at half the memory of the two experts (see README.md).

The user's own LoRAs are not downloaded: copy them into --lora-dir (default image_generation/loras).

A Hugging Face token is optional (the repos are public) but avoids rate limits; it is read from
the HF_TOKEN environment variable or, in Colab, from the HF_TOKEN notebook secret.

Examples
--------
python download_models.py                    # q4 weights (T4), text encoder, VAE, turbo LoRA
python download_models.py --precision q8     # the 8-bit weights instead (48 GB GPU)
python download_models.py --precision q4 q8  # both
python download_models.py --dry-run          # list what would be downloaded
"""

import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

BASE_REPO = "Wan-AI/Wan2.2-T2V-A14B-Diffusers"
# Everything but the transformers' weights (which are fp32 there: 57 GB per expert).
# transformer_2 is the low-noise expert; only its config.json is used.
BASE_PATTERNS = ["model_index.json", "scheduler/*", "tokenizer/*", "text_encoder/*", "vae/*",
                 "transformer_2/config.json"]

# --precision: the low-noise expert's weights, (repo, file).
PRECISIONS = {
    # 4-bit GGUF, the only one that fits a T4 (15 GB VRAM)
    "q4": ("QuantStack/Wan2.2-T2V-A14B-GGUF", "LowNoise/Wan2.2-T2V-A14B-LowNoise-Q4_K_M.gguf"),   # 9.7 GB
    # 8-bit GGUF, close to full precision; the 48 GB GPU default
    "q8": ("QuantStack/Wan2.2-T2V-A14B-GGUF", "LowNoise/Wan2.2-T2V-A14B-LowNoise-Q8_0.gguf"),     # 15.4 GB
    # 16-bit, the original weights (ComfyUI single file)
    "fp16": ("Comfy-Org/Wan_2.2_ComfyUI_Repackaged",
             "split_files/diffusion_models/wan2.2_t2v_low_noise_14B_fp16.safetensors"),            # 28.6 GB
}

# --quality turbo4: lightx2v's 4-step distillation LoRA for the low-noise expert (newest version).
TURBO_REPO = "lightx2v/Wan2.2-Lightning"
TURBO_FILE = "Wan2.2-T2V-A14B-4steps-lora-rank64-Seko-V2.0/low_noise_model.safetensors"


def models_dir():
    """Where the model files are: MODELS_DIR, default image_generation/models."""
    return os.environ.get("MODELS_DIR", os.path.join(HERE, "models"))


def lora_dir():
    """Where bare LoRA file names are looked up: LORA_DIR, default image_generation/loras."""
    return os.environ.get("LORA_DIR", os.path.join(HERE, "loras"))


def get_hf_token():
    token = os.environ.get("HF_TOKEN")
    if token:
        return token
    try:  # Colab notebook secret (key icon in the left sidebar)
        from google.colab import userdata
        return userdata.get("HF_TOKEN")
    except Exception:
        return None


def download(repo, patterns, root=None, token=None, offline=False):
    """Fetch (repo, patterns) into <root>/<repo>/ and return that folder. offline: only check that
    the files are there (for the RunPod worker, which must never download 30 GB at a cold start)."""
    from huggingface_hub import snapshot_download
    local = os.path.join(root or models_dir(), repo)
    patterns = [patterns] if isinstance(patterns, str) else patterns
    if offline:
        import fnmatch
        have = [os.path.relpath(os.path.join(d, f), local) for d, _, fs in os.walk(local) for f in fs]
        missing = [p for p in patterns if not any(fnmatch.fnmatch(h, p) for h in have)]
        if missing:
            raise FileNotFoundError(f"Missing in {local}: {missing}. Run download_models.py "
                                    f"(--models-dir {root or models_dir()})")
        return local
    snapshot_download(repo, local_dir=local, allow_patterns=patterns, token=token or get_hf_token())
    return local


def file_path(repo, file, root=None, **kw):
    return os.path.join(download(repo, file, root, **kw), file)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--models-dir", default=models_dir(), help="Default: MODELS_DIR or image_generation/models")
    p.add_argument("--precision", nargs="+", choices=list(PRECISIONS), default=["q4"],
                   help="Which low-noise weights to fetch (default q4): q4 9.7 GB (T4), q8 15.4 GB, fp16 28.6 GB")
    p.add_argument("--no-turbo", action="store_true", help="Skip the turbo LoRA (--quality turbo4)")
    p.add_argument("--dry-run", action="store_true", help="Only list what would be downloaded")
    args = p.parse_args()

    jobs = [(BASE_REPO, BASE_PATTERNS)] + [(PRECISIONS[x][0], [PRECISIONS[x][1]]) for x in args.precision]
    if not args.no_turbo:
        jobs.append((TURBO_REPO, [TURBO_FILE]))
    if args.dry_run:
        for repo, patterns in jobs:
            for pat in patterns:
                print(os.path.join(args.models_dir, repo, pat))
        return

    token = get_hf_token()
    print(f"Hugging Face token: {'found' if token else 'none (anonymous; may be rate-limited)'}")
    try:  # hf_transfer speeds up large files a lot when installed; harmless otherwise
        import hf_transfer  # noqa: F401
        os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "1")
    except ImportError:
        pass
    for repo, patterns in jobs:
        print(f"\n==> {repo} : {patterns}")
        download(repo, patterns, args.models_dir, token)
    print(f"\nAll model files are in {args.models_dir}. Put your LoRAs in {lora_dir()}.")


if __name__ == "__main__":
    sys.exit(main())
