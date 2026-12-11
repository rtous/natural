// The "New video" form.
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $("form");
  const fileInput = $("image");
  const prompt = $("prompt");

  const EXAMPLE = 'The person in image 1 walks slowly toward the camera along a city street at dusk, keeping their look and clothes from image 1, then stops, smiles and says "Good evening." Soft traffic noise in the background.';

  let image = null; // { name, width, height, dataUrl, thumb }

  const val = (name) => form.querySelector(`input[name="${name}"]:checked`).value;

  function state() {
    const match = val("match") === "yes";
    // "Reference image's size" keeps the image's shape too, so it needs "Match the reference image".
    const refOpt = form.querySelector('input[name="size"][value="reference"]');
    refOpt.disabled = !match;
    if (!match && refOpt.checked) form.querySelector('input[name="size"][value="small"]').checked = true;
    const aspect = match ? "image" : val("aspect");
    const sameShape = !match && image && Shapes.matches(image.width, image.height, aspect);
    const s = {
      prompt: prompt.value.trim(),
      quality: val("quality"),
      size: val("size"),
      aspect_ratio: aspect,
      // With the image's own shape, padding changes nothing: send the default.
      match_composition: match || sameShape ? true : val("compo") === "keep",
      frames: Number(val("length")),
      sameShape,
    };
    // Long videos at Full quality or the Large size would run past the endpoint's time or memory:
    // those lengths are disabled, and a disabled choice falls back to the longest allowed.
    s.maxFrames = UI.maxFrames(s.quality, Pricing.tier(toInput(s)));
    for (const l of UI.LENGTHS) {
      form.querySelector(`input[name="length"][value="${l.frames}"]`).disabled = l.frames > s.maxFrames;
    }
    if (s.frames > s.maxFrames) {
      form.querySelector(`input[name="length"][value="${s.maxFrames}"]`).checked = true;
      s.frames = s.maxFrames;
    }
    return s;
  }

  // The endpoint's "input". "Reference image's size" is sent as explicit height/width.
  function toInput(s) {
    const { sameShape, maxFrames, ...input } = s;
    if (input.size === "reference") {
      const d = image && Shapes.fromImageNative(image.width, image.height);
      delete input.size;
      if (d) Object.assign(input, { height: d.height, width: d.width });
    }
    return input;
  }

  // ---------------------------------------------------------------- image
  function loadFile(file) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return UI.toast("Please use a JPG, PNG or WebP image.", "error");
    if (file.size > 20 * 1024 * 1024) return UI.toast("That image is over 20 MB.", "error");
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      image = {
        name: file.name,
        width: img.naturalWidth,
        height: img.naturalHeight,
        // What is sent: the endpoint resizes references to a 1024-px short edge (GPU_TYPE big),
        // so more is wasted upload. Smaller images are sent at their own size.
        dataUrl: scaled(img, 1024, 0.9, "short"),
        thumb: scaled(img, 240, 0.8),
        url,
      };
      $("err-image").hidden = true;
      // Preselect the closest standard shape for "Choose a shape".
      const c = Shapes.closest(image.width, image.height);
      form.querySelector(`input[name="aspect"][value="${c}"]`).checked = true;
      render();
    };
    img.onerror = () => UI.toast("Couldn't read that image.", "error");
    img.src = url;
  }

  // A JPEG copy whose long edge (or short edge, with edge "short") is at most `max` px.
  function scaled(img, max, q, edge = "long") {
    const pick = edge === "short" ? Math.min : Math.max;
    const k = Math.min(1, max / pick(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", q);
  }

  fileInput.addEventListener("change", () => loadFile(fileInput.files[0]));
  $("img-change").addEventListener("click", (e) => { e.preventDefault(); fileInput.click(); });
  const dz = $("dropzone");
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
  dz.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));

  // ---------------------------------------------------------------- prompt
  function insertAtCursor(text) {
    const { selectionStart: a, selectionEnd: b, value } = prompt;
    prompt.value = value.slice(0, a) + text + value.slice(b);
    prompt.focus();
    prompt.selectionStart = prompt.selectionEnd = a + text.length;
    render();
  }
  $("insert-ref").addEventListener("click", () => insertAtCursor("image 1"));
  $("example").addEventListener("click", () => { prompt.value = EXAMPLE; render(); });
  prompt.addEventListener("input", () => { $("err-prompt").hidden = true; render(); });

  $("switch-fast").addEventListener("click", () => {
    form.querySelector('input[name="quality"][value="turbo4"]').checked = true;
    render();
  });

  form.addEventListener("change", render);

  // ---------------------------------------------------------------- render
  function render() {
    const s = state();

    // image
    $("dz-empty").hidden = !!image;
    $("dz-filled").hidden = !image;
    if (image) {
      $("preview").src = image.url;
      $("img-name").textContent = image.name;
      $("img-meta").textContent = `${image.width}×${image.height} · ${Shapes.describe(image.width, image.height)} · ${Shapes.ratioLabel(image.width, image.height)}`;
    }
    $("match-desc").textContent = image
      ? `The video will be ${Shapes.describe(image.width, image.height)}, like the image (${Shapes.ratioLabel(image.width, image.height)}), so its composition is kept as it is.`
      : "The video takes the image's shape, so its composition is kept as it is.";

    // prompt
    const n = prompt.value.length;
    $("prompt-count").textContent = `${n} character${n === 1 ? "" : "s"}`;
    $("prompt-hint").hidden = !s.prompt || /image\s*1/i.test(s.prompt);

    // shape
    $("custom-shape").hidden = s.aspect_ratio === "image";
    $("composition-block").hidden = !!s.sameShape;
    $("composition-same").hidden = !s.sameShape;
    if (s.aspect_ratio !== "image") {
      const [h, w] = Shapes.SIZES.medium[s.aspect_ratio];
      form.querySelectorAll(".compo-frame").forEach((f) => {
        f.style.aspectRatio = `${w} / ${h}`;
        const img = f.querySelector("img");
        img.hidden = !image;
        if (image) img.src = image.url;
        f.classList.toggle("empty", !image);
      });
    }

    // size dims
    form.querySelectorAll(".option-dims").forEach((el) => {
      const d = Shapes.outputDims({ size: el.dataset.size, aspect_ratio: s.aspect_ratio }, image);
      el.textContent = d ? `${d.width}×${d.height}` : "depends on the image";
    });
    const native = image && Shapes.fromImageNative(image.width, image.height);
    $("size-ref-desc").textContent = s.aspect_ratio !== "image"
      ? "Only with “Match the reference image” (step 3)."
      : native && native.capped
        ? `Your image (${image.width}×${image.height}) is above 768p, so it is scaled down to that, keeping its shape.`
        : "The image's own resolution, rounded to multiples of 32 and limited to 768p.";
    const note = $("size-ref-note");
    note.hidden = !(s.size === "reference" && native && (native.tooSmall || native.width * native.height > 832 * 480));
    if (!note.hidden)
      note.textContent = native.tooSmall
        ? "This image is smaller than the Small size: the video may come out blurry or blocky. Small or Medium usually give a better result."
        : "Above the Medium size this is much slower, and needs a GPU with enough memory, like Large.";

    // length
    const limited = s.maxFrames < UI.LENGTHS[UI.LENGTHS.length - 1].frames;
    const maxSeconds = UI.LENGTHS.find((l) => l.frames === s.maxFrames).seconds;
    $("length-desc").textContent = limited
      ? `${UI.QUALITY[s.quality].label} quality${Pricing.tier(toInput(s)) === "large" ? " at the Large size" : ""} can be at most ${maxSeconds} s long. ` +
        "10 s needs Fast or Balanced quality and the Small or Medium size."
      : "Longer videos take longer to generate.";


    // quality alert
    $("quality-alert").hidden = s.quality !== "full";

    // summary
    $("sum-thumb").innerHTML = image ? `<img src="${image.thumb}" alt="">` : '<span class="muted small">No image yet</span>';
    let shape = UI.SHAPE[s.aspect_ratio];
    if (s.aspect_ratio === "image" && image) shape = `As the image (${Shapes.describe(image.width, image.height)})`;
    else if (s.aspect_ratio !== "image" && !s.sameShape) shape += s.match_composition ? " · borders" : " · reframed";
    $("sum-shape").textContent = shape;
    const d = Shapes.outputDims(s, image);
    $("sum-dims").textContent = `${UI.SIZE[s.size]}${d ? ` · ${d.width}×${d.height}` : ""}`;
    $("sum-length").textContent = UI.lengthLabel(s.frames);
    $("sum-quality").textContent = UI.QUALITY[s.quality].label;
    $("sum-time").textContent = UI.QUALITY[s.quality].wait;
    $("sum-time").classList.toggle("warn-text", s.quality === "full");

    const input = toInput(s);
    const user = API.currentUser();
    const onPlan = !!user?.plan;
    const price = Pricing.fmt(Pricing.price(input));
    // Credit: shown at the top for signed-in users; the price comes out of it.
    $("credit").hidden = !user || API.PAYMENTS;
    if (user) $("credit-amount").textContent = UI.money(user.credit_cents);
    const short = !!user && !API.PAYMENTS && !hasCredit(input, user);
    $("sum-price").innerHTML = !API.PAYMENTS
      ? `<b>${price}</b> <span class="${short ? "warn-text" : "muted"} small">${
          !user ? "from your credit" : short ? '· not enough credit · <button type="button" class="link-btn" id="price-add">Add credit</button>' : "from your credit"}</span>`
      : onPlan
        ? "Included in your plan"
        : `<b>${price}</b> <span class="muted small">or ${Pricing.fmt(Pricing.SUBSCRIPTION.price)}/${Pricing.SUBSCRIPTION.period}</span>`;
    $("sum-pay-note").hidden = !!user;
    $("payload").textContent = JSON.stringify({ input: { ...input, images: [image ? `<${image.name}>` : "<image>"] } }, null, 2);
  }

  const priceCents = (input) => Math.round(Pricing.price(input) * 100);
  const hasCredit = (input, user) => (user.credit_cents || 0) >= priceCents(input);

  // The credit can change elsewhere (a refund, another tab): api.js tells when it read a new one.
  window.addEventListener("naturalai:user", render);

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
      $("credit-test").hidden = !info.test_mode;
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
    try {
      await API.buyCredit(btn.dataset.pack); // leaves the page
    } catch (err) {
      UI.toast(err.message || "Couldn't start the payment.", "error");
      creditDialog.close();
    }
  });
  // "not enough credit" in the summary opens it too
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
    $("err-image").hidden = !!image;
    $("err-prompt").hidden = !!s.prompt;
    if (!image || !s.prompt) {
      (image ? prompt : $("dropzone")).scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const request = {
      ...toInput(s),
      imageDataUrl: image.dataUrl,
      reference: { name: image.name, width: image.width, height: image.height, thumb: image.thumb },
    };

    // Signed out: a free account first (where the video's progress and download will be). Without
    // payments (the beta), back here afterwards with the form filled in, to press Generate.
    const user = API.currentUser();
    if (!user && !API.PAYMENTS) {
      Pending.save({ request, ui: snapshot() });
      location.href = `signup.html?next=${encodeURIComponent("new.html?edit")}`;
      return;
    }
    // With payments: then the payment page, which queues the request once paid.
    if (API.PAYMENTS && !user?.plan) {
      Pending.save({ request, ui: snapshot() });
      location.href = user ? "pay.html" : `signup.html?next=${encodeURIComponent("pay.html")}`;
      return;
    }

    if (!API.PAYMENTS && !hasCredit(toInput(s), user)) {
      UI.toast(`You don't have enough credit for this video (${Pricing.fmt(Pricing.price(toInput(s)))}; you have ${UI.money(user.credit_cents)}).`, "error");
      openCredit();
      return;
    }
    const btn = $("submit");
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      const r = await API.createRequest(request);
      Pending.clear();
      location.href = `requests.html?new=${encodeURIComponent(r.id)}`;
    } catch (err) {
      UI.toast(err.message || "Couldn't add the request.", "error");
      btn.disabled = false;
      btn.textContent = "Generate";
    }
  });

  // ---------------------------------------------------------------- back from the payment page
  // The form's choices, to restore them when the user comes back to change something.
  function snapshot() {
    const radios = {};
    form.querySelectorAll("input[type=radio]:checked").forEach((r) => (radios[r.name] = r.value));
    const { url, ...img } = image;
    return { prompt: prompt.value, radios, image: img };
  }

  function restore(ui) {
    prompt.value = ui.prompt;
    for (const [name, value] of Object.entries(ui.radios)) {
      const r = form.querySelector(`input[name="${name}"][value="${value}"]`);
      if (r) r.checked = true;
    }
    image = { ...ui.image, url: ui.image.dataUrl };
  }

  const pending = Pending.load();
  if (new URLSearchParams(location.search).has("edit") && pending) {
    restore(pending.ui);
    if (!API.PAYMENTS && API.currentUser()) UI.toast("You're signed in. Press Generate to send your video.", "ok");
  }

  render();
})();
