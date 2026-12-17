# RunPod API

A RunPod **serverless endpoint** runs the generator behind an HTTP API: you send a JSON request (prompt, images, options) and get the video back. This file is about calling it. To set up the endpoint, see [`DEPLOY.md`](DEPLOY.md).

Each endpoint runs one mode, chosen when it's deployed: **Ref2VA** (reference images → a video featuring them; the default) or **FL2VA** (a first frame → a video starting from it). See [Modes](../README.md#modes-ref2va-and-fl2va).

## Calling it

You need the endpoint's ID (on its RunPod page) and an API key (RunPod → Settings → API Keys).

```bash
export RUNPOD_API_KEY=...
export ENDPOINT_ID=...

# submit (returns a job id)
curl -s -X POST https://api.runpod.ai/v2/$ENDPOINT_ID/run \
  -H "Authorization: Bearer $RUNPOD_API_KEY" -H "Content-Type: application/json" \
  -d @runpod/test_input.json

# poll until "status": "COMPLETED"
curl -s https://api.runpod.ai/v2/$ENDPOINT_ID/status/<job-id> -H "Authorization: Bearer $RUNPOD_API_KEY"
```

In Python, saving the video:

```python
import base64, os, time, requests
url = f"https://api.runpod.ai/v2/{os.environ['ENDPOINT_ID']}"
h = {"Authorization": f"Bearer {os.environ['RUNPOD_API_KEY']}"}
job = {"input": {"prompt": "The robot in <Picture 1> waves.", "images": ["https://example.com/robot.jpg"]}}
jid = requests.post(f"{url}/run", json=job, headers=h).json()["id"]
while (r := requests.get(f"{url}/status/{jid}", headers=h).json())["status"] in ("IN_QUEUE", "IN_PROGRESS"):
    time.sleep(10)
out = r["output"]
if out.get("error"):
    raise RuntimeError(out["error"])
if out["encoding"] == "base64":
    open("video.mp4", "wb").write(base64.b64decode(out["video"]))
else:
    print("video:", out["video"])
```

A job takes minutes, so use `/run` and poll as above. If no worker is running, the first job also waits for one to start and load the model (a cold start).

## Request (`input`)

```json
{"input": {
  "prompt": "The robot in <Picture 1> raises its right arm and waves at the camera.",
  "images": ["https://example.com/robot.jpg"],
  "aspect_ratio": "portrait",
  "frames": 56
}}
```

