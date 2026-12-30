# Deploying the image endpoint

How to set up the serverless endpoint described in [`README.md`](README.md). It follows the video endpoints' setup ([`../../runpod/DEPLOY.md`](../../runpod/DEPLOY.md), [`../../runpod/ENDPOINT.md`](../../runpod/ENDPOINT.md)) but is a separate endpoint with its own image. It can share their network volume: its files go in their own folder.

| file | what it is |
|---|---|
| `handler.py` | the worker: loads the models once, then turns each job into an image with `infer.py` |
| `Dockerfile` | the image: PyTorch + diffusers (pinned) + this folder's code. **No model files** |
| `test_input.json` | an example job, for local tests and the RunPod console |
| `../.dockerignore` | keeps `models/`, `loras/` and `outputs/` out of the Docker build |

```
your app ──HTTP──▶ RunPod endpoint ──▶ worker (this image, GPU)
                                         ├─ /runpod-volume/image_generation/models/   weights (~27 GB with q8)
                                         └─ /runpod-volume/image_generation/loras/    your LoRAs
```

## 1. Put the models on the network volume (once)

Workers can only use a volume in their own datacenter. The video endpoints' volume works (it needs ~27 GB free for q8, ~41 GB for fp16; grow it in RunPod if needed), or create a new one.

1. Start any cheap pod with the volume attached (mounted at `/workspace` on pods).
2. In the pod's terminal:
   ```bash
   git clone https://github.com/rtous/natural.git && cd natural/image_generation
   pip install huggingface_hub hf_transfer
   python download_models.py --models-dir /workspace/image_generation/models --precision q8
   ```
   This gets the text encoder, VAE and configs (12 GB), the q8 transformer (15.4 GB) and the turbo LoRA (1.2 GB). For `PRECISION=fp16` add `--precision q8 fp16` (+28.6 GB).
3. Put the LoRAs in `/workspace/image_generation/loras/`: the endpoint's (`LORAS`, by default `T2V_14B_LOW.safetensors`): upload it with the pod's Jupyter or `runpodctl send`, or `gdown <id>` from a Drive link shared with "anyone with the link".
4. Stop the pod; the volume keeps the files.

## 2. Build the image

**From GitHub (what the video endpoints use):** RunPod → Serverless → New Endpoint → GitHub repo, Dockerfile path **`image_generation/runpod/Dockerfile`**, build context **`image_generation`**. RunPod builds the image itself. With the repo root as build context the build used to succeed with the *video* worker's `infer.py` and `handler.py` (same names), and the worker then failed with `argument --precision: invalid choice: 'q8' (choose from 'nf4', …)`; the Dockerfile now fails the build instead. RunPod rebuilds only when a GitHub release is created, not on a push.

**Or with Docker**, on a machine with Docker (not Colab), from `image_generation/`:

```bash
cd image_generation
docker build --platform linux/amd64 -f runpod/Dockerfile -t <dockerhub-user>/natural-image-worker:v1 .
docker push <dockerhub-user>/natural-image-worker:v1
```

Same base as the video worker (PyTorch 2.14.1, CUDA 12.6), with the library versions tested in Colab pinned in the Dockerfile.

## 3. Create the endpoint

Recommended settings, following the video endpoints' choices ([`ENDPOINT.md`](../../runpod/ENDPOINT.md#3-endpoint-settings)):

| setting | value | why |
|---|---|---|
| GPU | **48 GB, previous generation** (A40 / A6000); uncheck 24 GB | ~28 GB on the GPU with q8 (~41 GB with fp16): everything stays loaded. 24 GB doesn't fit q8 + the bf16 text encoder. CUDA 12.6 rules out the latest generation, as for video |
| Container start command | **empty** | the Dockerfile's `CMD` starts the handler |
| Network volume | the one from step 1 | without it the worker fails at start with `Missing in /runpod-volume/image_generation/models/...` |
| Container disk | 10 GB | |
| Idle timeout | 300 s | as for video; review with real traffic |
| Initialization timeout | 1200 s | the worker loads the models and LoRAs before reporting ready (measured below) |
| Execution timeout | 300 s | expected: seconds per turbo4 image, under a minute at full (not measured yet) |
| FlashBoot | on | |
| Max workers | 1 while testing | |

Environment variables:

