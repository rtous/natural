# Progress

> **The site was closed on 2026-12-30.** What follows is its history; some statuses and next steps were already out of date. To set up something similar, start at [`REDEPLOYING.md`](REDEPLOYING.md).

Where development stands, to pick it up from anywhere. Update it at the end of each working session. Last update: **2026-12-12**.

## The project

A **low-cost video generation service**: a user uploads a reference image and a prompt, and gets a short video with audio (MiniMax H3 Ref2VA, through DiffSynth-Studio, with the 4-step turbo LoRA and `lora1`). Three parts:

| part | where | status |
|---|---|---|
| Generation code (`infer.py`, `run_batch.py`) | repo root | works; tested on a Colab T4 (rounds 1–3) and a RunPod A40 (round 4) |
| RunPod serverless endpoint | [`runpod/`](../runpod/) | **working** since 2026-12-11: test job OK, videos uploaded to R2 ([`ENDPOINT.md`](../runpod/ENDPOINT.md)) |
| Webapp | [`webapp/`](../webapp/) | **live**, served by the backend |
| Backend | [`backend/`](../backend/) | Cloudflare Worker + D1 + the R2 bucket, Free plan; tested locally against a fake RunPod, **live** at mandyvideos.com |

The product decision behind the defaults: the webapp's default is the **cheapest acceptable quality**, Fast (turbo4) + Small, judged acceptable from the A40 test videos.

## Done

