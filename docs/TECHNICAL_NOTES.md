# Technical notes: what differs from a straightforward run

A "straightforward" MiniMax H3 Ref2VA + LoRA run would be one of these:
- the official BF16 weights (`MiniMaxAI/MiniMax-H3`) on a 48–80 GB GPU;
- DiffSynth-Studio's example scripts with their defaults, loading a LoRA with `pipe.load_lora(pipe.dit, path)`.

Neither works on a Colab T4 (15 GB VRAM, 12 GB RAM, Turing, no native bf16). This file lists every change needed to make it work, why each one is needed, and how it was verified. The dated story is in `natural_work/PROGRESS.md` on Drive.

Everything below is applied automatically by `infer.py` / `run_batch.py`. How to use the options mentioned here is in the [README](../README.md) (generation options) and [`CONFIGURATION.md`](CONFIGURATION.md) (machine settings and tuning); test results are in [`TESTS.md`](TESTS.md).

---

## 1. Fitting a 33B model + 32B text encoder into 15 GB VRAM / 12 GB RAM

| change | straightforward | here | why |
|---|---|---|---|
| Weights | official BF16 (~130 GB) | `DiffSynth-Studio/MiniMax-H3-NF4` (DiT 17 GB, text encoder 15 GB, VAEs ~1.9 GB) | 4-bit NF4 is the only published variant small enough. |
| Offload | weights in VRAM or CPU RAM | every `*_device`/`*_dtype` = `"disk"`, `vram_limit=0` | Even NF4 (~34 GB) doesn't fit in 12 GB RAM. Weights are streamed layer by layer from the local disk straight to the GPU. |
| Extra packages | `pip install -e DiffSynth-Studio` | plus `bitsandbytes` and `av` | NF4 loading needs `bitsandbytes`, which DiffSynth's base install doesn't include. Writing the mp4 needs `av`. Both failures only show up late, after loading, or after a 10-min generation. The script now imports the writer at startup so a missing `av` fails in seconds. |
| Download source | ModelScope (DiffSynth default) | `DIFFSYNTH_DOWNLOAD_SOURCE=huggingface` | Faster from Colab. |
| Allocator | default | `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` | Reduces fragmentation-related OOMs. |

**Verification:** a pure-PyTorch NF4 decoder was compared with bitsandbytes' CUDA kernel on the T4 (relative difference 0.0016). An NF4 layer under disk offload was compared with a direct reference (error 0.0024, the same as a plain bf16 matmul). Quantization, offload and emulated bf16 are therefore numerically fine.

## 2. Out-of-memory fixes specific to the T4

| change | DiffSynth default | here | why |
|---|---|---|---|
| Reference image size (`--ref-short-edge`) | 2048 px short edge | 512 | References are upscaled to 2048² (~16k patches). The Qwen3-VL vision encoder's attention then needs a 16k×16k matrix, a 16 GB allocation, because the T4 has no flash or memory-efficient SDPA kernel for bf16 and falls back to the math kernel. Use ~1024 on bigger GPUs. |
| Reference video size (`--ref-video-short-edge`) | 768 | 384 | Same reason, untested at 768. |
| VAE decode batch (`--tile-decode-batch`) | 32 tiles | 4 | At 480×832, decoding 32 tiles at once ran out of memory in the VAE's attention after a full 8-minute sampling run. |

## 3. The key fix for the turbo LoRA: alpha stored in metadata (16× too strong)

**Symptom:** the pipeline ran end to end, but every video was grey, low-contrast mush. The generated latents had a per-channel std of ≈0.13, versus ≈1.0 for real images: the sampler collapsed to the "average" latent.

**Cause:** the lightx2v turbo LoRA (`minimax_h3_ref2v_turbo_4step_v1.0_768p_bf16.safetensors`, rank 128) stores `alpha = 8` in the **safetensors metadata**, not as `*.alpha` tensors.
- LightX2V, the LoRA's authors, merge it as `W + (alpha/rank) · strength · B·A`, i.e. a scale of **8/128 = 0.0625** (`lightx2v/models/networks/minimax_h3/lora.py`).
- DiffSynth's `GeneralLoRALoader` only honours alpha **tensors**. It ignores metadata and applies `B·A` at scale 1.0, which is **16× too strong**.

