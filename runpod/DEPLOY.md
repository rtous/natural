# Deploying the RunPod endpoint

How to set up the serverless endpoint described in [`README.md`](README.md). RunPod provides the API, queueing and scaling; you provide a Docker image, and the model weights on a network volume. The settings chosen for our own endpoint, and why, are in [`ENDPOINT.md`](ENDPOINT.md).

| file | what it is |
|---|---|
| `handler.py` | the worker: loads the models once, then turns each job into a video with `infer.py` |
| `Dockerfile` | the image: PyTorch + DiffSynth-Studio (pinned) + this repo's code. **No model files** |
| `test_input.json` | an example job, for local tests and the RunPod console |
| `../.dockerignore` | keeps `models/`, `loras/` and `outputs/` out of the Docker build |

```
your app ──HTTP──▶ RunPod endpoint ──▶ worker (this image, GPU)
                                         ├─ /runpod-volume/models/   weights (~35 GB), loaded once per worker
                                         └─ /runpod-volume/loras/    your LoRAs
```

**One mode per endpoint.** A worker runs Ref2VA by default, or FL2VA with `MODE=fl2va`. For both, create two endpoints from the same image, one per `MODE`, sharing one network volume with both modes' files. Each worker loads only its own mode, and an idle endpoint costs nothing. Create the second one from scratch, not as a clone: RunPod's clone form didn't let us change the environment variables. Ours are `natural` and `natural2` ([`ENDPOINT.md`](ENDPOINT.md#8-the-second-endpoint-natural2-fl2va)).

## 1. Put the models on a network volume (once)

The weights don't go in the image: a huge image makes every cold start slow. They go on a RunPod **network volume**, which serverless workers mount at `/runpod-volume`.

