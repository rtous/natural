"""Text-to-image with Wan 2.2 T2V-A14B and LoRAs, on a Colab T4 or a 48 GB GPU.

Wan 2.2 T2V-A14B is a video model made of two 14B experts: a high-noise one (layout, motion) and a
low-noise one (detail). For a single frame, the low-noise expert alone, run from pure noise, gives
clean images at half the memory, so it is the only one loaded. LoRAs for it are the "LOW" files.

Backend: diffusers' WanPipeline with num_frames=1, the transformer from a GGUF (q4/q8) or 16-bit
file, and the UMT5-XXL text encoder (4-bit on a T4, where it is loaded only to encode the prompts).

For many images in one go, use run_batch.py (loads the models once).

Examples
--------
python infer.py --prompt "A red fox in the snow at dawn, photo" --output outputs/fox.png
python infer.py --prompt "..." --size large --aspect-ratio portrait
python infer.py --prompt "..." --lora my_lora.safetensors:0.8      # another LoRA (in LORA_DIR) instead
python infer.py --prompt "..." --no-lora
python infer.py --prompt "..." --quality turbo4                      # 4 steps, ~6x faster
GPU_TYPE=big python infer.py --prompt "..."                          # 48 GB GPU: q8, everything resident
"""

import argparse
import gc
import html
import json
import os
import re
import subprocess
import time

import torch

from download_models import (BASE_PATTERNS, BASE_REPO, PRECISIONS, TURBO_FILE, TURBO_REPO, download, file_path,
                             lora_dir)

HERE = os.path.dirname(os.path.abspath(__file__))

# --quality: steps, CFG, flow shift, scheduler and whether the turbo LoRA is applied.
#   full:   30 steps, CFG 4 (negative prompt used), UniPC, shift 3. --steps changes the count.
#   turbo4: lightx2v's 4-step LoRA, CFG 1 (no negative prompt), Euler, shift 5, as lightx2v
#           recommends; ~1/15 of full's sampling time (2 passes per step at CFG > 1, 1 at CFG 1).
QUALITIES = {
    "full": dict(turbo=False, steps=30, cfg=4.0, flow_shift=3.0, scheduler="unipc"),
    "turbo4": dict(turbo=True, steps=4, cfg=1.0, flow_shift=5.0, scheduler="euler"),
}
# The LoRA(s) applied when none is given (--lora replaces them, --no-lora / `lora: []` removes them).
# Names are looked up in LORA_DIR (default image_generation/loras).
DEFAULT_LORAS = ["T2V_14B_LOW.safetensors:1.0"]
DEFAULT_NEGATIVE = "blurry, low quality, distorted, deformed, bad anatomy, extra fingers, watermark, text"
# Options fixed when the models are loaded; everything else can change per image.
PIPELINE_OPTIONS = ("precision", "dtype")

# GPU types, from the GPU_TYPE environment variable (default t4): set once per machine.
#   t4:  free Colab T4 (15 GB VRAM, 12 GB RAM, no native bf16). q4 transformer + VAE stay on the GPU;
#        the 4-bit text encoder is loaded for each batch of new prompts, then freed. The VAE decodes
#        in tiles (720p ran out of memory otherwise).
#   big: a 48 GB GPU (A40, A6000, L40S...): everything stays on the GPU, text encoder in bf16.
GPU_TYPES = {
    "t4": dict(defaults=dict(precision="q4", dtype="fp16"), precisions=("q4",), text_encoder="nf4",
               keep_text_encoder=False, vae_tiling=True),
    "big": dict(defaults=dict(precision="q8", dtype="bf16"), precisions=("q4", "q8", "fp16"), text_encoder="bf16",
                keep_text_encoder=True, vae_tiling=False),
}
# Output dimensions: --size x --aspect-ratio -> (height, width). Multiples of 16 (VAE 8 x patch 2).
# large is Wan's 720p; a square has about the same pixel count as the other two shapes.
SIZES = {
    "large": {"landscape": (720, 1280), "portrait": (1280, 720), "square": (960, 960)},
    "medium": {"landscape": (480, 832), "portrait": (832, 480), "square": (640, 640)},
}
ASPECT_RATIOS = ("landscape", "portrait", "square")
DIM_MULTIPLE = 16


