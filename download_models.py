"""Download every model file the generators need, ahead of time.

infer_ref2va.py / run_batch.py download missing weights on first use; this script does the same
downloads up front, into the same places, so a later generation starts straight away:

  ./models/DiffSynth-Studio/MiniMax-H3-NF4/   Ref2VA DiT (17 GB, or 10.5 GB with --pruned),
                                              text encoder (15 GB), video and audio VAEs
  ./models/MiniMaxAI/MiniMax-H3/Ref2VA/processor/
  ./models/lightx2v/Minimax-h3-Turbo/         turbo LoRA (4-step by default)
  ./loras/lora1.safetensors                   lora1, from its public Google Drive link

Files already present are skipped, so it is safe to re-run (e.g. after an interrupted download).

A Hugging Face token is optional (the repos are public) but avoids rate limits; it is read from
the HF_TOKEN environment variable or, in Colab, from the HF_TOKEN notebook secret.

Examples
--------
python download_models.py                    # everything (default DiT, 4-step turbo, lora1)
python download_models.py --pruned           # the smaller pruned DiT instead
python download_models.py --turbo-steps 4 8  # both turbo LoRAs
python download_models.py --dry-run          # list what would be downloaded
"""

import argparse
import os
import subprocess
import sys

# Same repos/files as infer_ref2va.py (kept in sync by hand: importing it would pull in torch).
NF4_REPO = "DiffSynth-Studio/MiniMax-H3-NF4"
# Same repo as infer_ref2va.py uses for the processor (DiffSynth calls it "MiniMax/MiniMax-H3").
PROCESSOR_REPO = "MiniMaxAI/MiniMax-H3"
PROCESSOR_PATTERN = "Ref2VA/processor/*"
DIT_FILES = {False: "minimax-h3-ref2va-nf4.safetensors", True: "minimax-h3-ref2va-pruned-nf4.safetensors"}
NF4_OTHER_FILES = [
    "minimax-h3-text-encoder-nf4.safetensors",
    "video_vae_nf4.safetensors",
    "audio_vae_nf4.safetensors",
]
TURBO_REPO = "lightx2v/Minimax-h3-Turbo"
TURBO_FILES = {
    4: "minimax_h3_ref2v_turbo_4step_v1.0_768p_bf16.safetensors",
    8: "minimax_h3_ref2v_turbo_8step_v1.1_768p_bf16.safetensors",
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
    jobs = [(NF4_REPO, DIT_FILES[args.pruned])]
    jobs += [(NF4_REPO, f) for f in NF4_OTHER_FILES]
    jobs.append((PROCESSOR_REPO, PROCESSOR_PATTERN))
    if not args.no_turbo:
        jobs += [(TURBO_REPO, TURBO_FILES[s]) for s in args.turbo_steps]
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
    p.add_argument("--pruned", action="store_true", help="Download the pruned DiT (use with --pruned when generating)")
    p.add_argument("--turbo-steps", type=int, nargs="+", choices=[4, 8], default=[4],
                   help="Which turbo LoRAs to fetch (default 4)")
    p.add_argument("--no-turbo", action="store_true", help="Skip the turbo LoRA")
    p.add_argument("--no-lora1", action="store_true", help="Skip lora1")
    p.add_argument("--lora1-path", default="loras/lora1.safetensors")
    p.add_argument("--dry-run", action="store_true", help="Only list what would be downloaded")
    args = p.parse_args()

    jobs = hf_jobs(args)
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
