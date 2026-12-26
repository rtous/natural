# backend

The webapp's backend: one **Cloudflare Worker** serving the pages ([`../webapp`](../webapp)) and their API (`/api/*`), with a **D1** database and the **R2** bucket the RunPod endpoint already uploads videos to. It runs on the Workers **Paid** plan ($5/month, since 2026-12-12), which sending email needs.

| what | where |
|---|---|
| accounts (email + password), sessions | `src/auth.js` · D1 `users`, `sessions` |
| emails: confirming the address, forgotten password | `src/email.js` · D1 `email_tokens` |
| deleting the account | `src/account.js` · D1 `welcome_claims` |
| **the user's own files: off by default** (since 2026-12-21), with a switch on the admin page ([Site settings](#site-settings)); while off, `PUT /api/uploads` answers 403 | images are copied in R2 from the library or the user's generated images (`POST /api/uploads` with `{library: id}` or `{request: id}`) |
| when on: images (0 to 2 per video) and a reference video (mp4, up to 10 MB; the browser makes it small) | uploaded by the browser to R2 (`uploads/`), given to RunPod as a signed link valid 24 h |
| video and image requests | `src/requests.js` · D1 `requests` (`media`: video or image) |
| RunPod: jobs, status, progress, cancel | `src/runpod.js` |
| videos | written to R2 by the endpoint (`<job id>/video.mp4`), streamed to their owner only |
| admin dashboard | `src/admin.js`, `src/errors.js` · D1 `users.is_admin`, `request_stats`, `error_log` |
| visits to the landing and the New video / New image forms; library image uses | `src/visits.js` (`POST /api/visit`, sent by `webapp/js/api.js`) · D1 `page_views`, `page_visitors`; `library.uses`, counted in `insertAndRun` from `uploads.library_id` |
| routes | `src/index.js` · schema: `migrations/` · settings: `wrangler.jsonc` |

## Images

Made from a prompt alone on their own endpoint (`RUNPOD_IMAGE_ENDPOINT_ID`; [`image_generation/runpod`](../image_generation/runpod/README.md)), and otherwise handled like videos: a row in `requests` with `media = 'image'` (migration 0011), the same queue, webhook, cron, refunds, 24-hour deletion and *My requests*. The endpoint uploads `images/<job id>/image.png` to the same bucket; it's served to its owner by `GET /api/requests/:id/image` (`?inline=1` to show it in the page). Always the `large` size (a size sent is ignored); shape landscape, portrait or square.

**Three qualities** (`imageJob` in `src/requests.js`; prices in `src/credit.js`): `turbo4` (the form's *Low*, free) and `full` (*Medium*, $0.39) go to the endpoint above (Wan 2.2). `max` (*Max*, the form's default, $0.59 to $0.99 by size) is a still from the video model: a 1 s Full video (22 frames, the fewest it makes) at the size chosen on the FL2VA endpoint, or on the Ref2VA one with 1 or 2 reference images (`image_use: "reference"`, `upload_ids`, `references`, uploaded as a video's; refused with Low and Medium; with them a guided prompt, `guide`, as for videos), of which the worker returns frame `IMAGE_STILL_FRAME` (0 the first, -1 the last) as `<job id>/image.png`. The sizes are the videos'; for Low and Medium, Small and Medium are sent as `height` and `width`, and Large is the image endpoint's own (1280×720), as 1344×768 is above its `MAX_PIXELS`. Max takes the GPU time of a 1 s video.

- **Price:** Max $0.59 (Small), $0.79 (Medium) or $0.99 (Large); Medium $0.39 at any size; Low free (`IMAGE_PRICES` in `src/credit.js` and `webapp/js/pricing.js`).
- **Free images** need a confirmed email, and stop at **`MAX_FREE_IMAGES_PER_DAY`** (50, not in `wrangler.jsonc`) per user per 24 h: they cost GPU time and nothing else limits them.
- **The RunPod key** (`RUNPOD_API_KEY`) must have access to the image endpoint too. Without it every image fails at once with "We couldn't start this image", and Full ones are refunded.
- **Cold starts are slow:** about 13 minutes on the first test (2026-12-17), against 4–9 for videos.

## How a video goes through it

1. The form uploads the images, if any (`PUT /api/uploads`, one each, scaled in the browser to a 1024-px short edge, what the endpoint uses), then creates the request (`POST /api/requests`). The Worker checks the settings and limits, then sends the job to RunPod's `/run` with the images' signed links and a signed **webhook**. A **guided prompt** (`input.guide`) is checked and turned into the model's prompt with `../webapp/js/guides.js`, the form's own file, and the **seed** is the form's, or a random one if it sends none (never left out: the endpoint's default is always 42, so repeating a request that went wrong gave the same result). The **endpoint depends on the images** (`endpointFor` in `src/runpod.js`): reference images or video → Ref2VA (`RUNPOD_ENDPOINT_ID`); a first (and last) frame, or only a prompt → FL2VA (`RUNPOD_FL2VA_ENDPOINT_ID`; left empty, those requests are refused). Each request stores the endpoint its job went to (`runpod_endpoint`), for its status, cancelling and its place in the queue.
2. While *My requests* is open it polls `GET /api/requests` (every 3 s while something is active); each poll reads the active jobs' status from RunPod (at most every 3 s per request), including the **progress** the handler reports ([`runpod/README.md`](../runpod/README.md#progress)).
   **Cold starts:** a request queued for over 30 s while RunPod's `/health` says nothing is being generated on its endpoint is marked `server_starting`, and the page says the servers are busy and it will start in a few minutes (`startingEndpoints` in `src/requests.js`). Measured: 0–30 s with a server up, 4–9 min from cold.
