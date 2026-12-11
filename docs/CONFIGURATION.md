# Machine configuration and tuning

The [README](../README.md#generation-options) covers the generation options: what video you get. This file covers the rest:
- **machine settings**, set once per machine: the mode, the GPU type, which weights to load;
- **tuning options**, for memory, resolution and the sampler.

The defaults suit normal use. Change these to fit a new machine, to fine-tune, or to troubleshoot. *Why* each default is what it is (the T4 workarounds, the turbo-LoRA fix) is in [`TECHNICAL_NOTES.md`](TECHNICAL_NOTES.md).

## Where settings come from

For each option, the first of these that applies wins:
1. the option given explicitly: `--ref-short-edge 768`, `ref_short_edge: 768` in a jobs file, `"ref_short_edge": 768` in a RunPod request;
2. the mode's default (only `--flow-shift`: see [Sampling options](#sampling-options));
3. the GPU type's default ([`GPU_TYPE`](#gpu-types-gpu_type));
4. the built-in default (`python infer.py --help`).

Every value used, plus `mode` and `gpu_type`, is recorded in each video's `.json`.

| setting | command line | jobs file (`run_batch.py`) | RunPod |
|---|---|---|---|
| `MODE`, `GPU_TYPE` | environment variables | environment variables | endpoint environment variables |
| `--precision`, `--pruned`, `--offload`, `--dtype`, `--attention` (fixed when the models load) | options | `run_batch.py` command line, for the whole batch | endpoint environment variables (`PRECISION`, `PRUNED`, …; see [`runpod/DEPLOY.md`](../runpod/DEPLOY.md#3-create-the-endpoint)) |
| every other option | options | job keys | request keys |

## Mode: `MODE`

`ref2va` (default) or `fl2va`; what each does is in the [README](../README.md#modes-ref2va-and-fl2va). Set it once per machine:

```python
%env MODE=fl2va            # Colab, before downloading or generating
```
```bash
export MODE=fl2va          # a shell
```

- **Files:** each mode has its own DiT (17 GB NF4, 10.5 GB pruned; same sizes for every precision), processor and turbo LoRAs. With NF4 the text encoder and VAEs are shared, so adding the second mode downloads ~17 GB more. With the other precisions the official text encoder and VAEs are per mode too. The file tables are in `download_models.py` (`_precisions`, `TURBO_FILES`).
- **Defaults that differ in FL2VA:** `--flow-shift` 6 with a turbo quality; `--aspect-ratio image` when there's an image. `--ref-short-edge` doesn't apply.
- **Why one mode per machine:** two DiTs would double the memory needed; see [`TECHNICAL_NOTES.md`](TECHNICAL_NOTES.md) §9.

## GPU types: `GPU_TYPE`

`GPU_TYPE` describes the machine: `t4` (default), `big` or `huge`. It sets memory-related defaults and limits which weights can be loaded, so a combination that can't fit fails in seconds instead of running out of memory later.

| `GPU_TYPE` | for | `--precision` allowed |
|---|---|---|
| `t4` (default) | free Colab T4: 15 GB GPU, 12 GB RAM | `nf4` |
| `big` | 48 GB GPU (A6000, L40S…) with ~64 GB+ RAM | `nf4`; `int8` only with `--pruned` |
| `huge` | 80 GB GPU (A100 80GB, H100…) with 150 GB+ RAM | `nf4`, `int8`, `fp8` (`--pruned` only), `bf16` |

The defaults it sets (the `t4` ones are compromises to fit a T4; [`TECHNICAL_NOTES.md`](TECHNICAL_NOTES.md) §1–2):

| option | `t4` | `big`, `huge` |
|---|---|---|
| `--offload` | disk | cpu |
| `--ref-short-edge` | 512 | 1024 |
| `--ref-video-short-edge` | 384 | 768 |
| `--tile-decode-batch` | 4 | 32 |

```python
%env GPU_TYPE=big          # Colab: once per session
!python infer.py --image ref.png --prompt "..."
```
```bash
export GPU_TYPE=huge       # a shell / shell profile on a server
```

- On RunPod the default is `big`.
- The tables are `GPU_TYPES` in `infer.py`. A refused combination says which GPU type allows it.
- **Untested:** `big` and `huge` haven't been run yet; try one short clip first.

## Weights: precision and pruned

`--precision` picks how the weights are stored. NF4 is the default and the only one that fits a T4; the others should be closer to the original model's quality.

| `--precision` | weights | download (full / `--pruned`) | notes |
|---|---|---|---|
| `nf4` (default) | 4-bit, [`DiffSynth-Studio/MiniMax-H3-NF4`](https://huggingface.co/DiffSynth-Studio/MiniMax-H3-NF4) | ~34 / ~28 GB | the only one tested; all GPU types |
| `int8` | 8-bit integer, [`Comfy-Org/MiniMax-H3`](https://huggingface.co/Comfy-Org/MiniMax-H3) `int8_convrot` | ~72 / ~59 GB | fast on most server GPUs. `huge`; `big` with `--pruned` |
| `fp8` | 8-bit float, `Comfy-Org/MiniMax-H3` `fp8_scaled` | – / ~98 GB | pruned DiT only; text encoder in bf16. Fast only on Ada/Hopper (L4, L40S, H100); elsewhere converted to 16-bit at every step. `huge` only |
| `bf16` | full precision, the official [`MiniMaxAI/MiniMax-H3`](https://huggingface.co/MiniMaxAI/MiniMax-H3) | ~144 / ~118 GB | `huge` only |

`--pruned` uses the ~20B AdaLN-pruned DiT: a smaller download and less memory.

```bash
pip install comfy-kitchen                            # int8 and fp8 only
python download_models.py --precision int8           # download with the same --precision / --pruned
GPU_TYPE=huge python infer.py --precision int8 --image ref.png --prompt "..."
GPU_TYPE=big python run_batch.py jobs/example.yaml --precision int8 --pruned
```

- **Memory:** with `--offload cpu` (the `big`/`huge` default), system RAM must hold all the weights: about the download size.
- **Not the same as `--dtype`,** which is the computation precision.
- **Untested:** only `nf4` has been run. With the others, check that the log shows `N tensors are patched by LoRA` for the turbo LoRA and `lora1`: LoRAs on int8/fp8 layers haven't been verified.

## Memory and resolution options

| option | default | what it does |
|---|---|---|
| `--offload disk\|cpu\|gpu` | t4: disk, big/huge: cpu | `disk` streams the weights from disk to the GPU at every step (fits 12 GB RAM, slow). `cpu` loads them into system RAM and moves each model to the GPU for the stage that uses it, and back afterwards: ~30–40 s per video on an A40. `gpu` keeps every model on the GPU: same videos, ~25–45 s faster per video on an A40, less system RAM. Needs the weights (~34 GB with nf4) plus working memory in VRAM: ~42 GB at large on an A40, which fits a 48 GB GPU, not less; see [`TESTS.md`](TESTS.md) round 4 |
| `--dtype bf16\|fp16` | bf16 | computation precision. The T4 emulates bf16; fp16 may overflow into NaN / black frames |
| `--attention` | DiffSynth's choice | attention backend: `torch`, `xformers`, `sage_attention`, … |
| `--ref-short-edge` | t4: 512, big/huge: 1024 | Ref2VA reference images are resized to this short edge. Higher helps identity; DiffSynth's 2048 runs out of memory on a T4 |
| `--ref-video-short-edge` | t4: 384, big/huge: 768 | the same for a reference video |
| `--tile-decode-batch` | t4: 4, big/huge: 32 | VAE decode tiles per batch: faster with more, no quality change. 32 runs out of memory on a T4 |
| `--tile-size` | 256 | VAE decode tile size |

## Sampling options

| option | default | what it does |
|---|---|---|
| `--cfg` | 1.0 | CFG scale. The released weights are CFG-distilled and the turbo LoRAs expect 1.0: one model pass per step |
| `--negative-prompt` | " " | only used when `--cfg` isn't 1.0 |
| `--flow-shift` | 12; FL2VA with a turbo quality: 6 | from LightX2V's Ref2VA 4-step config and DiffSynth's FL2VA-Turbo example ([`TECHNICAL_NOTES.md`](TECHNICAL_NOTES.md) §3, §9) |
| `--turbo-strength` | 1.0 | strength of the turbo LoRA |
| `--no-lora-alpha` | off | ignore a LoRA's alpha metadata, DiffSynth's own behaviour (makes the turbo LoRA 16× too strong; §3) |

## LoRAs

A `--lora` spec (or a list item in a jobs file / request) is one of:
- `path/to/file.safetensors[:strength]`: a local file;
- `name.safetensors[:strength]`: a file in `LORA_DIR` (default `./loras`; `/runpod-volume/loras` on RunPod);
- `repo_id:file.safetensors[:strength]`: a file in a Hugging Face repo, downloaded on first use into `models/<repo_id>/`. On RunPod downloads are off, so the file must already be there on the volume.

The default is `DEFAULT_LORAS` in `infer.py` (`lora1.safetensors:1.0`).

- **Key formats:** native/ComfyUI (`diffusion_model.blocks.N.…`), DiffSynth/PEFT, and lightx2v diffusers (`transformer_blocks.N.attn.to_q…`). The log line `N tensors are patched by LoRA` confirms a LoRA loaded; `0` means its format wasn't recognised.
- **Alpha:** an `alpha` stored in the safetensors metadata is applied as `alpha/rank` (DiffSynth ignores it; §3). LoRAs with alpha tensors or none at all get the strength you pass.
- **Hot-loaded:** LoRAs are applied at runtime next to the quantized layers, not merged, so switching LoRAs between jobs doesn't reload the model. Each LoRA adds a little time per step (`lora1`: ~6%).

## Environment variables

| variable | default | |
|---|---|---|
| `MODE` | `ref2va` | [Mode](#mode-mode) |
| `GPU_TYPE` | `t4` | [GPU types](#gpu-types-gpu_type) |
| `LORA_DIR` | `./loras` | where LoRA names are looked up |
| `DIFFSYNTH_MODEL_BASE_PATH` | `./models` | where the weights are (and are downloaded to) |
| `HF_TOKEN` | none | optional Hugging Face token, avoids rate limits (in Colab, also read from the `HF_TOKEN` secret) |
| `DIFFSYNTH_SKIP_DOWNLOAD` | unset (`true` on RunPod) | `true`: a missing weights file fails instead of downloading |

`infer.py` also sets `DIFFSYNTH_DOWNLOAD_SOURCE=huggingface` and `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` unless they're already set. The RunPod worker's own variables are in [`runpod/DEPLOY.md`](../runpod/DEPLOY.md#3-create-the-endpoint).

## Performance

Measured T4 timings are in [`TECHNICAL_NOTES.md`](TECHNICAL_NOTES.md) §8, and per-job times in [`TESTS.md`](TESTS.md). Timings on a RunPod A40 (`GPU_TYPE=big`), by length, size and quality, with `--offload cpu` and `gpu`, are in [`TESTS.md`](TESTS.md) round 4.