**Fix:** `lora_metadata_scale()` reads `alpha` from the metadata, divides by the rank, and passes `alpha = strength × alpha/rank` to `pipe.load_lora`. The log shows it:
```
Loading LoRA minimax_h3_ref2v_turbo_4step_v1.0_768p_bf16.safetensors: strength=1.0, metadata alpha/rank scale=0.0625 -> 0.0625
```
LoRAs with alpha tensors, or with no alpha at all, get a scale of 1.0, which is DiffSynth's normal behaviour. `--no-lora-alpha` restores DiffSynth's original behaviour for comparison.

**Sampler settings:** these come from LightX2V's official Ref2VA 4-step config (`configs/minimax_h3/distill/4steps/minimax_h3_ref2av_4step.json`):
- `video_flow_shift = 12.0`, `audio_flow_shift = 3.0`, no CFG (`cfg = 1.0`), 4 steps.
- DiffSynth's turbo example (for FL2VA) uses `flow_shift = 6.0`; that is not what the Ref2VA LoRA was trained for, but it is the FL2VA default (§9).

**Verification:** after the fix, run 7 produced a recognisable, talking astronaut with latent std ≈0.9.

**Ruled out along the way:**
- the video VAE (an encode/decode round-trip of a real image is clean);
- NF4 and offload (see §1);
- the attention backend (plain torch SDPA);
- DiffSynth's q/k/v LoRA re-interleaving for the fused `qkv_proj`, which was checked and is correct.

## 4. Frame count: 22 is the real minimum

- H3 accepts 17k+5 frames, so 5 looks like the minimum. 5 frames **samples** fine.
- However, the video VAE's chunked temporal decoder needs ≥3 latent frames (`tokens_chunk_size − token_drop + 1`), and 5 frames gives only 2.
- With 2 latent frames, `decode_temporal` computes zero chunks and returns `None` (`AttributeError: 'NoneType' object has no attribute 'float'`).
- The script now raises the count to **22**.
- `--from-latents` used to pad such short latents so old 5-frame samples could be decoded; that was removed on 2026-12-09, since every sample now has at least 22 frames.

## 5. Resolution

- The default is 480p (`--size medium`, 832×480), as in DiffSynth's examples; the model and the turbo LoRA were trained at 768p (`--size large`, big GPUs only).
- The total spatial downsample is 32× (VAE 16 × DiT patch 2), so 480×832 is a 15×26 token grid.
- 320×576 was tried *before* the LoRA alpha fix and gave mush, but that was caused by the alpha bug.
- **Small-size test (after the fix), 2026-12-04.** The presets were renamed afterwards: `normal`→`--size medium`, `tiny`→`small`, `nano`→`tiny` (later removed), `hd`→`large`. The table keeps the names used at the time.
- **`--preset tiny` test:** robot reference (`example_image_prep.png`), prompt "robot moves", seed 42, turbo + `lora1`, 22 frames, T4.

  | canvas | refs | time | result |
  |---|---|---|---|
  | 832×480 (normal) | 512 px | 743 s | sharp, faithful to the reference |
  | 544×320 (tiny) | 384 px | 482 s (−35%) | coherent, no mush; the chest panel is silver in the first and middle frames and blue (as in the reference) in the last; logos and small text garbled |
  | 288×160 (nano) | 384 px | 391 s (−47%) | recognisably the blue robot with the right colours, but the shapes are mangled (helmet, arms, legs), the neighbouring silver robot dissolves, and there is almost no motion |

  Per sampling step: ~123 s (normal), ~91 s (tiny), ~75 s (nano). On a T4 most of a step is the fixed cost of streaming the DiT from disk, so going below nano would save little there.

  Conclusion: small canvases work technically, but fidelity to the reference drops, sharply at nano. One seed only. Later (tests2, 2026-12-08), at the 544×320 canvas, 512-px references were as fast as 384 px and closer to the reference, so the small size no longer lowers the reference size: `--ref-short-edge` depends only on `GPU_TYPE`.
- **Aspect-ratio tests, 2026-12-07** (details in [`TESTS.md`](TESTS.md)): with the current size names, small and medium are clean in all 3 shapes (landscape, portrait and square). At tiny, square (160×160) was broken with any reference, and portrait showed faint vertical seams, so the tiny size was removed.
- **Speed on big GPUs (corrected 2026-12-11):** with `--offload cpu`, DiffSynth moves each layer to the GPU on first use and keeps it there while VRAM use is under `vram_limit` (GPU size − 5 GB; `diffsynth/core/vram/layers.py`, `AutoWrappedModule.forward`), but only *within a stage*. Between stages, `load_models_to_device()` (`diffsynth/diffusion/base_pipeline.py`) offloads every model the next stage doesn't use and empties the CUDA cache. So the text encoder, DiT and VAE travel between RAM and GPU at every request: ~30–40 s per video on an A40, whatever the length or size ([`TESTS.md`](TESTS.md) round 4). The earlier claim here, that the whole NF4 model ends up resident on a 48 GB GPU, was wrong. `--offload gpu` sets every device in the VRAM config to `cuda`, so those moves do nothing; VRAM management stays enabled because LoRA hot-loading requires it (`load_lora(hotload=...)`).

