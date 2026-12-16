# Image generation

Text → image with **Wan 2.2 T2V-A14B** and LoRAs, on a free Colab **T4** or a 48 GB GPU, as command-line tools or as a RunPod serverless API. Separate from the video generation at the repo root: its own code, models, LoRAs, Docker image and endpoint. The webapp doesn't use it yet.

| document | for |
|---|---|
| **README.md** (this file) | making images: setup, options, the tools, what was tested |
| [`runpod/README.md`](runpod/README.md) | calling the RunPod API |
| [`runpod/DEPLOY.md`](runpod/DEPLOY.md) | deploying the RunPod endpoint, with the settings recommended for it |

## How it works

Wan 2.2 T2V-A14B is a video model with two 14B "experts": a **high-noise** one for the first steps (layout, motion) and a **low-noise** one for the rest (detail). For a single frame, the **low-noise expert alone**, run from pure noise, gives clean images at half the memory, so it is the only one loaded. LoRAs for it are the `LOW` files (`…_LOW.safetensors`, `…low_noise…`); `HIGH` files are not used.

It runs diffusers' `WanPipeline` with `num_frames=1`:

| part | T4 (`GPU_TYPE=t4`) | 48 GB GPU (`GPU_TYPE=big`) |
|---|---|---|
| transformer (low-noise expert) | GGUF **q4** (Q4_K_M, 9.7 GB), fp16 | GGUF **q8** (Q8_0, 15.4 GB) by default, bf16; or q4, or **fp16** (the original weights, 28.6 GB) |
| text encoder (UMT5-XXL) | 4-bit, loaded to encode the prompts, then freed | bf16, kept on the GPU |
| VAE | fp32, decodes in tiles | fp32 |
| GPU memory | ~10–14 GB | ~28 GB with q8, ~41 GB with fp16 |

Files: [`download_models.py`](download_models.py) has the table of repos and files.

## Setup (Colab, once per runtime)

```python
from google.colab import drive; drive.mount('/content/drive')
!git clone https://github.com/rtous/natural.git /content/natural
%cd /content/natural/image_generation
!pip install -q gguf bitsandbytes
!python download_models.py          # ~22 GB into ./models (about 10 min)
# your LoRA(s): copy them into ./loras
!mkdir -p loras && cp /content/drive/MyDrive/natural_work/image_generation/T2V_14B_LOW.safetensors loras/
```

- `infer.py` and `run_batch.py` also download missing model files themselves.
- The default LoRA is `T2V_14B_LOW.safetensors` at strength 1.0 (`DEFAULT_LORAS` in `infer.py`). If it isn't in `loras/`, generation stops at once and says so; `--no-lora` runs without it.
- A Hugging Face token is optional but avoids rate limits: a Colab secret named `HF_TOKEN`, or the `HF_TOKEN` environment variable.

## Quick start

```python
%cd /content/natural/image_generation
!python infer.py --prompt "A red fox sitting in fresh snow at dawn, soft golden light, wildlife photo" \
    --output /content/drive/MyDrive/natural_work/image_generation/outputs/fox.png
```

This makes an 832×480 image with the default LoRA, 30 steps, in about 4 minutes on a T4 (plus ~2 min loading). Common changes:

- much faster: `--quality turbo4` (4 steps, ~20 s on a T4);
- a portrait or square image: `--aspect-ratio portrait`, `--aspect-ratio square`;
- 720p: `--size large`;
- another LoRA or strength, or none: `--lora my_lora.safetensors:0.8`, `--no-lora`;
- a variation: `--seed 7`.

