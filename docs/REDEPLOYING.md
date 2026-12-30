# Setting up a similar service from this repo

Mandy Videos ran on this code from 2026-12-11 to **2026-12-30, when it was closed**: its Worker, database, bucket and email setup were deleted. The other docs describe it as it was when live. This page is the order for setting it up again, what to change, and lessons that aren't written elsewhere.

## What is not in the repo

| what | where it was | to get it again |
|---|---|---|
| Video model weights (NF4, both modes, turbo LoRAs; 54 GB) | RunPod network volume, `models/` | `download_models.py` ([`runpod/DEPLOY.md`](../runpod/DEPLOY.md)) |
| Image model weights (q8; ~27 GB) | same volume, `image_generation/models/` | `image_generation/download_models.py` ([its DEPLOY.md](../image_generation/runpod/DEPLOY.md)) |
| `lora1.safetensors` (620 MB) | same volume, `loras/` | the Drive link in the [README](../README.md); **keep your own copy** |
| `T2V_14B_LOW.safetensors` (307 MB, MD5 `0f4df2354add3608884970124d701c9e`) | same volume, `image_generation/loras/` | **your own copy**: the image worker doesn't start without it, unless `LORAS` changes |
| Library images, saved swaps and videos, their descriptions, the landing's settings | D1 and R2, deleted | make them again, from `/admin` and its library page |
| Secrets | Cloudflare and RunPod | create new ones; never reuse the old |

The Docker images are built by RunPod from this repo. If the repo becomes private, RunPod's GitHub connection needs access to it, and the `git clone` commands in the docs need a token.

## Order

1. **R2 bucket:** `npx wrangler r2 bucket create <name>`, and an Object **Read & Write** API token for it ([`ENDPOINT.md`](../runpod/ENDPOINT.md#5-output-bucket-cloudflare-r2)). It must exist before the Worker is deployed.
2. **Network volume,** about 100 GB for everything (54 + 27 GB of weights, plus LoRAs), in a datacenter with 48 GB previous-generation GPUs. Fill it from a pod, with the notes below.
3. **RunPod endpoints:** Ref2VA and FL2VA ([`ENDPOINT.md`](../runpod/ENDPOINT.md)), and images ([DEPLOY.md](../image_generation/runpod/DEPLOY.md)). Try each with its `test_input.json` before going on.
4. **Cloudflare:** the domain as a zone in the account, then D1, migrations, deploy and secrets ([`backend/README.md`](../backend/README.md#deploying)). All the migrations, in order, give the final database.
5. **Email** needs the Workers Paid plan ([Email](../backend/README.md#email)).
6. **Stripe** in its sandbox first ([Payments](../backend/README.md#payments-stripe)).
7. **Your account as admin,** with the SQL in [Admin dashboard](../backend/README.md#admin-dashboard); then the library.

## What to change for another site

- **`backend/wrangler.jsonc`:** Worker name, `routes`, D1 name and `database_id`, bucket, sender address, and the three endpoint IDs. The IDs there now belong to the closed site.
- **Name and domain:** `git grep -lE "mandyvideos|Mandy Videos"`: nearly every page in `webapp/`, plus `backend/src/email.js` and `backend/src/stripe.js`. The logo and background videos are in `webapp/img/`.
- **Legal pages** (`terms`, `privacy`, `refunds`, `acceptable-use`): operator, address, contact and dates. Two known gaps: Acceptable Use bans nudity although the prompt filter allows it, and the Privacy Policy doesn't cover user uploads or their descriptions, which are off by default.
- **Prices** are in two places that must match: `backend/src/credit.js` and `webapp/js/pricing.js`. The free credit's "$10" is also written in the pages listed in `credit.js`.
- **Limits by length** are also in two places: `maxFrames` in `backend/src/requests.js` and `webapp/js/common.js`.

## Lessons

**RunPod**
- The network volume rejects `chmod`, so `git clone` into `/workspace` fails: clone into `/root` and only download the models to the volume. Hugging Face's "could not set permissions" warnings are harmless.
- Use a plain PyTorch pod template to fill the volume. A ComfyUI template installed itself and ~90 GB of models there, and restarted when killed.
- Endpoints that start together read the volume at the same time and load slowly: ~7 min was seen, against ~3–4 alone. With a 600 s initialization timeout they restarted in a loop; use 1200 s. If one stays stuck, set the other's max workers to 0 until the first logs `Models loaded in`.
- Image endpoint: its first cold start took ~13 min (models 303 s, LoRAs ~470 s), close to the 1200 s timeout, against 6 min on a pod. Merging `T2V_14B_LOW` into the weights and quantizing again would avoid most of the LoRA time (not tried).
- RunPod can rebuild when the build settings change. A GitHub release may rebuild every endpoint connected to the repo.
- After changing `handler.py`, check the endpoint really runs the new image: a live one lagged behind the code, and `MAX_FRAMES` had to be set as a variable meanwhile.

**Generation**
- When a reference seems to be ignored, suspect the prompt first: MiniMax's structured format, describing who is in each file, fixed it ([tests, round 5](TESTS.md#round-5-two-references-and-prompts-on-a-runpod-a40-2026-12-13)). Of the guided prompts in `webapp/js/guides.js`, only replacing a person, copying a movement and swapping a face were tested that way on a GPU.
- Longest videos on 48 GB: Fast / large ran out of memory at 5 s, and a 5 s Full / large one failed, so Full / large stops at 3 s. The code allows 10 s at the other large qualities, which that Fast result contradicts: test it, or lower `maxFrames`.
- The video model's stills (*Max*) were preferred to Wan 2.2's images. If that holds, a new site could do without the image endpoint, its 27 GB and its slow start.

**Email**
- Turning on Email Sending adds a DMARC record with `p=reject`, so replying as `support@` through Gmail's own SMTP is rejected. The planned way was Gmail's *Send mail as* through `smtp.mx.cloudflare.net:465`, user `api_token`, with a Cloudflare API token as password; never confirmed working.
- Emails to your own verified address arrive on any plan, so they don't prove that emails to users do.

**Advertising (TrafficJunky)**
- Its reviewers objected to user uploads, to a missing age gate, and to prompts for forbidden subjects, including ones described with harmless words. The answers are in the code: `webapp/js/uploads.js`, `age.js`, `rules.js`, `minors.js` and `backend/src/moderation.js`. Keep them on from the start. Final approval was never confirmed.

**Closing**
- The Terms promise 30 days' notice and a refund of unused bought credit when the service closes an account. Reuse that text only if you mean to do it.
- What keeps costing money with no visitors: the network volume, Workers Paid, and the domain.

## To confirm in RunPod before deleting the endpoints

These settings were changed in the console, or never written down. Not checked against it:

| setting | what the docs say | actual |
|---|---|---|
| Volume size and datacenter | probably CA-MTL-1; size not noted | |
| Initialization timeout, `natural` / `natural2` | 1200 s advised; the value set wasn't noted | |
| Max workers, scaler and idle timeout, all three | 1 while testing; 300 s idle | |
| Container disk | ~5 GB at first; 10–20 GB advised | |
| `MAX_FRAMES` | 243 by default in the code; set by hand on `natural` | |
| Image endpoint: GPU, timeouts, variables | only the recommended values are written | |
