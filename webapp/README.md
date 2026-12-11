# webapp

A web interface for requesting videos from the Ref2VA endpoint. Its backend is in [`../backend`](../backend) (a Cloudflare Worker that also serves these pages). A mock of it, running in the browser, lets the pages be tried without a server.

**Beta: prepaid credit, no payments.** With the real backend (`API.PAYMENTS = false`) the form shows the signed-in user's **credit** at the top and the video's price in the summary; Generate takes the price from the credit, and without enough credit it shows an error instead (the backend refuses it too). Failed videos, and ones cancelled before they start, get their price back. There is no way to add credit yet (backend/README.md, Limits: demo accounts). A signed-out user signs up and comes back to the form to press Generate; the payment page isn't used; each user has a daily limit of videos. The mock works the same way, with $1,000 of credit for every mock account.

| page | what it does |
|---|---|
| `index.html` | **Landing page**: the NaturalAI tagline, sign up and sign in. "Get started" goes straight to the form. Signing up is free. |
| `new.html` | **New video**, open to everyone: reference image, prompt, shape (the image's, or landscape/portrait/square with a composition choice), size (small by default, or the reference image's own) and quality (Fast by default; a warning about time for Full). Shows the price. On submit, a signed-out user signs up (free) or signs in first, since an account is where a video's progress and download are; the request is kept meanwhile. Then the payment page, or straight to the queue with the monthly plan. |
| `pay.html` | **Payment** for the pending video (signed in): pay once, or take the monthly plan; either queues the video. "Change the video's settings" goes back to the form with everything filled in. |
| `requests.html` | **My requests** (signed in): status (queued, generating, ready, failed, cancelled), progress and queue position; download, cancel, remove. |
| `signup.html`, `signin.html` | Accounts. They go back to where the user came from (`?next=`). |

## Prices

Paid from the account's credit (beta). In `js/pricing.js` (the backend repeats the table in `backend/src/credit.js`, and charges from its own copy): one video costs $0.99 to $10.49 depending on quality, size and length (the 1 s price ×1.5 for 2 s, ×2 for 3 s, ×3 for 5 s, ×5 for 10 s); the monthly plan is $9.99/month.

| | Small | Medium | Large |
|---|---|---|---|
| Fast | $0.99 | $1.49 | $1.99 |
| Balanced | $1.49 | $1.99 | $2.99 |
| Full | $2.49 | $3.49 | $4.99 |

"Reference image's size" costs as the size it fits in. The backend has to compute prices itself and must not trust the browser's.

## Trying it

**With the backend:** see [`backend/README.md`](../backend/README.md) (`npm test`, or `wrangler dev` with a fake RunPod).

**With the mock:** open `index.html` in a browser (as a file), or add `?mock` to the address when the pages are served (it stays on for that tab). The form can be filled in without an account; submitting asks to sign up or sign in. In the mock, any email and password sign in, and every account starts with $1,000 of credit. There's no build step and no server needed. To serve it anyway: `python3 -m http.server -d webapp 8000`, then `http://localhost:8000/index.html?mock`.

The mock keeps accounts and each user's requests in the browser's `localStorage` and moves them through the queue on a timer, one at a time (seconds instead of minutes). It starts with some example requests. Put "fail" in a prompt to see a failure. "Reset demo data" at the bottom of *My requests* starts over. Downloads don't work in the mock, since it has no videos.

## Files

- `js/api.js`: **the backend interface**, calling `/api/*`. `js/api-mock.js`: the mock, used as files or with `?mock`; the comment at its top lists the endpoints and the request object the pages expect. The signed-in user is cached in `localStorage` (the session itself is an HttpOnly cookie) and checked with the server on each page load.
- `.assetsignore`: files not served (this README).
- `js/shapes.js`: output dimensions, mirroring `SIZES` and `dims_from_image` in `infer.py`, so the form shows the exact video size.
- `js/pricing.js`: prices.
- `js/new.js`, `js/pay.js`, `js/requests.js`, `js/auth.js`: the pages. `js/common.js`: shared helpers. `css/style.css`: styles, light and dark.

## What a request sends

The form builds the endpoint's `input` (see [`runpod/README.md`](../runpod/README.md#request-input)):

```json
{"prompt": "...", "images": ["<the image>"], "quality": "full", "size": "small",
 "aspect_ratio": "image", "match_composition": true}
```

- The image is sent as a JPEG scaled to a 1024-px short edge (the size the endpoint resizes references to), uploaded on its own before the request; the backend gives RunPod a link to it. "Length" (1, 2, 3, 5 or 10 s) sends `frames` 22, 56, 73, 124 or 243: the model takes 17k+5 frames at 24 fps (`UI.LENGTHS` in `js/common.js`). Longer lengths are disabled where they would likely run past the endpoint's 900 s timeout or GPU memory (`UI.maxFrames`): Full quality goes up to 5 s (2 s at the Large size, or a reference size above Medium), the Large size up to 5 s; 10 s needs Fast or Balanced at Small or Medium. 10 s hasn't been tried on the endpoint yet.
- "Match the reference image" → `aspect_ratio: "image"`. Otherwise `landscape`/`portrait`/`square`, and the composition choice → `match_composition`. When the image already has the chosen shape, the composition question is hidden and `true` is sent.
- "Reference image's size" sends `height` and `width` instead of `size`: the image's own resolution in multiples of 32. Images above 768p get what `large` gives for their shape. The option needs "Match the reference image", and the form warns when the result is above Medium (slow, needs memory) or below Small (poor quality). The endpoint refuses anything above the large size's pixel count or beyond 3:1 too (with 6% for rounding), so the form's limit is not the only one ([`runpod/README.md`](../runpod/README.md#limits)).
- **Progress:** *My requests* shows the endpoint's progress updates ([`runpod/README.md`](../runpod/README.md#progress)): the stage, the sampling step and a percentage. The mock imitates them.
- Not exposed yet: `seed`, `lora`, `pad_fill`.