For several images, use [`run_batch.py`](#run_batchpy-many-images-with-one-model-load): it loads the models once.

## Generation options

The same everywhere: `--size large` on the command line, `size: large` in a jobs file, `"size": "large"` in a RunPod request.

| option | default | what it does |
|---|---|---|
| `--prompt` | required | the image, described in English (or Chinese); a trigger word if your LoRA has one |
| `--negative-prompt` | blurry, low quality, … | what to avoid; only used with CFG > 1 (`quality` full) |
| `--quality full\|turbo4` | full | full: 30 steps with CFG 4. turbo4: lightx2v's 4-step LoRA, CFG 1, ~13× faster, a bit smoother (less skin detail) |
| `--steps` | 30 | only with `full` |
| `--size large\|medium` | medium | 720p or 480p, see below |
| `--aspect-ratio landscape\|portrait\|square` | landscape | |
| `--lora NAME[:strength]` / `--no-lora` | `T2V_14B_LOW.safetensors:1.0` | repeatable; a file in `loras/` (`LORA_DIR`) or a path. Giving `--lora` replaces the default |
| `--seed` | 42 | same settings + same seed = same image |
| `--output` | `outputs/image.png` | a `.json` with every setting and the timing is written next to it |
| `--height`, `--width` | from size and shape | exact dimensions instead (both, multiples of 16) |
| `--cfg`, `--flow-shift`, `--turbo-strength` | from `--quality` | tuning: full uses CFG 4, shift 3 (UniPC); turbo4 CFG 1, shift 5 (Euler) |

| `--size` | landscape | portrait | square |
|---|---|---|---|
| `large` (720p, Wan's native) | 1280×720 | 720×1280 | 960×960 |
| `medium` (480p) | 832×480 | 480×832 | 640×640 |

Machine options, fixed per machine or batch: `GPU_TYPE` (environment variable: `t4` by default, `big` for a 48 GB GPU), `--precision` and `--dtype` (defaults from `GPU_TYPE`).

## Tools

### `infer.py`: one image

```python
!python infer.py --prompt "..." --output outputs/test.png
!python infer.py --help
```

### `run_batch.py`: many images with one model load

Start from [`jobs/example.yaml`](jobs/example.yaml):

```python
!python run_batch.py jobs/example.yaml --dry-run      # list the jobs
!python run_batch.py jobs/example.yaml                # run them
!python run_batch.py jobs/example.yaml --only fox     # only jobs whose name contains "fox"
!python run_batch.py jobs/example.yaml --force        # re-run jobs that already have a PNG
```

- `sweep:` makes one job per combination (e.g. LoRA strengths × seeds).
- Jobs that already have a PNG are skipped, so after a crash run the same command again.
- Each finished job is copied to Drive, `natural_work/image_generation/outputs/<batch>/` (`--no-drive` to skip), and logged in `results.md`.
- On a T4, every prompt is encoded first: the text encoder is loaded once per batch.

## Status

Tested on a Colab T4, 2026-12-16 ([`jobs/tests/t1_basics.yaml`](jobs/tests/t1_basics.yaml); images on Drive, `natural_work/image_generation/outputs/t1_basics/`):

| job | time (T4) | result |
|---|---|---|
| medium, full (30 steps), LoRA | 248 s | clean, detailed; identical to the first experiment with the same settings |
| medium, turbo4, no LoRA | 18 s | clean; smoother skin than full |
| medium, turbo4, LoRA | 20 s | clean; the LoRA changes the face as with full |
| large (1280×720), turbo4, LoRA | 40 s | clean. Ran out of memory in the VAE decode until tiling was turned on for `GPU_TYPE=t4` |

Plus: loading takes ~2 min on a T4 (text encoder 49 s, transformer 55 s). The RunPod handler ran end to end in the RunPod SDK's local test mode on the T4 (`offline=True`, base64 output).

The LoRA `T2V_14B_LOW.safetensors` (rank 32, ComfyUI keys `diffusion_model.blocks.N…`) loads into diffusers and visibly changes the images. What it's meant for (a subject, a style, a trigger word) hasn't been tested.

Not tested yet:
- **`GPU_TYPE=big`** (any 48 GB GPU), precision **q8** and **fp16**, and the Docker image. q8 is the same code as the tested q4, with another file. fp16 is loaded from a ComfyUI single file, a path never run.
- `full` at large, and the quality of turbo4 against full on more prompts.
- The endpoint itself (not deployed yet): timings and cost on an A40.
