"""Pad (or crop) a reference image to the video's aspect ratio (landscape, portrait, square).

infer_ref2va.py already does this by default (--match-composition: pads each reference to the
output's shape, never crops), so this script is only needed to see or save the result, to crop
instead, or to pick an output aspect ratio from the image's shape.

Why: Ref2VA gives each reference its own position grid, so any shape works, but when the reference
and the output have different shapes the model reframes the subject (a close-up from a tall image,
feet cut off). Giving it a reference with the output's shape keeps the composition. Images keep
their resolution: only the shape changes, and the pipeline resizes references itself
(--ref-short-edge).

Usage
-----
python prep_image.py photo.jpg                       # auto aspect ratio, pad with black borders -> photo_prep.png
python prep_image.py photo.jpg --fill blur           # pad with a blurred copy of the image instead
python prep_image.py photo.jpg --mode crop           # center-crop instead (loses part of the image)
python prep_image.py photo.jpg --aspect-ratio square  # force an aspect ratio
python prep_image.py photo.jpg --dims 832x480        # force exact dimensions (HEIGHTxWIDTH)
python prep_image.py photo.jpg --mode crop --anchor top  # crop keeping the top (e.g. faces)

It prints the matching --aspect-ratio (or --height/--width for --dims) to pass to
infer_ref2va.py / run_batch.py.
"""

import argparse
import os

from PIL import Image, ImageFilter, ImageOps

# (height, width) per aspect ratio: the "medium" size of infer_ref2va.SIZES (keep in sync). Only
# the ratio is used: images keep their resolution. Other sizes differ from these ratios by <3%.
ASPECT_RATIOS = {"landscape": (480, 832), "portrait": (832, 480), "square": (480, 480)}


def pick_aspect_ratio(w, h):
    r = w / h
    if r > 1.25:
        return "landscape"
    if r < 0.8:
        return "portrait"
    return "square"


def crop_to_aspect(img, tw, th, anchor="center"):
    """Largest part of img with the aspect ratio tw:th, at img's own resolution."""
    w, h = img.size
    target = tw / th
    if w / h > target:  # too wide -> crop width
        cw = round(h * target)
        x = {"left": 0, "right": w - cw}.get(anchor, (w - cw) // 2)
        return img.crop((x, 0, x + cw, h))
    ch = round(w / target)  # too tall -> crop height
    y = {"top": 0, "bottom": h - ch}.get(anchor, (h - ch) // 2)
    return img.crop((0, y, w, y + ch))


def canvas_for(img, tw, th):
    """Smallest (width, height) with the aspect ratio tw:th that contains img unscaled."""
    w, h = img.size
    if w / h > tw / th:
        return w, max(1, round(w * th / tw))
    return max(1, round(h * tw / th)), h


def pad_to_aspect(img, tw, th, fill="black"):
    """img on a canvas of the aspect ratio tw:th, at img's own resolution, borders filled."""
    tw, th = canvas_for(img, tw, th)
    w, h = img.size
    scale = min(tw / w, th / h)
    inner = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    if fill == "blur":
        # Blur a small copy (radius 1/20 of the long side, as at full size) and scale it up: same
        # look, but fast on large photos.
        k = min(1.0, 256 / max(tw, th))
        small = (max(1, round(tw * k)), max(1, round(th * k)))
        bg = (img.resize(small, Image.LANCZOS).filter(ImageFilter.GaussianBlur(radius=max(small) / 20))
              .resize((tw, th), Image.BICUBIC))
    else:
        bg = Image.new("RGB", (tw, th), fill)
    bg.paste(inner, ((tw - inner.width) // 2, (th - inner.height) // 2))
    return bg


def fit_image(img, tw, th, mode="pad", anchor="center", fill="black"):
    """Fit img to the aspect ratio tw:th without changing its resolution (the pipeline resizes
    references itself, to --ref-short-edge). mode: crop, pad or stretch."""
    if mode == "crop":
        return crop_to_aspect(img, tw, th, anchor)
    if mode == "pad":
        return pad_to_aspect(img, tw, th, fill)
    if mode == "stretch":
        return img.resize(canvas_for(img, tw, th), Image.LANCZOS)
    raise ValueError(f"mode must be crop, pad or stretch, got {mode!r}")


def load_image(path):
    """Open an image upright (phone photos: apply the EXIF rotation) as RGB."""
    return ImageOps.exif_transpose(Image.open(path)).convert("RGB")


def prepare(path, dims=None, aspect_ratio=None, mode="pad", anchor="center", fill="black"):
    """Returns (source image, prepared image, use_with) where use_with is the option string for
    infer_ref2va.py: '--aspect-ratio X', or '--height H --width W' when exact dims were given."""
    img = load_image(path)
    if dims:
        th, tw = dims
        use_with = f"--height {th} --width {tw}"
    else:
        aspect_ratio = aspect_ratio or pick_aspect_ratio(*img.size)
        th, tw = ASPECT_RATIOS[aspect_ratio]
        use_with = f"--aspect-ratio {aspect_ratio}"
    return img, fit_image(img, tw, th, mode, anchor, fill), use_with


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("images", nargs="+")
    ap.add_argument("--aspect-ratio", choices=list(ASPECT_RATIOS),
                    help="Default: picked from each image's shape")
    ap.add_argument("--dims", help="Output HEIGHTxWIDTH you'll generate at (multiples of 32), e.g. 768x576; "
                                       "the image gets its aspect ratio. Overrides --aspect-ratio")
    ap.add_argument("--mode", choices=["pad", "crop", "stretch"], default="pad",
                    help="pad: keep everything, fill borders (default, what --match-composition does); "
                         "crop: center-crop to the aspect ratio; stretch: distort")
    ap.add_argument("--anchor", choices=["center", "top", "bottom", "left", "right"], default="center",
                    help="Which part to keep when cropping")
    ap.add_argument("--fill", default="black", help="Pad fill: a colour (default black, e.g. #202020) or 'blur'")
    ap.add_argument("-o", "--output", help="Output path (single image) or directory (several images)")
    args = ap.parse_args()

    dims = None
    if args.dims:
        h, w = (int(x) for x in args.dims.lower().split("x"))
        if h % 32 or w % 32:
            ap.error("--dims must use multiples of 32")
        dims = (h, w)

    use_withs = set()
    for path in args.images:
        src, out, use_with = prepare(path, dims, args.aspect_ratio, args.mode, args.anchor, args.fill)
        stem = os.path.splitext(os.path.basename(path))[0] + "_prep.png"
        if args.output and len(args.images) == 1 and not os.path.isdir(args.output):
            dst = args.output
        else:
            dst = os.path.join(args.output or os.path.dirname(path) or ".", stem)
        os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
        out.save(dst)
        use_withs.add(use_with)
        print(f"{path}: {src.width}x{src.height} -> {out.width}x{out.height} ({args.mode}) -> {dst}")
    for use_with in sorted(use_withs):
        print(f"Use with: {use_with}")
    if len(use_withs) > 1:
        print("Note: images got different aspect ratios; run them as separate jobs (or pass --aspect-ratio).")


if __name__ == "__main__":
    main()