1. In RunPod, create a network volume (≥ 50 GB) in a datacenter that has the GPU you want. Workers can only use a volume in their own datacenter.
2. Start any cheap pod with the volume attached. On pods it is mounted at `/workspace`, not `/runpod-volume`.
3. In the pod's terminal:
   ```bash
   git clone https://github.com/rtous/natural.git && cd natural
   pip install huggingface_hub gdown
   python download_models.py --models-dir /workspace/models --lora1-path /workspace/loras/lora1.safetensors --turbo-steps 4 8
   ```
   - This gets Ref2VA's files, with both turbo LoRAs (for `quality` `turbo4` and `turbo8`).
   - **For an FL2VA endpoint,** run the same command with `MODE=fl2va` in front: it adds FL2VA's DiT and turbo LoRAs (~20 GB more).
   - **For `PRUNED=1` or another `PRECISION`** (step 3), add `--pruned` / `--precision int8|fp8|bf16`. These are much larger: at least 90 GB of volume for int8, 160 GB for bf16 ([weights](../docs/CONFIGURATION.md#weights-precision-and-pruned)).
4. Put any other LoRAs in `/workspace/loras/`. Then stop the pod; the volume keeps the files.

## 2. Build and push the image

**From GitHub (what our endpoint uses):** RunPod → Serverless → New Endpoint → GitHub repo, Dockerfile path `runpod/Dockerfile`, build context the repo root. RunPod builds the image itself.

**Or with Docker.** It can't run in Colab or in a RunPod pod. Build on a Mac (Docker Desktop) or any machine with Docker, **from the repo root**:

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
| GPU | 48 GB or more (e.g. A6000, L40S, A100, H100), so the whole model stays on the GPU. **System RAM must hold the weights**: ≥ ~40 GB with nf4. For `GPU_TYPE=huge` (int8, fp8, bf16), an 80 GB GPU with 150 GB+ RAM |
| network volume | the one from step 1. **Don't forget it:** without it the worker fails at start with `Loading models from: []` and `ValueError: Cannot detect the model type. File: []` |
| container disk | ~20 GB |
| execution timeout | ≥ 20 min at first; lower it once you know your timings |
| max workers | 1 while testing |

Environment variables (all optional):

| variable | default | meaning |
|---|---|---|
| `MODE` | `ref2va` | `ref2va` or `fl2va`: which model this endpoint runs; its files must be on the volume |
| `GPU_TYPE` | `big` | `big` (48 GB GPU, ~64 GB+ RAM), `huge` (80 GB GPU, 150 GB+ RAM) or `t4`. Sets memory defaults and limits `PRECISION`; see [GPU types](../docs/CONFIGURATION.md#gpu-types-gpu_type) |
| `PRECISION` | `nf4` | `nf4`, `int8`, `fp8` (needs `PRUNED=1`) or `bf16`; the weights must be on the volume. `big` allows only `nf4`, and `int8` with `PRUNED=1`. System RAM must hold them: ~35 GB nf4, ~75 GB int8, ~100 GB fp8, ~145 GB bf16 |
| `PRUNED` | `0` | `1` uses the pruned DiT (it must be on the volume) |
| `OFFLOAD`, `DTYPE`, `ATTENTION` | from `GPU_TYPE` | `--offload`, `--dtype`, `--attention`; see [Memory options](../docs/CONFIGURATION.md#memory-and-resolution-options). **Set `OFFLOAD=gpu` on a 48 GB+ GPU:** same videos, 1.2–3× faster per video on an A40 ([tests round 4](../docs/TESTS.md#round-4-timing-on-a-runpod-a40-for-pricing-2026-12-11)) |
| `LORA_DIR` | `/runpod-volume/loras` | where LoRA names in requests are looked up |
| `DIFFSYNTH_MODEL_BASE_PATH` | `/runpod-volume/models` | where the weights are |
| `VOLUME` | `/runpod-volume` | the volume's mount point (the two defaults above are under it) |
| `PRELOAD` | `1` | load the models when the worker starts rather than on its first job |
| `BUCKET_ENDPOINT_URL`, `BUCKET_ACCESS_KEY_ID`, `BUCKET_SECRET_ACCESS_KEY`, `BUCKET_NAME` | unset | if set, results go to this S3-compatible bucket and responses contain links (valid 7 days) instead of base64 |

- **Downloads are disabled** in the worker (`DIFFSYNTH_SKIP_DOWNLOAD=true`): a missing model file fails the job instead of downloading 35 GB on every cold start.
- **A missing `lora1`** doesn't stop the worker: requests that use the default LoRA fail with a message saying so, and requests with `"lora": []` or other LoRAs work.

## 4. Test it

From the RunPod console (paste [`test_input.json`](test_input.json)) or with the calls in [`README.md`](README.md#calling-it).

**Without RunPod,** on any machine with a GPU and the models (e.g. Colab), with `pip install runpod`:

```bash
cd /tmp && GPU_TYPE=t4 DIFFSYNTH_MODEL_BASE_PATH=/content/natural/models LORA_DIR=/content/natural/loras \
  python /content/natural/runpod/handler.py --test_input "$(cat /content/natural/runpod/test_input.json)"
```

This runs one job through the same code as on RunPod and prints the output (the base64 video is long; redirect it to a file).

## Costs and cold starts

- **Cold start:** a new worker starts the container and loads ~35 GB from the network volume before its first job. This happens again whenever all workers have shut down. The idle timeout and "active" (always-on) workers trade cost against this delay.
- **Cold start, measured on an A40 pod:** loading the models from the network volume took 287 s (`OFFLOAD=cpu`) and 183 s (`OFFLOAD=gpu`, maybe helped by the page cache), plus the container start.
- **Per job:** once loaded, a job only pays for generation. On an A40 with `OFFLOAD=gpu`, a 2.3 s video (56 frames) takes 23 s at turbo4 small, 36 s at turbo4 medium, 83 s at turbo4 large; all sizes and qualities are in [`docs/TESTS.md`](../docs/TESTS.md#round-4-timing-on-a-runpod-a40-for-pricing-2026-12-11) round 4.

## Status

- **Tested (Colab T4):** `handler.py` end to end through the RunPod SDK's local test mode (URL reference image, `lora1` from `LORA_DIR`, base64 output).
- **Tested (RunPod A40 pod, 2026-12-11):** `GPU_TYPE=big` with the weights and `lora1` on the network volume (mounted at `/workspace` on a pod), through `run_batch.py`, not `handler.py`. Timings for pricing: [`docs/TESTS.md`](../docs/TESTS.md) round 4. The pod has 50 GB RAM, enough for `--offload cpu` with nf4.
- **Tested (RunPod serverless, 2026-12-11):** the image built by RunPod from GitHub, `handler.py` on an A40 worker with `OFFLOAD=gpu` and the network volume, upload to a Cloudflare R2 bucket with presigned links. Details, and the failures on the way: [`ENDPOINT.md`](ENDPOINT.md#status).
- **Not tested yet:** FL2VA on the endpoint, several workers under load, base64 output from the endpoint (the bucket was set from the start).
