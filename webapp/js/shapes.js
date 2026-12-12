/*
 * Output sizes and shapes, mirroring infer.py (SIZES, dims_from_image) so the form can show
 * the exact video dimensions before the request is sent.
 */
const Shapes = (() => {
  // [height, width], as in infer.py
  const SIZES = {
    large: { landscape: [768, 1344], portrait: [1344, 768], square: [768, 768] },
    medium: { landscape: [480, 832], portrait: [832, 480], square: [480, 480] },
    small: { landscape: [320, 544], portrait: [544, 320], square: [320, 320] },
  };
  const MULTIPLE = 32;
  const ASPECT_MAX = 3.0;

  function fromImage(size, imgW, imgH) {
    const [bh, bw] = SIZES[size].landscape;
    const r = Math.min(Math.max(imgW / imgH, 1 / ASPECT_MAX), ASPECT_MAX);
    // Python's round() is banker's rounding; the .5 case practically never happens here.
    const height = Math.max(MULTIPLE, Math.round(Math.sqrt((bh * bw) / r) / MULTIPLE) * MULTIPLE);
    const width = Math.max(MULTIPLE, Math.round((height * r) / MULTIPLE) * MULTIPLE);
    return { width, height };
  }

  // "Reference image's size": the image's own resolution in multiples of 32, scaled down (same
  // shape) to the large size when it is bigger than that, the model's native resolution. Sent to
  // the endpoint as explicit height/width.
  const MAX_PIXELS = 768 * 1344;
  const MIN_PIXELS = 320 * 544; // below the small size: poor results
  function fromImageNative(imgW, imgH) {
    const pixels = imgW * imgH;
    const capped = pixels > MAX_PIXELS;
    const tooSmall = pixels < MIN_PIXELS;
    // Above the limit it is exactly what "large" with the image's shape gives (infer.py).
    if (capped) return { ...fromImage("large", imgW, imgH), capped, tooSmall };
    const r = Math.min(Math.max(imgW / imgH, 1 / ASPECT_MAX), ASPECT_MAX);
    const height = Math.max(MULTIPLE, Math.round(Math.sqrt(pixels / r) / MULTIPLE) * MULTIPLE);
    const width = Math.max(MULTIPLE, Math.round((height * r) / MULTIPLE) * MULTIPLE);
    return { width, height, capped, tooSmall };
  }

  function outputDims(input, reference) {
    if (input.height && input.width) return { width: input.width, height: input.height };
    if (input.size === "reference") return reference ? fromImageNative(reference.width, reference.height) : null;
    // "image": the first image's shape; "video": the reference video's. `reference` is that file.
    if (["image", "video"].includes(input.aspect_ratio)) {
      if (!reference) return null;
      return fromImage(input.size, reference.width, reference.height);
    }
    const [height, width] = SIZES[input.size][input.aspect_ratio];
    return { width, height };
  }

  function describe(w, h) {
    const r = w / h;
    if (r > 1.08) return "landscape";
    if (r < 1 / 1.08) return "portrait";
    return "square";
  }

  // Closest standard shape to an image.
  function closest(w, h) {
    const r = Math.log(w / h);
    let best = null;
    for (const s of ["landscape", "portrait", "square"]) {
      const [th, tw] = SIZES.medium[s];
      const d = Math.abs(r - Math.log(tw / th));
      if (!best || d < best.d) best = { s, d };
    }
    return best.s;
  }

  // Whether the image already has (nearly) the shape of a standard ratio: then padding or not
  // makes no visible difference.
  function matches(imgW, imgH, shape) {
    const [th, tw] = SIZES.medium[shape];
    return Math.abs(Math.log(imgW / imgH) - Math.log(tw / th)) < 0.06;
  }

  function ratioLabel(w, h) {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const g = gcd(w, h);
    const a = w / g, b = h / g;
    if (a <= 21 && b <= 21) return `${a}:${b}`;
    return w >= h ? `${(w / h).toFixed(2)}:1` : `1:${(h / w).toFixed(2)}`;
  }

  return { SIZES, fromImage, fromImageNative, outputDims, describe, closest, matches, ratioLabel };
})();
