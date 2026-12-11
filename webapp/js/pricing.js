/*
 * Prices, per quality, size and length. The 1 s price goes from $0.99 (Fast, Small) to $4.99
 * (Full, Large), roughly following GPU time: quality multiplies the steps (4 / 8 / 30), size the
 * pixels. Longer videos cost x1.5 (2 s), x2 (3 s) and x3 (5 s), rounded to .49 / .99: part of each
 * job's time is fixed, so 5 s takes ~2.4x the GPU time of 1 s, not 5x.
 * The backend charges from its own copy (backend/src/credit.js, PRICES): keep both the same.
 */
const Pricing = (() => {
  const CURRENCY = "USD";
  // Cents, by frames: 22 (1 s), 56 (2 s), 73 (3 s), 124 (5 s). Full / Large is limited to 2 s.
  const PRICES = {
    turbo4: { small: [99, 149, 199, 299],  medium: [149, 199, 299, 449], large: [199, 299, 399, 599] },
    turbo8: { small: [149, 199, 299, 449], medium: [199, 299, 399, 599], large: [299, 449, 599, 899] },
    full:   { small: [249, 349, 499, 749], medium: [349, 499, 699, 1049], large: [499, 749, 999, 1499] },
  };
  const FRAMES = [22, 56, 73, 124];
  const SUBSCRIPTION = { name: "Monthly plan", price: 9.99, period: "month" };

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

  return { PRICES, SUBSCRIPTION, tier, price, priceOf, fmt };
})();
