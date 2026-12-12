# Our endpoints: the settings chosen, and why

We have two endpoints, one per mode:

| endpoint | ID (not secret) | `MODE` | makes | created |
|---|---|---|---|---|
| `natural` | `0di12rar1vbhkb` | `ref2va` (the default, not set) | reference image + prompt → video | 2026-12-11 |
| `natural2` | `2ghsvz0htk7qyj` | `fl2va` | prompt only → video (it can also take a first and last frame) | 2026-12-12 |

**The only difference is the `MODE=fl2va` environment variable on `natural2`.** Same image (GitHub repo and Dockerfile), network volume, R2 bucket and settings. Everything below was written for `natural` and applies to both; how `natural2` was made is in [section 8](#8-the-second-endpoint-natural2-fl2va).

The configuration of the production Ref2VA endpoint, created on 2026-12-11. [`DEPLOY.md`](DEPLOY.md) is the general guide (any GPU, mode or precision); this file records the choices made for this service, a **low-cost video generation service** whose default is the cheapest acceptable quality (Fast + Small). The timings behind them are in [`docs/TESTS.md`](../docs/TESTS.md#round-4-timing-on-a-runpod-a40-for-pricing-2026-12-11) round 4 (RunPod A40 pod).

**Keys and account IDs never go in this repo** (it is public): they live only in the RunPod endpoint's settings.

## 1. Network volume

Already set up (DEPLOY.md step 1): the NF4 weights of both modes (54 GB) in `models/`, each mode's two turbo LoRAs (4 and 8 steps), and `loras/lora1.safetensors`. Both endpoints use this one volume. Workers can only use a volume in its own datacenter, so the endpoint runs in the volume's datacenter (the test pod ran in CA-MTL-1).

## 2. Image

Built from [`Dockerfile`](Dockerfile) (repo root as build context, Dockerfile path `runpod/Dockerfile`), from GitHub through RunPod or with `docker build` (DEPLOY.md step 2). Its base is CUDA 12.6, which matters for the GPU choice below.

## 3. Endpoint settings

| setting | value | why |
|---|---|---|
| GPU | **48 GB, previous generation only**; uncheck 24 GB (RunPod may add it as a fallback) | see below |
| Container configuration (start command) | **empty** | the Dockerfile's `CMD` starts the handler; anything typed here replaces it |
| Idle timeout | **300 s** | ≈ the cold start: see below |
| Initialization timeout | **1200 s** (was 600 s until 2026-12-12) | the worker loads the models before reporting ready (`PRELOAD=1`): 183–413 s measured, and a worker that misses the timeout is killed and restarted from scratch, again and again |
| Execution timeout | **enabled, 900 s** | the slowest job measured is full / large / 56 frames, 518 s. Enabled so a stuck job can't bill forever |
| FlashBoot | **on** | free; faster restarts. Whether it also keeps the loaded models is to be seen in the logs: no new `Models loaded in` line on a restart means it does |
| Cached model | **off** | it caches one Hugging Face repo; our weights come from three repos plus `lora1`, in the volume's layout (`models/<repo>/<file>`), so it would need code changes. Reconsider only if cold starts are a problem |
| Max workers | 1 while testing | |

### GPU: why 48 GB "previous"

Prices shown when creating the endpoint (2026-12-11, per hour of worker time): 48 GB previous $1.22, 48 GB latest $1.89, 24 GB $0.75.

- **48 GB previous** is the A40 / A6000 class, what the timings were measured on. With `OFFLOAD=gpu` the whole model stays on the GPU (~42 GB at large, the largest job).
- **24 GB is more expensive per video**, though cheaper per hour. The model (~34 GB) doesn't fit, so it would need `OFFLOAD=cpu` plus streaming part of the DiT every step: at least the 50 s that `OFFLOAD=cpu` took on the A40 for turbo4 / small / 56 frames, vs 23 s with `OFFLOAD=gpu` on 48 GB. Break-even would be 37 s. It may also lack the ~40 GB of system RAM `OFFLOAD=cpu` needs, and with `OFFLOAD=gpu` it fails at load (out of memory). Never tested.
- **48 GB latest** needs CUDA 12.8+: the image (CUDA 12.6) doesn't run there. Worth it only if those GPUs are > 1.55× faster than an A40; would need a rebuilt image and a timing run.

### Idle timeout: why 300 s

An idle worker costs ~$0.00034/s on 48 GB; a cold start costs ~200–300 s of model loading (~$0.07–0.10) plus a 3–5 min wait for the user. Keeping a worker idle for about as long as a cold start lasts is the standard break-even: a request within 5 min starts at once and has cost less than a cold start; if none comes, the extra is about one cold start (~$0.10). Users tend to send several requests in a row (try a prompt, adjust, retry), which the default 5 s would turn into cold starts. Review it with real traffic: mostly isolated requests → 60–120 s; frequent bursts → 300–600 s; steady traffic at known hours → an active worker then.

## 4. Environment variables

| variable | value | |
|---|---|---|
| `OFFLOAD` | `gpu` | every model stays on the GPU: same videos, 1.2–3× faster than the `cpu` default |
| `BUCKET_ENDPOINT_URL` | `https://<account-id>.r2.cloudflarestorage.com` | Cloudflare R2's S3 API address, **without** the bucket name |
| `BUCKET_NAME` | `natural` | if unset, the RunPod SDK uses a bucket named after the month (`12-26`) |
| `BUCKET_ACCESS_KEY_ID` | from the R2 token | RunPod secret |
| `BUCKET_SECRET_ACCESS_KEY` | from the R2 token | RunPod secret |

Everything else keeps its default, including the per-job limits (`MAX_PIXELS` 768×1344, `MAX_ASPECT` 3, `MAX_FRAMES` 243, `MAX_STEPS` 50, `MAX_INPUT_MB` 50; [README](README.md#limits)): `MODE=ref2va`, `GPU_TYPE=big`, `PRECISION=nf4`, `PRUNED=0`, `PRELOAD=1`, `VOLUME=/runpod-volume` (models and LoRAs under it), downloads off (`DIFFSYNTH_SKIP_DOWNLOAD=true`, set by the handler). The bucket settings are environment variables rather than code so the bucket can change without rebuilding the image, and because the SDK reads the credentials from the environment anyway.

## 5. Output bucket (Cloudflare R2)

With the `BUCKET_*` variables set, the worker uploads the mp4 and preview and returns presigned links, valid 7 days (`"encoding": "url"`). Without them, the video comes back as base64 in the response (fine for 22 frames, ~2 MB; too big for long clips).

Credentials: R2 → Manage R2 API Tokens → Create **Account API token** (not a User token: it keeps working whatever happens to a user's access), permission **Object Read & Write**, scoped to the `natural` bucket only. Of what it shows, the **Access Key ID** and **Secret Access Key** go into the endpoint; the token value isn't used. The secret is shown once.

The RunPod SDK (2.4.1) finds no region in an R2 URL and signs for the default (`us-east-1`), which R2 accepts. Optional: an R2 lifecycle rule deleting objects after 7 days, when the links expire anyway.

## 6. Costs per video

GPU time × $1.22/h on 48 GB previous, `OFFLOAD=gpu`, measured at 56 frames (2.3 s of video):

| quality | small | medium | large |
|---|---|---|---|
| turbo4 (Fast, the webapp default) | 23 s · $0.008 | 36 s · $0.012 | 83 s · $0.028 |
| turbo8 (Balanced) | 39 s · $0.013 | 65 s · $0.022 | 151 s · $0.051 |
| full | ~125 s · ~$0.042 | ~200 s · ~$0.068 | ~490 s · ~$0.166 |

Full was measured only with `OFFLOAD=cpu` (156 / 229 / 518 s); the `gpu` values are estimates (the same ~30 s less). **The webapp currently sends 22 frames**, which is faster: turbo4 / medium / 22 frames took 21 s; turbo4 / small / 22 frames wasn't measured (expected ~13–18 s, ~$0.005).

On top: cold starts (~$0.07–0.10 each) and idle time (up to 300 s, ~$0.10, after the last request of a burst). Check the endpoint's billing after a few days of real use.

## 7. First test

Paste [`test_input.json`](test_input.json) in the endpoint's Requests tab (turbo4, medium, 22 frames). Expect `IN_QUEUE` for the cold start (3–5 min), then ~20–30 s, then `COMPLETED` with `"encoding": "url"`. In the worker logs, check:

- `offload=gpu` on the `MODE=ref2va, GPU: …` line (and which GPU it got);
- `Models loaded in N s` (the real cold start);
- `N tensors are patched by LoRA` twice (turbo and `lora1`), never 0;
- `Generated in N s`, and no S3 errors;
- the video link opens.

## 8. The second endpoint: `natural2` (FL2VA)

For prompt-only videos, which Ref2VA can't make (it needs at least one reference).

1. **Files:** FL2VA's were added to the same volume on 2026-12-12 (~20 GB): its DiT, its two turbo LoRAs and its `processor/` folder. All have their own names, so Ref2VA's files weren't touched; the text encoder, VAEs and `lora1` are shared.
2. **Create it with New Endpoint, not by cloning `natural`:** RunPod's clone form didn't let us change the environment variables, so `MODE` couldn't be set. Nothing carries over: enter the settings of section 3 and the variables of section 4 again, and attach the volume.
3. **Add `MODE` = `fl2va`.** The worker log must then say `MODE=fl2va`; if it says `MODE=ref2va`, the variable is missing, and prompt-only jobs fail with "give at least one reference".

Each endpoint has its own workers, so cold starts and idle time are paid separately.

## Status

- **2026-12-12:** `natural2` created; prompt-only generation not tested yet, nor whether `lora1` (a Ref2VA LoRA) helps or hurts there. The backend sends prompt-only and first/last-frame requests there (`RUNPOD_FL2VA_ENDPOINT_ID`); deployed, not tried with real jobs yet.

- **2026-12-12, both endpoints stuck starting:** they got a job within 90 s of each other and both stopped at `Loading models from: …text-encoder-nf4.safetensors`, the one big file they share, until the 600 s timeout restarted them, about every 12 min. A worker loading alone gets through it in under 3 min. Likely cause (not proven): both reading the same file on the network volume at once. Way out: max workers 0 on one endpoint until the other says `Models loaded in`. Planned fix: natural2 gets its own copy of the files (`DIFFSYNTH_MODEL_BASE_PATH`). Until then, max workers 1 on both.

- **2026-12-11:** endpoint created with the settings above.
  - **Image build:** first failed at `pip install` (the base image's Ubuntu Python refuses system-wide installs, PEP 668); fixed by installing into a venv (`Dockerfile`, commit `c96aab3`).
  - **First job failed, no models:** `Loading models from: []`, then `ValueError: Cannot detect the model type. File: []`: the network volume wasn't attached to the endpoint, so `/runpod-volume/models` was empty. Attaching it fixed it. **That traceback always means the volume is missing.**
  - **Second job failed at the upload:** `S3UploadFailedError … PutObject … AccessDenied`: the R2 token was Object Read only. Changing it to Object Read & Write fixed it (same keys, no endpoint change). The video is lost when the upload fails.
  - **Third job (test_input.json: turbo4, medium, 22 frames): ✅ COMPLETED.** A40, `offload=gpu`. Generation 21.7 s (as on the pod: 21 s), 36.2 s of worker time per job (adds the reference image download, mp4 writing and the R2 upload), 228 s in the queue on a cold worker (model load). Video 480×832, 22 frames + audio, 1.5 MB; both presigned links work. The robot raises its right arm and waves.
  - **Seen:** max workers was 3, and RunPod started all 3 for one queued job (each loads the models). Container disk is ~5 GB (the worker's disk check said 4.98 GB free): enough for tests, raise to 10–20 GB before launch.

To do:
- **Before launch:** max workers back to 2–3 with a queue-delay scaler of several seconds (1 while testing); container disk 10–20 GB.
- **`handler.py`:** check at start that the volume has the models and say so clearly; if the bucket upload fails, return the video as base64 instead of losing it.
- **Billing:** the real cost per job is worker time (36 s here, not 22 s): use it for prices, with cold starts and idle time.