These keys are the [generation options](../README.md#generation-options) of the command-line tools, with `_` instead of `-`:

| key | default | notes |
|---|---|---|
| `prompt` | required | refer to the files as `<Picture 1>`, `<Picture 2>`, `<Video 1>`, the labels the model sees; see [Writing prompts](../README.md#writing-prompts) |
| `images` | none | a list (or one string) of URLs, `data:image/…;base64,…` URIs or plain base64. Ref2VA: references, at least one image, video or audio. FL2VA: the first frame, and a second image is the last frame; none gives text → video |
| `video`, `audio` | none | a reference video or audio clip, in the same forms; Ref2VA only |
| `size` | `"medium"` | `"large"` (768p), `"medium"` (480p), `"small"` (320p); see [Size and shape](../README.md#size-and-shape) |
| `aspect_ratio` | `"landscape"`; `"image"` in FL2VA with an image | `"landscape"`, `"portrait"`, `"square"`, or `"image"`: the first image's shape |
| `frames` | 22 | rounded up to 22, 39, 56, … at 24 fps (22 ≈ 0.9 s) |
| `quality` | `"turbo4"` | `"turbo4"`, `"turbo8"`, or `"full"` (no turbo, 30 steps); see [Quality and speed](../README.md#quality-and-speed). `"turbo8"` needs its file on the endpoint |
| `steps` | 30 | only with `"quality": "full"` |
| `match_composition` | `true` | Ref2VA: pad each reference to the video's shape, keeping its composition; `false` sends it as it is and the model reframes it. See [Reference images](../README.md#reference-images-and-composition-ref2va) |
| `pad_fill` | `"black"` | colour of the padding borders, or `"blur"`; the borders show in the video |
| `lora` | `["lora1.safetensors:1.0"]` | a list of LoRA file names on the endpoint, with optional `:strength`; replaces the default. `[]` for none |
| `seed` | 42 | same request + same seed = same video |
| `still_frame` | none | a still image instead of the video: this frame (0 the first, -1 the last) at full size, returned as `{"image", "encoding", "meta"}` and uploaded as `<job id>/image.png`; the video isn't uploaded. Used by the backend's `IMAGE_ENGINE` `video` |
| `height`, `width` | from `size` and `aspect_ratio` | exact dimensions instead (both, multiples of 32) |

**Tuning keys** such as `ref_short_edge`, `cfg` or `flow_shift` are accepted too, but are meant for whoever runs the endpoint: see [`docs/CONFIGURATION.md`](../docs/CONFIGURATION.md). The machine settings (mode, GPU type, weights precision) are fixed per endpoint and can't be sent in a request. Unknown keys are refused.

## Limits

The endpoint refuses jobs it can't or shouldn't run, before generating, with `{"error": "ValueError: ..."}`. Each limit is an environment variable of the endpoint:

| limit | default | variable |
|---|---|---|
| output size (`height` × `width`) | 768 × 1344 pixels, the large size | `MAX_PIXELS` |
| output shape | 3:1 | `MAX_ASPECT` |
| `frames`, after rounding up | 243 (~10.1 s) | `MAX_FRAMES` |
| `steps` (`quality: "full"`) | 50 | `MAX_STEPS` |
| each input file (`images`, `video`, `audio`), downloaded or base64 | 50 MB | `MAX_INPUT_MB` |

Size and shape get 6% for rounding: shapes taken from an image round each side to 32 px, which goes up to 5.6% above the pixel count and up to 3.14:1, so whatever `size` gives is always accepted. 243 frames is the webapp's longest length (10 s), not yet tested: the longest run so far is 124 frames. Full / large took 518 s at 56 frames, so longer jobs would likely pass the 900 s execution timeout ([`ENDPOINT.md`](ENDPOINT.md)) or the GPU's memory: the webapp's backend allows full quality up to 124 frames (56 above the medium size) and the large size up to 124. Raise `MAX_FRAMES` together with the timeout.

## Progress

While a job runs, `/status/<job id>` returns its latest progress as `output`, with `"status": "IN_PROGRESS"`:

```json
{"id": "...", "status": "IN_PROGRESS", "output": {"stage": "sampling", "progress": 0.475, "step": 2, "steps": 4}}
```

| `stage` | `progress` | when |
|---|---|---|
| `loading` | 0 | the worker is loading the models (only when they weren't preloaded) |
| `preparing` | 0 → 0.02 | downloading the inputs, encoding the prompt and references |
| `sampling` | 0.10 → 0.85 | one equal part per step, with `step` (done) and `steps` |
| `decoding` | 0.85 | sampling done: VAE decode, then the mp4 |
| `uploading` | 0.95 | sending the results to the bucket |

A job still in the queue or in a cold start has no `output` yet. The fractions are a rough split of the time measured on an A40 with `OFFLOAD=gpu`, not a time estimate. Updates are sent in the background and one can overtake another, so **keep the highest `progress`** seen. The same updates are printed in the worker log (`Progress: {...}`).

## Response (`output`)

```json
{"video": "<base64 mp4 or URL>", "preview": "<base64 png or URL>", "encoding": "base64",
 "meta": {"prompt": "...", "height": 832, "width": 480, "frames_used": 22, "seconds": 41.0, "worker_seconds": 45.2, "...": "..."}}
```

- `encoding` is `"base64"`, or `"url"` when the endpoint uploads results to a bucket (links valid 7 days).
- `preview` is the first, middle and last frame side by side.
- `meta` has every setting used; `seconds` is the generation time and `worker_seconds` adds downloading the inputs and returning the results.
- **On failure:** `{"error": "ValueError: ..."}`, e.g. for a bad option or a missing LoRA.
- **Size:** a base64 video is ~1.33× the mp4. A 22-frame clip is ~2 MB, but long clips can exceed RunPod's response size limit; the endpoint then needs a bucket ([`DEPLOY.md`](DEPLOY.md#3-create-the-endpoint)).
