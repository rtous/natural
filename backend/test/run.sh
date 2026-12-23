#!/bin/sh
# Runs the end-to-end test: a fresh local database, the fake RunPod, wrangler dev, test/e2e.mjs.
set -e
cd "$(dirname "$0")/.."
DIR=$(mktemp -d)
[ -f .dev.vars ] || cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply natural --local --persist-to "$DIR" >/dev/null
node test/fake-runpod.mjs 8790 > "$DIR/fake.log" 2>&1 & FAKE=$!
npx wrangler dev --port 8787 --persist-to "$DIR" --test-scheduled \
  --var RUNPOD_API_BASE:http://127.0.0.1:8790/v2 --var RUNPOD_ENDPOINT_ID:ref2va --var RUNPOD_FL2VA_ENDPOINT_ID:fl2va --var RUNPOD_IMAGE_ENDPOINT_ID:image --var PUBLIC_URL:http://localhost:8787 --var USER_UPLOADS:on --var AI_PROMPT_FILTER:on --var AI_API_BASE:http://127.0.0.1:8790/ai \
  --var STRIPE_API_BASE:http://127.0.0.1:8790 --var STRIPE_SECRET_KEY:sk_test_fake --var STRIPE_WEBHOOK_SECRET:whsec_test \
  > "$DIR/worker.log" 2>&1 & WORKER=$!
trap 'kill $FAKE $WORKER 2>/dev/null; pkill -P $WORKER 2>/dev/null; true' EXIT
until curl -s -o /dev/null http://localhost:8787/; do
  kill -0 $WORKER 2>/dev/null || { cat "$DIR/worker.log"; exit 1; }
  sleep 1
done
PERSIST="$DIR" node test/e2e.mjs || { echo "Worker log: $DIR/worker.log"; exit 1; }
