# natural

Video + audio generation with MiniMax H3 and LoRAs, on a free Colab **T4** or a bigger GPU, as command-line tools or as a RunPod serverless API. Two modes:

- **Ref2VA** (default): reference images (and optionally a video or an audio clip) → a new video that *features* them.
- **FL2VA**: a first frame (and optionally a last frame) → a video that *starts from* that exact image.

It runs [DiffSynth-Studio](https://github.com/modelscope/DiffSynth-Studio)'s `MiniMaxH3Pipeline`. The defaults are the 4-bit NF4 weights, the lightx2v 4-step turbo LoRA, and the user's `lora1`.

| document | for |
|---|---|
| **README.md** (this file) | making videos: setup, prompts, generation options, the tools |
| [`runpod/README.md`](runpod/README.md) | calling the RunPod API |
| [`runpod/DEPLOY.md`](runpod/DEPLOY.md) | deploying the RunPod endpoint |
| [`runpod/ENDPOINT.md`](runpod/ENDPOINT.md) | our two endpoints' settings (Ref2VA and FL2VA: GPU, timeouts, variables, R2 bucket), why, and the cost per video |
| [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) | machine settings and tuning: `MODE`, `GPU_TYPE`, weights precision, memory and sampling options, LoRA formats |
| [`docs/TECHNICAL_NOTES.md`](docs/TECHNICAL_NOTES.md) | why things are done this way: T4 workarounds, the turbo-LoRA fix, how each was verified |
| [`docs/TESTS.md`](docs/TESTS.md) | test rounds, with results and previews |
| [`docs/REDEPLOYING.md`](docs/REDEPLOYING.md) | setting up a similar service again: the order, what to change, lessons |
| [`docs/PROGRESS.md`](docs/PROGRESS.md) | where development stands, next steps, and how to resume on a pod |

## Setup (Colab, once per runtime)

```python
from google.colab import drive; drive.mount('/content/drive')
!git clone --depth 1 https://github.com/modelscope/DiffSynth-Studio.git /content/DiffSynth-Studio
!pip install -q -e /content/DiffSynth-Studio bitsandbytes av
!git clone https://github.com/rtous/natural.git /content/natural
%cd /content/natural
# lora1 from its public Google Drive link (620 MB, ~15 s); gdown is preinstalled in Colab
!mkdir -p loras && gdown 1_puBlcsTmIACrbOb9BpRd8BnqYoI3YsV -O loras/lora1.safetensors
```

- **Drive** is only needed to read inputs from it or save outputs to it.
- **Model weights:** the first generation downloads ~35 GB into `./models` (a few minutes). To fetch them beforehand, see [Downloading the models](#downloading-the-models).
- **FL2VA:** set `%env MODE=fl2va` before downloading or generating. One session runs one mode; see [Modes](#modes-ref2va-and-fl2va).
- **A bigger GPU** (L4, A100, H100…): set `%env GPU_TYPE=big` (48 GB GPU) or `huge` (80 GB) once per session. It makes generation much faster and unlocks `--size large`; see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md#gpu-types-gpu_type).

## Quick start

```python
%cd /content/natural
IMAGE  = "/content/drive/MyDrive/natural_work/my_image.jpg"   # your image in Drive
PROMPT = "The subject in <Picture 1> ..."                      # the model's name for the image
OUT    = "/content/drive/MyDrive/natural_work/outputs/my_test.mp4"

!python infer.py --image "{IMAGE}" --prompt "{PROMPT}" --output "{OUT}"
```

```python
from IPython.display import Video
Video(OUT, embed=True)
```

This makes a 22-frame (~0.9 s) landscape clip at 832×480 with `lora1`, in about 11 minutes on a T4. Common changes:

- a portrait photo: `--aspect-ratio portrait`, or `--aspect-ratio image` to use the image's own shape;
- a longer clip: `--frames 56` (~2.3 s);
- better quality, much slower: `--quality full`;
- another LoRA strength, or none: `--lora lora1.safetensors:0.8`, `--no-lora`.

All of them are in [Generation options](#generation-options). For many videos in one go, use [`run_batch.py`](#run_batchpy-many-videos-with-one-model-load).

## Modes: Ref2VA and FL2VA

MiniMax H3 has two image-to-video models. The `MODE` environment variable picks one, once per machine (Colab session, shell, RunPod endpoint), and only that mode's weights are downloaded and loaded.

| `MODE` | what an image is | inputs | use it for |
|---|---|---|---|
| `ref2va` (default) | a **reference**: content the model re-stages freely ("the woman in `<Picture 1>` walks on a beach") | 1+ images, a video, an audio clip, in any combination; at least one | a video *featuring* the subject, in a new scene or framing; several subjects combined |
| `fl2va` | the video's **first frame**, and with a second image its **last frame** | 0–2 images; none gives text → video. No video/audio | animating *this exact image*: frame 0 is the image |

```python
%env MODE=fl2va
!python download_models.py                                     # FL2VA's weights (+17 GB)
!python infer.py --image first.png --prompt "She turns toward the camera and smiles"
!python infer.py --image first.png --image last.png --prompt "..."   # first and last frame
```

What changes with FL2VA:
- **The video takes the first frame's shape** by default (`--aspect-ratio image`), at the size's pixel count. The frame is then only center-cropped by the rounding to multiples of 32 (a few %; the log says how much). With `landscape`/`portrait`/`square`, the frame is padded instead, and the borders show as bars in every frame of the video.
- **A last frame** is fitted to the same shape as the first. Give both the same shape: frames of different shapes can lose the first frame (tests round 3).
- **Prompts:** describe the scene and what happens. The model sees the frames as `<Picture 1>` (first) and `<Picture 2>` (last). MiniMax's guide starts these prompts with a fixed line that says so ([base guide](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md), 2.1); the webapp's guided prompts add it, `infer.py` doesn't, and its effect is untested.
- `--video`, `--audio` and `--no-match-composition` don't apply and are refused.

## Writing prompts

References are numbered in the order they are passed: `--image a.jpg --image b.jpg` gives `<Picture 1>` and `<Picture 2>`; `--video` is `<Video 1>` and `--audio` is `<Audio 1>`. These are the labels the model sees before each file, so use them as written. **A loosely written prompt can make the model ignore a reference**, above all to replace a person in a video or copy a movement: use the structured format below and describe who is in each file ([tests, round 5](docs/TESTS.md#round-5-two-references-and-prompts-on-a-runpod-a40-2026-12-13)). The webapp's users write "image 1" and "video 1": its backend turns them into these labels (`tagFiles` in `backend/src/requests.js`); `infer.py` and the endpoints don't. MiniMax's own guide: [Ref2VA prompts](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md).

**Simple:** free text that names the files:
```
The woman in <Picture 1> walks along a beach at sunset, smiles at the camera and says "What a beautiful evening." Waves crash softly in the background.
```

**Structured:** the official format, which gives stronger control. References are tags (`<Picture 1>`, `<Video 1>`, `<Audio 1>`), people and objects are `<Subject N>`, and spoken lines go in `<d>[English] … </d>`:
```
subject_definitions:
<Subject 1> is the woman with long dark hair wearing a red coat in <Picture 1>.

summary:
<Subject 1> walks along a beach at sunset and speaks to the camera.

detailed_description:
The target video is in realistic photographic style.
[Shot 1] <Subject 1>, keeping her identity, hair and red coat from <Picture 1>, walks slowly along the wet sand at sunset as the camera tracks beside her. She turns to the camera and (S1) says, <d>[English] What a beautiful evening.</d> As she finishes, she smiles and looks out at the sea.

overall_soundscape:
Soft waves crashing, light wind, and her calm voice.
```

In Colab, put a multi-line prompt in triple quotes: `PROMPT = """..."""`. A fuller official example (video and audio references, `retention_analysis`, `non_diegetic_music`) is `DiffSynth-Studio/examples/minimax_h3/model_inference/MiniMax-H3-Ref2VA.py`.

Tips:
- **Describe the subject** as it looks in the image: it helps keep its identity.
- **Match the clip length to the action:** 22 frames (~0.9 s) fits only a very short line or gesture; use `--frames 56` or more for a sentence.
- **Trigger word:** if your LoRA has one, include it.

## Generation options

These decide *what* video you get. They are the same everywhere: `--size small` on the command line, `size: small` in a jobs file, `"size": "small"` in a RunPod request.

| option | default | what it does |
|---|---|---|
| `--prompt` | required | what happens; see [Writing prompts](#writing-prompts) |
| `--image` | none | an image, repeatable: references (Ref2VA) or first/last frame (FL2VA) |
| `--video`, `--audio` | none | a reference video (silent) or audio clip / voice; Ref2VA only |
| `--size large\|medium\|small` | medium | resolution: 768p, 480p, 320p; see [Size and shape](#size-and-shape) |
| `--aspect-ratio landscape\|portrait\|square\|image` | landscape; `image` in FL2VA with an image | shape; `image` uses the first image's shape |
| `--frames` | 22 | length, rounded up to 22, 39, 56, 73, … (17k+5) at 24 fps: 22 ≈ 0.9 s, 56 ≈ 2.3 s |
| `--quality turbo4\|turbo8\|full` | turbo4 | speed vs quality; see [Quality and speed](#quality-and-speed) |
| `--steps` | 30 | step count, only with `--quality full` |
| `--match-composition` / `--no-match-composition` | on | Ref2VA: pad a reference to the video's shape, or pass it as it is; see [Reference images](#reference-images-and-composition-ref2va) |
| `--pad-fill` | black | colour of the padding borders, or `blur` |
| `--lora SPEC[:strength]` / `--no-lora` | `lora1.safetensors:1.0` | LoRAs to apply; see [LoRAs](#loras) |
| `--seed` | 42 | same settings + same seed = same video; change it for a variation |
| `--output` | `outputs/<MODE>.mp4` | the mp4; a preview, settings and latents are saved next to it (see [Output files](#output-files-and-crash-recovery)) |
| `--height`, `--width` | from size and shape | exact dimensions instead (both, multiples of 32) |

Everything else (memory, weights precision, sampler settings) is machine configuration or tuning, and the defaults suit normal use: see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md).

### Size and shape

`--size` sets the resolution and `--aspect-ratio` the shape. Dimensions are width × height:

| `--size` | landscape | portrait | square | notes |
|---|---|---|---|---|
| `large` (768p) | 1344×768 | 768×1344 | 768×768 | the model's native resolution; needs a big GPU (`GPU_TYPE=big`/`huge`); runs on an A40 |
| `medium` (480p) | 832×480 | 480×832 | 480×480 | default; what DiffSynth's examples use |
| `small` (320p) | 544×320 | 320×544 | 320×320 | ~35% faster on a T4; less faithful to the reference |

- **Landscape/portrait** are close to 16:9 / 9:16 (832×480 is 1.73:1); crop afterwards if you need exact 16:9. A square has the same short side, so ~57% of the pixels.
- **`--aspect-ratio image`** takes the first image's shape at the size's landscape pixel count, in multiples of 32, clamped to 3:1. At `small`: a 500×412 photo → 480×384, a 2:3 painting → 352×512, a 2.6:1 panorama → 672×256. Works in both modes; only the three standard shapes have been tested.
- **For a small final video where fidelity matters,** generate at medium and downscale afterwards.

### Quality and speed

Each sampling step runs the whole model once, so the step count is the main cost:

| `--quality` | steps | sampling time | |
|---|---|---|---|
| `turbo4` (default) | 4 | 1× (~11 min per 22-frame medium clip on a T4) | the lightx2v 4-step turbo LoRA |
| `turbo8` | 8 | ~2× | the 8-step turbo LoRA; download it first: `download_models.py --turbo-steps 4 8` |
| `full` | 30 | ~7× (~40 min on a T4) | no turbo LoRA; `--steps 50` (~12×) is DiffSynth's default and the optimum |

- The turbo qualities always run exactly 4 or 8 steps; `--steps` with them is an error.
- With `full`, 30 steps is often hard to tell from 50; below ~20 quality drops quickly.
- **On a T4, most of a step is a fixed cost** (streaming the model from disk), so fewer frames or a smaller size save less than you'd expect. A bigger GPU with `GPU_TYPE=big` keeps the model in memory and is much faster.
- Only `turbo4` has been compared visually so far ([Status](#status)).

### Reference images and composition (Ref2VA)

The video's shape doesn't have to match the reference image's: a portrait photo can become a landscape video. When the shapes differ, you choose what happens to the image's composition:

| | `--match-composition` (default) | `--no-match-composition` |
|---|---|---|
| the model gets | the whole image, padded to the video's shape with borders; never cropped | the image as it is |
| result | the framing of the image is kept; the borders show in the video (black bars by default, soft bands with `--pad-fill blur`) | the model reframes freely: a tall image becomes a close-up with the top of the head cut, a 4:3 photo in a 16:9 video loses the feet |
| cost | the borders take part of the frame: ~2/3 for a portrait image in a landscape video | the model may invent missing parts of the scene |

**When the shapes match, there is nothing to choose:** both give the same result. So the simplest option is to give the video the image's shape (`--aspect-ratio image`, or the closest of landscape/portrait/square).

- Several references are each padded (or not) the same way.
- Only the shape changes: the pipeline resizes references itself (`--ref-short-edge`, see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md#memory-and-resolution-options)).
- A reference video is always center-cropped to the video's shape.

### LoRAs

`lora1` (`loras/lora1.safetensors`, strength 1.0) is applied by default, on top of the turbo LoRA of `--quality`.

```python
!python infer.py ... --lora lora1.safetensors:0.8          # another strength
!python infer.py ... --lora my_style.safetensors           # another LoRA instead (in ./loras, or a path)
!python infer.py ... --lora a.safetensors --lora b.safetensors:0.5   # several
!python infer.py ... --no-lora                             # none (in a jobs file or request: lora: [])
```

- Giving `--lora` replaces the default. If `lora1` is the default and hasn't been downloaded, generation stops at once and says so.
- A LoRA should be trained for the mode you run. Both modes share the same layers, so a Ref2VA LoRA *loads* in FL2VA, but its effect may differ; `lora1` on FL2VA hasn't been compared yet.
- **Check the log:** it should say `N tensors are patched by LoRA`. `0` means the LoRA's key format wasn't recognised. Supported formats and Hugging Face LoRAs: [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md#loras).

## Tools

### `infer.py`: one video

```python
!python infer.py --image ref.png --prompt "The rocket in <Picture 1> lifts off with a roar." --output outputs/test.mp4
!python infer.py --help      # every option
```

It loads the models (a few minutes on a T4), generates one video and exits. For more than one video, `run_batch.py` saves the reload.

### `run_batch.py`: many videos with one model load

Write a jobs file (start from [`jobs/example.yaml`](jobs/example.yaml)), then run it:

```python
!python run_batch.py jobs/example.yaml --dry-run         # list the jobs
!python run_batch.py jobs/example.yaml                   # run them
!python run_batch.py jobs/example.yaml --only coffee     # only jobs whose name contains "coffee"
!python run_batch.py jobs/example.yaml --force           # re-run jobs that already have an mp4
```

```yaml
name: my_test                 # outputs go to outputs/my_test/
defaults:                     # applied to every job: any generation option, with _ or -
  frames: 22
  size: small
jobs:
  - name: dog
    image: /content/drive/MyDrive/natural_work/inputs/dog.jpg   # a string or a list (<Picture 1>, <Picture 2>, …)
    prompt: "The dog in <Picture 1> runs toward the camera."
  - name: dog_sweep
    image: /content/drive/MyDrive/natural_work/inputs/dog.jpg
    prompt: "..."
    sweep:                    # one job per combination: here 2 × 2 = 4 jobs
      lora: [[], [lora1.safetensors:1.0]]
      seed: [1, 2]
```

- **One model load** for the whole batch; LoRAs are switched between jobs as needed.
- **Resuming:** jobs that already have an mp4 are skipped, so after a crash run the same command again.
- **Drive:** each finished job is copied to `natural_work/outputs/<batch>/` on Drive (`--no-drive` to skip), and logged in `results.md`.
- **Machine options** (`--precision`, `--pruned`, `--offload`, `--dtype`, `--attention`) apply to the whole batch, so they go on the `run_batch.py` command line, not in jobs.

### Output files and crash recovery

Each video writes, next to the mp4:
- `.png`: first, middle and last frame side by side, for a quick look;
- `.json`: every setting used, plus timing, GPU, mode and git commit;
- `.latents.pt`: the sampled latents, saved after every step.

If a run crashes during the final decode (or Colab disconnects after sampling), decode the saved latents without sampling again:

```python
!python infer.py --from-latents outputs/test.latents.pt --output outputs/test.mp4
```

Writing outputs straight to Drive (as in the quick start) keeps them through a Colab crash.

### Downloading the models

Generation downloads missing weights by itself. To fetch everything beforehand (weights, turbo LoRA and `lora1`) into the same places:

```python
!python download_models.py              # ~35 GB into ./models, plus loras/lora1.safetensors
!python download_models.py --dry-run    # only list the files
```

- It fetches the current `MODE`'s files (`MODE=fl2va python download_models.py` for FL2VA's).
- `--turbo-steps 4 8` gets both turbo LoRAs (8 is for `--quality turbo8`); `--no-turbo` and `--no-lora1` skip those. `--pruned` and `--precision` fetch other weights: see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md#weights-precision-and-pruned).
- Files already present are skipped, so re-running resumes an interrupted download.
- A Hugging Face token is optional but avoids rate limits: a Colab secret named `HF_TOKEN` (key icon in the sidebar, notebook access on) or the `HF_TOKEN` environment variable. Don't paste it into notebook code.

**To your own computer (Mac or Linux),** e.g. to keep a copy independent of the original repos, run in a terminal there:

```bash
curl -fsSL https://raw.githubusercontent.com/rtous/natural/main/download_local.sh | bash
```

It creates `~/dev/natural_local_model_files` with a small Python environment, then runs `download_models.py` into `models/` and `loras/`. You need ~40 GB free and `python3` (on Debian/Ubuntu also `python3-venv`). On a Mac it keeps the computer awake until it finishes; if it stops anyway, run it again. Options: `DEST=/other/dir`, `HF_TOKEN=hf_...`, `MODE=fl2va` before `bash`, and extra arguments for `download_models.py` (`bash download_local.sh --dry-run` from a clone). To use the files, set `DIFFSYNTH_MODEL_BASE_PATH` to that `models/` folder.

## Status

Tested on a Colab T4 ([`docs/TESTS.md`](docs/TESTS.md)):
- Ref2VA at small and medium, in all three shapes, with references of any shape and size, and two references in one video.
- `--match-composition` with black and blur fill.
- FL2VA with a first frame, and with a first and last frame (with `lora1`, before `--aspect-ratio image` existed).
- `lora1` with turbo4 on Ref2VA: it loads and the videos are good.

Tested on a RunPod A40 pod (round 4): Ref2VA timings at small, medium and large, turbo4, turbo8 and full, with `GPU_TYPE=big`, for pricing the endpoint.

The RunPod serverless endpoint runs (2026-12-11): a test job end to end on an A40, with the video uploaded to an R2 bucket ([`runpod/ENDPOINT.md`](runpod/ENDPOINT.md#status)).

Not tested yet:
- `GPU_TYPE=huge`, and any `--precision` other than nf4;
- `--aspect-ratio image` shapes, and FL2VA text → video;
- the visual quality of `turbo8`, `full` and large compared with `turbo4` and medium; what `lora1` changes (same job with and without it), on either mode;
- the endpoint with FL2VA, and under load (several workers).
