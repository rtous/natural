# Tests

Rounds 1–3 ran on a free Colab T4; rounds 4 and 5 on a RunPod A40 pod.

What the tests established so far (details and previews below):
- **Ref2VA, small and medium, all 3 shapes:** clean. A 160p size was broken and was removed (round 1).
- **References:** any shape and size works, and two references combine well (round 1). 512-px references are as fast as 384 px and more faithful (round 2).
- **Composition:** passed whole, a reference keeps its framing only when its shape matches the video's; padded, the framing is kept and the borders show in the video (round 2). Hence `--match-composition` (default) and `--aspect-ratio image`.
- **FL2VA:** works at the same speed as Ref2VA; frame 0 is the image exactly. Padding a frame gives bars in every frame, hence `--aspect-ratio image` as FL2VA's default (round 3).
- **A40 (RunPod), `GPU_TYPE=big`:** small, medium and large all run, turbo4/turbo8/full. Timings for pricing are in round 4. The default `--offload cpu` loses ~25–45 s per video moving models between RAM and GPU; `--offload gpu` avoids it, with identical videos: a turbo4 small 2.3 s video takes 23 s instead of 50 s (round 4).
- **Prompts:** to replace a person in a video or copy a movement, MiniMax's official format with a description of each file; a loose prompt makes the model ignore one of them (round 5).
- **Open:** `lora1`'s effect on the look (round 5 only compared which references are used), the visual quality of `turbo8`/`full`/large vs `turbo4`/medium.

Option names below are the ones used at the time of each round; later renames are noted where they matter.

