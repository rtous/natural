# Size, aspect-ratio and reference tests (Colab T4, 2026-12-07)

These tests check every output shape (`--aspect-ratio landscape|portrait|square`) at the tiny, small and medium sizes.

> **The `tiny` size (160p) was removed after these tests** because of findings 1, 2 and 5. Its results are kept here as the reason. The jobs files now give those jobs explicit `height`/`width`, so they can still be rerun. They also cover reference images of different shapes and sizes, and two references in one job. Large (768p) needs a big GPU and wasn't tested.

- **Setup:** repo at commit `56a84eb`, Colab T4, `--gpu-type t4` (disk offload), turbo 4 steps, 22 frames, seed 42, no extra LoRA.
- **Jobs files:** [`jobs/tests/part1_fixedref.yaml`](../jobs/tests/part1_fixedref.yaml) and [`jobs/tests/part2_refs.yaml`](../jobs/tests/part2_refs.yaml), run with `run_batch.py`. The reference images live on Drive in `natural_work/tests/inputs/`. To rerun, change the paths.
- **Reference images (Wikimedia Commons):**
  - **A:** Mona Lisa, 3840×5723 (tall, large)
  - **B:** a Labrador, 500×412 (wide, small)
  - **C:** Manhattan skyline, 3840×1464 (panorama)
- **Shapes:** sizes below are width × height, as in the README. The aspect ratio is the **output video's** shape. Reference images are passed to the model whole and resized to `--ref-short-edge`. The model reframes them itself, and only reference videos are cropped to the output shape. Each preview shows 3 frames of the video.

## Results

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

## Findings

1. **Tiny square (160×160) is broken** with any reference: the frames fill with blocks and colour patches. The same dog reference works at every other size and shape, so the problem is the size, not the reference. This is why `tiny` was removed.
2. **Tiny portrait shows faint vertical seams** in 3 out of 3 runs. Tiny landscape had none.
3. **Small and medium are clean in all 3 shapes** (landscape, portrait, square). Every size and shape combination from tiny to medium has now been tested.
4. **The reference's shape and file size barely matter.** A very tall 3840×5723 image, a 500-px image and a panorama all work. Two references combine well in one video.
5. **Tiny saves little time on a T4.** It takes about 390 s, against 435–480 s for small and 565–770 s for medium, because streaming the model from disk takes most of each step.
6. **Generating without a reference doesn't work.** `infer_ref2va.py` requires at least one reference image, video or audio, though DiffSynth's pipeline would accept none. A planned text-only part of these tests (`part1_noref`) stopped with `ValueError: Give at least one reference`. It was replaced by the same 5 sizes and shapes with reference B.

## Previews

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
