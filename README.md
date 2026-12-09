# natural

MiniMax H3 **Ref2VA** (reference image/video/audio → video + audio) inference with LoRAs, and, as a second mode, **FL2VA** (first/last frame → video + audio; see [Mode](#mode-mode-ref2va-or-fl2va)). It is set up to run on a free Colab **T4** (15 GB VRAM, 12 GB RAM) and works unchanged on bigger GPUs.

It uses [DiffSynth-Studio](https://github.com/modelscope/DiffSynth-Studio)'s `MiniMaxH3Pipeline` with:
- by default, the NF4-quantized checkpoints from [`DiffSynth-Studio/MiniMax-H3-NF4`](https://huggingface.co/DiffSynth-Studio/MiniMax-H3-NF4): Ref2VA DiT (17 GB, or 10.5 GB pruned), text encoder (15 GB), and the video and audio VAEs
- disk offload, which streams weights from disk to the GPU so they never need to fit in RAM
- by default, the [lightx2v Ref2VA turbo LoRA](https://huggingface.co/lightx2v/Minimax-h3-Turbo) for 4-step sampling, plus any LoRAs you add. LoRAs are hot-loaded on top of the NF4 weights. A LoRA's `alpha` stored in safetensors metadata is applied as `alpha/rank`; DiffSynth ignores it, which made the turbo LoRA 16× too strong.

**What is non-standard and why** (T4 workarounds, the turbo-LoRA alpha fix, how `lora1` is loaded): see [`docs/TECHNICAL_NOTES.md`](docs/TECHNICAL_NOTES.md).

**Serverless API on RunPod:** see [`runpod/README.md`](runpod/README.md).

## Setup (Colab, once per runtime)

Everything below is for the default mode, Ref2VA. For FL2VA, set `MODE=fl2va` first (see [Mode](#mode-mode-ref2va-or-fl2va)): one session, one mode.

```python
from google.colab import drive; drive.mount('/content/drive')
!git clone --depth 1 https://github.com/modelscope/DiffSynth-Studio.git /content/DiffSynth-Studio
!pip install -q -e /content/DiffSynth-Studio bitsandbytes av
!git clone https://github.com/rtous/natural.git /content/natural
%cd /content/natural
# lora1 from its public Google Drive link (620 MB, ~15 s); gdown is preinstalled in Colab
!mkdir -p loras && gdown 1_puBlcsTmIACrbOb9BpRd8BnqYoI3YsV -O loras/lora1.safetensors
```

Drive only needs to be mounted to read inputs from it or save outputs to it. The `lora1` download above doesn't need the mount. If you prefer the mounted copy, use `cp /content/drive/MyDrive/natural_work/lora1.safetensors loras/` instead of `gdown`.

The first generation downloads about 35 GB of weights into `./models`, which takes a few minutes.

### Downloading the models up front: `download_models.py`

Generation downloads missing weights by itself. To fetch everything beforehand (base model, turbo LoRA and `lora1`) into the same places, run:

```python
!python download_models.py              # ~35 GB into ./models, plus loras/lora1.safetensors
!python download_models.py --dry-run    # only list the files
```

- **Mode:** only the current `MODE`'s files are fetched (default `ref2va`); `MODE=fl2va python download_models.py` gets FL2VA's instead. See [Mode](#mode-mode-ref2va-or-fl2va).
- **Options:** `--pruned` gets the smaller DiT (then generate with `--pruned`). `--precision int8|fp8|bf16` gets other weights, see [Model precision](#model-precision---precision). `--turbo-steps 4 8` gets both turbo LoRAs (8 is for `--quality turbo8`). `--no-turbo` and `--no-lora1` skip those.
- **Re-running:** files already present are skipped, so it resumes after an interruption.
- **Token:** a Hugging Face token is optional because the repos are public, but it avoids rate limits. Store it as a Colab secret named `HF_TOKEN` (key icon in the sidebar, with notebook access on) or set the `HF_TOKEN` environment variable. Don't paste it into notebook code.

### Downloading to your own computer (Mac or Linux): `download_local.sh`

To keep a copy of all model files on your own machine, e.g. so you don't depend on the original repos, run this in a terminal on that machine (not in Colab):

```bash
curl -fsSL https://raw.githubusercontent.com/rtous/natural/main/download_local.sh | bash
```

- **What it does:** creates `~/dev/natural_local_model_files`, sets up a small Python environment there (`.venv`, with `huggingface_hub` and `gdown`), fetches `download_models.py` and runs it. You need ~40 GB free and `python3`, which macOS offers to install if it's missing. On Debian/Ubuntu, also install `python3-venv` (`sudo apt install python3-venv`).
- **Result:** `models/` with the same layout as `./models` in Colab, and `loras/lora1.safetensors`. To use them, set `DIFFSYNTH_MODEL_BASE_PATH` to that `models/` folder.
- **Mode:** it fetches Ref2VA's files; for FL2VA's, pipe to `MODE=fl2va bash` instead of `bash` (or `MODE=fl2va bash download_local.sh`).
- **Options:** if you've cloned the repo, run `bash download_local.sh` instead. Set `DEST=/other/dir` to change the folder and `HF_TOKEN=hf_...` to use a token. Extra arguments go to `download_models.py`, e.g. `bash download_local.sh --dry-run` or `--pruned`.
- **Interruptions:** on a Mac, the script keeps the computer awake (`caffeinate`) until it finishes. If the download stops anyway, run it again; finished files are skipped.

## Quick start in Colab: an image from Drive + a prompt (with `lora1`)

Cell 1, setup: run the [Setup](#setup-colab-once-per-runtime) cell above once per runtime. Skip it if the session is still alive.

Cell 2, generate:
```python
%cd /content/natural
IMAGE  = "/content/drive/MyDrive/natural_work/my_image.jpg"   # your image in Drive
PROMPT = "The subject in image 1 ..."                          # refer to the image as "image 1"
OUT    = "/content/drive/MyDrive/natural_work/outputs/my_test.mp4"

!python infer_ref2va.py --image "{IMAGE}" --prompt "{PROMPT}" \
    --frames 22 --output "{OUT}"
```

The video is landscape by default. For a portrait photo, add `--aspect-ratio portrait`. You can also keep a different shape: the image is then padded to the video's shape to keep its composition, or, with `--no-match-composition`, passed as it is and reframed freely by the model. See [Reference images](#reference-images---match-composition).

Cell 3, watch:
```python
from IPython.display import Video
Video(OUT, embed=True)
```

- **Speed:** the 4-step turbo LoRA is on by default, ≈11 min per clip on a T4. For full sampling without turbo add `--quality full`, ≈40 min on a T4. See [Quality](#quality---quality).
- **LoRA:** `lora1` (`loras/lora1.safetensors`, strength 1.0) is applied by default. `--lora lora1.safetensors:0.8` changes its strength, `--lora other.safetensors` uses another LoRA instead, and `--no-lora` none.
- **Clip length:** `--frames` takes 22 (minimum, ≈0.9 s), 39, 56 (≈2.3 s), … Longer clips are slower.
- **Output files:** writing to Drive means the result survives a Colab crash. A `.png` (3 frames) and a `.json` (settings and timing) are saved next to the mp4.
- **Prompts:** see [Writing prompts](#writing-prompts) below for how to refer to the image.
- **If it crashes during the final decode:** decode the saved latents without re-sampling:
  ```python
  !python infer_ref2va.py --from-latents "{OUT[:-4]}.latents.pt" --output "{OUT}"
  ```

## Reference images: `--match-composition`

The video's shape (`--aspect-ratio`) doesn't have to match the reference image's: a portrait photo can become a landscape video. The model accepts references of any shape, because each one gets its own position grid. When the two shapes differ, you choose what happens to the image's composition:

| | `--match-composition` (default) | `--no-match-composition` |
|---|---|---|
| what the model gets | the whole image, padded to the video's shape with borders (black by default); never cropped | the image as it is |
| result | the composition is kept: the framing of the image is what you see | the model reframes the subject freely: a tall image becomes a close-up with the top of the head cut off, a 4:3 photo in a 16:9 video loses the feet |
| cost | the borders take part of the reference: ~2/3 of it for a portrait image in a landscape video, and the subject gets fewer pixels | none; the model may invent the missing parts of the scene |

When the shapes already match (e.g. a portrait photo and `--aspect-ratio portrait`), both give the same result: the image needs no borders. So the simplest choice is to pick the video's shape from the image, and to decide about the composition only when you want a different shape.

| option | default | effect |
|---|---|---|
| `--match-composition` / `--no-match-composition` | on | pad each reference image to the video's aspect ratio / pass it as it is |
| `--pad-fill` | black | border fill: a colour, or `blur` (a blurred, stretched copy of the image). The model copies the borders into the video, so black gives black bars (pillarbox/letterbox) and `blur` soft blurred bands |

- **Several references:** each one is padded (or not) the same way.
- **Resolution:** only the shape changes; the pipeline resizes references itself, by their short edge (`--ref-short-edge`: 512 px on a T4, 1024 with `GPU_TYPE=big`). For a padded reference that is the padded canvas's short edge.
- **Reference videos** are always center-cropped to the video's shape, as in DiffSynth's training.
- **In `run_batch.py`:** `match_composition: false` / `pad_fill: black` per job. **In the RunPod API:** `"match_composition"` / `"pad_fill"`.
- **Tested** ([`docs/TESTS.md`](docs/TESTS.md), round 2): passed whole, a reference keeps its composition only when its shape matches the video's; otherwise the model crops in or invents around it. Padded, the framing is kept and the borders are copied literally: black gives black bars, `blur` soft blurred bands.

### Seeing the padded image, or cropping: `prep_image.py`

`prep_image.py` does the same padding as a separate step, to look at the result or save it. It can also crop instead (`--mode crop`, which loses part of the image), and it prints the `--aspect-ratio` closest to the image's shape:

```python
!python prep_image.py "/content/drive/MyDrive/natural_work/my_image.jpg" -o /content/my_image_prep.png
# -> prints e.g. "Use with: --aspect-ratio portrait"
```

| option | default | effect |
|---|---|---|
| `--mode pad\|crop\|stretch` | pad | pad: keep the whole image with black (or `--fill blur`) borders; crop: center-crop to the aspect ratio; stretch: distort |
| `--aspect-ratio` | auto | `landscape`, `portrait` or `square`; auto picks one from the image's shape |
| `--dims HxW` | none | the exact height × width you'll generate at (multiples of 32); the image gets that aspect ratio, and it prints `--height`/`--width` to use |
| `--anchor` | center | the part to keep when cropping: `top` (e.g. faces), `bottom`, `left` or `right` |

Several images can be passed at once (`-o` is then a directory). A prepared image already has the output's shape, so `--match-composition` leaves it unchanged.

## Writing prompts

References are numbered in the order they are passed: `--image a.jpg --image b.jpg` gives image 1 and image 2. There are two styles, both used in MiniMax/DiffSynth's official Ref2VA examples.

**Simple:** free text that mentions "image 1":
```
The woman in image 1 walks along a beach at sunset, smiles at the camera and says "What a beautiful evening." Waves crash softly in the background.
```

**Structured:** the official format, which gives stronger control.
- References are tags: `<Image 1>`, `<Video 1>`, `<Audio 1>`.
- People and objects are defined as `<Subject N>`.
- Spoken lines go in `<d>[English] … </d>`.
```
subject_definitions:
<Subject 1> is the woman with long dark hair wearing a red coat in <Image 1>.

summary:
<Subject 1> walks along a beach at sunset and speaks to the camera.

detailed_description:
The target video is in realistic photographic style.
[Shot 1] <Subject 1>, keeping her identity, hair and red coat from <Image 1>, walks slowly along the wet sand at sunset as the camera tracks beside her. She turns to the camera and (S1) says, <d>[English] What a beautiful evening.</d> As she finishes, she smiles and looks out at the sea.

overall_soundscape:
Soft waves crashing, light wind, and her calm voice.
```
In Colab, put a multi-line prompt in triple quotes: `PROMPT = """..."""`. A fuller official example, with video and audio references, `retention_analysis` and `non_diegetic_music`, is in `DiffSynth-Studio/examples/minimax_h3/model_inference/MiniMax-H3-Ref2VA.py`.

Tips:
- **Describe the subject:** match the appearance in the image, which helps preserve identity.
- **Clip length:** 22 frames (≈0.9 s) only fits a very short line or action. Use `--frames 56`+ for a sentence.
- **Trigger word:** if your LoRA has one, include it.

## Many tests: `run_batch.py` (recommended)

Write a jobs file (start from [`jobs/example.yaml`](jobs/example.yaml)), then run it:

```python
!python run_batch.py jobs/example.yaml --dry-run   # list the jobs
!python run_batch.py jobs/example.yaml             # run them
!python run_batch.py jobs/example.yaml --only coffee
```

- **One model load** serves the whole batch, and LoRAs are switched between jobs as needed.
- **Output files:** each job writes `outputs/<batch>/<job>.mp4`, a `.png` preview (first, middle and last frames), a `.json` with the settings and timing, and a `.latents.pt`. Each finished job is copied to Drive at `natural_work/outputs/<batch>/` and logged in `results.md`.
- **Resume after a crash:** run the same command again. Jobs that already have an mp4 are skipped; `--force` re-runs them.
- **Sweeps:** `sweep:` runs every combination of the listed values, for example LoRA strengths × seeds.
- **Per-job options:** any `infer_ref2va.py` option works as a job key. The model-load options `--precision`, `--offload`, `--pruned`, `--dtype` and `--attention` go on the `run_batch.py` command line.

Show a result in Colab:

```python
from IPython.display import Video, Image
Video("outputs/example/rocket.mp4", embed=True)
```

## Single run: `infer_ref2va.py`

```python
!python infer_ref2va.py --image ref.png \
    --prompt "The rocket in image 1 lifts off with a roar." \
    --frames 5 --output outputs/test.mp4
# re-decode after a crash during VAE decode:
!python infer_ref2va.py --from-latents outputs/test.latents.pt --output outputs/test.mp4
```

## Options

There are two kinds of options. **Generation options** decide *what* video you get: the content and its format. **System and tuning options** decide *how* it runs. They are set by whoever runs the machine, usually once (most defaults come from `GPU_TYPE` and `MODE`), or changed to fine-tune or troubleshoot. In practice a generation needs only the first table.

### Generation options

| flag | default | notes |
|---|---|---|
| `--prompt` | (required) | what happens; refer to the references as "image 1", "image 2", …; see [Writing prompts](#writing-prompts) |
| `--image / --video / --audio` | none | references; `--image` can be repeated. `MODE=fl2va`: first (and last) frame, no video/audio; see [Mode](#mode-mode-ref2va-or-fl2va) |
| `--size large\|medium\|small` | medium | output size: 768p (native; big GPU only), 480p, 320p; see [Output size](#output-size---size-and---aspect-ratio) |
| `--aspect-ratio landscape\|portrait\|square\|image` | landscape (`image` with `MODE=fl2va` and an image) | output shape; `image` takes the first image's own shape; see [Output size](#output-size---size-and---aspect-ratio) |
| `--frames` | 22 | snaps up to 17k+5 (22, 39, 56, …) at 24 fps |
| `--quality turbo4\|turbo8\|full` | turbo4 | turbo LoRA with 4 or 8 steps, or no turbo (30 steps); see [Quality](#quality---quality) |
| `--match-composition` / `--no-match-composition` | on | when the image's shape differs from `--aspect-ratio`: pad it, keeping its composition, or pass it as it is and let the model reframe it; see [Reference images](#reference-images---match-composition) |
| `--pad-fill` | black | border fill when padding: a colour or `blur`; the borders appear in the video |
| `--output` | `outputs/ref2va.mp4` | the mp4; a `.png` preview, `.json` settings and `.latents.pt` go next to it |

### System and tuning options

| flag | default | notes |
|---|---|---|
| `MODE=ref2va\|fl2va` (environment variable) | ref2va | not an option: set once per machine. Which model is downloaded and loaded; see [Mode](#mode-mode-ref2va-or-fl2va) |
| `GPU_TYPE=t4\|big\|huge` (environment variable) | t4 | not an option: set once per machine. Sets the defaults marked "t4/big" below and which `--precision` values are allowed; see [GPU types](#gpu-types-gpu_type) |
| `--lora SPEC[:strength]` / `--no-lora` | `lora1.safetensors:1.0` | the LoRA(s) to apply; `lora1` by default (`DEFAULT_LORAS` in `infer_ref2va.py`). A local `.safetensors`, a file name in `LORA_DIR` (default `./loras`) or `repo_id:file.safetensors`; can be repeated. Giving `--lora` replaces the default; `--no-lora` (`lora: []` in a jobs file or request) applies none. If `lora1` hasn't been downloaded, generation stops at once and says so |
| `--seed` | 42 | the random seed: same settings + same seed = same video; change it for a variation |
| `--precision nf4\|int8\|fp8\|bf16` | nf4 | which weights to load; see [Model precision](#model-precision---precision) |
| `--pruned` | off | ~20B AdaLN-pruned DiT, a smaller download |
| `--offload disk\|cpu` | t4: disk, big: cpu | `cpu` is faster but needs ~35 GB RAM (High-RAM runtime) |
| `--dtype bf16\|fp16`, `--attention` | bf16, auto | the T4 has no native bf16; fp16 may produce NaN/black frames |
| `--ref-short-edge` / `--ref-video-short-edge` | t4: 512 / 384, big: 1024 / 768 | reference resize (short edge); DiffSynth's defaults (2048/768) run out of memory on a T4 |
| `--tile-decode-batch`, `--tile-size` | t4: 4, big: 32; 256 | VAE decode tiling; DiffSynth's batch of 32 runs out of memory on a T4 |
| `--steps` | 30 | only with `--quality full` |
| `--cfg`, `--flow-shift`, `--turbo-strength` | 1.0; 12 (fl2va turbo: 6); 1.0 | sampling settings that follow LightX2V's and DiffSynth's configs; the turbo LoRAs expect `--cfg 1.0` |
| `--negative-prompt` | " " | only used when `--cfg` isn't 1.0 (DiffSynth skips the negative branch at 1.0), so it has no effect with the turbo qualities |
| `--no-lora-alpha` | off | ignore a LoRA's alpha metadata (DiffSynth's behaviour; makes the turbo LoRA 16× too strong) |
| `--height/--width` | from `--size` and `--aspect-ratio` | exact dimensions instead, both together; the model downsamples 32×, so use multiples of 32 |
| `--from-latents` | none | decode a saved `.latents.pt` without sampling again, e.g. after a crash in the final decode |

## Measured on a Colab T4 (medium, landscape: 832×480)

| setup | per step | total |
|---|---|---|
| turbo 4-step, 22 frames | ~116 s | ~10 min |
| no LoRA, 5 frames | ~76 s | 30 steps ≈ 40 min |

Most of the per-step time is fixed: streaming and dequantizing the 17 GB DiT. Fewer frames therefore saves little. A GPU with more VRAM and RAM (L4, A100, G4) can keep the weights resident with `--offload cpu` and is much faster.

## Mode: `MODE` (`ref2va` or `fl2va`)

MiniMax H3 has two image-to-video models, with separate DiTs and turbo LoRAs. The `MODE` environment variable picks one. Like `GPU_TYPE`, it describes the machine: set it once per Colab session, shell or RunPod endpoint. Only that mode's files are downloaded and loaded, so a machine never holds both.

| `MODE` | what the image is | inputs | when to use it |
|---|---|---|---|
| `ref2va` (default) | a **reference**: content the model re-stages freely ("the woman in image 1 walks on a beach") | 1+ images, a video, an audio clip, in any combination | a video *featuring* the subject, in a new scene or framing; several subjects combined |
| `fl2va` | the video's **first frame** (and, with a second image, its **last frame**) | 0–2 images; no image = text → video. No video/audio references | animating *this exact image*: the video starts from it |

```python
%env MODE=fl2va                                   # Colab: before downloading or generating
!python download_models.py                        # FL2VA's DiT (17 GB) + shared files + FL2VA turbo LoRA
!python infer_ref2va.py --image first.png \
    --prompt "She turns toward the camera and smiles" --output outputs/fl2va.mp4   # video in first.png's shape
!python infer_ref2va.py --image first.png --image last.png --prompt "..."   # first and last frame
```

- **Files:** each mode has its own DiT (17 GB NF4, 10.5 GB pruned; same sizes for every `--precision`), processor and turbo LoRAs. With NF4, the text encoder and VAEs are the same files in both modes, so switching a Colab session's mode downloads only ~17 GB more. With the other precisions the official text encoder/VAEs are per mode too. The file table is in `download_models.py` (`_precisions`).
- **The video takes the first frame's shape** (`--aspect-ratio image`, the FL2VA default when there's an image). An FL2VA frame becomes exactly frame 0 (or the last frame), so a frame of another shape would have to be stretched or padded, and padding borders stay in every frame of the video (tested, [`docs/TESTS.md`](docs/TESTS.md) round 3). With `image` the output keeps the first frame's proportions at `--size`'s pixel count, in multiples of 32. The frames are then only center-cropped by that rounding (≤ ~3%); the log prints how much is cut. At `small`: a 500×412 photo → 480×384, a 2:3 painting → 352×512, a 2.6:1 panorama → 672×256. Shapes beyond 3:1 are clamped to 3:1 and cropped.
- **A last frame of another shape** is center-cropped to the first frame's shape. Give both frames the same shape: in round 3, a padded first frame and an unpadded last frame lost the first frame.
- **`--aspect-ratio landscape|portrait|square`** still works: the frames are then padded (`--pad-fill`), and the borders become black (or blurred) bars in the video. `--no-match-composition` is refused.
- **Prompts:** describe the scene and what happens; the frames are given to the model as "Picture 1" (first) and "Picture 2" (last).
- **Defaults that differ:** `--flow-shift` 6 with a turbo quality (DiffSynth's FL2VA-Turbo example), 12 otherwise. `--ref-short-edge` doesn't apply.
- **`lora1` and other LoRAs:** the two DiTs have identical layers, so a LoRA made for one *loads* on the other, but the weights differ by ~0.5–4%, so its effect may differ. `lora1` loads on FL2VA (210 tensors patched) and the round-3 videos are good, but no run without it was made, so whether its effect carries over is still unknown; see [`docs/TECHNICAL_NOTES.md`](docs/TECHNICAL_NOTES.md) §9.
- **Tested** on a T4 ([`docs/TESTS.md`](docs/TESTS.md) round 3, with lora1, before `--aspect-ratio image` existed): ~450 s per 22-frame clip at small, like Ref2VA. Frame 0 is the image exactly and the composition is kept (Ref2VA restages it). The code follows DiffSynth's FL2VA examples (`MiniMax-H3-NF4-FL2VA.py`, `MiniMax-H3-FL2VA-Turbo.py`).
- **Recorded:** the mode is in each generation's `.json` (`mode`). The script keeps its name, `infer_ref2va.py`, in both modes.

## GPU types: `GPU_TYPE`

The `GPU_TYPE` environment variable describes the machine, so it is set once per machine rather than per command: `t4` (the default when unset), `big` or `huge`. It sets memory-related defaults and limits which weights (`--precision`) can be used, so a combination that can't fit fails in seconds instead of running out of memory later:

| `GPU_TYPE` | for | `--precision` allowed | `--quality` allowed |
|---|---|---|---|
| `t4` (default) | free Colab T4: 15 GB GPU, 12 GB RAM | `nf4` | `turbo4`, `turbo8`, `full` |
| `big` | 48 GB GPU (A6000, L40S…) with ~64 GB+ RAM | `nf4`; `int8` only with `--pruned` | `turbo4`, `turbo8`, `full` |
| `huge` | 80 GB GPU (A100 80GB, H100…) with 150 GB+ RAM | `nf4`, `int8`, `fp8` (`--pruned`), `bf16` | `turbo4`, `turbo8`, `full` |

All three default to `--precision nf4`. Asking for a precision the GPU type doesn't allow stops with an error that says which GPU type allows it. The lists are in `GPU_TYPES` in `infer_ref2va.py`.

The `t4` defaults include several compromises made to fit a free Colab T4. `big` and `huge` undo the ones that are plain options:

| option | `t4` (default) | `big`, `huge` | effect |
|---|---|---|---|
| `--offload` | disk | cpu | weights load into system RAM (~35 GB with nf4; see [Model precision](#model-precision---precision) for the others) and move to the GPU as they're used, staying there while VRAM use is under the GPU's size minus 5 GB. On a 48 GB+ GPU the whole model ends up resident after the first step, so nothing is re-read per step |
| `--ref-short-edge` | 512 | 1024 | the model sees reference images at higher resolution, which helps identity |
| `--ref-video-short-edge` | 384 | 768 | same for a reference video (DiffSynth's default) |
| `--tile-decode-batch` | 4 | 32 | faster final VAE decode (DiffSynth's default); no quality change |

Set it once, then run the tools as usual:

```python
%env GPU_TYPE=big          # Colab: one cell per session (os.environ["GPU_TYPE"] = "big" also works)
!python infer_ref2va.py --image ref.png --prompt "..."
!python run_batch.py jobs/example.yaml
```

```bash
export GPU_TYPE=huge       # a shell / shell profile on a server
```

On RunPod it is an endpoint environment variable (default `big` there); see [`runpod/README.md`](runpod/README.md).

- **Overrides:** an option given explicitly always wins over the GPU type's defaults, e.g. `--ref-short-edge 2048` with `GPU_TYPE=big`. In `run_batch.py`, jobs can still set `ref_short_edge` etc. The GPU type used is recorded in each generation's `.json` (`gpu_type`).
- **Untested:** `big` and `huge` (`--offload cpu` in particular) haven't been run yet; test one short clip first. `--offload cpu` leaves 5 GB of VRAM headroom for activations.

## Quality: `--quality`

Each sampling step runs the whole model once over the video, so the step count is the main cost lever: more steps means slower, usually better. `--quality` picks one of three settings:

| `--quality` | CLI | request (RunPod) / jobs file | steps | sampling time vs turbo4 |
|---|---|---|---|---|
| `turbo4` (default) | default | default | 4 | 1× |
| `turbo8` | `--quality turbo8` | `"quality": "turbo8"` | 8 | ~2× |
| `full` | `--quality full` | `"quality": "full"` | 30 | ~7× |
| `full`, 50 steps | `--quality full --steps 50` | `"quality": "full", "steps": 50` | 50 | ~12× |

- **turbo4 and turbo8 have a fixed step count.** The [lightx2v turbo LoRAs](https://huggingface.co/lightx2v/Minimax-h3-Turbo) are distilled to finish a video in exactly 4 steps (`…_4step_v1.0…`) or 8 steps (`…_8step_v1.1…`); there are no others. `--quality` picks the file, and `--steps` with a turbo quality is an error. The 8-step file is not downloaded by default: `download_models.py --turbo-steps 4 8`.
- **`full` runs without the turbo LoRA, and its step count is free.** The default is 30, a cheaper choice with slightly less quality than 50 and often hard to tell from it. **50 is the optimum**: DiffSynth-Studio's default and what all its Ref2VA examples use (MiniMax's own docs don't state a number). Other values such as `--steps 40` or `--steps 25` work just as well. Below ~20 quality drops quickly, and very few steps without turbo (e.g. 4) give blurry, broken video.
- **Older spellings still work:** `--no-turbo` means `--quality full`, and `--turbo-steps 8` means `--quality turbo8`. The same goes for `no_turbo` / `turbo_steps` in jobs files and RunPod requests.
- The released weights are CFG-distilled, so `--cfg 1.0` (the default) is right for every tier: one model pass per step.
- **Not yet compared:** only Turbo 4 has been tested with `lora1` and judged visually. Before offering these settings, compare them with the same image and seed (is 8 better than 4? is 50 visibly better than 30?) and check `lora1` at each. Real costs include fixed per-job time (text encoder, reference encoding, video decode), so measure `meta.worker_seconds` on the target GPU instead of scaling by step count.

## Output size: `--size` and `--aspect-ratio`

The output dimensions come from two options. `--size` sets the resolution and `--aspect-ratio` the shape. Dimensions are width × height:

| `--size` | landscape (default) | portrait | square | status |
|---|---|---|---|---|
| `large` (768p) | 1344×768 | 768×1344 | 768×768 | the model's and the turbo LoRA's native resolution; 2.6× the pixels of medium, big GPU only (`GPU_TYPE=big` or `huge`); not tested yet |
| `medium` (480p, default) | 832×480 | 480×832 | 480×480 | what all of DiffSynth's Ref2VA examples use; all 3 shapes tested, clean |
| `small` (320p) | 544×320 | 320×544 | 320×320 | experimental (below the training resolution); all 3 shapes tested, clean |

**`--aspect-ratio image`** takes the shape from the first image instead, at about the size's landscape pixel count, in multiples of 32. Examples at `small`: 480×384 for a 500×412 photo, 352×512 for a 2:3 painting, 672×256 for a 2.6:1 panorama (clamped at 3:1). It's the default for FL2VA with an image ([Mode](#mode-mode-ref2va-or-fl2va)), and it works for Ref2VA too: image 1 decides the shape. Shapes other than the three in the table above haven't been tested yet.

Every shape of a size has the same short side, so a square has about 57% of the pixels of landscape or portrait (cheaper, less detail). All values are multiples of 32 (the model's total downsample). Landscape and portrait are close to 16:9 and 9:16 (832×480 is 1.73:1, 1344×768 is 1.75:1, true 16:9 is 1.78:1); crop afterwards if you need exact 16:9.

```python
!python infer_ref2va.py --size small --image ref.png --prompt "..."
!python infer_ref2va.py --aspect-ratio portrait ...                 # 480×832
!python infer_ref2va.py --size large ...                            # native 768p, big GPU only (GPU_TYPE=big)
!python infer_ref2va.py --height 576 --width 1024 ...              # exact dimensions, overrides both
```

- **Combining:** `--size` and `--aspect-ratio` are independent of `GPU_TYPE`. Explicit options win over all of them, e.g. `--size small --ref-short-edge 768`. In `run_batch.py`, set `size: small` / `aspect_ratio: portrait` per job; in the RunPod API, `"size"` / `"aspect_ratio"`.
- **Speed:** on a T4, one 22-frame landscape clip took 743 s medium and 482 s small (−35%). On a big GPU with the model resident (`GPU_TYPE=big`), compute grows with the pixel count, so the gain should be larger; the text encoder, reference encoding and video decode are fixed costs it doesn't shrink.
- **Tests by shape:** [`docs/TESTS.md`](docs/TESTS.md) has the results of all 3 shapes at small and medium, with previews: all clean. It also covers references of different shapes and sizes.
- **No 160p size:** a `tiny` (160p) size existed until 2026-12-07. It was removed because its square output came out blocky, its portrait had seams, and on a T4 it was only ~10–20% faster than small. For a very small video, generate at small and shrink it afterwards. `--height`/`--width` still allow any size.
- **Quality:** small is coherent but drifted from the reference in the one test so far (the robot's blue chest turned silver in some frames; small text garbled). The model and the turbo LoRA were trained at 768p. For small final videos where fidelity matters, generating at medium and downscaling afterwards is safer. Details in [`docs/TECHNICAL_NOTES.md`](docs/TECHNICAL_NOTES.md) §5.
- **Not covered by the GPU type:** the weights are still the 4-bit NF4 ones; resolution (medium by default; the model was trained at 768p) and the turbo LoRA (`--quality full` for full sampling) are separate choices. See [`docs/TECHNICAL_NOTES.md`](docs/TECHNICAL_NOTES.md) §8.

## Model precision: `--precision`

By default the weights are the 4-bit NF4 ones, the only version that fits a T4. On a bigger server, `--precision` loads more precise weights. These should be closer to the original model's quality. The files for each option are listed in `PRECISIONS` in `download_models.py`, following DiffSynth-Studio's examples.

| `--precision` | weights | download (full / `--pruned`) | notes |
|---|---|---|---|
| `nf4` (default) | 4-bit, [`DiffSynth-Studio/MiniMax-H3-NF4`](https://huggingface.co/DiffSynth-Studio/MiniMax-H3-NF4) | ~34 / ~28 GB | the only one tested so far, and the only one for a T4. All GPU types |
| `int8` | 8-bit integer, [`Comfy-Org/MiniMax-H3`](https://huggingface.co/Comfy-Org/MiniMax-H3) `int8_convrot` | ~72 / ~59 GB | runs fast on most server GPUs (A100, L40S, H100…). `huge`; `big` with `--pruned` only |
| `fp8` | 8-bit float, `Comfy-Org/MiniMax-H3` `fp8_scaled` | – / ~98 GB | **pruned DiT only** (`--pruned` required); text encoder in bf16. Fast only on Ada/Hopper GPUs (L4, L40S, H100); elsewhere the weights are converted to 16-bit at every step. `huge` only |
| `bf16` | full precision, the official [`MiniMaxAI/MiniMax-H3`](https://huggingface.co/MiniMaxAI/MiniMax-H3) | ~144 / ~118 GB | best quality. `huge` only |

```bash
pip install comfy-kitchen                            # int8 and fp8 only
python download_models.py --precision int8           # fetch the weights first
GPU_TYPE=huge python infer_ref2va.py --precision int8 --image ref.png --prompt "..."
GPU_TYPE=big python run_batch.py jobs/example.yaml --precision int8 --pruned   # 48 GB GPU
```

- **Memory:** with `--offload cpu` (the `big`/`huge` default) system RAM must hold all the weights: about the download size. `--offload disk` needs less RAM but streams the weights from disk at every step, which is slow at these sizes.
- **Not the same as `--dtype`.** `--dtype` is the computation precision (bf16 by default). `--precision` is how the weights are stored.
- **Untested:** only `nf4` has been run. Before using the others, generate one short clip and check that the log shows `N tensors are patched by LoRA` for the turbo LoRA and `lora1`. Applying LoRAs on int8 and fp8 layers hasn't been verified.
- In RunPod, set `PRECISION` on the endpoint ([`runpod/README.md`](runpod/README.md)).

## LoRA compatibility

- The LoRA must be trained for **Ref2VA**. FL2VA LoRAs don't match.
- **Supported key formats:** native/ComfyUI (`diffusion_model.blocks.N.…`), DiffSynth/PEFT, and lightx2v diffusers (`transformer_blocks.N.attn.to_q…`).
- **Check the log:** it should show `N tensors are patched by LoRA`. `0` means the key format isn't recognized.
