#!/usr/bin/env bash
# Save progress so a Colab disconnect loses as little as possible:
#   1. copy outputs/ and logs to Google Drive (natural_work/)
#   2. commit and push the repo (if there are changes)
# Usage: ./checkpoint.sh "commit message"
set -euo pipefail
cd "$(dirname "$0")"
DRIVE=/content/drive/MyDrive/natural_work

if [ -d /content/drive/MyDrive ]; then
  mkdir -p "$DRIVE/outputs" "$DRIVE/logs"
  [ -d outputs ] && rsync -a outputs/ "$DRIVE/outputs/"
  for f in *.log; do [ -e "$f" ] && cp "$f" "$DRIVE/logs/"; done
  echo "Synced outputs/logs to $DRIVE"
else
  echo "Google Drive not mounted; skipping Drive sync" >&2
fi

git add -A
if ! git diff --cached --quiet; then
  git commit -q -m "${1:-checkpoint}"
fi
git push -q origin HEAD
echo "Pushed $(git rev-parse --short HEAD)"
