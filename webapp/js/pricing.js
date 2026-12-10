/*
 * Prices. A single video goes from $0.99 (Fast, Small) to $4.99 (Full, Large), roughly
 * following its GPU time: quality multiplies the steps (4 / 8 / 30), size the pixels.
 * The backend must compute the price itself (never trust the browser's); keep this table in
 * sync with it, or fetch it from the backend later.
 */
const Pricing = (() => {
  const CURRENCY = "USD";
  const PER_VIDEO = {
    //         small  medium  large
    turbo4: { small: 0.99, medium: 1.49, large: 1.99 },
    turbo8: { small: 1.49, medium: 1.99, large: 2.99 },
    full:   { small: 2.49, medium: 3.49, large: 4.99 },
  };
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

  function price(input) {
    return PER_VIDEO[input.quality][tier(input)];
  }

  const fmt = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: CURRENCY }).format(n);

  return { PER_VIDEO, SUBSCRIPTION, tier, price, fmt };
})();
