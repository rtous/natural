# webapp

A web interface for requesting videos from the Ref2VA endpoint. **Frontend only for now:** the backend is a mock that runs in the browser, so the pages can be tried as they are.

| page | what it does |
|---|---|
| `index.html` | **Landing page**: the NaturalAI tagline, sign up and sign in. "Get started" goes straight to the form. Signing up is free. |
| `new.html` | **New video**, open to everyone: reference image, prompt, shape (the image's, or landscape/portrait/square with a composition choice), size (small by default, or the reference image's own) and quality (Fast by default; a warning about time for Full). Shows the price. On submit, a signed-out user signs up (free) or signs in first, since an account is where a video's progress and download are; the request is kept meanwhile. Then the payment page, or straight to the queue with the monthly plan. |
| `pay.html` | **Payment** for the pending video (signed in): pay once, or take the monthly plan; either queues the video. "Change the video's settings" goes back to the form with everything filled in. |
| `requests.html` | **My requests** (signed in): status (queued, generating, ready, failed, cancelled), progress and queue position; download, cancel, remove. |
| `signup.html`, `signin.html` | Accounts. They go back to where the user came from (`?next=`). |

## Prices

In `js/pricing.js`: one video costs $0.99 to $4.99 depending on quality and size, roughly following its GPU time; the monthly plan is $9.99/month.

| | Small | Medium | Large |
|---|---|---|---|
| Fast | $0.99 | $1.49 | $1.99 |
| Balanced | $1.49 | $1.99 | $2.99 |
| Full | $2.49 | $3.49 | $4.99 |

"Reference image's size" costs as the size it fits in. The backend has to compute prices itself and must not trust the browser's.

## Trying it

Open `index.html` in a browser. The form can be filled in without an account; submitting asks to sign up or sign in. In the mock, any email and password sign in, payments are simulated, and the monthly plan starts at a click. There's no build step and no server needed. To serve it anyway: `python3 -m http.server -d webapp 8000`.

The mock keeps accounts and each user's requests in the browser's `localStorage` and moves them through the queue on a timer, one at a time (seconds instead of minutes). It starts with some example requests. Put "fail" in a prompt to see a failure. "Reset demo data" at the bottom of *My requests* starts over. Downloads don't work in the mock, since it has no videos.

## Files

- `js/api.js`: **the backend interface.** It is the only file the real backend replaces. The comment at the top lists the endpoints and the request object the pages expect.
- `js/shapes.js`: output dimensions, mirroring `SIZES` and `dims_from_image` in `infer.py`, so the form shows the exact video size.
- `js/pricing.js`: prices.
- `js/new.js`, `js/pay.js`, `js/requests.js`, `js/auth.js`: the pages. `js/common.js`: shared helpers. `css/style.css`: styles, light and dark.

## What a request sends

The form builds the endpoint's `input` (see [`runpod/README.md`](../runpod/README.md#request-input)):

```json
{"prompt": "...", "images": ["<the image>"], "quality": "full", "size": "small",
 "aspect_ratio": "image", "match_composition": true}
```

- "Match the reference image" → `aspect_ratio: "image"`. Otherwise `landscape`/`portrait`/`square`, and the composition choice → `match_composition`. When the image already has the chosen shape, the composition question is hidden and `true` is sent.
- "Reference image's size" sends `height` and `width` instead of `size`: the image's own resolution in multiples of 32. Images above 768p get what `large` gives for their shape. The option needs "Match the reference image", and the form warns when the result is above Medium (slow, needs memory) or below Small (poor quality). The endpoint itself doesn't limit `height`/`width` yet, so the form's limit is the only one.
- Not exposed yet: `frames` (fixed at 22), `seed`, `lora`, `pad_fill`.