- **2026-12-07 to 12-09, Colab T4:** test rounds 1–3 ([`TESTS.md`](TESTS.md)): sizes and shapes, references and padding, FL2VA.
- **2026-12-11, RunPod A40 pod (round 4):**
  - Timing tests for pricing, by length, size and quality ([`TESTS.md`](TESTS.md#round-4-timing-on-a-runpod-a40-for-pricing-2026-12-11)). Jobs files: `jobs/runpod_timing.yaml`, `jobs/runpod_timing_gpu.yaml`. Outputs on Drive: `natural_work/outputs/runpod_timing/`, `.../runpod_timing_gpu/`.
  - Found that `--offload cpu` (the `GPU_TYPE=big` default) moves the models between RAM and GPU at every stage, ~25–45 s per video. Added **`--offload gpu`**: identical videos, 1.2–3× faster (turbo4 / small / 56 frames: 50 → 23 s). Corrected [`TECHNICAL_NOTES.md`](TECHNICAL_NOTES.md) §5.
  - Webapp default quality changed from Full to **Fast** (Small was already the default size).
  - Serverless endpoint created and working: 48 GB previous generation (got an A40), `OFFLOAD=gpu`, output to a Cloudflare R2 bucket. Fixed on the way: the Docker build (venv), the network volume not attached, the R2 token read-only. Test job: 21.7 s generation, 36 s of worker time, ~230 s cold start. Every setting, why, and what went wrong: [`runpod/ENDPOINT.md`](../runpod/ENDPOINT.md).

- **2026-12-11, per-job limits in `handler.py`:** jobs above the large size, beyond 3:1, over 56 frames or 50 steps, or with an input file over 50 MB are refused before generating (environment variables; [`runpod/README.md`](../runpod/README.md#limits)). Tested locally with stubs, not yet on the endpoint: needs an image rebuild.

- **2026-12-11, progress updates:** the handler sends the stage, sampling step and a 0–1 progress while a job runs (`/status` → `output`; [`runpod/README.md`](../runpod/README.md#progress)), through a per-step hook in `infer.py`. *My requests* shows them (the mock imitates them). Tested with a fake pipeline, not yet on the endpoint: needs an image rebuild.

- **2026-12-11, backend** ([`backend/`](../backend/)): a Cloudflare Worker serving the webapp and its API: accounts (PBKDF2, session cookie), image upload to R2, requests sent to the RunPod endpoint with a signed image link and a webhook, status and progress from RunPod, cancel, remove, download from R2 to the owner only, a 5-minute cron as fallback. Beta without payments: 10 videos per user per day, 30 in the queue for everyone. `npm test`: 21 end-to-end checks against a fake RunPod, plus the sign-up → generate → progress → download flow clicked through in Chrome. Not deployed: needs `wrangler login`, the D1 database, the RunPod endpoint ID and two secrets (backend/README.md, Deploying).

- **2026-12-12, second endpoint `natural2` (FL2VA)**, for prompt-only videos: same image, volume and settings as `natural`, plus `MODE=fl2va`. FL2VA's files were added to the volume ([`ENDPOINT.md`](../runpod/ENDPOINT.md#8-the-second-endpoint-natural2-fl2va)). The form now takes 0 to 2 images, as references (Ref2VA) or as first and last frame (FL2VA; also with no images): [`webapp/README.md`](../webapp/README.md#images). Tested locally against the fake RunPod and deployed the same day. Still to do: test `natural2` with real jobs, with and without `lora1`.

- **2026-12-12, production:** the beta is over: no daily limit of videos, no beta wording, no demo-accounts script. Stripe is in live mode. Also: the form's *Advanced settings*, 10 s by default, Large up to 3 s, and a message while a GPU server starts (4–9 min from cold).

- **2026-12-12, reference video:** besides the two images, one video, made small (320p, 24 fps, silent, 10 s at most) in the browser ([`webapp/README.md`](../webapp/README.md#images)); migration 0005. Tested in Chrome and against the fake RunPod, **never on the GPU**: check quality, time and memory at Small / 10 s and Medium / 5 s.

- **2026-12-12, Full / small / 10 s allowed, to be tried:** it was capped at 5 s as a precaution, never tried. Same memory as Fast; time estimated at 6-10 min against the 900 s timeout. If it fails, put 124 back in `maxFrames` (`backend/src/requests.js`, `webapp/js/common.js`).

- **2026-12-12, first live results of the day's changes (A40):** one image and a reference video, Full / Small / 5 s: 282 s (198 s with one image and no video). Full / Small / 10 s: 281 s on `natural2` (first frame); not tried on `natural`. Fast / Small / 10 s: 79 s. Fast / Large / 3 s: 91 s. Balanced fails on `natural2` (`Unsupported LoRA target: norm_out.linear`). Not tried: a reference video at Medium or 10 s, alone, or with two images. **That video ignored the image**: its prompt said "image 1", while the model's label is `<Picture 1>`. The backend now sends the model's labels (`tagFiles`) and the suggested prompt says what each file provides. It also took the image's shape, which cropped the video: with a reference video the new one now takes the video's shape by default (`aspect_ratio: "video"`). **Neither is checked on the GPU yet**.

- **2026-12-12, free credit:** new accounts get $10 (`WELCOME_CENTS` in `backend/src/credit.js`); accounts from before don't.

- **2026-12-12, email confirmation and password reset:** with Cloudflare Email Sending, on the Workers Paid plan (migration 0006; [`backend/README.md`](../backend/README.md#email)). The free credit now comes when the email is confirmed.

- **2026-12-12, admin dashboard** (`/admin`; migration 0007; [`backend/README.md`](../backend/README.md#admin-dashboard)).

- **2026-12-13, account settings** (`/account`, from the avatar in the top bar): deleting the account with all its content (migration 0008; [`backend/README.md`](../backend/README.md#deleting-an-account)).

- **2026-12-13, guided prompts and random seeds:** a second reference seemed to be ignored; the cause was the prompt, not a bug ([tests, round 5](TESTS.md#round-5-two-references-and-prompts-on-a-runpod-a40-2026-12-13)). The form now offers kinds of video depending on the files, and the backend writes the prompt in MiniMax's official format ([`webapp/README.md`](../webapp/README.md#images), `webapp/js/guides.js`). Each video gets its own seed. Only replacing a person, copying a movement and swapping a face were tested on the GPU, on a pod; the other guides weren't.

- **2026-12-15, library of reference images withdrawn:** added and removed the same day; it held no images. Its table is dropped (migration 0010), and Terms, Privacy and Acceptable Use are back to their previous text.
- **2026-12-19, seed in the forms:** New video and New image show (in Advanced settings) the seed that will be used and let the user change it; My requests shows it in the details. The endpoints already took `seed`, so they didn't change ([`webapp/README.md`](../webapp/README.md)).
- **2026-12-19, image sizes:** New image offers the videos' sizes (every image was Large since 2026-12-17). The form shows only the best choice, Max at Large; the others are in Advanced settings, as *AI MODEL 1 (high quality)* and *AI MODEL 2 (medium / low quality)*. Max costs $0.59, $0.79 or $0.99 by size; Medium ($0.39) and Low (free) the same at any size. Small and Medium not tried on the GPU.
- **2026-12-21, prompts about minors:** refused by rules on words, in the backend and the forms ([`webapp/README.md`](../webapp/README.md)). Reference images and videos are not checked.
- **2026-12-21, for TrafficJunky's rules:** (1) users can't send files of their own any more (`webapp/js/uploads.js`): references are the library's images or the user's generated ones, copied by the server, and reference videos are off; (2) prompts about rape or acts without consent are refused (`webapp/js/rules.js`); (3) the age confirmation is on, on every page but the legal ones. It's a self-declaration, not an age verification.
- **2026-12-22, TrafficJunky's re-review:** the Video editor no longer opens files (same switch), and prompts are also checked by a language model, for incest, drugs, kidnapping, terrorism, violence, crime and hate besides minors and non-consent ([`backend/README.md`](../backend/README.md#prompt-filter)).
- **2026-12-23, prompts:** the language model is off (`AI_PROMPT_FILTER`), as it refused allowed adult prompts; only the rules on words are used, with more of them for violence, kidnapping, terrorism and minors.
- **2026-12-24, TrafficJunky's re-review:** more rules on words, for scenes that suggest violence, kidnapping or assault without naming them, bondage, and "very young" in sexual prompts ([`webapp/README.md`](../webapp/README.md)).
- **2026-12-24, TrafficJunky again:** harmless words for forbidden pictures (naked elves and "little people" who look like children; ketchup as blood). The language model is on again, with new instructions that allow adult content ([`backend/README.md`](../backend/README.md#prompt-filter)), and more rules on words.

## Next steps

1. **Endpoint hardening** (ENDPOINT.md, To do): `handler.py` should fail clearly when the volume is missing and fall back to base64 when the upload fails; before launch, container disk 10–20 GB and max workers 2–3 with a queue-delay scaler.
2. **Cold starts:** note the real `Models loaded in` time on RunPod and whether FlashBoot restores a worker with the models loaded (no new `Models loaded in` line). Then review the idle timeout (300 s).
3. **Exact cost at the webapp's settings:** the webapp sends **22 frames**, but most timings are at 56. Measure 22 frames × {turbo4, turbo8, full} × {small, medium, large} with `--offload gpu` (one batch, ~15 min on an A40 pod).
4. **Webapp copy is out of date:** the quality options say Full is "about 7×" and Balanced "about 2×" the time of Fast, with matching time bars (`webapp/new.html`). Measured with `OFFLOAD=gpu`: Balanced ~1.7–1.8×, Full ~5–6× (estimated). Update once step 3 gives the 22-frame numbers.
5. **Prices:** `webapp/js/pricing.js` ($0.49–$4.49 a video since 2026-12-15, $9.99/month) vs a GPU cost of ~$0.005–0.17 a video plus cold starts and idle time: set them with step 3's numbers and the endpoint's real billing. Bill on worker time, not generation time: on the endpoint a 21.7 s generation took 36 s of worker time (image download, mp4, upload).
6. **Backend:** deploy it (backend/README.md, Deploying) and check PBKDF2's CPU time on the Free plan (10 ms). Later: payments (Stripe), password reset, sign-in rate limiting.
7. **Open quality questions** ([`TESTS.md`](TESTS.md), top): `--aspect-ratio image` shapes, `lora1`'s effect (with vs without), `turbo8`/`full`/large vs `turbo4`/small side by side, FL2VA text → video.

## Resuming on a RunPod pod

The network volume (weights in `models/`, `lora1` in `loras/`) mounts at `/workspace` on a pod. The pod's own disk is wiped when it stops: keep results on Drive.

```bash
git clone https://github.com/rtous/natural.git && cd natural
# DiffSynth-Studio at the commit the Dockerfile pins
git clone https://github.com/modelscope/DiffSynth-Studio.git /opt/DiffSynth-Studio && git -C /opt/DiffSynth-Studio checkout 59e064d
pip install --ignore-installed cryptography   # the pod's Debian copy blocks pip otherwise
pip install -e /opt/DiffSynth-Studio bitsandbytes av runpod huggingface_hub
export GPU_TYPE=big DIFFSYNTH_MODEL_BASE_PATH=/workspace/models LORA_DIR=/workspace/loras
python run_batch.py jobs/<file>.yaml --outdir /root/outputs --offload gpu --no-drive
```

- **Drive** (`natural_work/`, on the account the tests use): there's no FUSE on pods, so `run_batch.py`'s Drive copy (made for Colab's `/content/drive`) doesn't apply; use `--no-drive` and rclone. Set up a remote once with a token from `rclone authorize "drive"` run on a computer with a browser, then copy with `rclone copy /root/outputs/<batch> gdrive:natural_work/outputs/<batch> --exclude '*.latents.pt'`. Delete `~/.config/rclone/rclone.conf` before leaving the pod: it gives access to the whole Drive.
- **Pushing:** use a GitHub token only for the push command (e.g. `git -c http.https://github.com/.extraheader=...`), never stored in the repo, remote URL or git config.
- **Pod used on 2026-12-11:** 1× A40, 9 vCPUs, 50 GB RAM, CA-MTL-1, torch 2.15.0+cu132 (details in TESTS.md round 4).
