// The "New image" form: a prompt, a quality (Max and Medium, paid; Low, free), a size and a shape. Simpler
// than the video form (js/new.js), whose credit, email and sign-up handling it follows.
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $("form");
  const prompt = $("prompt");

  // The filled-in form, kept in this tab while the user signs up or buys credit, and after sending,
  // for variations: as the video form's (Pending, js/common.js), under its own key.
  const Kept = { ...Pending, KEY: "naturalai.pending.image" };

  const EXAMPLES = [
    "A red fox sitting in fresh snow at dawn, soft golden light, shallow depth of field, wildlife photo.",
    "A cozy reading nook by a rainy window, warm lamp light, a cup of tea and an open book, cinematic photo.",
    "A lighthouse on a rocky coast at sunset, dramatic clouds, waves crashing, oil painting.",
    "A small robot watering plants in a sunny greenhouse, detailed 3D illustration, soft colors.",
  ];
  let example = 0;

  const val = (name) => form.querySelector(`input[name="${name}"]:checked`).value;
  let sizeBeforeMax = null; // the size chosen before picking Max, to give it back

  function state() {
    const quality = val("quality");
    // Max is always Large (the backend does the same).
    return { prompt: prompt.value.trim(), quality, size: quality === "max" ? "large" : val("size"), aspect_ratio: val("aspect") };
  }

  const priceCents = (s) => Math.round(Pricing.imagePrice(s.quality) * 100);
  const hasCredit = (s, user) => (user.credit_cents || 0) >= priceCents(s);
  const priceLabel = (q) => (Pricing.imagePrice(q) ? Pricing.fmt(Pricing.imagePrice(q)) : "Free");

  // ---------------------------------------------------------------- render
  function render() {
    const s = state();
    const user = API.currentUser();
    const n = prompt.value.length;
    $("prompt-count").textContent = `${n} character${n === 1 ? "" : "s"}`;

    form.querySelectorAll("[data-price]").forEach((el) => (el.textContent = priceLabel(el.dataset.price)));
    form.querySelectorAll("[data-size]").forEach((el) => {
      const [w, h] = UI.imageDims(s.quality, el.dataset.size, s.aspect_ratio);
      el.textContent = `${w}×${h}`;
    });
    $("free-note").hidden = s.quality !== "turbo4";
    // Max: Large only. The user's own size choice comes back with another quality.
    const max = s.quality === "max";
    const sizeInput = (v) => form.querySelector(`input[name="size"][value="${v}"]`);
    if (max && sizeBeforeMax === null) {
      sizeBeforeMax = val("size");
      sizeInput("large").checked = true;
    } else if (!max && sizeBeforeMax !== null) {
      sizeInput(sizeBeforeMax).checked = true;
      sizeBeforeMax = null;
    }
    sizeInput("medium").disabled = max;
    $("max-size-note").hidden = !max;

    const [w, h] = UI.imageDims(s.quality, s.size, s.aspect_ratio);
    $("sum-dims").textContent = `${UI.SIZE[s.size]} · ${UI.SHAPE[s.aspect_ratio]} · ${w}×${h}`;
    $("sum-quality").textContent = UI.IMAGE_QUALITY[s.quality].label;
    $("sum-time").textContent = UI.IMAGE_QUALITY[s.quality].wait;

    // Credit: shown at the top for signed-in users; a Medium or Max image's price comes out of it.
    $("credit").hidden = !user;
    if (user) $("credit-amount").textContent = UI.money(user.credit_cents);
    // "=== false": a user cached before this existed doesn't say.
    $("verify").hidden = user?.verified !== false;
    if (user?.verified === false) {
      $("verify-email").textContent = user.email;
      $("verify-credit").textContent = user.welcome_cents
        ? ` to make free images and get your ${UI.money(user.welcome_cents)} of free credit` : " to make free images";
    }
    const free = !priceCents(s);
    const short = !!user && !free && !hasCredit(s, user);
    $("sum-price").innerHTML = free
      ? `<b>Free</b>${user?.verified === false ? ' <span class="warn-text small">· confirm your email first</span>' : ""}`
      : `<b>${priceLabel(s.quality)}</b> <span class="${short ? "warn-text" : "muted"} small">${
        short ? '· not enough credit · <button type="button" class="link-btn" id="price-add">Add credit</button>' : "from your credit"}</span>`;
    $("sum-pay-note").hidden = !!user;
  }

  prompt.addEventListener("input", () => { $("err-prompt").hidden = true; render(); });
  $("example").addEventListener("click", () => {
    prompt.value = EXAMPLES[example++ % EXAMPLES.length];
    $("err-prompt").hidden = true;
    render();
  });
  form.addEventListener("change", render);

  // The credit can change elsewhere (a refund, another tab): api.js tells when it read a new one.
  window.addEventListener("naturalai:user", () => {
    const u = API.currentUser();
    if (waiting && u?.verified) UI.toast(`Email confirmed. You can make free images now.`, "ok");
    waiting = !!u && !u.verified;
    render();
  });

  // ---------------------------------------------------------------- confirming the email
  // The link opens in another tab (or device): look again when the user comes back to this one.
  let waiting = !!API.currentUser() && !API.currentUser().verified;
  document.addEventListener("visibilitychange", () => {
    if (waiting && document.visibilityState === "visible") API.refreshUser();
  });
  $("verify-resend").addEventListener("click", async () => {
    const btn = $("verify-resend");
    btn.disabled = true;
    try {
      await API.resendConfirmation();
      UI.toast("Sent. It can take a minute to arrive.", "ok");
    } catch (e) {
      UI.toast(e.message, "error");
      API.refreshUser(); // maybe confirmed meanwhile
    }
    btn.disabled = false;
  });

  // ---------------------------------------------------------------- buying credit
  const creditDialog = $("credit-dialog");
  async function openCredit() {
    creditDialog.showModal();
    const box = $("credit-packs");
    try {
      const info = await API.creditPacks();
      if (!info.enabled) {
        box.innerHTML = '<span class="muted small">Buying credit isn\'t available yet.</span>';
        return;
      }
      box.innerHTML = info.packs.map((p) =>
        `<button type="button" class="pack" data-pack="${p.id}"><b>${UI.money(p.credit_cents)}</b>` +
        `<span class="muted small">credit</span></button>`).join("");
    } catch (err) {
      box.innerHTML = `<span class="field-error">${UI.esc(err.message)}</span>`;
    }
  }
  $("credit-add").addEventListener("click", openCredit);
  $("credit-close").addEventListener("click", () => creditDialog.close());
  $("credit-packs").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-pack]");
    if (!btn) return;
    $("credit-packs").querySelectorAll("button").forEach((b) => (b.disabled = true));
    btn.querySelector(".muted").textContent = "Opening Stripe…";
    keepForm(); // to find it again when back from Stripe
    try {
      await API.buyCredit(btn.dataset.pack, "image"); // leaves the page; Stripe brings the user back here
    } catch (err) {
      UI.toast(err.message || "Couldn't start the payment.", "error");
      creditDialog.close();
    }
  });
  $("sum-price").addEventListener("click", (e) => { if (e.target.closest("#price-add")) openCredit(); });

  // Back from Stripe: the webhook adds the credit within a few seconds, so read it again a few times.
  const creditParam = new URLSearchParams(location.search).get("credit");
  if (creditParam) {
    history.replaceState(null, "", location.pathname + location.search.replace(/[?&]credit=\w+/, "").replace(/^&/, "?"));
    if (creditParam === "paid") {
      UI.toast("Payment received. Your credit will update in a moment.", "ok");
      const start = API.currentUser()?.credit_cents;
      let tries = 0;
      const poll = setInterval(async () => {
        await API.refreshUser();
        if (++tries >= 8 || API.currentUser()?.credit_cents !== start) clearInterval(poll);
      }, 2000);
    } else if (creditParam === "cancelled") {
      UI.toast("Payment cancelled. Nothing was charged.");
    }
  }

  // ---------------------------------------------------------------- submit
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const s = state();
    $("err-prompt").hidden = !!s.prompt;
    if (!s.prompt) {
      prompt.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    // Signed out: a free account first, then back here with the form filled in, to press Generate.
    const user = API.currentUser();
    if (!user) {
      keepForm();
      location.href = `signup.html?next=${encodeURIComponent("new-image.html?edit")}`;
      return;
    }
    if (!priceCents(s) && user.verified === false) {
      UI.toast("Confirm your email first to make free images. We sent you a link.", "error");
      $("verify").scrollIntoView({ behavior: "smooth", block: "center" });
      API.refreshUser(); // maybe confirmed on another device
      return;
    }
    if (!hasCredit(s, user) && user.welcome_cents >= priceCents(s)) {
      UI.toast(`Confirm your email first to get your ${UI.money(user.welcome_cents)} of free credit. We sent you a link.`, "error");
      $("verify").scrollIntoView({ behavior: "smooth", block: "center" });
      API.refreshUser();
      return;
    }
    if (!hasCredit(s, user)) {
      UI.toast(`This image costs ${priceLabel(s.quality)} and you have ${UI.money(user.credit_cents)}. Add credit, or use Low quality for free.`, "error");
      openCredit();
      return;
    }
    const btn = $("submit");
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      const r = await API.createImage(s);
      keepForm(); // the next image starts from this one: users try variations
      location.href = `requests.html?new=${encodeURIComponent(r.id)}`;
    } catch (err) {
      UI.toast(err.message || "Couldn't add the request.", "error");
      btn.disabled = false;
      btn.textContent = "Generate";
    }
  });

  // ---------------------------------------------------------------- back to the form
  function keepForm() {
    const radios = {};
    form.querySelectorAll("input[type=radio]:checked").forEach((r) => (radios[r.name] = r.value));
    try { Kept.save({ ui: { prompt: prompt.value, radios }, user: API.currentUser()?.email || null }); } catch { Kept.clear(); }
  }

  const kept = Kept.load();
  const editing = new URLSearchParams(location.search).has("edit");
  // Someone else's form (another account was signed in here): never shown.
  if (kept?.user && kept.user !== API.currentUser()?.email) Kept.clear();
  else if (kept) {
    prompt.value = kept.ui.prompt || "";
    for (const [name, value] of Object.entries(kept.ui.radios || {})) {
      const r = form.querySelector(`input[name="${name}"][value="${value}"]`);
      if (r) r.checked = true;
    }
    $("last-form").hidden = editing || !!creditParam;
    if (editing && API.currentUser()) UI.toast("You're signed in. Press Generate to send your image.", "ok");
  }
  $("start-over").addEventListener("click", () => {
    Kept.clear();
    location.href = "new-image.html";
  });

  render();
})();
