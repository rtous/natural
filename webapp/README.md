# webapp

A web interface for requesting videos from the Ref2VA and FL2VA endpoints. Its backend is in [`../backend`](../backend) (a Cloudflare Worker that also serves these pages).

**Prepaid credit.** The form shows the signed-in user's **credit** at the top and the video's price in the summary; Generate takes the price from the credit. Without enough credit, Generate opens *Add credit* instead (the backend refuses the request too): the user picks a credit pack, pays on Stripe Checkout and comes back to the form with everything still filled in. Failed videos, and ones cancelled before they start, get their price back. There are no subscriptions and no per-video payments. A signed-out user signs up and comes back to the form to press Generate.

| page | what it does |
|---|---|
| `index.html` | **Landing page**: the NaturalAI tagline, sign up and sign in, and optionally an animation of the two steps, with an example chosen on the admin page (`js/landing-demo.js`). *Create* goes straight to New image, signed in or not: the recommended way to make a video is to create its first frame as an image, as a note at the top of New image and New video says. Signing up is free. |
| `forgot.html`, `reset.html`, `confirm.html` | asking for a password link, choosing the new password, and confirming the email: the last two open from emails ([`backend/README.md`](../backend/README.md#email)) |
| `new.html` | **New video**, open to everyone: 0 to 2 images (as references, or as first and last frame), prompt, length (5 s by default), quality (Full by default) and, under *Advanced settings* (closed at first), shape (the image's, or landscape/portrait/square with a composition choice), size (small by default, or the image's own). Shows the price and the user's credit, with *Add credit* (credit packs through Stripe). On submit, a signed-out user signs up (free) or signs in first, since an account is where a video's progress and download are; the form is kept meanwhile. Without enough credit, *Add credit* opens. |
| `new-image.html` | **New image**, open to everyone: four tabs, *Edit* (the default: an image and the changes to make), *Character swap* (a scene and a character), *Prompt only* and *Reference* (one image and a free prompt). Images are uploaded, from the library or from the user's own images, and are Max only, sent to Ref2VA. *Advanced settings* has the shape (Landscape, the default), the AI model (Max, the default, $0.59 to $0.99 by size, shown as *AI MODEL 1 (high quality)*, a still from the video model; Medium, $0.39, *AI MODEL 2 (medium quality)*; or Low, free, *AI MODEL 2 (low quality)*) and the size (the videos' Small, Medium and Large, the default). Camera angle, shot framing and Technical text as in New video. *Edit* and *Character swap* have each its guided prompt (`GUIDE` in `js/new-image.js`, from `js/guides.js`; "What happens?" is optional here); the other two, the user's own. Free images need a confirmed email. Signing up, credit and *Add credit* work as in New video (`js/new-image.js`). |
| `editor.html` | **Video editor**, open to everyone and free: joins 2 to 10 videos (two placeholders at first, *Add another video* for more; empty ones are skipped; arrows change the order), each a file or one of the user's own finished videos (signed in). All in the browser (`js/join.js`, with Mediabunny): nothing is uploaded or stored, so the result must be downloaded from the page. Every frame is encoded again; the result takes the first video's size (up to 1920 px), and others with another shape get black borders (nearly the same shape: they fill the frame, cropped by a few %). Silence where a video has no sound. 5 minutes at most altogether. |
| `requests.html` | **My requests**, videos and images together (signed out, only the free saved results got in this browser, kept in its `localStorage` for 24 h: `API.guestImage`, `API.guestVideo`; there *Make a video* on an image gives its saved video at once, or else goes to sign in and then to New video with the image as the first frame, `new.html?swap=<id>`): status (queued, generating, ready, failed, cancelled), progress and queue position; download, cancel, remove. |
| `account.html` | **Account settings** (signed in), from the avatar and name in the top bar: name, email and credit, and deleting the account, which asks for the password ([`backend/README.md`](../backend/README.md#deleting-an-account)). |
| `admin.html` | **Admin dashboard**, only for admins ([`backend/README.md`](../backend/README.md#admin-dashboard)). |
| `library.html` | **Library** of reference images, linked from the Admin page: admins add (images or a ZIP, `js/zip.js`), rename and delete them (`js/library.js`). Each image can have a description; those without one are marked, and counted at the top. In New image, *Replace the person in image 1 with image 2* starts with them: image 2's in "Who is in image 2?" ("A woman." if it has none) and image 1's in "What happens?" (`autofill` in `js/new-image.js`), so users see them. It has two sections, **scenes** and **characters**: admins move an image from one to the other, and users choose the section when picking one (it opens on scenes for image 1, on characters for image 2). Everyone, signed in or not, picks from it in New video: *Choose from the library* in each image slot, or *Use* here (`new.html?library=<id>`). A picked image is uploaded with the request like a chosen file, so deleting it from the library changes no video. |
| `signup.html`, `signin.html` | Accounts. They go back to where the user came from (`?next=`), or else to New image. |

**Balanced quality is hidden** (2026-12-12): the form offers Fast and Full. To bring it back, delete `hidden` from its option in `new.html`; prices, limits and the backend still support it.

## Prices

Paid from the account's prepaid credit. In `js/pricing.js` (the backend repeats the table in `backend/src/credit.js`, and charges from its own copy): one video costs $0.49 to $1.99 (halved on 2026-12-15) depending on quality, size and length. Prices for 1 / 2 / 3 / 5 / 10 s (— : not offered):

| | Small | Medium | Large |
|---|---|---|---|
| Fast | $0.49 / $0.59 / $0.69 / $0.89 / $1.29 | $0.59 / $0.79 / $0.89 / $1.19 / $1.79 | $0.79 / $0.99 / $1.29 / — / — |
| Balanced (hidden) | $0.59 / $0.69 / $0.89 / $0.99 / $1.49 | $0.69 / $0.89 / $1.09 / $1.39 / $2.29 | $0.89 / $1.29 / $1.49 / — / — |
| Full | $0.69 / $0.89 / $0.99 / $1.29 / $1.99 | $0.79 / $1.09 / $1.29 / $1.79 / — | $0.99 / $1.49 / — / — / — |

"Image's own size" costs as the size it fits in. The backend has to compute prices itself and must not trust the browser's.

## Trying it

See [`backend/README.md`](../backend/README.md) (`npm test`, or `wrangler dev` with a fake RunPod).

## Files

- `js/api.js`: **the backend interface**, calling `/api/*`. The comment at its top lists the endpoints and the request object the pages expect. The signed-in user is cached in `localStorage` (the session itself is an HttpOnly cookie) and checked with the server on each page load.
- `.assetsignore`: files not served (this README).
- `js/shapes.js`: output dimensions, mirroring `SIZES` and `dims_from_image` in `infer.py`, so the form shows the exact video size.
- `js/pricing.js`: prices.
- `js/video.js`: reference videos, made small.
- `js/join.js`: joining videos, for `js/editor.js`.
- `js/new.js`, `js/new-image.js`, `js/requests.js`, `js/account.js`, `js/auth.js`: the pages. `js/common.js`: shared helpers. `css/style.css`: styles, light and dark.

**Audio prompt:** a second, optional text ("Atmospheric background music." by default) for music and sounds. It's stored apart (`input.audio_prompt`); the backend adds it after the prompt, as the endpoint takes one (`fullPrompt` in `js/guides.js`).

**Camera angle and shot framing** (both forms): the angle is a text, "Eye-level camera angle." by default; the framing is one of five choices (`Guides.FRAMING` in `js/guides.js`), *Three-Quarter Body* by default, each with a sentence that says how much of the subject is visible; New image also has *Nothing*, which adds no text. `Guides.camera` joins them in `input.camera_prompt`, which the backend adds to the prompt.

**Guided prompts** (`js/guides.js`): the *Prompt* step offers kinds of video that depend on the files given (copy the movement, replace the person in the video, continue the video…), each with two or three short fields, plus *Write my own prompt*. The page sends `input.guide` (`{task, fields}`) and the **backend writes the prompt**, in MiniMax's official format, with the same file; `input.prompt` is then a summary to show in *My requests*. The descriptions matter as much as the format: with the format alone the results were unreliable ([tests, round 5](../docs/TESTS.md#round-5-two-references-and-prompts-on-a-runpod-a40-2026-12-13)). With references, the field for what happens has a warning to describe the result in detail (`Guides.warning`). Guides marked `full` suggest Full quality. With no files, or if the user already wrote a prompt, *Write my own prompt* is selected at first.

**Camera angle and shot framing:** hidden and not sent with two references (two images, or an image and a video), where they are part of the scene's description. In New video, *First and last frame* doesn't show or send any of them, nor the *Technical* text: the image has them already. In New image, *Edit* and *Character swap* (`noLook` in `js/new-image.js`) don't show or send any of them, nor the *Technical* text.

**Saved videos** (`savedFor` in `js/new.js`): with only a first frame, and all the rest as the form had it, New video may show the price as free and give a video saved by the admins, also without an account ([`backend/README.md`](../backend/README.md#saved-videos)).

**Character swap** (New image's second tab): the guide "Replace the person in image 1 with image 2", with its texts filled in (`Guides.autofill`) and the whole *Prompt* card in *Advanced settings*. Only the slots' titles change, to *Scene* and *Character*: in the texts they are still image 1 and image 2. Each tab keeps its own images. Visitors who aren't signed in find a scene and a character of the library already chosen, those set on the admin page. If the texts are as the form wrote them, and the seed isn't the user's, the request says so (`swap: true`), and the backend may have a saved result for it: the form then shows it as free (`API.freeSwaps`), without saying why ([`backend/README.md`](../backend/README.md#saved-character-swaps)).

**Slots:** an image stays in the slot it was put in. In New video, a lone reference in the second one is "image 2" in the form, but the request has a single image, so the form sends its texts calling it "image 1" (`loneSent` in `js/guides.js`), which is what My requests shows. A last frame alone is refused: it needs a first one. With *First and last frame* and no frame yet, the prompt's fields are hidden, and the manual prompt and *Generate* disabled (`noFrame` in `js/new.js`).

**File names in the prompt:** users write "image 1", "image 2" and "video 1", as the form says. The model knows the files as `<Picture 1>`, `<Picture 2>` and `<Video 1>`, so the backend changes the names in what it sends (`tagFiles` in `js/guides.js`), for both models. Requests keep the user's own words.

**Seed** (`SeedField` in `js/common.js`): both forms show the seed that will be used (in Advanced settings) and let the user change it. A random one is replaced after each request; a typed one stays until *New random seed*. *My requests* shows each request's seed in its details.

**Prompt sent to the model** (`Guides.modelPrompt` in `js/guides.js`): *Advanced settings* shows it in both forms, read-only, as it changes. The backend sends what the same function writes, so they can't differ. Below it, **Prompt sent to the model (manual)**, empty by default: if it has text, that is what the model gets, as it is (the request has `manual_prompt: true` and the text as its `prompt`). The form's other texts are then neither required nor sent, names like "image 1" aren't changed, and saved free results don't apply. The rules on prompts and the AI filter check it like any other.

**Prompts about minors** (`js/minors.js`): refused, by rules on words: terms ("child", "boy", "girl", "teenager"…), ages under 18 in digits or words, and the main ones in Spanish and Catalan, with exceptions ("baby blue", "A minor", "10-year-old whisky"). The backend checks the whole prompt sent to the model, before charging; the forms check first, to say it sooner. Both log the term, with the user but not the prompt, in the admin page's errors (*Refused prompts*). It doesn't look at the images or videos, and misspellings or indirect descriptions pass.

**Prompts about rape or acts without consent** (`js/rules.js`): refused in the same way and in the same places. Some words are enough alone ("rape", "non-consensual", "against her will"); others only together (a sexual act near "captive", "unconscious", "begging him to stop"…). `PromptRules.check` applies both sets of rules. The same limits: misspellings and indirect descriptions pass.

**Prompts about incest, drugs, kidnapping, terrorism and violence** (`js/rules.js`, `SUBJECTS`): the unmistakable words are refused in the same way. Since 2026-12-24, also scenes that only suggest violence or kidnapping: blood and wounds, someone tied up (bondage included), a covered face or mouth, a weapon pointed at someone, and distress ("crying", "scared", "drunk"…) near a van, a basement or a masked man; and "very young", or "young" with childlike traits, in sexual prompts. Other wordings, most other languages and indirect descriptions pass: the backend's language model is for those ([`backend/README.md`](../backend/README.md#prompt-filter)).

**Age confirmation** (`js/age.js`): covers every page but the legal ones until the visitor says they are 18 or older; remembered in the browser (`mandy.age_confirmed`). A self-declaration, not an age verification.

**Files of the user's own** (`js/uploads.js`, `/api/uploads.js`): **off** since 2026-12-21, with a switch on the admin page since 2026-12-26 ([`backend/README.md`](../backend/README.md#site-settings)). While off, the forms take images only from the library or from the user's own generated ones; the server copies them (`POST /api/uploads`), and refuses files (`PUT /api/uploads`, 403). The reference video, which could only be uploaded, is hidden. Turning the switch on brings it all back (and the legal pages' texts should then change). What is said below about uploads and reference videos applies when it's on. The Video editor follows the same switch since 2026-12-22: it only joins videos made here (it used to open files, without sending them anywhere).

**Descriptions of the user's own files** (`Refs.describe` in `js/refs.js`): an image or reference video the user adds is described by an AI model as soon as it's added, if they're signed in (otherwise, when they come back signed in), and the guided prompt starts with the text (`Guides.autofill` in `js/guides.js`). It goes in the field about that file (`from` in a guide's field: for two references, image 2 in *Who is in image 2?*; for a first frame alone, *What is in the image?*) or, without one, in the target scene's, *What happens?* (`action`). When "Copy the movement" is chosen the video's isn't used, as a still doesn't say the movement. What the user writes is never replaced. *Write my own prompt* isn't filled in. An image made here (*Use one of my images*, or *Make a video* in My requests) isn't sent to the AI model: it's described by its own target scene, as the user wrote it (`Guides.targetScene`; `description` in the API, *Scene* in My requests' details), without the names of the files it was made from (`Guides.sceneAsFile`: "the woman in image 1" becomes "the woman"), and goes in the same fields. It's read from the request's saved input, so it's erased with it. Library images give their saved description, in both forms, only to the field about that image (`from`, or `library`: *Who or what is in image 1?* with one reference). With only a first frame, *What happens from there?* starts with "Action continues" (`start`).

**Variations:** after Generate, the form is kept in the tab (`Pending` in `js/common.js`, `sessionStorage`) with its files, and New video opens filled in with it, with a *Start over* link. It is cleared on signing out and never shown to another account.

## Images

One form for every kind of video. The user says how the images are used (`image_use`), and the backend picks the endpoint:

| images | used as | endpoint | shape |
|---|---|---|---|
| none | – | FL2VA | landscape, portrait or square |
| 1 or 2, and/or a video | references ("image 1", "image 2", "video 1" in the prompt) | Ref2VA | the video's if there is one, else image 1's; or landscape, portrait or square |
| 1 or 2 | first and last frame | FL2VA | always the first frame's (another shape would leave black bars in every frame) |

- A last frame needs a first one. If their shapes differ, the last one is cropped, and the form says so.
- **With a reference video, "Match the video" replaces "Match the image"**, whatever the images' shapes: users mostly put an image's look on a video. It's sent as `aspect_ratio: "video"`, and the backend turns it into `height`/`width` (`dimsLike`), as the endpoint only knows `"image"`. "Image's own size" isn't offered then.
- When matching a file's shape, if an image has another one, `match_composition: false` is sent, so it isn't padded with borders.
- **An image made on New image** can go in either slot: *Use one of my images* (shown when signed in) lists the finished ones, and *Make a video* on an image in My requests opens this form with it as the first frame (`new.html?image=<id>`). The form fetches the png (`/api/requests/:id/image`) and takes it as a chosen file, so it's scaled and uploaded like any other: the video keeps its own copy, and the backend doesn't know where it came from.

**Reference video** (one, with or without images): `js/video.js` makes it small in the browser before uploading: 320p on the short edge, 24 fps, silent, its first 10 s, as an mp4 of ~1-2 MB. On Generate it's trimmed to the new video's length (the form says so and previews only that part). It uses [Mediabunny](https://mediabunny.dev) (`js/vendor/`, MPL-2.0, v1.66.7, its file unchanged, loaded only when a video is chosen) and the browser's codecs, so a format the browser can't decode is refused with a message. The backend also asks the endpoint for 320p (`ref_video_short_edge`). The endpoint crops it to the new video's shape. It costs memory and time, so lengths are shorter at Medium (`UI.maxFrames`: 5 s, or 3 s at Full). Full / Small / 5 s worked on the GPU (282 s); the Medium limits are still estimates.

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
- Not exposed yet: `lora`, `pad_fill`.
