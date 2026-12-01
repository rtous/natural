"""Prepare a reference image so it matches the video canvas (size, aspect, multiple of 32).

Ref2VA renders on a fixed canvas (--height/--width, default 480x832 landscape). If the reference
has a different aspect ratio (e.g. a portrait photo), the model has to reframe it. Giving it a
reference with the same shape as the output, and choosing an output orientation that matches the
image, avoids that.

Usage
-----
python prep_image.py photo.jpg                       # auto orientation, center-crop -> photo_prep.png
python prep_image.py photo.jpg --mode pad            # keep the whole image, pad with blurred borders
python prep_image.py photo.jpg --size 832x480        # force a canvas (HEIGHTxWIDTH)
python prep_image.py photo.jpg --anchor top          # crop keeping the top (e.g. faces)

It prints the matching --height/--width to pass to infer_ref2va.py / run_batch.py.
"""

import argparse
import os

from PIL import Image, ImageFilter, ImageOps

# Canvases (height, width): all multiples of 32, ~400k pixels like the tested 480x832.
CANVASES = {"landscape": (480, 832), "portrait": (832, 480), "square": (640, 640)}


def pick_canvas(w, h):
    r = w / h
    if r > 1.25:
        return CANVASES["landscape"]
    if r < 0.8:
        return CANVASES["portrait"]
    return CANVASES["square"]


def crop_to_aspect(img, tw, th, anchor="center"):
    w, h = img.size
    target = tw / th
    if w / h > target:  # too wide -> crop width
        cw = round(h * target)
        x = {"left": 0, "right": w - cw}.get(anchor, (w - cw) // 2)
        return img.crop((x, 0, x + cw, h))
    ch = round(w / target)  # too tall -> crop height
    y = {"top": 0, "bottom": h - ch}.get(anchor, (h - ch) // 2)
    return img.crop((0, y, w, y + ch))


def pad_to_aspect(img, tw, th, fill="blur"):
    w, h = img.size
    scale = min(tw / w, th / h)
    inner = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    if fill == "blur":
        bg = img.resize((tw, th), Image.LANCZOS).filter(ImageFilter.GaussianBlur(radius=max(tw, th) // 20))
    else:
        bg = Image.new("RGB", (tw, th), fill)
    bg.paste(inner, ((tw - inner.width) // 2, (th - inner.height) // 2))
    return bg


def prepare(path, size=None, mode="crop", anchor="center", fill="blur"):
    img = Image.open(path)
    img = ImageOps.exif_transpose(img).convert("RGB")  # phone photos: apply the EXIF rotation
    th, tw = size or pick_canvas(*img.size)
    if mode == "crop":
        out = crop_to_aspect(img, tw, th, anchor).resize((tw, th), Image.LANCZOS)
    elif mode == "pad":
        out = pad_to_aspect(img, tw, th, fill)
    else:  # stretch
        out = img.resize((tw, th), Image.LANCZOS)
    return img, out, (th, tw)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("images", nargs="+")
    ap.add_argument("--size", help="HEIGHTxWIDTH canvas (multiples of 32), e.g. 832x480. Default: by orientation")
    ap.add_argument("--mode", choices=["crop", "pad", "stretch"], default="crop",
                    help="crop: center-crop to the canvas aspect (default); pad: keep everything, fill borders; "
                         "stretch: distort")
    ap.add_argument("--anchor", choices=["center", "top", "bottom", "left", "right"], default="center",
                    help="Which part to keep when cropping")
    ap.add_argument("--fill", default="blur", help="Pad fill: 'blur' (default) or a colour like black / #202020")
    ap.add_argument("-o", "--output", help="Output path (single image) or directory (several images)")
    args = ap.parse_args()

    size = None
    if args.size:
        h, w = (int(x) for x in args.size.lower().split("x"))
        if h % 32 or w % 32:
            ap.error("--size must use multiples of 32")
        size = (h, w)

    canvases = set()
    for path in args.images:
        src, out, (th, tw) = prepare(path, size, args.mode, args.anchor, args.fill)
        stem = os.path.splitext(os.path.basename(path))[0] + "_prep.png"
        if args.output and len(args.images) == 1 and not os.path.isdir(args.output):
            dst = args.output
        else:
            dst = os.path.join(args.output or os.path.dirname(path) or ".", stem)
        os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
        out.save(dst)
        canvases.add((th, tw))
        print(f"{path}: {src.width}x{src.height} -> {tw}x{th} ({args.mode}) -> {dst}")
    for th, tw in sorted(canvases):
        print(f"Use with: --height {th} --width {tw}")
    if len(canvases) > 1:
        print("Note: images got different canvases; run them as separate jobs (or pass --size).")


if __name__ == "__main__":
    main()
