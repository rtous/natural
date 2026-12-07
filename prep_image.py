"""Prepare a reference image so it matches the video's aspect ratio (landscape, portrait, square).

Ref2VA renders on a fixed frame (--aspect-ratio x --size in infer_ref2va.py, default landscape
832x480). If the reference has a different shape (e.g. a portrait photo), the model has to reframe
it. Giving it a reference with the same shape as the output, and choosing an output aspect ratio
that matches the image, avoids that. Images keep their resolution: only the shape changes, and
the pipeline resizes references itself (--ref-short-edge).

Usage
-----
python prep_image.py photo.jpg                       # auto orientation, center-crop -> photo_prep.png
python prep_image.py photo.jpg --mode pad            # keep the whole image, pad with blurred borders
python prep_image.py photo.jpg --aspect-ratio square  # force an aspect ratio
python prep_image.py photo.jpg --dims 832x480        # force exact dimensions (HEIGHTxWIDTH)
python prep_image.py photo.jpg --anchor top          # crop keeping the top (e.g. faces)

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


def pad_to_aspect(img, tw, th, fill="blur"):
    """img on a canvas of the aspect ratio tw:th, at img's own resolution, borders filled."""
    tw, th = canvas_for(img, tw, th)
    w, h = img.size
    scale = min(tw / w, th / h)
    inner = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    if fill == "blur":
        bg = img.resize((tw, th), Image.LANCZOS).filter(ImageFilter.GaussianBlur(radius=max(tw, th) // 20))
    else:
        bg = Image.new("RGB", (tw, th), fill)
    bg.paste(inner, ((tw - inner.width) // 2, (th - inner.height) // 2))
    return bg


def fit_image(img, tw, th, mode="crop", anchor="center", fill="blur"):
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


def prepare(path, dims=None, aspect_ratio=None, mode="crop", anchor="center", fill="blur"):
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
    ap.add_argument("--mode", choices=["crop", "pad", "stretch"], default="crop",
                    help="crop: center-crop to the aspect ratio (default); pad: keep everything, fill borders; "
                         "stretch: distort")
    ap.add_argument("--anchor", choices=["center", "top", "bottom", "left", "right"], default="center",
                    help="Which part to keep when cropping")
    ap.add_argument("--fill", default="blur", help="Pad fill: 'blur' (default) or a colour like black / #202020")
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
