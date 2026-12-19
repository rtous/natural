/*
 * Prices, per quality, size and length. Lowered for Full and long videos on 2026-12-12 (the owner's
 * decision): 10 s costs ~2.5-3x the 1 s price, and Full ~1.3-1.7x Fast. They still rise with GPU
 * time, but less than it does: the GPU is a small part of the price. All halved on 2026-12-15
 * (the owner's decision), rounded to end in 9 cents: from $0.49 to $4.49.
 * The backend charges from its own copy (backend/src/credit.js, PRICES): keep both the same.
 */
const Pricing = (() => {
  const CURRENCY = "USD";
  // Cents, by frames: 22 (1 s), 56 (2 s), 73 (3 s), 124 (5 s), 243 (10 s). Not every
  // combination can be chosen (UI.maxFrames); the unused ones are priced anyway.
  const PRICES = {
    turbo4: { small: [49, 59, 69, 89, 129], medium: [59, 79, 89, 119, 179], large: [79, 99, 129, 169, 279] },
    turbo8: { small: [59, 69, 89, 99, 149], medium: [69, 89, 109, 139, 229], large: [89, 129, 149, 199, 329] },
    full:   { small: [69, 89, 99, 129, 199], medium: [79, 109, 129, 179, 299], large: [99, 149, 189, 279, 449] },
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

  // Images, by quality and size (the owner's decisions, 2026-12-17 and 19): Low is free, Medium $0.39
  // at any size, Max $0.59 to $0.99. The backend's copy: backend/src/credit.js, IMAGE_PRICES.
  const IMAGE_PRICES = {
    turbo4: { small: 0, medium: 0, large: 0 },
    full: { small: 39, medium: 39, large: 39 },
    max: { small: 59, medium: 79, large: 99 },
  };
  /** An image's price in dollars. */
  const imagePrice = (quality, size) => IMAGE_PRICES[quality][size] / 100;

  const fmt = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: CURRENCY }).format(n);

  return { PRICES, tier, price, priceOf, imagePrice, fmt };
})();
