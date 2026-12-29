// The "New image" form: a character put in a scene (Character swap, the first tab), from the prompt only,
// or with up to two reference images, a prompt, a quality
// and size (Max and Large) and a shape (Landscape), unless changed in Advanced settings. With references only Max is offered: the
// backend sends them to the video model's references endpoint (Ref2VA). Simpler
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
  const REF_EXAMPLES = [
    "The person in image 1 sitting by the window of a cozy café, warm morning light, natural photo.",
    "The person in image 1 walking on a beach at sunset, wearing the clothes of image 2, candid photo.",
  ];
  let example = 0;

  // The images of the Character swap tab (the scene and the character) and of the Reference tab (up to
  // two), each { name, width, height, dataUrl, thumb, url, source } (js/refs.js),
  // and the description of one from the library, or of the user's own (Refs.describe, or Refs.madeFrom if made here).
  // A swap is what Reference does with two images and its first guide ("person", js/guides.js), with its
  // texts already written: they are in Advanced settings. In them the images are "image 1" and "image 2" too.
  const sets = { swap: [null, null], reference: [null, null] };
  const isSwap = () => val("mode") === "swap";
  const imagesNow = () => sets[isSwap() ? "swap" : "reference"];
  const slots = [...form.querySelectorAll(".slot[data-slot]")];
  // They stay in the slot they were put in. A lone one in the second slot is "image 2" in the form, and
  // "image 1" in what is sent (js/guides.js, loneSent).
  const lone = () => val("mode") === "reference" && !sets.reference[0] && !!sets.reference[1];
  const shown = (text) => (lone() ? Guides.loneShown(text) : text);
  const sent = (text) => (lone() ? Guides.loneSent(text) : text);
  const sentFields = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, sent(v)]));
  let qualityBeforeRef = null; // the quality chosen before the Reference tab, to give it back

  const val = (name) => form.querySelector(`input[name="${name}"]:checked`).value;
  // The camera angle and technical texts, filled in (new-image.html) and editable. The angle and the
  // framing chosen are sent as one camera text (Guides.camera). The backend adds them to the prompt,
  // or to a guided prompt's description of the shot.
  const cameraAngle = $("camera-angle");
  const technicalPrompt = $("technical-prompt");
  // Advanced settings' manual prompt: if not empty, the model gets it as it is, instead of the one made
  // from the form's other texts, which aren't checked nor sent.
  const manualPrompt = $("manual-prompt");
  const manual = () => manualPrompt.value.trim();
  manualPrompt.addEventListener("input", () => { $("err-manual").hidden = true; render(); });

  // With reference images, the kind of image (js/guides.js, the video form's guides for 1 or 2
  // reference images) or "own" for the user's own prompt. Chosen for each number of images; what is
  // typed in a field is kept for the others that have it. Without images, always the user's prompt.
  // auto: what the form itself wrote in a field (Guides.autofill).
  const guides = { chosen: {}, fields: {}, auto: {} };
  const filesOf = (s) => ({ use: "reference", images: s.swap ? 2 : s.images.length, video: false, still: true });
  /** The guide in use, or null with the user's own prompt. Until one is chosen: the first one, or
   * their own if they already wrote it. */
  function guideFor(s) {
    if (s.swap) return Guides.find("person");
    if (!s.images.length) return null;
    const files = filesOf(s);
    const chosen = guides.chosen[files.images] || (prompt.value.trim() ? "own" : null);
    return chosen === "own" ? null : Guides.available(files).find((g) => g.id === chosen) || Guides.available(files)[0] || null;
  }

  function state() {
    const swap = isSwap(), reference = swap || val("mode") === "reference";
    const given = imagesNow();
    const quality = reference ? "max" : val("quality");
    // With two references the angle and the framing are the scene's, and part of its description.
    const images = reference ? given.filter(Boolean) : [];
    // An edit keeps the angle, the framing and the look of its image.
    const noLook = swap || !!guideFor({ swap, images })?.noLook;
    const noCamera = noLook || images.length > 1;
    return { prompt: prompt.value.trim(), quality, size: val("size"), aspect_ratio: val("aspect"),
             images, reference, swap, noCamera, noLook,
             camera_prompt: noCamera ? "" : Guides.camera(cameraAngle.value, val("framing")), technical_prompt: noLook ? "" : technicalPrompt.value.trim() }; // a swap keeps the look of its scene
  }

  // Combinations of two library images with a saved result (backend/src/swaps.js): given at once, free.
  let freeSwaps = [];
  const loadFreeSwaps = () => API.freeSwaps().then((x) => { freeSwaps = x; render(); }, (e) => console.warn("Free swaps:", e));
  const savedFor = (s) => (s.images.length === 2 && asWritten(guideFor(s), s) && freeSwaps.find((x) => x.aspect === s.aspect_ratio
    && x.scene === s.images[0].source?.library && x.character === s.images[1].source?.library)) || null;
  const isSaved = (s) => !!savedFor(s);

  const priceCents = (s) => (isSaved(s) ? 0 : Math.round(Pricing.imagePrice(s.quality, s.size) * 100));
  const hasCredit = (s, user) => (user.credit_cents || 0) >= priceCents(s);
  const priceLabel = (quality, size) => (Pricing.imagePrice(quality, size) ? Pricing.fmt(Pricing.imagePrice(quality, size)) : "Free");

  /** The Prompt card is in Advanced settings for a swap, whose texts are already written; else after the images. */
  function placePrompt(swap) {
    const card = $("prompt-card");
    if (swap !== $("advanced-body").contains(card)) {
      if (swap) $("advanced-body").prepend(card);
      else $("images").after(card);
    }
    form.querySelectorAll(".col-main .step").forEach((x) => (x.hidden = swap)); // only one card is left: no numbers
    form.querySelectorAll(".col-main > section .step").forEach((x, n) => (x.textContent = n + 1));
  }

  // ---------------------------------------------------------------- render
  function render() {
    const s = state();
    placePrompt(s.swap);

    // Images: the Reference tab shows the slots, and allows only Max (the quality before comes back after).
    const qualityInput = (v) => form.querySelector(`input[name="quality"][value="${v}"]`);
    if (s.reference && qualityBeforeRef === null) {
      qualityBeforeRef = val("quality");
      qualityInput("max").checked = true;
    } else if (!s.reference && qualityBeforeRef !== null) {
      qualityInput(qualityBeforeRef).checked = true;
      qualityBeforeRef = null;
    }
    ["full", "turbo4"].forEach((q) => (qualityInput(q).disabled = s.reference));
    $("ref-quality-note").hidden = !s.reference;
    $("slots").hidden = !s.reference;
    $("mode-desc").textContent = s.swap
      ? "The character takes the place of the person in the scene. The prompt is written for you: you can change it in Advanced settings, below."
      : s.reference
      ? "The image keeps who or what is in them and puts it in the scene you describe."
      : "No images: the picture is made from your prompt alone.";
    $("prompt-help").textContent = s.reference
      ? "Say what to take from each image, calling them “image 1” and “image 2”, then describe the scene, the light and the style. In English if you can."
      : "Describe the whole image: who or what is in it, the place, the light and the style. In English if you can.";
    $("camera-block").hidden = s.noCamera; // not by the text, which can be empty: no angle, and "Nothing" as the framing
    $("technical-block").hidden = s.noLook;
    $("framing-desc").textContent = Guides.FRAMING[val("framing")].desc;
    prompt.placeholder = s.reference ? shown(REF_EXAMPLES[0]) : EXAMPLES[0];
    renderGuides(s);
    renderSentPrompt(s);
    slots.forEach((slot, n) => {
      const i = imagesNow()[n];
      slot.querySelector(".slot-title").textContent = (s.swap ? ["Scene", "Character"] : ["Image 1", "Image 2 (optional)"])[n];
      slot.querySelector(".dz-empty").hidden = !!i;
      slot.querySelector(".dz-filled").hidden = !i;
      slot.querySelector('[data-act="mine"]').hidden = !API.currentUser();
      if (!i) return;
      const img = slot.querySelector("img");
      if (img.src !== i.url) img.src = i.url;
      slot.querySelector(".dz-name").textContent = i.name;
      slot.querySelector(".dz-meta").textContent = `“image ${n + 1}” · ${i.width}×${i.height} · ${Shapes.describe(i.width, i.height)}${Refs.isDescribing(i) ? " · writing its description…" : ""}`;
    });
    const user = API.currentUser();
    const n = prompt.value.length;
    $("prompt-count").textContent = `${n} character${n === 1 ? "" : "s"}`;

    const saved = isSaved(s);
    const labelNow = (quality, size) => (saved && quality === "max" ? "Free" : priceLabel(quality, size));
    form.querySelectorAll("[data-price]").forEach((el) => (el.textContent = labelNow(el.dataset.price, s.size)));

    $("free-note").hidden = s.quality !== "turbo4";

    const [w, h] = UI.imageDims(s.quality, s.size, s.aspect_ratio);
    form.querySelectorAll("[data-size]").forEach((el) =>
      (el.textContent = `${UI.imageDims(s.quality, el.dataset.size, s.aspect_ratio).join("×")} · ${labelNow(s.quality, el.dataset.size)}`));
    $("sum-dims").textContent = `${UI.SIZE[s.size]} · ${UI.SHAPE[s.aspect_ratio]} · ${w}×${h}` +
      (s.images.length ? ` · ${s.images.length} reference${s.images.length > 1 ? "s" : ""}` : "");
    $("sum-quality").textContent = UI.IMAGE_QUALITY[s.quality].label;
    SeedField.render();
    $("advanced-now").textContent = `${UI.IMAGE_QUALITY[s.quality].label} · ${UI.SIZE[s.size]} · ${UI.SHAPE[s.aspect_ratio]} · Seed ${$("sum-seed").textContent}${manual() ? " · Manual prompt" : ""}`;
    $("sum-time").textContent = saved ? "Ready at once" : UI.IMAGE_QUALITY[s.quality].wait;

    // Credit: shown at the top for signed-in users; a paid image's price comes out of it.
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
      ? `<b>Free</b>${!saved && user?.verified === false ? ' <span class="warn-text small">· confirm your email first</span>' : ""}`
      : `<b>${priceLabel(s.quality, s.size)}</b> <span class="${short ? "warn-text" : "muted"} small">${
        short ? '· not enough credit · <button type="button" class="link-btn" id="price-add">Add credit</button>' : "from your credit"}</span>`;
    $("sum-pay-note").hidden = !!user || saved; // a saved one needs no account
  }

  prompt.addEventListener("input", () => { $("err-prompt").hidden = true; render(); });
  [cameraAngle, technicalPrompt].forEach((x) => x.addEventListener("input", () => render()));

  // ---------------------------------------------------------------- guided prompts
  $("guides").addEventListener("change", (e) => {
    guides.chosen[state().images.length] = e.target.value; // then the form's "change" renders
    $("err-guide").hidden = $("err-prompt").hidden = true;
  });
  $("guide-fields").addEventListener("input", (e) => {
    guides.fields[e.target.dataset.field] = e.target.value;
    $("err-guide").hidden = true;
    render();
  });

  /** The choice of guide and its fields. Rebuilt only when they change, to keep the cursor in place. */
  function renderGuides(s) {
    const files = filesOf(s);
    const guide = guideFor(s);
    $("guide-block").hidden = !s.images.length && !s.swap;
    $("guide-choice").hidden = s.swap;
    $("own-prompt").hidden = !!guide;
    if (!s.images.length && !s.swap) return;
    const box = $("guides");
    const filesShown = `${files.images}-${lone()}`;
    if (box.dataset.n !== filesShown) {
      box.dataset.n = filesShown;
      box.innerHTML = [...Guides.available(files), { id: "own", title: "Write my own prompt", desc: "Free text, for anything else." }].map((g) =>
        `<label class="option"><input type="radio" name="guide" value="${g.id}"><span class="option-body"><span class="option-title">${UI.esc(shown(g.stillTitle || g.title))}</span>` +
        `<span class="muted small">${UI.esc(shown(g.stillDesc || g.desc))}</span></span></label>`).join("");
    }
    box.querySelector(`input[value="${guide?.id || "own"}"]`).checked = true;
    // In a swap an image is the scene or the character by its slot, also while the other one is missing.
    const given = s.swap ? imagesNow() : s.images;
    if (guide) Guides.autofill(guides, guide, files, given.flatMap((i, n) => (i ? [{ file: n, name: `Image ${n + 1}`, text: i.description, own: !i.source?.library }] : [])));
    const fields = $("guide-fields");
    const key = `${guide?.id}-${files.images}-${lone()}`;
    if (fields.dataset.key !== key) {
      fields.dataset.key = key;
      fields.innerHTML = (guide ? Guides.fieldsFor(guide, files) : []).map((x) =>
        `<label class="field-label" for="g-${x.id}">${UI.esc(shown(Guides.label(x, files.images)))}${Guides.isOptional(x, files) ? ' <span class="muted small">Optional</span>' : ""}</label>` +
        (x.hint ? `<p class="muted small">${UI.esc(x.hint)}</p>` : "") +
        (Guides.warning(x, files) ? `<div class="hint warn small" id="w-${x.id}">${UI.esc(Guides.warning(x, files))}</div>` : "") +
        `<textarea id="g-${x.id}"${Guides.warning(x, files) ? ` aria-describedby="w-${x.id}"` : ""} data-field="${x.id}" rows="${x.long ? 3 : 2}" maxlength="${Guides.MAX_FIELD}" placeholder="${UI.esc(`For example: ${x.placeholder}`)}"></textarea>`).join("");
    }
    fields.querySelectorAll("textarea").forEach((x) => { // only if it changed, to keep the cursor in place
      const text = guides.fields[x.dataset.field] || "";
      if (x.value !== text) x.value = text;
    });
  }

  /** Advanced settings: the prompt as the model gets it, once there is one. */
  function renderSentPrompt(s) {
    const files = filesOf(s);
    const guide = guideFor(s);
    const ready = guide && !(s.swap && s.images.length < 2) && !Guides.problem(guide.id, guides.fields, files);
    const text = ready || (!guide && s.prompt) ? Guides.modelPrompt({ prompt: sent(s.prompt), guide: guide && { task: guide.id, fields: sentFields(guides.fields) },
      camera: sent(s.camera_prompt), technical: sent(s.technical_prompt), images: files.images, frames: 22 }) : "";
    $("sent-prompt").hidden = !text;
    $("sent-prompt").textContent = text;
    $("sent-prompt-empty").hidden = !!text;
    $("sent-prompt-unused").hidden = !manual();
  }
  $("example").addEventListener("click", () => {
    const list = val("mode") === "reference" ? REF_EXAMPLES : EXAMPLES;
    prompt.value = shown(list[example++ % list.length]);
    $("err-prompt").hidden = true;
    render();
  });
  form.addEventListener("change", render);

  // ---------------------------------------------------------------- reference images
  async function loadFile(n, file, source, description) {
    if (!file) return;
    const images = imagesNow(); // the tab can change meanwhile
    try {
      images[n] = { ...(await Refs.prepare(file)), source, description };
      $("err-image").hidden = true;
      render();
      describeOwn();
    } catch (err) {
      UI.toast(err.message, "error");
    }
  }
  /** The user's own images are described, to fill in the prompt. Image 2 is usually a person to put in image 1. */
  const describeOwn = () => Object.values(sets).forEach((images) =>
    images.forEach((i, n) => Refs.describe(i, n === 1 ? "character" : "scene", render)));
  let untouched = true; // the swap's images are the page's own (startImages): the user hasn't removed any
  Refs.showUploads(form);
  slots.forEach((slot, n) => {
    const input = slot.querySelector("input[type=file]");
    const dz = slot.querySelector(".dropzone");
    slot.querySelector('[data-act="remove"]').addEventListener("click", (e) => { e.preventDefault(); imagesNow()[n] = null; untouched = false; render(); });
    slot.querySelector('[data-act="library"]').addEventListener("click", () => Refs.library((f, source, item) => loadFile(n, f, source, item.description),
      n === 1 ? "character" : "scene")); // image 2 is usually the person to put in image 1
    slot.querySelector('[data-act="mine"]').addEventListener("click", () => Refs.mine((f, source, r) => loadFile(n, f, source, Refs.madeFrom(r))));
    if (!UserUploads.ENABLED) return;
    input.addEventListener("change", () => { loadFile(n, input.files[0]); input.value = ""; });
    slot.querySelector('[data-act="change"]').addEventListener("click", (e) => { e.preventDefault(); input.click(); });
    ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
    ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
    dz.addEventListener("drop", (e) => loadFile(n, e.dataTransfer.files[0]));
  });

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
        const changed = API.currentUser()?.credit_cents !== start;
        if (++tries >= 8 || changed) clearInterval(poll);
        // Stripe's webhook should have come by now: maybe it isn't set up right (the admin page shows it).
        if (tries >= 8 && !changed) API.reportError("Back from Stripe as paid, but the credit hadn't changed 16 s later", "payment");
      }, 2000);
    } else if (creditParam === "cancelled") {
      UI.toast("Payment cancelled. Nothing was charged.");
    }
  }

  // ---------------------------------------------------------------- submit
  /** The user's texts are against the rules (js/rules.js): says so by the prompt. The backend checks it too. */
  function againstRules(s, guide) {
    const broken = PromptRules.check(manual() || [...(guide ? Object.values(Guides.pick(guide.id, guides.fields, filesOf(s))) : [s.prompt]),
      s.camera_prompt, s.technical_prompt].join("\n"));
    if (!broken) return false;
    const box = $(manual() ? "err-manual" : guide ? "err-guide" : "err-prompt");
    box.textContent = broken.message;
    box.hidden = false;
    if (s.swap || manual()) $("advanced").open = true;
    box.scrollIntoView({ behavior: "smooth", block: "center" });
    API.reportError(broken.log, "prompt");
    return true;
  }

  /** Whether it's a character swap (in its tab, or the same with Reference) with just the texts the form wrote,
   * and no seed of the user's: there may be a result saved for its images (backend/src/swaps.js). With their
   * own, they get what they ask for. */
  const asWritten = (guide, s) => !manual() && guide?.id === "person" && !SeedField.own
    && (s.swap || technicalPrompt.value === technicalPrompt.defaultValue) // not shown nor sent in the swap tab
    && Guides.fieldsFor(guide, filesOf(s)).every((x) => (guides.fields[x.id] || "") === (guides.auto[x.id] || ""));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const s = state();
    const missing = s.swap ? s.images.length < 2 : s.reference && !s.images.length;
    $("err-image").textContent = !s.swap ? "Please add an image, or choose Prompt only."
      : `Please add ${imagesNow()[0] ? "a character" : imagesNow()[1] ? "a scene" : "a scene and a character"}.`;
    $("err-image").hidden = !missing;
    if (missing) {
      $("images").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const guide = manual() ? null : guideFor(s);
    const problem = guide && Guides.problem(guide.id, guides.fields, filesOf(s));
    $("err-guide").hidden = !problem;
    $("err-guide").textContent = shown(problem || "");
    if (problem) {
      if (s.swap) $("advanced").open = true;
      $("err-guide").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    $("err-prompt").textContent = "Please write a prompt.";
    $("err-prompt").hidden = !!(manual() || guide || s.prompt);
    if (!manual() && !guide && !s.prompt) {
      prompt.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (againstRules(s, guide)) return;
    const saved = savedFor(s), free = !!saved;
    // Signed out: a free account first (not for a saved result), then back here with the form filled in, to press Generate.
    const user = API.currentUser();
    if (!user && !free) {
      keepForm();
      location.href = `signup.html?next=${encodeURIComponent("new-image.html?edit")}`;
      return;
    }
    if (!free && !priceCents(s) && user.verified === false) {
      UI.toast("Confirm your email first to make free images. We sent you a link.", "error");
      $("verify").scrollIntoView({ behavior: "smooth", block: "center" });
      API.refreshUser(); // maybe confirmed on another device
      return;
    }
    if (!free && !hasCredit(s, user) && user.welcome_cents >= priceCents(s)) {
      UI.toast(`Confirm your email first to get your ${UI.money(user.welcome_cents)} of free credit. We sent you a link.`, "error");
      $("verify").scrollIntoView({ behavior: "smooth", block: "center" });
      API.refreshUser();
      return;
    }
    if (!free && !hasCredit(s, user)) {
      UI.toast(`This image costs ${priceLabel(s.quality, s.size)} and you have ${UI.money(user.credit_cents)}. Add credit${s.reference ? " to generate it" : `, or use ${UI.IMAGE_QUALITY.turbo4.label}, in Advanced settings, for free`}.`, "error");
      openCredit();
      return;
    }
    const btn = $("submit");
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      const { images, reference, swap: _swap, noCamera: _noCamera, noLook: _noLook, ...input } = s;
      input.seed = SeedField.value();
      for (const k of ["prompt", "camera_prompt", "technical_prompt"]) input[k] = sent(input[k]);
      // With a guide the backend writes the prompt.
      if (guide) Object.assign(input, { prompt: undefined, guide: { task: guide.id, fields: sentFields(Guides.pick(guide.id, guides.fields, filesOf(s))) } });
      if (manual()) Object.assign(input, { prompt: manual(), manual_prompt: true, camera_prompt: undefined, technical_prompt: undefined });
      const r = user ? await API.createImage(input, images, asWritten(guide, s), free)
        : await API.guestImage({ ...input, prompt: Guides.describe(guide.id, input.guide.fields, true) }, images, saved.id);
      keepForm(true); // the next image starts from this one: users try variations
      location.href = `requests.html?new=${encodeURIComponent(r.id)}`;
    } catch (err) {
      UI.toast(err.message || "Couldn't add the request.", "error");
      if (free) loadFreeSwaps(); // maybe it isn't any more
      btn.disabled = false;
      btn.textContent = "Generate";
    }
  });

  // ---------------------------------------------------------------- back to the form
  /** sent: the request was sent, so the next one gets another random seed. */
  function keepForm(sent = false) {
    const radios = {};
    form.querySelectorAll("input[type=radio]:checked").forEach((r) => (radios[r.name] = r.value));
    const user = API.currentUser()?.email || null;
    const images = Object.fromEntries(Object.entries(sets).map(([k, set]) => [k, set.map((i) => i && { ...i, url: undefined })]));
    // The browser keeps ~5 MB: without the images if they don't fit.
    const ui = { prompt: prompt.value, manual: manualPrompt.value, radios, guides, seed: SeedField.save(sent), angle: cameraAngle.value, technical: technicalPrompt.value };
    try { Kept.save({ ui: { ...ui, images }, user }); } catch {
      try { Kept.save({ ui, user }); } catch { Kept.clear(); }
    }
  }

  SeedField.init(() => render());
  const kept = Kept.load();
  const editing = new URLSearchParams(location.search).has("edit");
  // Someone else's form (another account was signed in here): never shown.
  if (kept?.user && kept.user !== API.currentUser()?.email) Kept.clear();
  else if (kept) {
    prompt.value = kept.ui.prompt || "";
    manualPrompt.value = kept.ui.manual || "";
    // A list: kept by the page from before Character swap, whose images were the Reference tab's.
    const images = Array.isArray(kept.ui.images) ? { reference: kept.ui.images } : kept.ui.images || {};
    for (const [k, set] of Object.entries(images)) set.forEach((i, n) => (sets[k][n] = Refs.allowed(i) ? { ...i, url: i.dataUrl } : null));
    if (kept.ui.guides) Object.assign(guides, kept.ui.guides);
    SeedField.restore(kept.ui.seed);
    if (kept.ui.angle != null) cameraAngle.value = kept.ui.angle;
    if (kept.ui.technical != null) technicalPrompt.value = kept.ui.technical;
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

  /** For visitors who aren't signed in, a swap starts with the scene and the character chosen on the admin
   * page. Best effort: without them they choose their own. */
  async function startImages() {
    try {
      const [settings, { images: items }] = await Promise.all([API.siteSettings(), API.listLibrary()]);
      await Promise.all([settings.swap_scene, settings.swap_character].map(async (id, n) => {
        const item = items.find((x) => x.id === id);
        if (!item) return;
        const image = await Refs.prepare(await Refs.libraryFile(item));
        if (sets.swap[n] || !untouched) return; // the user chose first
        sets.swap[n] = { ...image, source: { library: item.id }, description: item.description };
      }));
      render();
    } catch (e) {
      console.warn("The first images:", e);
    }
  }
  if (!Kept.load() && !API.currentUser()) startImages();

  render();
  loadFreeSwaps();
  describeOwn(); // those added before signing in
})();