# ----------------------------------------------------------------------------- CLI

def build_parser():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--prompt")
    p.add_argument("--negative-prompt", default=DEFAULT_NEGATIVE, help="Used only with CFG > 1 (quality full)")
    p.add_argument("--lora", action="append", default=None,
                   help="LoRA: path[:strength] or a file name in LORA_DIR (default image_generation/loras) "
                        "(repeatable). Default: " + ", ".join(DEFAULT_LORAS) + "; giving --lora replaces it")
    p.add_argument("--no-lora", action="store_true", help="No LoRA (besides the turbo LoRA of --quality)")
    p.add_argument("--quality", choices=list(QUALITIES), default="full",
                   help="full: 30 steps with CFG (default). turbo4: lightx2v 4-step LoRA, much faster")
    p.add_argument("--steps", type=int, default=None, help="Sampling steps with --quality full (default 30)")
    p.add_argument("--cfg", type=float, default=None, help="CFG scale (default from --quality: full 4, turbo4 1)")
    p.add_argument("--flow-shift", type=float, default=None, help="Default from --quality: full 3, turbo4 5")
    p.add_argument("--turbo-strength", type=float, default=1.0)
    p.add_argument("--size", choices=list(SIZES), default="medium",
                   help="large: 720p (1280x720), medium: 480p (832x480, default)")
    p.add_argument("--aspect-ratio", choices=ASPECT_RATIOS, default="landscape")
    p.add_argument("--height", type=int, default=None, help="Explicit height; with --width, overrides "
                                                            "--size/--aspect-ratio. Multiple of 16")
    p.add_argument("--width", type=int, default=None, help="Explicit width; see --height")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--precision", choices=list(PRECISIONS), default=None,
                   help="Transformer weights (GPU_TYPE t4: q4 only; big: q8 by default, q4 or fp16)")
    p.add_argument("--dtype", choices=["bf16", "fp16"], default=None,
                   help="Computation dtype (default: t4 fp16, which has no native bf16; big bf16)")
    p.add_argument("--output", default=None, help="Output PNG (default outputs/image.png); a .json with the "
                                                  "settings is written next to it")
    return p


def gpu_type():
    name = os.environ.get("GPU_TYPE", "t4").strip().lower()
    if name not in GPU_TYPES:
        raise ValueError(f"GPU_TYPE must be one of {list(GPU_TYPES)}, got {name!r}")
    return name


def apply_defaults(args):
    """Fill options left unset from the GPU type, the quality and the size; validate. Safe to call
    more than once. Also sets args.gpu_type, recorded in each image's .json."""
    args.gpu_type = gpu_type()
    gpu = GPU_TYPES[args.gpu_type]
    for k, v in gpu["defaults"].items():
        if getattr(args, k, None) is None:
            setattr(args, k, v)
    if getattr(args, "precision", None) not in gpu["precisions"]:
        raise ValueError(f"precision {args.precision!r} isn't allowed on GPU_TYPE={args.gpu_type} "
                         f"(allowed: {', '.join(gpu['precisions'])})")
    if not hasattr(args, "prompt"):  # run_batch.py's model-load options only
        return args

    if args.quality not in QUALITIES:
        raise ValueError(f"quality must be one of {list(QUALITIES)}, got {args.quality!r}")
    q = QUALITIES[args.quality]
    if q["turbo"] and args.steps not in (None, q["steps"]):
        raise ValueError(f"steps={args.steps} with quality {args.quality}: the turbo LoRA always runs "
                         f"{q['steps']} steps. For another step count use quality full")
    args.steps = args.steps or q["steps"]
    if args.cfg is None:
        args.cfg = q["cfg"]
    if args.flow_shift is None:
        args.flow_shift = q["flow_shift"]

    if args.size not in SIZES:
        raise ValueError(f"size must be one of {list(SIZES)}, got {args.size!r}")
    if args.aspect_ratio not in ASPECT_RATIOS:
        raise ValueError(f"aspect_ratio must be one of {list(ASPECT_RATIOS)}, got {args.aspect_ratio!r}")
    if (args.height is None) != (args.width is None):
        raise ValueError("height and width must be given together (or neither: use size/aspect_ratio)")
    if args.height is None:
        args.height, args.width = SIZES[args.size][args.aspect_ratio]
    elif args.height % DIM_MULTIPLE or args.width % DIM_MULTIPLE:
        raise ValueError(f"height and width must be multiples of {DIM_MULTIPLE}, got {args.height}x{args.width}")

    if args.no_lora:
        args.lora = []
    elif args.lora is None:
        args.lora = list(DEFAULT_LORAS)
    elif isinstance(args.lora, str):
        args.lora = [args.lora]
    for spec in args.lora:
        parse_lora(spec)  # fails early on a missing file
    if args.output is None:
        args.output = "outputs/image.png"
    return args


