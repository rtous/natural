// The payment page (signed in): pay for the pending video once, or take the monthly plan.
(() => {
  const $ = (id) => document.getElementById(id);
  const pending = Pending.load();
  const user = API.currentUser();

  if (!user) return; // common.js is sending the user to sign in
  // Payments off (the beta): the form queues videos itself.
  if (!API.PAYMENTS) return location.replace(pending ? "new.html?edit" : "new.html");
  if (!pending) {
    $("nothing").hidden = false;
    return;
  }
  // Already on the monthly plan (e.g. started in another tab): nothing to pay.
  if (user?.plan) return queueWithPlan();

  const req = pending.request;
  const price = Pricing.price(req);
  const S = Pricing.SUBSCRIPTION;
  $("pay").hidden = false;

  // ---------------------------------------------------------------- the order
  $("o-thumb").src = req.reference.thumb;
  $("o-prompt").textContent = req.prompt;
  const d = Shapes.outputDims(req, req.reference);
  $("o-chips").innerHTML = [
    UI.QUALITY[req.quality].label,
    `${UI.SIZE[req.size || "reference"]}${d ? ` · ${d.width}×${d.height}` : ""}`,
    UI.SHAPE[req.aspect_ratio],
    "22 frames · ~0.9 s",
  ].map((c) => `<span class="chip">${UI.esc(c)}</span>`).join("");
  $("o-price").textContent = Pricing.fmt(price);
  $("pay-btn").textContent = `Pay ${Pricing.fmt(price)}`;

  // Prices table, highlighting this video's.
  const tier = Pricing.tier(req);
  $("price-table").innerHTML = ["turbo4", "turbo8", "full"].map((q) =>
    `<tr><th>${UI.QUALITY[q].label}</th>${["small", "medium", "large"].map((s) =>
      `<td class="${q === req.quality && s === tier ? "here" : ""}">${Pricing.fmt(Pricing.priceOf(q, s, req.frames))}</td>`).join("")}</tr>`
  ).join("");

  $("receipt").innerHTML = `The receipt goes to <b>${UI.esc(user.email)}</b>. Follow your video in <a href="requests.html">My requests</a>.`;

  // ---------------------------------------------------------------- pay once
  const err = $("pay-error");
  $("pay-form").addEventListener("input", () => (err.hidden = true));
  $("pay-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("pay-btn");
    btn.disabled = true;
    btn.textContent = "Processing payment…";
    try {
      const r = await API.payForRequest(req);
      Pending.clear();
      location.href = `requests.html?new=${r.id}`;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = `Pay ${Pricing.fmt(price)}`;
    }
  });

  // ---------------------------------------------------------------- monthly plan
  const planLabel = `Get the monthly plan · ${Pricing.fmt(S.price)}/${S.period}`;
  $("plan-name").textContent = S.name;
  $("plan-price").textContent = Pricing.fmt(S.price);
  $("plan-period").textContent = S.period;
  $("plan-btn").textContent = planLabel;

  $("plan-btn").addEventListener("click", async () => {
    const btn = $("plan-btn");
    btn.disabled = true;
    btn.textContent = "Starting your plan…";
    try {
      await API.subscribe();
      await queueWithPlan();
    } catch (ex) {
      UI.toast(ex.message, "error");
      btn.disabled = false;
      btn.textContent = planLabel;
    }
  });

  async function queueWithPlan() {
    const r = await API.createRequest(pending.request);
    Pending.clear();
    location.href = `requests.html?new=${r.id}`;
  }
})();
