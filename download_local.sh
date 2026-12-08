#!/bin/bash
# Download all model files (~35 GB) to your own computer (macOS or Linux), outside Colab.
#
#   bash download_local.sh                       # into ~/dev/natural_local_model_files
#   DEST=/some/dir bash download_local.sh        # somewhere else
#   HF_TOKEN=hf_... bash download_local.sh       # optional token, avoids rate limits
#   MODE=fl2va bash download_local.sh            # FL2VA's files instead of Ref2VA's (default)
#   bash download_local.sh --dry-run             # extra arguments go to download_models.py
#
# Layout: $DEST/models/... (point DIFFSYNTH_MODEL_BASE_PATH here) and $DEST/loras/lora1.safetensors.
# Re-running skips files that already finished.
set -e

DEST="${DEST:-$HOME/dev/natural_local_model_files}"

mkdir -p "$DEST" && cd "$DEST"
curl -fLO https://raw.githubusercontent.com/rtous/natural/main/download_models.py
[ -d .venv ] || python3 -m venv .venv
source .venv/bin/activate
pip install -q huggingface_hub gdown

# On macOS, caffeinate keeps the computer awake until the download finishes.
KEEP_AWAKE=""
command -v caffeinate >/dev/null && KEEP_AWAKE="caffeinate -i"

$KEEP_AWAKE python download_models.py \
    --models-dir "$DEST/models" \
    --lora1-path "$DEST/loras/lora1.safetensors" "$@"

echo "Done: $DEST"