# ----------------------------------------------------------------------------- helpers

def _is_float(s):
    try:
        float(s)
        return True
    except ValueError:
        return False


def parse_lora(spec):
    """`path[:strength]` or `name.safetensors[:strength]` (in LORA_DIR) -> (path, strength)."""
    head, _, tail = spec.rpartition(":")
    path, strength = (head, float(tail)) if head and _is_float(tail) else (spec, 1.0)
    if not os.path.exists(path) and not os.path.isabs(path):
        path = os.path.join(lora_dir(), path)
    if not os.path.exists(path):
        raise ValueError(f"LoRA {spec!r} not found (looked in {lora_dir()}, LORA_DIR). Copy it there, give a "
                         "path, or run without it (--no-lora, or lora: [] in a jobs file / request)")
    return path, strength


def clean_prompt(text):
    """As WanPipeline does before tokenizing: fix mojibake (ftfy, if installed), unescape HTML,
    collapse whitespace."""
    try:
        import ftfy
        text = ftfy.fix_text(text)
    except ImportError:
        pass
    text = html.unescape(html.unescape(text)).strip()
    return re.sub(r"\s+", " ", text).strip()


def _git_rev():
    try:
        return subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], text=True, cwd=HERE,
                                       stderr=subprocess.DEVNULL).strip()
    except Exception:
        return None


# ----------------------------------------------------------------------------- generator

