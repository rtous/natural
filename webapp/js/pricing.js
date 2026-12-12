/*
 * Prices, per quality, size and length. Lowered for Full and long videos on 2026-12-12 (the owner's
 * decision): 10 s costs ~2.5-3x the 1 s price, and Full ~1.3-1.7x Fast. They still rise with GPU
 * time, but less than it does: the GPU is a small part of the price.
 * The backend charges from its own copy (backend/src/credit.js, PRICES): keep both the same.
 */
const Pricing = (() => {
  const CURRENCY = "USD";
  // Cents, by frames: 22 (1 s), 56 (2 s), 73 (3 s), 124 (5 s), 243 (10 s). Not every
  // combination can be chosen (UI.maxFrames); the unused ones are priced anyway.
  const PRICES = {
    turbo4: { small: [99, 119, 139, 169, 249], medium: [119, 149, 179, 229, 349], large: [149, 199, 249, 329, 549] },
    turbo8: { small: [119, 139, 169, 199, 299], medium: [139, 179, 219, 279, 449], large: [179, 249, 299, 399, 649] },
    full:   { small: [129, 169, 199, 249, 399], medium: [159, 219, 259, 349, 599], large: [199, 299, 369, 549, 899] },
  };
  const FRAMES = [22, 56, 73, 124, 243];

  // "Reference image's size" (explicit height/width) is priced as the size whose pixel count
  // it doesn't exceed.
  function tier(input) {
    if (input.size && input.size !== "reference") return input.size;
    const px = (input.width || 0) * (input.height || 0);
    if (px <= 320 * 544) return "small";
    if (px <= 480 * 832) return "medium";
    return "large";
  }

  /** In dollars. Without frames (older requests), the 1 s price. */
  function priceOf(quality, size, frames = 22) {
    const i = Math.max(0, FRAMES.indexOf(Number(frames)));
    return PRICES[quality][size][i] / 100;
  }

  function price(input) {
    return priceOf(input.quality, tier(input), input.frames);
  }

  const fmt = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: CURRENCY }).format(n);

  return { PRICES, tier, price, priceOf, fmt };
})();
