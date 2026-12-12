# webapp

A web interface for requesting videos from the Ref2VA and FL2VA endpoints. Its backend is in [`../backend`](../backend) (a Cloudflare Worker that also serves these pages).

**Prepaid credit.** The form shows the signed-in user's **credit** at the top and the video's price in the summary; Generate takes the price from the credit. Without enough credit, Generate opens *Add credit* instead (the backend refuses the request too): the user picks a credit pack, pays on Stripe Checkout and comes back to the form with everything still filled in. Failed videos, and ones cancelled before they start, get their price back. There are no subscriptions and no per-video payments. A signed-out user signs up and comes back to the form to press Generate.

| page | what it does |
|---|---|
| `index.html` | **Landing page**: the NaturalAI tagline, sign up and sign in. "Get started" goes straight to the form. Signing up is free. |
| `new.html` | **New video**, open to everyone: 0 to 2 images (as references, or as first and last frame), prompt, length (10 s by default) and, under *Advanced settings* (closed at first), shape (the image's, or landscape/portrait/square with a composition choice), size (small by default, or the image's own) and quality (Fast by default; a warning about time for Full). Shows the price and the user's credit, with *Add credit* (credit packs through Stripe). On submit, a signed-out user signs up (free) or signs in first, since an account is where a video's progress and download are; the form is kept meanwhile. Without enough credit, *Add credit* opens. |
| `requests.html` | **My requests** (signed in): status (queued, generating, ready, failed, cancelled), progress and queue position; download, cancel, remove. |
| `signup.html`, `signin.html` | Accounts. They go back to where the user came from (`?next=`). |

## Prices

Paid from the account's prepaid credit. In `js/pricing.js` (the backend repeats the table in `backend/src/credit.js`, and charges from its own copy): one video costs $0.99 to $10.49 depending on quality, size and length (the 1 s price ×1.5 for 2 s, ×2 for 3 s, ×3 for 5 s, ×5 for 10 s).

| | Small | Medium | Large |
|---|---|---|---|
| Fast | $0.99 | $1.49 | $1.99 |
| Balanced | $1.49 | $1.99 | $2.99 |
| Full | $2.49 | $3.49 | $4.99 |

"Image's own size" costs as the size it fits in. The backend has to compute prices itself and must not trust the browser's.

## Trying it

See [`backend/README.md`](../backend/README.md) (`npm test`, or `wrangler dev` with a fake RunPod).

## Files

- `js/api.js`: **the backend interface**, calling `/api/*`. The comment at its top lists the endpoints and the request object the pages expect. The signed-in user is cached in `localStorage` (the session itself is an HttpOnly cookie) and checked with the server on each page load.
- `.assetsignore`: files not served (this README).
- `js/shapes.js`: output dimensions, mirroring `SIZES` and `dims_from_image` in `infer.py`, so the form shows the exact video size.
- `js/pricing.js`: prices.
- `js/new.js`, `js/requests.js`, `js/auth.js`: the pages. `js/common.js`: shared helpers. `css/style.css`: styles, light and dark.

## Images

One form for every kind of video. The user says how the images are used (`image_use`), and the backend picks the endpoint:

| images | used as | endpoint | shape |
|---|---|---|---|
| none | – | FL2VA | landscape, portrait or square |
| 1 or 2 | reference images ("image 1", "image 2" in the prompt) | Ref2VA | image 1's, or landscape, portrait or square |
| 1 or 2 | first and last frame | FL2VA | always the first frame's (another shape would leave black bars in every frame) |

- A last frame needs a first one. If their shapes differ, the last one is cropped, and the form says so.
- Two references with image 1's shape chosen: if image 2 has another shape, `match_composition: false` is sent, so it isn't padded with borders.

## What a request sends

The form builds the endpoint's `input` (see [`runpod/README.md`](../runpod/README.md#request-input)):

```json
{"prompt": "...", "images": ["<the image>"], "quality": "full", "size": "small",
 "aspect_ratio": "image", "match_composition": true}
```

- `images` is absent without images, and `match_composition` is sent only with references.
- Each image is sent as a JPEG scaled to a 1024-px short edge (the size the endpoint resizes references to), uploaded on its own before the request; the backend gives RunPod links to them. "Length" (1, 2, 3, 5 or 10 s) sends `frames` 22, 56, 73, 124 or 243: the model takes 17k+5 frames at 24 fps (`UI.LENGTHS` in `js/common.js`). Longer lengths are disabled where they would likely run past the endpoint's 900 s timeout or GPU memory (`UI.maxFrames`): Full quality goes up to 5 s (2 s at the Large size, or a reference size above Medium), the Large size up to 3 s (5 s ran out of GPU memory on 2026-12-11; 3 s not tried yet); 10 s needs Fast or Balanced at Small or Medium. 10 s works on the Ref2VA endpoint: 65–85 s at Fast / Small, ~155 s at Fast / Medium (2026-12-11).
- "Match the image" → `aspect_ratio: "image"`. Otherwise `landscape`/`portrait`/`square`, and the composition choice → `match_composition`. When the image already has the chosen shape, the composition question is hidden and `true` is sent.
- "Image's own size" sends `height` and `width` instead of `size`: the image's own resolution in multiples of 32. Images above 768p get what `large` gives for their shape. The option needs the image's shape, and the form warns when the result is above Medium (slow, needs memory) or below Small (poor quality). The endpoint refuses anything above the large size's pixel count or beyond 3:1 too (with 6% for rounding), so the form's limit is not the only one ([`runpod/README.md`](../runpod/README.md#limits)).
- **Progress:** *My requests* shows the endpoint's progress updates ([`runpod/README.md`](../runpod/README.md#progress)): the stage, the sampling step and a percentage.
- Not exposed yet: `seed`, `lora`, `pad_fill`.