class Generator:
    """The models, loaded once, and one image per generate() call.

    `offline=True` (the RunPod worker) never downloads: a missing file is an error."""

    def __init__(self, args, offline=False):
        self.precision, self.offline = args.precision, offline
        self.dtype = torch.float16 if args.dtype == "fp16" else torch.bfloat16
        self.gpu = GPU_TYPES[gpu_type()]
        self.base = download(BASE_REPO, BASE_PATTERNS, offline=offline)
        from transformers import AutoTokenizer
        self.tokenizer = AutoTokenizer.from_pretrained(self.base, subfolder="tokenizer")
        self.text_encoder = None
        self.embeds = {}  # cleaned prompt text -> embeddings (on the CPU)
        self.pipe = None
        self.loras = {}  # adapter name -> path, loaded in the transformer
        self.keep_loras = False  # True: LoRAs an image doesn't use are switched off, not unloaded
        self.on_step = None  # on_step(step_done, steps): progress callback, set by the RunPod handler
        print(f"GPU: {torch.cuda.get_device_name(0)}, {torch.cuda.mem_get_info()[1] / 1024**3:.1f} GB VRAM, "
              f"GPU_TYPE={gpu_type()}, precision={args.precision}, dtype={args.dtype}")

    # --- text encoder

    def _load_text_encoder(self):
        from transformers import UMT5EncoderModel
        t0 = time.time()
        kw = dict(device_map="cuda")
        if self.gpu["text_encoder"] == "nf4":
            from transformers import BitsAndBytesConfig
            kw["quantization_config"] = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                                                           bnb_4bit_compute_dtype=torch.float32)
        else:
            kw["torch_dtype"] = torch.bfloat16
        self.text_encoder = UMT5EncoderModel.from_pretrained(self.base, subfolder="text_encoder", **kw).eval()
        print(f"Text encoder ({self.gpu['text_encoder']}) loaded in {time.time() - t0:.0f}s")

    def encode(self, texts):
        """Encode the prompts not seen before (cached). On a T4 the text encoder is loaded for this
        and freed afterwards, and both don't fit on the GPU together: a new prompt after load()
        unloads the transformer, which generate() then reloads (~1 min). So encode every prompt of a
        batch in one call, before load()."""
        new = [t for t in dict.fromkeys(clean_prompt(t) for t in texts) if t not in self.embeds]
        if not new:
            return
        if self.text_encoder is None:
            if self.pipe is not None and not self.gpu["keep_text_encoder"]:
                print("New prompt: unloading the transformer to make room for the text encoder (T4)")
                self.pipe, self.loras = None, {}
                gc.collect()
                torch.cuda.empty_cache()
            self._load_text_encoder()
        for text in new:
            tok = self.tokenizer([text], padding="max_length", max_length=512, truncation=True,
                                 add_special_tokens=True, return_tensors="pt")
            n = int(tok.attention_mask.sum())
            with torch.no_grad():
                e = self.text_encoder(tok.input_ids.cuda(), tok.attention_mask.cuda()).last_hidden_state.float()
            e[:, n:] = 0  # as WanPipeline: padding positions are zero
            self.embeds[text] = e.cpu()
        if not self.gpu["keep_text_encoder"]:
            self.text_encoder = None
            gc.collect()
            torch.cuda.empty_cache()

    def _embeds(self, text):
        return self.embeds[clean_prompt(text)].to("cuda", self.dtype)

    # --- transformer, VAE

    def load(self):
        """Load the transformer and VAE (once)."""
        if self.pipe is not None:
            return self.pipe
        from diffusers import AutoencoderKLWan, GGUFQuantizationConfig, WanPipeline, WanTransformer3DModel
        t0 = time.time()
        repo, file = PRECISIONS[self.precision]
        path = file_path(repo, file, offline=self.offline)
        kw = dict(config=self.base, subfolder="transformer_2", torch_dtype=self.dtype)
        if path.endswith(".gguf"):
            kw["quantization_config"] = GGUFQuantizationConfig(compute_dtype=self.dtype)
        transformer = WanTransformer3DModel.from_single_file(path, **kw).to("cuda")
        gc.collect()
        vae = AutoencoderKLWan.from_pretrained(self.base, subfolder="vae", torch_dtype=torch.float32).to("cuda")
        if self.gpu["vae_tiling"]:
            vae.enable_tiling()
        self.pipe = WanPipeline(tokenizer=self.tokenizer, text_encoder=None, vae=vae,
                                scheduler=self._scheduler(QUALITIES["full"], 3.0),
                                transformer=transformer, transformer_2=None, boundary_ratio=None)
        self.pipe.set_progress_bar_config(disable=True)
        print(f"Models loaded in {time.time() - t0:.0f}s ({os.path.basename(path)}), "
              f"{torch.cuda.memory_allocated() / 1024**3:.1f} GB on the GPU")
        return self.pipe

    def _scheduler(self, q, shift):
        from diffusers import FlowMatchEulerDiscreteScheduler, UniPCMultistepScheduler
        if q["scheduler"] == "euler":
            return FlowMatchEulerDiscreteScheduler(shift=shift)
        return UniPCMultistepScheduler.from_pretrained(self.base, subfolder="scheduler", flow_shift=shift)

    # --- LoRAs

    def _wanted_loras(self, specs, turbo, turbo_strength=1.0):
        """{adapter name: (path, strength)} for these LoRA specs, plus the turbo LoRA if `turbo`."""
        want = {}
        if turbo:
            want["turbo"] = (file_path(TURBO_REPO, TURBO_FILE, offline=self.offline), turbo_strength)
        for spec in specs:
            path, strength = parse_lora(spec)
            name = re.sub(r"\W", "_", os.path.splitext(os.path.basename(path))[0])
            if name in want and want[name][0] != path:
                name += f"_{len(want)}"
            want[name] = (path, want[name][1] + strength if name in want else strength)
        return want

    def _load_loras(self, want):
        """Load the adapters of `want` that aren't loaded yet. Loading is slow (minutes for a LoRA
        applied to the GGUF transformer), switching adapters on and off is not."""
        for name, (path, _) in want.items():
            if name not in self.loras:
                t0 = time.time()
                self.pipe.load_lora_weights(path, adapter_name=name)
                self.loras[name] = path
                print(f"Loaded LoRA {name} ({os.path.basename(path)}) in {time.time() - t0:.0f}s")

    def preload_loras(self, specs, turbo=True):
        """Load these LoRAs (and the turbo LoRA) now, and keep every loaded LoRA from then on: one
        an image doesn't use is switched off, not unloaded. For the RunPod worker, so that no job
        waits for a LoRA to load."""
        self.load()
        self.keep_loras = True
        self._load_loras(self._wanted_loras(specs, turbo))

    def _apply_loras(self, args):
        """Load the LoRAs this image needs (adapters stay loaded while later images use them) and
        set their strengths; unload the others, or with keep_loras only switch them off."""
        want = self._wanted_loras(args.lora, QUALITIES[args.quality]["turbo"], args.turbo_strength)
        # An adapter name now meaning another file is always replaced.
        stale = [n for n in self.loras if (n in want and self.loras[n] != want[n][0])
                 or (n not in want and not self.keep_loras)]
        if stale:
            self.pipe.delete_adapters(stale)
            for n in stale:
                del self.loras[n]
        self._load_loras(want)
        if want:
            self.pipe.enable_lora()
            self.pipe.set_adapters(list(want), [s for _, s in want.values()])
        elif self.loras:
            self.pipe.disable_lora()
        print("LoRAs: " + (", ".join(f"{n}={s:g}" for n, (_, s) in want.items()) or "none"))

    # --- one image

    def generate(self, args):
        """Make the image `args` describes; writes args.output (PNG) and a .json next to it.
        Returns the metadata dict."""
        if not args.prompt:
            raise ValueError("prompt is required")
        q = QUALITIES[args.quality]
        use_cfg = args.cfg > 1.0
        self.encode([args.prompt] + ([args.negative_prompt] if use_cfg else []))
        pipe = self.load()
        self._apply_loras(args)
        pipe.scheduler = self._scheduler(q, args.flow_shift)
        os.makedirs(os.path.dirname(args.output) or ".", exist_ok=True)

        def callback(_pipe, i, _t, kwargs):
            if self.on_step:
                try:
                    self.on_step(i + 1, args.steps)
                except Exception as e:  # progress must never fail a generation
                    print(f"Progress callback failed: {type(e).__name__}: {e}")
            return {}

        t0 = time.time()
        out = pipe(prompt_embeds=self._embeds(args.prompt),
                   negative_prompt_embeds=self._embeds(args.negative_prompt) if use_cfg else None,
                   height=args.height, width=args.width, num_frames=1, num_inference_steps=args.steps,
                   guidance_scale=args.cfg, output_type="pil",
                   generator=torch.Generator("cuda").manual_seed(args.seed), callback_on_step_end=callback)
        seconds = time.time() - t0
        image = out.frames[0][0]
        image.save(args.output)
        print(f"Generated in {seconds:.0f}s: {args.output}")

        meta = dict(vars(args))
        meta.update(seconds=round(seconds, 1), gpu=torch.cuda.get_device_name(0), git=_git_rev(),
                    finished=time.strftime("%Y-%m-%d %H:%M:%S"))
        with open(os.path.splitext(args.output)[0] + ".json", "w") as f:
            json.dump(meta, f, indent=2)
        return meta


def main():
    args = apply_defaults(build_parser().parse_args())
    if not args.prompt:
        raise SystemExit("--prompt is required")
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    gen = Generator(args)
    gen.generate(args)


if __name__ == "__main__":
    main()
