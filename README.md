# natural

MiniMax H3 **Ref2VA** (reference image/video/audio → video + audio) inference with LoRAs, set up to run on a free Colab **T4** (15 GB VRAM, 12 GB RAM).

It uses [DiffSynth-Studio](https://github.com/modelscope/DiffSynth-Studio)'s `MiniMaxH3Pipeline` with:
- the NF4-quantized checkpoints from [`DiffSynth-Studio/MiniMax-H3-NF4`](https://huggingface.co/DiffSynth-Studio/MiniMax-H3-NF4): Ref2VA DiT (17 GB, or 10.5 GB pruned), text encoder (15 GB), and the video and audio VAEs
- disk offload, which streams weights from disk to the GPU so they never need to fit in RAM
- by default, the [lightx2v Ref2VA turbo LoRA](https://huggingface.co/lightx2v/Minimax-h3-Turbo) for 4-step sampling, plus any LoRAs you add. LoRAs are hot-loaded on top of the NF4 weights.

## Colab

```python
# 1. Install (once per runtime)
!git clone --depth 1 https://github.com/modelscope/DiffSynth-Studio.git /content/DiffSynth-Studio
!pip install -q -e /content/DiffSynth-Studio bitsandbytes av
!git clone <this repo> /content/natural
%cd /content/natural

# 2. Optional: faster HF downloads / gated access
# from huggingface_hub import login; login()

# 3. Run (first run downloads ~35 GB)
!python infer_ref2va.py --image ref.png \
    --prompt "The woman in image 1 smiles and says: 'Hello from Colab!'" \
    --lora my_lora.safetensors:0.8 \
    --output outputs/test.mp4
```

Show the result:

```python
from IPython.display import Video; Video("outputs/test.mp4", embed=True)
```

## Options

| flag | default | notes |
|---|---|---|
| `--image / --video / --audio` | none | references; `--image` can be repeated |
| `--lora SPEC[:alpha]` | none | local `.safetensors` or `repo_id:file.safetensors`; can be repeated |
| `--no-turbo`, `--turbo-steps 4\|8` | turbo, 4 steps | without turbo the default is 50 steps, which is very slow on a T4 |
| `--height/--width/--frames` | 320×576, 56 frames | frame count snaps up to 17k+5; start small |
| `--ref-short-edge` / `--ref-video-short-edge` | 512 / 384 | reference resize; DiffSynth's defaults (2048/768) run out of memory on a T4 in the text encoder's vision attention |
| `--pruned` | off | ~20B AdaLN-pruned DiT, a smaller download |
| `--offload disk\|cpu` | disk | `cpu` is faster but needs ~35 GB RAM (High-RAM runtime) |
| `--dtype bf16\|fp16` | bf16 | the T4 has no native bf16, so it is emulated and slow; fp16 is faster but may produce NaN/black frames |
| `--attention` | auto → torch SDPA | flash-attn 2/3 does not run on a T4 (Turing) |

## Will it work on a T4? Caveats

- **Memory:** this should fit. NF4 with disk offload is documented to run with about 8 GB VRAM and 8 GB RAM.
- **Speed:** generation will be slow. Every step streams roughly 17 GB of weights from disk, and the T4 lacks bf16 tensor cores. Expect minutes per step, even at the small default resolution. The turbo LoRA (4 steps) is what makes it practical.
- **Disk:** you need about 40 GB free, which a standard Colab runtime has.
- **LoRA compatibility:** your LoRA must be trained for **Ref2VA**. FL2VA LoRAs don't match. Formats that DiffSynth's `MiniMaxH3LoRALoader` reads are DiffSynth/PEFT and the lightx2v `transformer_blocks.*` format. If a LoRA reports `0 tensors are patched`, its key format isn't recognized. ComfyUI-format files (`*_comfyui_*.safetensors`) may be one cause.
- On a T4, an L4 or A100 Colab runtime is much faster with the same script. On those GPUs, use `--offload cpu` with a High-RAM runtime.