3. When the job ends RunPod calls the webhook, so the request finishes even with no page open. A **cron every 5 minutes** reads the status of jobs whose webhook never came, and cleans up: **finished requests 24 hours after they finish** (video and prompt deleted; the uploaded images and reference video already went when the job ended, in `save`; the request hidden, as if its owner removed it), unused uploads after a day, expired sessions, and hidden requests' rows two days later.
4. The video is downloaded through `GET /api/requests/:id/video`, which checks the owner. The endpoint's own 7-day presigned links aren't used, so videos last until the user removes them.

## Limits

- No limit on videos per user: each one is paid from their credit. Image uploads, which are free, stop at **`MAX_UPLOADS_PER_DAY`** (500, not in `wrangler.jsonc`) per user per 24 h, against abuse of the storage.
- **`VIDEO_KEEP_HOURS`** (24): how long a finished request and its video are kept. The webapp says 24 hours (`UI.KEEP_HOURS` and the legal pages), so change those too.
- **`MAX_QUEUE`** (30) queued + running videos for everyone together; above it new requests get "We're very busy".
- Output size, shape and frames are checked as the endpoint does ([`runpod/README.md`](../runpod/README.md#limits)); `frames` must be one of the form's lengths (22, 56, 73, 124, 243; 22 when absent), up to what the quality and size allow (`maxFrames` in `src/requests.js`: full 243 at small (being tried), 124 at medium, 56 at large; large 73, as 124 ran out of GPU memory; the rest 243; with a reference video, medium 124, or 73 at full, and full / small 124), because of the endpoint's timeout and memory. Images up to 20 MB (JPG, PNG, WebP).
- **Credit** (`src/credit.js`): each account has a prepaid credit in cents (`users.credit_cents`; new accounts get $10 free, `WELCOME_CENTS`, when they confirm their email: Email, below). Generate takes the video's price (the table in `webapp/js/pricing.js`, repeated in `src/credit.js`) from it in one conditional update; without enough credit the request is refused (402). A video that fails, or is cancelled before it starts running, gets its price back, once. Users buy credit with Stripe (Payments, below). SQL can set anyone's.

Change `MAX_QUEUE` in `wrangler.jsonc` and deploy.

## CPU and plan

The Paid plan has no daily request limit and allows far more CPU. What follows matters only if going back to the Free plan (which can't send email to users). It allows 100,000 requests a day and **10 ms of CPU per request**. Everything here is light except **password hashing** (PBKDF2, 100,000 iterations: the most the runtime allows) on sign-up and sign-in. Check its CPU time after deploying (Workers → natural → Observability, `cpuTime` of `POST /api/auth/signin`). If it's over 10 ms and sign-ins fail with error 1102, either take the Paid plan ($5/month) or lower `PBKDF2_ITERATIONS` in `src/auth.js` (each user's count is stored, so old passwords keep working).

Requests per day: an open *My requests* page with an active video makes ~1,200 an hour, an idle one ~120.

## Testing locally

```bash
cd backend
npm install
npm test          # a fresh local database, a fake RunPod (test/fake-runpod.mjs), wrangler dev, test/e2e.mjs
```

The fake RunPod has both endpoints, downloads the images from their signed links like the worker, reports progress, and finishes with a small base64 "video". Its prompts: `fail` (FAILED), `slow` (stays running), `hook` (only the webhook finishes it), `hookq` (stays queued until the webhook).

To click through the pages locally, against the fake:

```bash
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply natural --local
node test/fake-runpod.mjs 8790 &
npx wrangler dev --var RUNPOD_API_BASE:http://127.0.0.1:8790/v2 --var RUNPOD_ENDPOINT_ID:ref2va --var RUNPOD_FL2VA_ENDPOINT_ID:fl2va --var PUBLIC_URL:http://localhost:8787
# http://localhost:8787
```

**Node:** Wrangler is pinned at 4.86, which runs on Node 20 (the current Wrangler needs Node 22.19+). Its newest compatibility date is 2026-05-03, so `wrangler.jsonc` uses 2026-05-01. With Node 22, update both.

## Deploying

Once per account. **No keys go in this repo** (it is public) or in a chat: secrets are typed into `wrangler secret put`, in your own terminal.

1. **Log in:** `npx wrangler login` (opens the browser).
2. **Database:** `npx wrangler d1 create natural`, put the `database_id` it prints into `wrangler.jsonc`, then create the tables: `npx wrangler d1 migrations apply natural --remote`.
3. **RunPod endpoint IDs** (not secret): into `RUNPOD_ENDPOINT_ID` (Ref2VA) and `RUNPOD_FL2VA_ENDPOINT_ID` (FL2VA) in `wrangler.jsonc`.
4. **Deploy:** `npx wrangler deploy`. It prints the address, `https://natural.<your-subdomain>.workers.dev`.
5. **Secrets** (in your own terminal, from `backend/`):
   - `npx wrangler secret put RUNPOD_API_KEY`: a RunPod API key. Best a **restricted** key, with access only to these two endpoints (RunPod → Settings → API Keys).
   - `openssl rand -base64 32 | npx wrangler secret put APP_SECRET`: signs the image links and the webhook. Changing it breaks the links of requests in progress, and forgets which deleted accounts had the free credit.
6. **Try it:** open the address, sign up, send a Fast / Small video, and watch *My requests*. In RunPod's endpoint → Requests, the job should show the `webhook`; in the worker log, `Progress:` lines (needs the endpoint's image rebuilt with the progress updates).

The R2 bucket binding (`natural`) needs no key: the Worker reaches the bucket directly. The R2 API token in the RunPod endpoint stays as it is.

Later deploys: `npx wrangler deploy` (the pages too: they're part of the Worker). New tables or columns: a new file in `migrations/`, then `npx wrangler d1 migrations apply natural --remote` (before deploying the code that uses them).

## Payments (Stripe)

Users buy **credit packs** ($10, $25, $50: `PACKS` in `src/stripe.js`) from *Add credit* on the New video page. The Worker creates a **Stripe Checkout** session and sends the browser to Stripe's page; Stripe calls `POST /api/stripe/webhook` when the payment is done, and the Worker adds the credit there, once per session (table `credit_purchases`, migration 0003). The signature of every webhook call is checked with the webhook's signing secret. No card data reaches the Worker. Checkout uses **Managed Payments**: Stripe is the merchant of record and calculates, collects and pays the VAT/sales tax; prices are VAT-inclusive (`tax_behavior: inclusive`) with the tax code `txcd_10105001` (AIaaS, cloud, personal use), and requests use API version `2025-03-31.basil`. Without `STRIPE_SECRET_KEY` the dialog says buying credit isn't available.

**Setting it up in Stripe's sandbox (test mode):** no real money moves; pay with the card 4242 4242 4242 4242, any future date, any CVC.

1. Stripe dashboard, in a sandbox (or test mode): **Developers → API keys**, the **secret key** (`sk_test_...`). Then, in your own terminal from `backend/`: `npx wrangler secret put STRIPE_SECRET_KEY`.
2. **Developers → Webhooks → Add endpoint**: `https://mandyvideos.com/api/stripe/webhook`, with the events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and `checkout.session.expired`. Open it and reveal its **signing secret** (`whsec_...`): `npx wrangler secret put STRIPE_WEBHOOK_SECRET`.
3. The table: `npx wrangler d1 migrations apply natural --remote`, then `npx wrangler deploy`.
4. Try it: sign in, *Add credit*, a pack, the test card. Back on the page the credit goes up within seconds; in Stripe, the webhook endpoint lists the event as delivered (200).

**Going live** later: the same two steps with the live secret key and a live-mode webhook endpoint (its own `whsec_`). Before that, Stripe wants the account activated (business details, bank account), and the site should have terms, refund and privacy pages.

**Locally:** `npm test` runs against a fake Stripe (in `test/fake-runpod.mjs`) and signs its own webhook events. To try the real sandbox from `wrangler dev`, put `STRIPE_SECRET_KEY` in `.dev.vars` and forward events with the Stripe CLI: `stripe listen --forward-to localhost:8787/api/stripe/webhook` (it prints the `whsec_` to use as `STRIPE_WEBHOOK_SECRET`).

## Prompt filter

Every video and image request is checked before it is charged or sent (`checkPrompt` in `src/moderation.js`), on the whole prompt the video model would get, by rules on words (`webapp/js/rules.js` and `minors.js`, also in the forms). Nudity and consensual sex are allowed. The admin page's errors show the words found (*Refused prompts*), not the prompt.

**Then a language model** (since 2026-12-24, with the variable `AI_PROMPT_FILTER` set to `on` in `wrangler.jsonc`): prompts that pass the rules go to a model on Cloudflare's Workers AI (binding `AI`), which says in a few words what the picture would show and then a forbidden subject or `safe`. It's there for forbidden pictures described with harmless words, such as ketchup for blood, or naked "little people" who come out as children. Llama 3.3 70B, and Gemma 4 26B if it fails; if neither gives a valid answer the request is refused (503). The admin page shows the subject (`AI filter: …`), not the prompt.

About $0.0003 and 1 s a prompt; those the rules refuse cost nothing. An earlier version (2026-12-22) refused ordinary adult prompts, as `nonconsent` or `minors`, so the instructions now say that people are adults and sex is consensual unless the prompt says otherwise. After changing the instructions or the models, run `node test/prompt-filter.mjs` (and with `backup`, for the second model): real models, prompts to refuse and to allow. If it's turned off, the Privacy Policy must stop mentioning it.

It isn't infallible, and nothing looks at the images themselves. `npm test` uses a fake model.

## Email

Two emails, each with a link, sent with **Cloudflare Email Sending** (binding `EMAIL`) from `no-reply@mandyvideos.com`; replies go to `support@`.

- **Confirming the address:** sent on sign-up; the link works for 3 days. Until then the account works but has no free credit; confirming gives it, once per account and once per address (`users.welcome_key`: Gmail's dots and any `+tag` are ignored). Accounts from before 2026-12-12's migration 0006 count as confirmed. The best-known throwaway domains are refused at sign-up. Someone with several real addresses can still get it several times.
- **Forgotten password:** `forgot.html` sends a link that works once, for an hour; `reset.html` sets the password and ends the account's other sessions. The answer is the same whether or not the address has an account.
- **Links** are `/confirm#<token>` and `/reset#<token>`: the part after `#` never reaches a server's log, and only the token's SHA-256 is stored.
- **Limits:** per user and kind, one a minute and 5 a day; **`MAX_EMAILS_PER_DAY`** (1000, not in `wrangler.jsonc`) for everyone together. The plan includes 3,000 a month, then $0.35 per 1,000.
- **Setting it up** (done 2026-12-12): `wrangler email sending enable mandyvideos.com`, with a current Wrangler (needs Node 22): the pinned 4.86 calls an address Cloudflare has retired (404). Sending from the Worker works with either. It adds DNS records on `cf-bounce.` (bounces, SPF, DKIM) and, if there is none, a DMARC record with `p=reject`: from then on, mail "from" the domain sent by any other service that isn't authorized in DNS is refused by the receivers.
- **Locally** nothing is sent: `wrangler dev` writes each email to a file and logs its path; the tests read the links there.
- Failures are in the Worker's log (`Email (confirm) to user …`), and the sends in Cloudflare's dashboard, Email Sending.

## Deleting an account

`DELETE /api/account` (`src/account.js`), from *Account settings*, with the password. It cancels the videos in progress, deletes the user's files from R2, then their row, and with it their sessions, uploads and requests. What stays (migration 0008), without name or address:

- **Payments** (`credit_purchases`), for the accounts: the buyer's details are in Stripe. One paid after the account was deleted adds no credit and is logged (`Refund it in Stripe's dashboard`).
- **A keyed hash of the address**, if it had the free credit (`welcome_claims`), so that signing up again doesn't give it again; and on the emails sent in the last days, so that their limits still hold.
- **The requests' daily totals** (`request_stats`).

A video that finishes although it was cancelled is deleted when its webhook comes.

## Library of reference images

`src/library.js`, table `library` (migration 0012): one library for the whole site, up to 500 images. Anyone can list it and get its images (`GET /api/library`, `/api/library/:id/image|thumb`), without signing in; only admins (`is_admin`) add (`POST`, multipart JPEG + preview, made small by the page and checked here), rename or move between scenes and characters (`PATCH` with `name` and/or `kind`; migration 0016), describe (`PATCH` with `description`, up to 1000 characters; migration 0017; it fills in the New image form, so everyone gets it; `POST /api/library/:id/describe` suggests one, written by a vision model on Workers AI, Gemma 4 or else Mistral Small 3.1, without saving it, `src/describe.js`: for a character, one sentence on their look from the waist up (skin color, hair, eyes, age, clothing); for a scene, told to leave out people's skin color, ethnicity, hair and face; `POST /api/describe?kind=` describes the files users add to the forms, always leaving those things out: [Descriptions of users' files](#descriptions-of-users-files)) and delete (`DELETE`). Files are `library/<id>.jpg` and `library/<id>_t.jpg` in the bucket. A new image is named with the next number and its file's extension (`ref_00042.png`); the file's own name isn't stored. An admin's images stay when the admin's account is deleted (`added_by` becomes null). Requests don't point to it: the form uploads a picked image as any other.

### Saved character swaps

`src/swaps.js`, table `swaps` (migration 0019). On the dashboard, *Character swap* has:

- **First images**: the scene and the character that New image starts with for visitors who aren't signed in (settings `swap_scene`, `swap_character`: library ids).
- **Saved results**: pictures uploaded by the admins for a scene and a character of the library, one for each shape (`/api/admin/swaps`; files `swaps/<id>.png` and `swaps/<id>_t.jpg`). Deleting a library image deletes its results.

A user who asks for a saved combination in that shape gets a copy of the result at once, as a finished request like any other, but free and with nothing sent to RunPod. Only if the request says that the texts are the form's own (`swap: true`): for a new picture, at the usual price, users change the prompt or the seed. It can be asked for again, still free. As it costs no GPU time it needs no confirmed email, and these requests (`requests.saved_swap`), with the saved videos below, have their own daily count, with the same limit as free images. The form learns which combinations are free from `GET /api/swaps` (public: library ids and shape) and sends `free: true` when it showed that price: if the result is gone meanwhile the request is refused (409), not charged. Visitors who aren't signed in get them too, without a request: the page takes the picture from `GET /api/swaps/:id/image` (public) and keeps the list in the browser. The server doesn't count those, neither for the daily limit nor in the library's uses. These requests take no time, so they lower the dashboard's *Average generation*.

### Saved videos

`src/saved-videos.js`, table `videos` (migration 0020). The same for videos that start from an image: the admins upload an MP4 (up to 50 MB, `POST /api/admin/videos`; files `saved-videos/<id>.mp4`) for a library image or for a character swap's saved result, one for each (*Saved videos* on the dashboard; also *Add a video* on a saved result). Its size and length are what the admin's browser reads. Deleting or replacing the image deletes its video.

A user whose New video form has that image as the first frame, no last frame, and everything else as the form had it (settings, texts and a random seed) sees the video as free and gets a copy at once, as with a saved swap: the request has `free: true`, and is refused (409), not charged, if there is no saved video. The two texts of the guided prompt, otherwise required, can then be empty. A user's own copy of a saved swap counts as that image (`requests.saved_swap`, then `uploads.swap_id`), and so does the saved swap itself, which someone who got it before signing in can use (`POST /api/uploads {swap: id}`). They share the saved swaps' daily limit. `GET /api/videos` lists them and `GET /api/videos/:id/video` gives the file (both public), for visitors who aren't signed in, as with the swaps.

### Descriptions of users' files

While *Users' own files* is on, the New video and New image forms send each image that a signed-in user adds, or the middle frame of their reference video (taken by the browser, `RefVideo.middleFrame`), to `POST /api/describe?kind=scene|character`, as soon as it's added. The answer stays in the tab, with the form, which starts one of its texts with it ([`webapp/README.md`](../webapp/README.md)). The server stores neither the picture nor the text, only how many each user had today (`users.describe_day`, `describe_count`; migration 0018): up to **`MAX_DESCRIPTIONS_PER_DAY`** (100, not in `wrangler.jsonc`), as each one costs a little on Workers AI. The Privacy Policy doesn't mention it yet: to add before turning uploads on.

## Admin dashboard

`/admin` (`webapp/admin.html`, numbers from `GET /api/admin/stats` in `src/admin.js`): users, requests, credit sold and spent, the last 30 days, and the latest 20 sign-ups. Only for users with `is_admin = 1`, who get an *Admin* link in the top bar; the API refuses everyone else. Nothing in the app sets that column. To make an account an admin (or 0 to undo it):

```bash
npx wrangler d1 execute natural --remote --command "UPDATE users SET is_admin = 1 WHERE email = '<their email>'"
```

Requests' rows are erased about three days after they finish, so the cron first adds them to daily totals without user or prompt (`request_stats`, migration 0007; `archiveRequests`). The dashboard adds both. Payments made in Stripe's sandbox aren't counted.

### Site settings

`src/settings.js`, table `settings` (migration 0015). The dashboard's *Landing page* section turns the landing's background video on or off (`landing_video`, on by default) and sets its subtitle (`landing_subtitle`, up to 200 characters; empty: none). Changes apply from the next page load, without deploying. Anyone can read the settings (`GET /api/settings`); only admins change them (`PATCH`). While the video is off, or if the settings can't be read, the landing shows the picture and doesn't download the video. If they can't be read, it shows the default subtitle, which is also in `webapp/index.html`.

It also has an animation of the two steps, off by default (`landing_demo`): a scene and a character become an image, and the image a video ([`webapp/js/landing-demo.js`](../webapp/js/landing-demo.js)). Its example is a character swap's saved result with a saved video (`landing_demo_swap`, its id). Without one, or if it's deleted or replaced, or loses its video, there is no animation.

*Users' own files* (`user_uploads`, off by default) lets users upload images and reference videos in the forms, and open videos of theirs in the Video editor. The pages load it as a script, `GET /api/uploads.js`, after `webapp/js/uploads.js`, which says no and stays if the setting can't be read. `PUT /api/uploads` enforces it at once, also for forms already open. The editor's files never leave the browser, so there the switch only changes the page. Before turning it on: the ad network's rules (TrafficJunky objected to uploads), and the Terms and the Privacy Policy, whose texts say that users only choose images from the library or their own generated ones.

### Error log

`src/errors.js`, table `error_log` (migration 0013). The dashboard's *Errors* section shows what went wrong for users, with the technical reason they weren't shown, and who it happened to. `logError(env, source, message, {user_id, ...details})` writes it there and to the Worker's log. The same error again within 10 minutes (same source, message and user) adds to `count` on the same row. The cron erases rows after 90 days. Sources:

- **payment:**
  - Stripe refused to create a Checkout session (its message: wrong key, Managed Payments, tax code…).
  - `STRIPE_SECRET_KEY` isn't set.
  - The webhook got a bad signature (a wrong `STRIPE_WEBHOOK_SECRET` puts every real event here).
  - The webhook named an unknown session.
  - A user paid after deleting their account (refund it).
  - A bank payment failed.
  - A page came back from Stripe as paid but the credit hadn't changed 16 s later.
  - Any 5xx on `/api/credit/*` or `/api/stripe/*`.
  - **Missing webhooks:** every hour the cron asks Stripe about purchases still pending after 15 minutes (`reconcile` in `src/stripe.js`, `credit_purchases.checked_at`). One that Stripe says is paid means its webhook never came: it is logged and credited then. A red banner at the top of the dashboard counts the last 7 days' payment errors.
- **generation:** the RunPod error behind each failed request, a job that couldn't be sent, and one RunPod lost.
- **email:** a confirmation or reset email that couldn't be sent, or the daily email limit reached.
- **server:** crashes, and the other 5xx answers users got.
- **browser:** errors in the site's own scripts, and the server out of reach (`POST /api/errors`, from `js/api.js` `reportError` and `js/common.js`). Anyone can send these, so at most 100 an hour are kept.

The *Recent purchases* table lists the last 30 Checkout sessions, sandbox ones included, with their status.

## Not done yet

- **Sign-in rate limiting** beyond the cost of PBKDF2.