## 6. Not losing work on Colab

- **Per-step latents:** after every sampling step, `pipe.step` is wrapped to save the video and audio latents to `<output>.latents.pt`. `--from-latents` re-runs only the VAE decode, which saved run 8 after its decode crashed.
- **Raw fallback:** if writing the mp4 fails, the raw frames and audio are saved to `<output>.raw.pt`.
- **Drive sync:** `run_batch.py` copies every finished job to Drive and skips jobs that already have an mp4, so re-running the same command resumes a batch.

## 7. Using `lora1.safetensors` (the user's LoRA)

**Default since 2026-12-08:** `lora1.safetensors:1.0` is applied when no `--lora` is given (`DEFAULT_LORAS` in `infer.py`, looked up in `LORA_DIR`, default `./loras`). `--lora` replaces it and `--no-lora` / `lora: []` removes it. A missing file stops before the models load. Test rounds 1–2 in [`TESTS.md`](TESTS.md) ran without it (their jobs files say `lora: []`); round 3 (FL2VA) ran with it.

**What it is:**
- Native MiniMax/ComfyUI key layout (`diffusion_model.blocks.N.attn.qkv_proj`, `attn.out_proj`, `mlp.fc1/fc2`, plus `audio_patch_proj` and `final_layer.audio_out`), 420 tensors, rank 16.
- It has no alpha (tensor or metadata) and no metadata at all, so the trigger word and base variant are unknown. It is assumed to be **Ref2VA**.

**What was needed:** nothing special beyond §1–§6.
- DiffSynth's `GeneralLoRALoader` strips the `diffusion_model.` prefix.
- The keys already target the fused `qkv_proj`, so no q/k/v conversion is involved.
- With no alpha, the scale is 1.0 (the strength you pass).
- Because the DiT is NF4, the LoRA is **hot-loaded**, i.e. applied at runtime next to the quantized layer rather than fused into it. The log shows `210 tensors are patched by LoRA`.

**Verified (run 9, via `run_batch.py jobs/example.yaml --only rocket`):** `lora1` + turbo, rocket image, 22 frames gives a coherent lift-off (flame, smoke, a loud roar in the audio) in 643 s. That shows `lora1` loads and doesn't break generation. It does *not* show what `lora1` changes: that needs the same job without `lora1` (see the `coffee_sweep` example) and a prompt that uses its intended trigger or content.

**Stacking with the turbo LoRA:** `--lora loras/lora1.safetensors:1.0` with turbo on loads both (208 + 210 layers) and adds ~6% per step (≈123 s vs ≈116 s at 22 frames). Whether `lora1` behaves as intended at 4 steps is an open question. A LoRA trained for full-step sampling can be weakened or altered by a distillation LoRA. If in doubt, compare with `quality: full` (no turbo, 30 steps, ≈40 min on a T4).

## 8. Performance on a T4 (480×832, bf16 emulated, disk offload)

| setup | per step | clip |
|---|---|---|
| turbo 4-step, 22 frames | ~116 s | ~10 min |
| turbo + lora1, 22 frames | ~123 s | ~11 min |
| no LoRA, 5 frames, 30 steps | ~76 s | ~40 min |

