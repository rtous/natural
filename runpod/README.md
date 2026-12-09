# Running on RunPod serverless

This folder turns the generator into a RunPod **serverless endpoint**: you send a JSON request (prompt, reference image, LoRA, options) to an HTTP API and get the video back. RunPod provides the API, queueing and scaling; you only provide a Docker image.

| file | what it is |
|---|---|
| `handler.py` | the worker: loads the models once, then turns each job into a video with `infer_ref2va.py` |
| `Dockerfile` | the image: PyTorch + DiffSynth-Studio (pinned) + this repo's code. **No model files**: they live on a network volume |
| `test_input.json` | an example job, for local tests and for the RunPod console |
| `../.dockerignore` | keeps `models/`, `loras/` and `outputs/` out of the Docker build |

How it fits together:

```
your app ──HTTP──▶ RunPod endpoint ──▶ worker (this image, GPU)
                                         ├─ /runpod-volume/models/   weights (~35 GB), loaded once per worker
                                         └─ /runpod-volume/loras/    your LoRAs
```

**One mode per endpoint.** The worker runs Ref2VA by default, or FL2VA (first/last frame → video) with `MODE=fl2va`; see [Mode](../README.md#mode-mode-ref2va-or-fl2va). For both, create two endpoints from the same image, one with each `MODE`. They can share a network volume that holds both modes' files. Each worker loads only its own mode, so the two never compete for one GPU, and an idle endpoint costs nothing.

## 1. Put the models on a network volume (once)

The 35 GB of weights don't go in the image: a huge image makes every cold start slow. They go on a RunPod **network volume**, which serverless workers mount at `/runpod-volume`.

1. In RunPod, create a network volume (≥ 50 GB) in a datacenter that has the GPU you want. Workers can only use a volume in their own datacenter.
2. Start any cheap pod with the volume attached. On pods it is mounted at `/workspace`, not `/runpod-volume`.
3. In the pod's terminal:
   ```bash
   git clone https://github.com/rtous/natural.git && cd natural
   pip install huggingface_hub gdown
   python download_models.py --models-dir /workspace/models --lora1-path /workspace/loras/lora1.safetensors --turbo-steps 4 8
   ```
   This gets Ref2VA's files. For an FL2VA endpoint, run the same command with `MODE=fl2va` in front (`MODE=fl2va python download_models.py ...`): it adds FL2VA's DiT (17 GB NF4) and turbo LoRAs; with NF4 the text encoder and VAEs are shared. Add ~20 GB to the volume for the second mode.
   `--turbo-steps 4 8` gets both turbo LoRAs (for `quality` `turbo4` and `turbo8`). Add `--pruned` if you want to use `PRUNED=1`, and `--precision int8|fp8|bf16` for `PRECISION` (step 3). The other precisions are much larger: make the volume at least 90 GB for int8 and 160 GB for bf16 (see [Model precision](../README.md#model-precision---precision)).
4. Put any other LoRAs in `/workspace/loras/`. Then stop the pod; the volume keeps the files.

## 2. Build and push the image

Docker can't run in Colab; build on your Mac (Docker Desktop) or any machine with Docker, **from the repo root**:

```bash
docker build --platform linux/amd64 -f runpod/Dockerfile -t <dockerhub-user>/natural-worker:v1 .
docker push <dockerhub-user>/natural-worker:v1
```

- `--platform linux/amd64` is required on Apple Silicon Macs: RunPod GPUs are x86.
- The image is a few GB (PyTorch + CUDA). Use a new tag (`v2`, `v3`, …) for each change so the endpoint picks it up.
- **Pinned versions:** DiffSynth-Studio is pinned to `59e064d`, the commit tested in Colab (`--build-arg DIFFSYNTH_COMMIT=...` to change). The base image is PyTorch 2.14.1 with CUDA 12.6, which runs on more RunPod hosts than CUDA 13. Colab used CUDA 13.0; `--build-arg BASE_IMAGE=pytorch/pytorch:2.14.1-cuda13.0-cudnn9-runtime` matches it exactly.
- RunPod can also build the image from a GitHub repo, which avoids building locally; check their docs for the current options.

## 3. Create the endpoint

In RunPod → Serverless → New Endpoint:

| setting | value |
|---|---|
| container image | `<dockerhub-user>/natural-worker:v1` |
| GPU | 48 GB or more (e.g. A6000, L40S, A100, H100) so the whole model stays on the GPU. **System RAM must hold the weights** (`--offload cpu` loads them into RAM first): ≥ ~40 GB with nf4. For `GPU_TYPE=huge` (int8, fp8, bf16) use an 80 GB GPU with 150 GB+ RAM |
| network volume | the one from step 1 |
| container disk | ~20 GB |
| execution timeout | ≥ 20 min at first; lower it once you know your timings |
| max workers | 1 while testing |

Environment variables (all optional):

| variable | default | meaning |
|---|---|---|
| `MODE` | `ref2va` | `ref2va` or `fl2va`: which model this endpoint runs. Its files must be on the volume (step 1) |
| `GPU_TYPE` | `big` | GPU type: `big` (48 GB GPU, ~64 GB+ RAM), `huge` (80 GB GPU, 150 GB+ RAM) or `t4`. It also limits `PRECISION`; see [GPU types](../README.md#gpu-types-gpu_type) |
| `PRECISION` | `nf4` | `nf4`, `int8`, `fp8` (needs `PRUNED=1`) or `bf16`; the weights must be on the volume. `big` allows only `nf4` and `int8` with `PRUNED=1`; `huge` allows all. With `OFFLOAD=cpu` (the `big` default) system RAM must hold all of them: ~35 GB nf4, ~75 GB int8, ~100 GB fp8, ~145 GB bf16 |
| `PRUNED` | `0` | `1` uses the pruned DiT (it must be on the volume) |
| `OFFLOAD`, `DTYPE`, `ATTENTION` | from the GPU type | override `--offload`, `--dtype`, `--attention` |
| `LORA_DIR` | `/runpod-volume/loras` | where LoRA names in a request are looked up |
| `DIFFSYNTH_MODEL_BASE_PATH` | `/runpod-volume/models` | where the weights are |
| `PRELOAD` | `1` | load the models when the worker starts rather than on the first job |
| `BUCKET_ENDPOINT_URL`, `BUCKET_ACCESS_KEY_ID`, `BUCKET_SECRET_ACCESS_KEY`, `BUCKET_NAME` | unset | if set, results go to this S3-compatible bucket and the response contains links (valid 7 days) instead of base64 |

Downloads are disabled in the worker (`DIFFSYNTH_SKIP_DOWNLOAD=true`): a missing model file fails the job instead of silently downloading 35 GB on every cold start.

## 4. Call it

```bash
export RUNPOD_API_KEY=...        # RunPod → Settings → API Keys
export ENDPOINT_ID=...           # shown on the endpoint's page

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
job = {"input": {"prompt": "The robot in image 1 waves.", "images": ["https://example.com/robot.jpg"],
                 "lora": ["lora1.safetensors:1.0"], "frames": 22}}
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

### Request (`input`)

As in the main README ([Options](../README.md#options)), request keys are of two kinds. **Generation keys** decide what video you get, and are all a normal request needs. **System and tuning keys** are accepted too, but are meant for whoever runs the endpoint, to fine-tune or troubleshoot. The model-load options (`precision`, `pruned`, `offload`, `dtype`, `attention`) and `MODE`/`GPU_TYPE` aren't request keys at all: they are endpoint environment variables (step 3).

**Generation keys:**

| key | example | notes |
|---|---|---|
| `prompt` | `"The robot in image 1 waves."` | required |
| `images` | `["https://…/ref.jpg"]` | URL, `data:image/…;base64,…` or plain base64; numbered "image 1", "image 2", … in order. `MODE=fl2va`: the first frame, and a second image is the last frame; none gives text → video |
| `video`, `audio` | `"https://…/clip.mp4"` | optional references, same forms (`ref2va` only) |
| `size` | `"large"` | `large` (768p, native), `medium` (480p, default), `small` (320p); see the main README |
| `aspect_ratio` | `"portrait"` | `landscape` (default, ~16:9), `portrait` (~9:16), `square`, or `image`: the first image's own shape at `size`'s pixel count (the default with `MODE=fl2va` and an image; see [Mode](../README.md#mode-mode-ref2va-or-fl2va)) |
| `frames` | `56` | 22 (default, ~0.9 s), 39, 56, … at 24 fps |
| `quality` | `"turbo8"` | `turbo4` (default), `turbo8`, or `full` (no turbo, 30 steps); see [Quality](../README.md#quality---quality). `turbo8` needs the 8-step file on the volume (`download_models.py --turbo-steps 4 8`) |
| `match_composition` | `true` | pad each reference image to the output's shape (whole image, never cropped), so the model keeps its composition; `false` sends it as it is and the model reframes it |
| `pad_fill` | `"black"` | border fill when padding: a colour or `"blur"`. The borders appear in the video (black bars, or soft blurred bands) |

**System and tuning keys** (any other `infer_ref2va.py` option, by its long name with `_`; see the main README's [System and tuning options](../README.md#system-and-tuning-options)):

| key | example | notes |
|---|---|---|
| `lora` | `["lora1.safetensors:0.8"]` | default (key absent): `lora1.safetensors:1.0`, which must be in `LORA_DIR`. A list replaces it; `[]` applies none. File names in `LORA_DIR`, with optional strength; `repo_id:file` only works if that file is already on the volume |
| `seed` | `7` | default 42; same request + same seed = same video |
| `steps` | `50` | only with `"quality": "full"` (default 30; 50 is the optimum) |
| `height`, `width` | `576`, `1024` | exact dimensions (both together) instead of `size` and `aspect_ratio` |
| `ref_short_edge`, `cfg`, `flow_shift`, … | `"ref_short_edge": 768` | defaults come from `GPU_TYPE` and `MODE` |

`aspect_ratio` doesn't have to match the reference image's shape. When it differs, `match_composition` decides what happens: `true` (default) pads the whole image to the output's shape, so the composition is kept (never cropped; same code as `--match-composition` and `prep_image.py`); `false` sends it as it is and the model reframes the subject freely, e.g. cutting off the top of a head. Padding costs part of the reference (~2/3 for a portrait image in a landscape video). When the shapes match, both give the same result. See the main README, [Reference images](../README.md#reference-images---match-composition). The old `fit` key is refused with a message: cropping is no longer offered. A reference video's frames are always center-cropped to the output's shape.

### Response (`output`)

```json
{"video": "<base64 mp4 or URL>", "preview": "<base64 png or URL>", "encoding": "base64",
 "meta": {"prompt": "...", "height": 832, "width": 480, "frames_used": 22, "seconds": 41.0, "worker_seconds": 45.2, "...": "..."}}
```
On failure: `{"error": "ValueError: ..."}`. `meta.seconds` is the generation time; `worker_seconds` includes downloading references and uploading results.

**Size limits:** a base64 video is ~1.33× the mp4 size. A 22-frame clip is ~2 MB, but long clips can exceed RunPod's response size limit; configure a bucket for those. Check RunPod's docs for the current limits.

## Testing without RunPod

On any machine with a GPU and the models (e.g. Colab), with `pip install runpod`:

```bash
cd /tmp && GPU_TYPE=t4 DIFFSYNTH_MODEL_BASE_PATH=/content/natural/models LORA_DIR=/content/natural/loras \
  python /content/natural/runpod/handler.py --test_input "$(cat /content/natural/runpod/test_input.json)"
```

This runs one job through the same code path as on RunPod and prints the output (the base64 video is long; redirect it to a file).

## Costs and cold starts

- **Cold start:** a new worker starts the container and loads ~35 GB from the network volume into RAM/GPU before its first job. This happens again whenever all workers have shut down. Idle timeout and "active" (always-on) workers trade cost against this delay.
- **Per job:** once loaded, a job only pays for generation. On a T4, generation is ~6–12 min; on a 48 GB+ GPU with the model resident it should be much faster, but this hasn't been measured yet.

## Status

- **Tested (Colab T4):** `handler.py` end to end through the RunPod SDK's local test mode (URL reference image, `lora1` from `LORA_DIR`, a 160p size (then called `preset: nano`, since removed), base64 output).
- **Not tested yet:** building the Docker image, running on RunPod, network-volume paths, bucket uploads, `GPU_TYPE=big` on a large GPU.
