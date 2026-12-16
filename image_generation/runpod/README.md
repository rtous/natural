# RunPod API (image generation)

A RunPod **serverless endpoint** runs the image generator behind an HTTP API: you send a JSON request (prompt, options) and get a PNG back. This file is about calling it; to set it up, see [`DEPLOY.md`](DEPLOY.md). It is a separate endpoint from the video ones.

## Calling it

You need the endpoint's ID (on its RunPod page) and an API key (RunPod → Settings → API Keys).

```bash
export RUNPOD_API_KEY=...
export ENDPOINT_ID=...

# submit (returns a job id)
curl -s -X POST https://api.runpod.ai/v2/$ENDPOINT_ID/run \
  -H "Authorization: Bearer $RUNPOD_API_KEY" -H "Content-Type: application/json" \
  -d @image_generation/runpod/test_input.json

# poll until "status": "COMPLETED"
curl -s https://api.runpod.ai/v2/$ENDPOINT_ID/status/<job-id> -H "Authorization: Bearer $RUNPOD_API_KEY"
```

In Python, saving the image:

```python
import base64, os, time, requests
url = f"https://api.runpod.ai/v2/{os.environ['ENDPOINT_ID']}"
h = {"Authorization": f"Bearer {os.environ['RUNPOD_API_KEY']}"}
job = {"input": {"prompt": "A red fox sitting in fresh snow at dawn, wildlife photo", "quality": "turbo4"}}
jid = requests.post(f"{url}/run", json=job, headers=h).json()["id"]
while (r := requests.get(f"{url}/status/{jid}", headers=h).json())["status"] in ("IN_QUEUE", "IN_PROGRESS"):
    time.sleep(3)
out = r["output"]
if out.get("error"):
    raise RuntimeError(out["error"])
if out["encoding"] == "base64":
    open("image.png", "wb").write(base64.b64decode(out["image"]))
else:
    print("image:", out["image"])
```

If no worker is running, the first job also waits for one to start and load the models (a cold start). A turbo4 image takes seconds once a worker is up, so `/runsync` works too for those.

## Request (`input`)

```json
{"input": {
  "prompt": "A red fox sitting in fresh snow at dawn, soft golden light, wildlife photo",
  "quality": "turbo4",
  "aspect_ratio": "portrait"
}}
```

These keys are the [generation options](../README.md#generation-options) of the command-line tools, with `_` instead of `-`:

| key | default | notes |
|---|---|---|
| `prompt` | required | |
| `negative_prompt` | blurry, low quality, … | only used with `"quality": "full"` (CFG > 1) |
| `quality` | `"full"` | `"full"` (30 steps, CFG 4) or `"turbo4"` (4 steps, much faster) |
| `steps` | 30 | only with `full` |
| `size` | `"medium"` | `"large"` (720p, 1280×720) or `"medium"` (480p, 832×480) |
| `aspect_ratio` | `"landscape"` | `"landscape"`, `"portrait"`, `"square"` |
| `lora` | `["T2V_14B_LOW.safetensors:1.0"]` | LoRA file names on the endpoint's volume, with optional `:strength`; replaces the default. `[]` for none |
| `seed` | 42 | same request + same seed = same image |
| `height`, `width` | from `size` and `aspect_ratio` | exact dimensions instead (both, multiples of 16) |

Tuning keys (`cfg`, `flow_shift`, `turbo_strength`) are accepted too. The machine settings (GPU type, precision, dtype) are fixed per endpoint. Unknown keys are refused, and so are LoRA names with a path.

## Limits

Refused before generating, with `{"error": "ValueError: ..."}`. Each is an environment variable of the endpoint:

| limit | default | variable |
|---|---|---|
| output size (`height` × `width`) | 1280 × 720 pixels, the large size | `MAX_PIXELS` |
| output shape | 3:1 | `MAX_ASPECT` |
| `steps` | 50 | `MAX_STEPS` |

## Progress

While a job runs, `/status/<job id>` returns its latest progress as `output`, with `"status": "IN_PROGRESS"`:

```json
{"id": "...", "status": "IN_PROGRESS", "output": {"stage": "sampling", "progress": 0.475, "step": 14, "steps": 30}}
```

| `stage` | `progress` | when |
|---|---|---|
| `loading` | 0 | the worker is loading the models (only when they weren't preloaded) |
| `preparing` | 0 | encoding the prompt, loading LoRAs |
| `sampling` | 0.05 → 0.90 | one equal part per step, with `step` (done) and `steps` |
| `decoding` | 0.90 | sampling done: VAE decode |
| `uploading` | 0.95 | sending the image to the bucket |

Updates are sent in the background and one can overtake another, so **keep the highest `progress`** seen.

## Response (`output`)

```json
{"image": "<base64 png or URL>", "encoding": "base64",
 "meta": {"prompt": "...", "height": 480, "width": 832, "quality": "turbo4", "steps": 4, "seconds": 3.1, "worker_seconds": 3.9, "...": "..."}}
```

- `encoding` is `"base64"`, or `"url"` when the endpoint uploads results to a bucket (links valid 7 days), under `images/<job id>/image.png`.
- `meta` has every setting used; `seconds` is the generation time and `worker_seconds` adds encoding the prompt and returning the result.
- **On failure:** `{"error": "..."}`, e.g. for a bad option or a missing LoRA.
- A base64 PNG is ~1.33× the file: ~0.7 MB at medium, ~1.5 MB at large.