| variable | default | meaning |
|---|---|---|
| `GPU_TYPE` | `big` | keep it; `t4` is for local tests on a T4 |
| `PRECISION` | `q8` | `q8`, `q4` or `fp16`; its file must be on the volume. fp16 has never been run |
| `DTYPE` | `bf16` | computation dtype |
| `MODELS_DIR` | `/runpod-volume/image_generation/models` | where the weights are |
| `LORA_DIR` | `/runpod-volume/image_generation/loras` | where the files of `LORAS` are |
| `LORAS` | `T2V_14B_LOW.safetensors:1.0` | the LoRAs of every image, `name[:strength]`, comma-separated. Requests can't change them |
| `VOLUME` | `/runpod-volume` | the two defaults above are under it |
| `PRELOAD` | `1` | load the models and LoRAs at worker start rather than on the first job |
| `BUCKET_ENDPOINT_URL`, `BUCKET_ACCESS_KEY_ID`, `BUCKET_SECRET_ACCESS_KEY`, `BUCKET_NAME` | unset | the same R2 bucket and keys as the video endpoints work: images go under `images/<job id>/` |
| `BUCKET_PREFIX` | `images` | the folder in the bucket |
| `MAX_PIXELS`, `MAX_ASPECT`, `MAX_STEPS` | 1280×720, 3, 50 | per-job limits ([README](README.md#limits)) |

- **No downloads in the worker:** a missing model file fails at start with the path it expected, instead of downloading 27 GB at every cold start.
- **The LoRAs load before the worker is ready**, with the turbo LoRA: loading one onto the GGUF transformer takes minutes (`T2V_14B_LOW` 136–156 s on an A40, the turbo LoRA 26–41 s; not disk-bound), far too long inside a job. A missing LoRA file fails the worker at start. LoRAs an image doesn't use (the turbo LoRA with `full`) are switched off, not unloaded.

## 4. Test it

Paste [`test_input.json`](test_input.json) in the endpoint's Requests tab (full quality, medium). In the worker log, check:

- `GPU: NVIDIA A40, … GPU_TYPE=big, precision=q8, dtype=bf16`;
- `Text encoder (bf16) loaded in N s`, `Models loaded in N s`, `Worker ready in N s` (the cold start);
- `Loaded LoRA T2V_14B_LOW …` and `Loaded LoRA turbo …` before `Worker ready`, and `LoRAs: T2V_14B_LOW=1` in the job;
- `Generated in N s`, and the image link opens.

Then the same with `"quality": "turbo4"` and with `"size": "large"`, to get the timings for pricing.

**Without RunPod,** on a machine with a GPU and the models (e.g. Colab, after the [setup](../README.md#setup-colab-once-per-runtime)), with `pip install runpod`:

```bash
cd /tmp && GPU_TYPE=t4 MODELS_DIR=/content/natural/image_generation/models LORA_DIR=/content/natural/image_generation/loras \
  python /content/natural/image_generation/runpod/handler.py --test_input "$(cat /content/natural/image_generation/runpod/test_input.json)"
```

## Status

- **Tested (Colab T4, 2026-12-16):** `handler.py` end to end in the RunPod SDK's local test mode, `GPU_TYPE=t4`, models read offline, base64 output.
- **Tested (A40 pod, 2026-12-16):** `handler.py` with `GPU_TYPE=big`, `PRECISION=q8`, the models and LoRA on the network volume (`VOLUME=/workspace`), offline, base64 output. The pod had PyTorch 2.15 / CUDA 13.2 with this Dockerfile's other versions, not the image itself.

  | | time |
  |---|---|
  | worker ready (models 155 s, then the LoRAs 195 s) | 358 s |
  | full, medium (832×480, 30 steps) | 54 s |
  | full, large (1280×720) | 99 s |
  | turbo4, medium | 4–5 s |
  | turbo4, large | 8 s |

  25.5 GB on the GPU. Whichever LoRA is loaded first takes ~150 s (attaching LoRA layers to the GGUF transformer), the next one ~40 s; reading the files takes seconds. Switching between `full` and `turbo4` costs nothing. Same images as when the LoRAs were loaded per job.
- **Tested (RunPod serverless, 2026-12-17):** the image built by RunPod, and the upload to R2. Full / medium: 54 s. The first cold start took ~13 min (models 303 s, LoRAs ~470 s), close to the 1200 s initialization timeout.
- **Not tested yet:** `PRECISION=fp16`.