- The step time is mostly fixed cost (streaming and dequantizing the 17 GB DiT), so fewer frames help little.
- On an L4, A100 or G4 with a High-RAM runtime, set `GPU_TYPE=big` (or `huge` on an 80 GB GPU with 150 GB+ RAM): it sets `--offload cpu`, `--ref-short-edge 1024`, `--ref-video-short-edge 768` and `--tile-decode-batch 32` ([`CONFIGURATION.md`](CONFIGURATION.md#gpu-types-gpu_type)). Measured on a RunPod A40 in [`TESTS.md`](TESTS.md) round 4: ~1 min per turbo4 medium video instead of ~11.
- **T4 compromises `GPU_TYPE=big` doesn't change by itself** (each is a separate choice):
  - **NF4 weights (4-bit):** the default on every GPU type. `--precision int8|fp8|bf16` loads more precise weights on `big`/`huge`; NF4 was checked to compute correctly, but its output hasn't been compared with them.
  - **Resolution:** medium (480p) by default; `--size large` is the model's native 768p.
  - **Turbo LoRA:** on by default for speed; `--quality full` is affordable on a fast GPU (see §7 on stacking with `lora1`).
  - **bf16 emulation:** a T4 limitation only; newer GPUs run bf16 natively with no setting change.

## 9. FL2VA mode (`MODE=fl2va`): what was checked before running it

FL2VA (first/last frame → video + audio) was added as a second mode on 2026-12-08 and first run on 2026-12-09 ([`TESTS.md`](TESTS.md) round 3). The code follows DiffSynth-Studio's examples (`examples/minimax_h3/model_inference/MiniMax-H3-NF4-FL2VA.py`, `MiniMax-H3-FL2VA-Turbo.py`, at the pinned commit `59e064d`). Checked so far, without a GPU:

- **Files** (Hugging Face listings, 2026-12-08): every Ref2VA file has an FL2VA twin with the same size, named with `fl2va` instead of `ref2va` (NF4 and Comfy-Org repos) or under `FL2VA/` instead of `Ref2VA/` (official repo): DiT 17.2 GB NF4 / 10.5 GB pruned, 34 / 21 GB int8, 21 GB fp8 (pruned), 66 / 40 GB bf16. The NF4 text encoder and VAEs (and the Comfy int8 text encoder) are shared by both modes. The processor is `FL2VA/processor/`. `download_models.py` builds both tables from one template (`_precisions`).
- **Turbo LoRAs** (`lightx2v/Minimax-h3-Turbo`): `minimax_h3_fl2v_turbo_4step_v1.0_768p_bf16` (the one DiffSynth's FL2VA-Turbo example uses; v1.1–v1.3 also exist, untested) and `minimax_h3_fl2v_turbo_8step_v1.2_768p_bf16` (the newest 8-step). Their alpha metadata is applied as for Ref2VA (§3).
- **Sampling settings:** DiffSynth's FL2VA-Turbo example uses `flow_shift=6.0` with 4 steps, so that is the default for FL2VA with a turbo quality. Full sampling keeps 12 (DiffSynth's default, used by its non-turbo FL2VA examples). CFG stays 1.0.
- **Frames:** the pipeline resizes each keyframe to exactly the output's width × height without keeping its proportions (`MiniMaxH3Unit_KeyframeEncoder`, `img.resize((width, height))`); the output size never comes from the frame. So `infer.py` fits the frames to the output's shape first. Round 3 showed that padding (`pad_to_aspect`) becomes bars in every frame. So since 2026-12-09 the default is `--aspect-ratio image`: the output takes the first frame's shape (`dims_from_image`: about the size's landscape pixel count, multiples of 32, ratio clamped to 3:1), and the frames are center-cropped (`crop_to_aspect`) by the rounding only. An explicit landscape/portrait/square still pads. Keyframe indices are `[0]` (first frame) or `[0, -1]` (first and last). The prompt template labels them `<Picture 1>`, `<Picture 2>` (`presentation_fl2va`). With no keyframes the same DiT does text → video.
- **Same architecture, different weights:** the Ref2VA and FL2VA NF4 DiTs have identical tensor names and shapes (1830 tensors; only the NF4 quantization metadata differs). A sample of unquantized weights (norms, AdaLN biases, `audio_patch_proj`, `final_layer`) differs by 0.5–4% (cosine similarity 0.9993–1.0000): two fine-tunes of one base model.
- **`lora1` on FL2VA:** it targets those identical layers (`blocks.N.attn.qkv_proj/out_proj`, `mlp.fc1/fc2`, `audio_patch_proj`, `final_layer`, `token_refiner`), so it will load without errors. Whether its effect carries over is unknown: LoRAs often transfer between sibling fine-tunes, usually somewhat weaker or changed. **Test before relying on it:** the same first frame and prompt on FL2VA with and without `lora1`, compared with its effect on Ref2VA. Round 3 ran FL2VA with lora1 only (210 tensors patched, clean videos), so this comparison is still open.
- **One mode per machine:** two DiTs would double system RAM with `--offload cpu`, and DiffSynth keeps layers resident in VRAM, so mixing modes in one process would need explicit eviction. Instead `MODE` is fixed per machine (Colab session, shell, RunPod endpoint), like `GPU_TYPE`.