Five rounds:
1. [Size, aspect-ratio and reference tests, 2026-12-07](#round-1-size-aspect-ratio-and-reference-tests-2026-12-07)
2. [Reference size 512 and padding references (`--match-composition`), 2026-12-08](#round-2-reference-size-512-and-padding-references-2026-12-08)
3. [First FL2VA runs, with lora1, 2026-12-09](#round-3-first-fl2va-runs-with-lora1-2026-12-09)
4. [Timing on a RunPod A40, for pricing, 2026-12-11](#round-4-timing-on-a-runpod-a40-for-pricing-2026-12-11)
5. [Two references and prompts, on a RunPod A40, 2026-12-13](#round-5-two-references-and-prompts-on-a-runpod-a40-2026-12-13)

## Round 1: size, aspect-ratio and reference tests (2026-12-07)

These tests check every output shape (`--aspect-ratio landscape|portrait|square`) at the tiny, small and medium sizes.

> **The `tiny` size (160p) was removed after these tests** because of findings 1, 2 and 5. Its results are kept here as the reason. The jobs files now give those jobs explicit `height`/`width`, so they can still be rerun. They also cover reference images of different shapes and sizes, and two references in one job. Large (768p) needs a big GPU and wasn't tested.

- **Setup:** repo at commit `56a84eb`, Colab T4, `GPU_TYPE=t4` (disk offload), turbo 4 steps, 22 frames, seed 42, no extra LoRA.
- **Jobs files:** [`jobs/tests/part1_fixedref.yaml`](../jobs/tests/part1_fixedref.yaml) and [`jobs/tests/part2_refs.yaml`](../jobs/tests/part2_refs.yaml), run with `run_batch.py`. The reference images live on Drive in `natural_work/tests/inputs/`. To rerun, change the paths.
- **Reference images (Wikimedia Commons):**
  - **A:** Mona Lisa, 3840×5723 (tall, large)
  - **B:** a Labrador, 500×412 (wide, small)
  - **C:** Manhattan skyline, 3840×1464 (panorama)
- **Shapes:** sizes below are width × height, as in the README. The aspect ratio is the **output video's** shape. Reference images are passed to the model whole and resized to `--ref-short-edge`. The model reframes them itself, and only reference videos are cropped to the output shape. Each preview shows 3 frames of the video.

### Results

| job | reference | output (W×H) | time | result |
|---|---|---|---|---|
| p1f_tiny_landscape | B | 288×160 | 387 s | ✅ good |
| p1f_tiny_portrait | B | 160×288 | 395 s | ✅ ok, faint vertical seams |
| p1f_tiny_square | B | 160×160 | 381 s | ❌ blocks and patches, the dog gets garbled |
| p1f_small_portrait | B | 320×544 | 481 s | ✅ very good |
| p1f_small_square | B | 320×320 | 434 s | ✅ very good |
| p1f_medium_square | B | 480×480 | 564 s | ✅ very good |
| p1f_medium_portrait | B | 480×832 | 692 s | ✅ very good (the head reaches the left edge of the frame in later frames, which is framing, not an artefact) |
| p2_A_tall_to_tiny_portrait | A | 160×288 | 398 s | ✅ ok, vertical seams |
| p2_A_tall_to_small_landscape | A | 544×320 | 479 s | ✅ good, thin light strips at the left and right edges |
| p2_B_smallwide_to_tiny_portrait | B | 160×288 | 388 s | ✅ ok, faint seams |
| p2_C_panorama_to_tiny_square | C | 160×160 | 417 s | ❌ blocks and patches, the skyline is barely recognisable |
| p2_AB_two_refs_to_medium_landscape | A + B | 832×480 | 767 s | ✅ very good: the woman sits on the grass and pets the dog |

### Findings

1. **Tiny square (160×160) is broken** with any reference: the frames fill with blocks and colour patches. The same dog reference works at every other size and shape, so the problem is the size, not the reference. This is why `tiny` was removed.
2. **Tiny portrait shows faint vertical seams** in 3 out of 3 runs. Tiny landscape had none.
3. **Small and medium are clean in all 3 shapes** (landscape, portrait, square). Every size and shape combination from tiny to medium has now been tested.
4. **The reference's shape and file size barely matter.** A very tall 3840×5723 image, a 500-px image and a panorama all work. Two references combine well in one video.
5. **Tiny saves little time on a T4.** It takes about 390 s, against 435–480 s for small and 565–770 s for medium, because streaming the model from disk takes most of each step.
6. **Generating without a reference doesn't work.** `infer.py` requires at least one reference image, video or audio, though DiffSynth's pipeline would accept none. A planned text-only part of these tests (`part1_noref`) stopped with `ValueError: Give at least one reference`. It was replaced by the same 5 sizes and shapes with reference B.

### Previews

**Tiny (160p)**

- p1f_tiny_landscape (288×160)
  ![p1f_tiny_landscape](tests/p1f_tiny_landscape.jpg)
- p1f_tiny_portrait (160×288), with faint seams
  ![p1f_tiny_portrait](tests/p1f_tiny_portrait.jpg)
- p1f_tiny_square (160×160), broken
  ![p1f_tiny_square](tests/p1f_tiny_square.jpg)
- p2_C_panorama_to_tiny_square (160×160), broken
  ![p2_C_panorama_to_tiny_square](tests/p2_C_panorama_to_tiny_square.jpg)
- p2_A_tall_to_tiny_portrait (160×288)
  ![p2_A_tall_to_tiny_portrait](tests/p2_A_tall_to_tiny_portrait.jpg)
- p2_B_smallwide_to_tiny_portrait (160×288)
  ![p2_B_smallwide_to_tiny_portrait](tests/p2_B_smallwide_to_tiny_portrait.jpg)

**Small (320p)**

- p1f_small_portrait (320×544)
  ![p1f_small_portrait](tests/p1f_small_portrait.jpg)
- p2_A_tall_to_small_landscape (544×320)
  ![p2_A_tall_to_small_landscape](tests/p2_A_tall_to_small_landscape.jpg)
- p1f_small_square (320×320)
  ![p1f_small_square](tests/p1f_small_square.jpg)

**Medium (480p)**

- p1f_medium_square (480×480)
  ![p1f_medium_square](tests/p1f_medium_square.jpg)
- p1f_medium_portrait (480×832)
  ![p1f_medium_portrait](tests/p1f_medium_portrait.jpg)
- p2_AB_two_refs_to_medium_landscape (832×480)
  ![p2_AB_two_refs_to_medium_landscape](tests/p2_AB_two_refs_to_medium_landscape.jpg)

## Round 2: reference size 512 and padding references (2026-12-08)

Two questions: does the small size need its own 384-px references (it used them until now), and should reference images be passed whole, or padded to the video's shape (`prep_image.py`, now `--match-composition`)?

- **Setup:** Colab T4, `GPU_TYPE=t4`, repo at `6d929dd` (whole references) and with `--match-composition` (padding jobs), DiffSynth-Studio `59e064d`, turbo 4 steps, 22 frames, seed 42, **no LoRA** (`lora: []`), `ref_short_edge: 512` in every job.
- **Jobs files:** [`jobs/tests/tests2_refs512.yaml`](../jobs/tests/tests2_refs512.yaml) and [`jobs/tests/tests2_pad.yaml`](../jobs/tests/tests2_pad.yaml); outputs and the running log (`progress.md`) are on Drive in `natural_work/tests2/`. Same reference images as round 1 (A Mona Lisa 3840×5723, B Labrador 500×412, C Manhattan panorama 3840×1464). Sizes are width × height.
- **Stopped early:** the last two padding jobs (Mona Lisa into landscape, padded with blur / black) weren't run; the two dog jobs answered the question.

### Results

**Part 1, references whole** (`match_composition: false`):

| job | reference | output (W×H) | time | result |
|---|---|---|---|---|
| t2_B_small_portrait | B | 320×544 | 472 s | ✅ very good; closer to the reference than round 1 at 384 px (481 s): whole dog in frame, the ref's pose in frame 1 (384 px cut the tail at the edge) |
| t2_B_small_square | B | 320×320 | 418 s | ✅ very good; clean in all 3 frames (384 px, 434 s, had a garbled face in its middle frame) |
| t2_A_small_landscape | A | 544×320 | 496 s | ✅ very good; same framing as at 384 px (479 s), without its light strips at the left/right edges. **Reframed:** head-and-shoulders close-up, top of the head cut |
| t2_B_small_landscape | B | 544×320 | 471 s | ✅ good; **reframed:** tighter than the ref, feet cut at the bottom |
| t2_A_small_portrait | A | 320×544 | 503 s | ✅ very good; **composition kept:** the whole painting, head, hands, background |
| t2_C_small_square | C | 320×320 | 507 s | ✅ very good, no blocks (round 1's broken panorama run was at 160×160). **Reframed:** skyline shrunk, sky and water invented |
| t2_C_small_landscape | C | 544×320 | 568 s | ✅ good; same reframing as the square |
| t2_A_medium_portrait | A | 480×832 | 671 s | ✅ very good; composition kept, slow push-in; a thin white strip at the top/left edges in frame 1 only |
| t2_C_medium_landscape | C | 832×480 | 751 s | ✅ very good; same reframing as at small |

**Part 2, references padded to the video's shape** (`match_composition: true`), B into small landscape (544×320); compare t2_B_small_landscape above:

| job | fill | time | result |
|---|---|---|---|
| t2pad_B_small_landscape_blur | blur | 509 s | ✅ composition kept: the whole dog with its feet, as in the ref. The blurred borders appear in the video as soft out-of-focus bands down the left and right edges |
| t2pad_B_small_landscape_black | black | 505 s | ✅ the black borders appear as solid black bars (pillarbox): the ref's own 4:3 frame inside the 16:9 video. Frame 1 is the ref; later the dog moves and its feet leave the window |

### Findings

1. **512-px references at the small size: as fast as 384 px, and as close or closer to the reference.** The small size's 384-px override was removed; `--ref-short-edge` now depends only on `GPU_TYPE`.
2. **Passed whole, a reference keeps its composition only when its shape matches the video's.** Otherwise the model reframes it: it crops in (tall image → close-up, top of the head cut; a 500×412 photo in 544×320 loses the feet) or invents around it (panorama → skyline shrunk, new sky and water). Even a small shape difference does it.
3. **Padding keeps the reference's framing, and the model copies the borders literally.** Black gives black bars (the video shows the reference's own frame), blur gives soft blurred bands. That is the intended behaviour of `--match-composition`, now the default, with **black** as the default fill. Within the bars the subject can still move, as in any video.
4. **The simplest way to avoid both reframing and bars: choose `--aspect-ratio` from the image's shape** (finding 2: A in portrait).
5. **Large references are fine on the T4 at 512 px:** the panorama (1344×512 after resizing, the largest) took the longest small run (568 s), with no memory problems. The 160×160 failure of round 1 was the output size, not the panorama.

### Previews

Each preview shows the first, middle and last frame.

**References whole, small (320p)**

- t2_B_small_portrait (320×544)
  ![t2_B_small_portrait](tests2/t2_B_small_portrait.jpg)
- t2_B_small_square (320×320)
  ![t2_B_small_square](tests2/t2_B_small_square.jpg)
- t2_B_small_landscape (544×320), feet cut
  ![t2_B_small_landscape](tests2/t2_B_small_landscape.jpg)
- t2_A_small_landscape (544×320), close-up
  ![t2_A_small_landscape](tests2/t2_A_small_landscape.jpg)
- t2_A_small_portrait (320×544), composition kept
  ![t2_A_small_portrait](tests2/t2_A_small_portrait.jpg)
- t2_C_small_square (320×320)
  ![t2_C_small_square](tests2/t2_C_small_square.jpg)
- t2_C_small_landscape (544×320)
  ![t2_C_small_landscape](tests2/t2_C_small_landscape.jpg)

**References whole, medium (480p)**

- t2_A_medium_portrait (480×832)
  ![t2_A_medium_portrait](tests2/t2_A_medium_portrait.jpg)
- t2_C_medium_landscape (832×480)
  ![t2_C_medium_landscape](tests2/t2_C_medium_landscape.jpg)

**References padded (`--match-composition`), B into small landscape (544×320)**

- t2pad_B_small_landscape_blur: soft blurred bands at the edges
  ![t2pad_B_small_landscape_blur](tests2/t2pad_B_small_landscape_blur.jpg)
- t2pad_B_small_landscape_black: black bars
  ![t2pad_B_small_landscape_black](tests2/t2pad_B_small_landscape_black.jpg)

## Round 3: first FL2VA runs, with lora1 (2026-12-09)

FL2VA (`MODE=fl2va`) hadn't been run in this repo before. Questions: does it work on the T4? Does the video start from the given frame (and end at the last one)? Do black padding borders stay in the video? How does `lora1`, a Ref2VA LoRA, behave on the FL2VA DiT?

- **Setup:** Colab T4, `GPU_TYPE=t4`, `MODE=fl2va`, DiffSynth-Studio `59e064d`, turbo 4 steps (flow_shift 6), 22 frames, seed 42, size small, **lora1 in every job**. The jobs set `aspect_ratio` explicitly and frames were padded with black borders: `--aspect-ratio image` didn't exist yet (it was added after this round, because of findings 3–4).
- **Jobs file:** [`jobs/tests/tests3_fl2va.yaml`](../jobs/tests/tests3_fl2va.yaml). The outputs and the running log (`progress.md`) are on Drive in `natural_work/tests3/`. It uses the same images as rounds 1–2, plus `B_last_from_t2.png`: the last frame of round 2's `t2_B_small_landscape`, used as the last frame for the first+last test.
- **Jobs:** B (dog) first frame → small landscape; A (Mona Lisa) first frame → small portrait; C (panorama) first frame → small landscape (black bars top and bottom); B first frame + last frame → small landscape; and no image (text → video).

### Results

4 of 5 jobs ran (stopped before the text → video job). All with lora1 (210 tensors patched), 544×320 or 320×544.

| job | first frame (→ padded) | last frame | time | result |
|---|---|---|---|---|
| t3_B_first_small_landscape | B 500×412 → 700×412 | – | 451 s | ✅ frame 0 = the image; the dog turns, barks, wags its tail, feet stay in frame. Black side bars in every frame. Nit: an anatomical detail appears under the belly |
| t3_A_first_small_portrait | A 3840×5723 → 3840×6528 | – | 451 s | ✅ frame 0 = the painting; clear smile. Thin black bars top/bottom. Unprompted, a real hand enters and points at the painting |
| t3_C_first_small_landscape | C 3840×1464 → 3840×2259 | – | 457 s | ✅ panorama kept exactly (no reframing); boats move, clouds drift. Wide black bars top/bottom |
| t3_B_firstlast_small_landscape | B → 700×412 | last frame of t2_B_small_landscape (544×320) | 497 s | ⚠️ ends on the last frame, but frame 0 isn't the first image: a zoomed, ghosted blend with no bars |

### Findings

1. **FL2VA works on the T4** at the same speed as Ref2VA (~450 s at small, 22 frames), and with no extra cost for large images.
2. **Frame 0 is the input image exactly** (single first frame), and the composition is kept, unlike Ref2VA, which restages.
3. **Padding becomes letterboxing:** the black borders stay in every frame. **Fixed after this round:** FL2VA now defaults to `--aspect-ratio image`. The video takes the first frame's shape at the size's pixel count (here: B 480×384, A 352×512, C 672×256), and frames are only center-cropped by the rounding to multiples of 32 (3%, 2%, 0%). Not yet run on a GPU: these non-standard shapes need a check, like the 160×160 square that failed in round 1.
4. **First + last frame with different padding** (bars on one, none on the other) fails at the start: the model follows the unpadded last frame and the first frame is lost. Give both frames the same shape. With `--aspect-ratio image`, the last frame is center-cropped to the first frame's shape (here B_last_from_t2.png would lose 26%), so there is no padding mismatch.
5. **lora1's effect on FL2VA is untested:** it loads, but no run without it was made.
6. **Text → video** (no image) was not run: the round was stopped before it.

### Previews (first / middle / last frame)

- t3_B_first_small_landscape: frame 0 = the photo; black side bars
  ![t3_B_first_small_landscape](tests3/t3_B_first_small_landscape.jpg)
- t3_A_first_small_portrait: smile; a hand enters at the bottom right
  ![t3_A_first_small_portrait](tests3/t3_A_first_small_portrait.jpg)
- t3_C_first_small_landscape: the panorama kept exactly; wide bars top and bottom
  ![t3_C_first_small_landscape](tests3/t3_C_first_small_landscape.jpg)
- t3_B_firstlast_small_landscape: frame 0 is a ghosted blend, not the photo; ends on the given last frame
  ![t3_B_firstlast_small_landscape](tests3/t3_B_firstlast_small_landscape.jpg)


## Round 4: timing on a RunPod A40, for pricing (2026-12-11)

First run on a GPU other than a T4, and first runs of `--size large`, `turbo8` and `full`. Question: how long does a video take on the GPU the serverless endpoint will use, by length, size and quality, so that a price per video can be set. A second question came up during the round: how much of that time is the default `--offload cpu`.

- **Machine:** a RunPod GPU pod (data center CA-MTL-1), the same GPU type as the planned endpoint:
  - GPU: 1× NVIDIA A40, 48 GB (46068 MiB, 44.4 GB usable by PyTorch), 300 W, driver 595.112.07, CUDA 13.2;
  - CPU: 9 vCPUs of an Intel Xeon Gold 6342 @ 2.80 GHz; RAM: 50 GB allocated to the pod (the host has more; `free` shows the host's);
  - Ubuntu 24.04.5, Python 3.12.3, torch 2.15.0+cu132, bitsandbytes 0.50.2, DiffSynth-Studio `59e064d` (as pinned in the Dockerfile), repo at `5b53d0e`. The endpoint image uses torch 2.14.1+cu126 instead: expect small differences.
  - Weights (NF4, ~35 GB) and `lora1` read from the RunPod **network volume** the endpoint will mount, here at `/workspace` (`DIFFSYNTH_MODEL_BASE_PATH=/workspace/models`, `LORA_DIR=/workspace/loras`).
- **Settings:** `GPU_TYPE=big` (so `--offload cpu`, references at 1024 px, `--tile-decode-batch 32`), `MODE=ref2va`, nf4, bf16, `lora1` (default) on top of the turbo LoRA, seed 42, portrait, one reference: A (Mona Lisa, 3840×5723, padded to 3840×6656 by `--match-composition`). Prompt: "The person in image 1 turns towards the camera, smiles and waves, saying hello in a cheerful voice."
- **Jobs files:** [`jobs/runpod_timing.yaml`](../jobs/runpod_timing.yaml) (default `--offload cpu`) and [`jobs/runpod_timing_gpu.yaml`](../jobs/runpod_timing_gpu.yaml) (its turbo jobs with `--offload gpu`). Outputs, `results.md` and the full `run.log` are on Drive in `natural_work/outputs/runpod_timing/` and `.../runpod_timing_gpu/`.
- **What "time" is:** the `seconds` in each job's `.json`: the whole generation (prompt and reference encoding, sampling, VAE decode, model moves), without writing the mp4 (under 1 s) and without the model load. "Sampling" is the sampler's own progress bar; "other" is the difference.

### Results: model load

| | time |
|---|---|
| load all models (cold, from the network volume, `--offload cpu`) | 287 s |

A new endpoint worker pays this once before its first video (plus container start), so it belongs in the price as cold-start or idle-worker cost.

### Results: `--offload cpu` (the `GPU_TYPE=big` default)

Length, at turbo4 / medium (480×832):

| job | frames (video) | time | sampling | other |
|---|---|---|---|---|
| len__frames-22 | 22 (0.9 s) | 65 s | 27 s | 38 s |
| len__frames-56 | 56 (2.3 s) | 68 s | 33 s | 35 s |
| len__frames-124 | 124 (5.2 s) | 96 s | 59 s | 37 s |

Quality × size, at 56 frames (2.3 s):

| quality (steps) | small 320×544 | medium 480×832 | large 768×1344 |
|---|---|---|---|
| turbo4 (4) | 50 s (sampling 20) | 61 s (sampling 31); 68 s in the length run | 108 s (sampling 71) |
| turbo8 (8) | 75 s (sampling 39) | 93 s (sampling 59) | 181 s (sampling 141) |
| full (30) | 156 s (sampling 121) | 229 s (sampling 197) | 518 s (sampling 481) |

### Results: `--offload gpu`

The same jobs (turbo only), with every model kept on the GPU. The videos are identical to `--offload cpu`'s (preview frames compared pixel by pixel: no difference), so only the time changes.

| | `--offload cpu` | `--offload gpu` | speed-up |
|---|---|---|---|
| model load | 287 s | 183 s (the volume's files may have been partly in the pod's page cache: a true cold start may be slower) | |
| turbo4 / medium, 22 frames | 65 s | 21 s (sampling 16) | 3.1× |
| turbo4 / medium, 56 frames | 61–68 s | 36 s (sampling 28) | 1.8× |
| turbo4 / medium, 124 frames | 96 s | 71 s (sampling 57) | 1.4× |
| turbo4 / small, 56 frames | 50 s | 23 s (sampling 16) | 2.2× |
| turbo4 / large, 56 frames | 108 s | 83 s (sampling 68) | 1.3× |
| turbo8 / small, 56 frames | 75 s | 39 s (sampling 33) | 1.9× |
| turbo8 / medium, 56 frames | 93 s | 65 s (sampling 56) | 1.4× |
| turbo8 / large, 56 frames | 181 s | 151 s (sampling 136) | 1.2× |

`full` wasn't re-run: per step it costs the same as turbo, so it saves the same fixed ~30 s (expect ~125 s small, ~200 s medium, ~490 s large).

GPU memory with everything resident: ~42 GB of the A40's 44.4 GB during turbo8 / large (the largest job), so all sizes fit, with little margin at large.

### Findings

1. **Every size fits on the A40,** including large (768p), with both `--offload cpu` and `--offload gpu`. No out-of-memory errors.
2. **A fixed ~30–40 s per video outside sampling,** whatever the length or size. It's why a 0.9 s clip (65 s) costs almost the same as a 2.3 s one (68 s), and small is only ~20% cheaper than medium. Cause: with `--offload cpu`, DiffSynth's `load_models_to_device()` offloads every model not used by the current stage and empties the CUDA cache, so the text encoder, DiT and VAE move between RAM and GPU at every stage of every request (GPU memory goes up and down between 14 and 26 GB during a job, never the ~34 GB of all the weights). The earlier note that the whole model ends up resident on a 48 GB GPU was wrong ([`TECHNICAL_NOTES.md`](TECHNICAL_NOTES.md) §5). `--offload gpu` was added to keep everything on the GPU: same videos, ~25–45 s less per video, and the biggest gain on the cheapest jobs (turbo4 small: 50 → 23 s). **Use `OFFLOAD=gpu` on the endpoint.**
3. **Sampling scales as expected:** roughly linear with steps (turbo8 ≈ 2× turbo4, full ≈ 6–7× turbo4) and with pixels × frames (large ≈ 2.3× medium). With `--offload cpu` the *total* scales less because of finding 2 (turbo8 ~1.4–1.7× turbo4, full ~3–5×); with `--offload gpu` it's closer to the sampling ratios (turbo8 ~1.7–1.8× turbo4).
4. **Run-to-run variation ~10%** (`--offload cpu`): the same turbo4/medium/56 job took 68 s and 61 s. The first jobs after loading may include some warm-up.
5. **Large references cost a little:** the 3840×5723 reference is padded at full resolution before the pipeline shrinks it to 1024 px. Real uploads (phone photos) will be this size.

## Round 5: two references and prompts, on a RunPod A40 (2026-12-13)

Question: the second reference seemed to be ignored (two images, image + video, first + last frame). Is it a bug, `lora1`, or the model?

- **Setup:** A40 pod, `--offload gpu`, small, mostly 56 frames, reference video at 320p, `lora1` at 1.0 unless said. Public images (Mona Lisa, a Labrador, Van Gogh, Manhattan, *Big Buck Bunny*), an AI-generated face, and videos made from them. Some cases were repeated on the live site.

### Findings

1. **No bug: both files reach the model and are used.** Two images, image + video, and first + last frame worked on the pod and on the site, at turbo4 and full, 1 to 10 s, with and without `lora1`. A reference that the prompt doesn't mention is left out.
2. **What fails is replacing a person, swapping a face or copying a movement with a loose prompt:** the output copies one file and ignores the other. The form's old suggestion ("The character in image 1 replaces the character in video 1…") failed in all person-to-person swaps, with and without `lora1`, at turbo4 and full.
3. **MiniMax's official format, describing who is in each file, fixes most of it:**

| task | loose prompt | official format with descriptions |
|---|---|---|
| replace a person in a video, full | 0 of 3 | 5 of 6 (one lost the head movement) |
| the same, turbo4 | fails | only the hair changes: use full |
| copy a movement (2 characters), turbo4 and full | right character, wrong movement | 4 of 4 |
| swap a face between two images | fails | 2 of 3 |

4. **The format alone isn't enough:** a generic template without descriptions of the files was unreliable.
5. **`lora1` is stored in ComfyUI's `qkv` layout** (all q, then k, then v) and DiffSynth reads it as the native one (q, k, v for each head), so its attention part is applied to the wrong rows. It loads without errors, as the sizes match. Reordering 52 tensors fixes it exactly, but the fixed file showed no clear gain (and lost the second image in one test), so `lora1` stays as it was.
6. **Others:** the community LoRA `UntMods/FaceSwap_MiniMaxH3_REF2VA` changed the face only at 480p, less well than a good prompt at full. A driving video turned into outlines worked for a cartoon character, not for a person.

The webapp's guided prompts come from this round. Those for replacing a person, copying a movement and swapping a face follow the prompts tested here, with the user's descriptions in place; **the other guides follow MiniMax's guide but weren't tested on the GPU.**
