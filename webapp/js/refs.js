// Reference images for the New video and New image forms: preparing a chosen file, and picking one
// from the site's library (library.html) or from the user's own generated images (and, for the Video
// editor, videos). The dialog is made
// here, so a page only needs this script. A picked image becomes a File, taken as if the user had
// chosen it, with its source ({library: id} or {request: id}): when the request is sent the server
// makes its own copy from there, so the request never depends on it (a library image deleted later,
// or a generated one deleted after 24 h). Files of the user's own: only if the admins allow them (js/uploads.js).
const Refs = (() => {
  // ---------------------------------------------------------------- preparing a file
  /** A JPEG copy whose long edge (or short edge, with edge "short") is at most `max` px. */
  function scaled(img, max, q, edge = "long") {
    const pick = edge === "short" ? Math.min : Math.max;
    const k = Math.min(1, max / pick(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", q);
  }

  /** A chosen image as the forms keep it: { name, width, height, dataUrl, thumb, url }. dataUrl is
   * what is sent: the endpoint resizes references to a 1024-px short edge, so more is wasted upload. */
  function prepare(file) {
    return new Promise((resolve, reject) => {
      if (!file) return reject(new Error("No file."));
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return reject(new Error("Please use a JPG, PNG or WebP image."));
      if (file.size > 20 * 1024 * 1024) return reject(new Error("That image is over 20 MB."));
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ name: file.name, width: img.naturalWidth, height: img.naturalHeight,
        dataUrl: scaled(img, 1024, 0.9, "short"), thumb: scaled(img, 240, 0.8), url });
      img.onerror = () => reject(new Error("Couldn't read that image."));
      img.src = url;
    });
  }

  /** Shows a form's upload controls, or takes its file inputs away (js/uploads.js). */
  function showUploads(form) {
    if (!UserUploads.ENABLED) return form.querySelectorAll("input[type=file]").forEach((x) => x.remove());
    form.querySelectorAll("[data-upload]").forEach((x) => (x.hidden = false));
    form.querySelectorAll("[data-no-upload]").forEach((x) => (x.hidden = true));
  }
  /** Whether an image kept with a form can still be used: one uploaded before that was switched off can't. */
  const allowed = (i) => !!i && (UserUploads.ENABLED || !!i.source);

  // ---------------------------------------------------------------- describing the user's own files
  const describing = new WeakSet(); // the files waiting for it
  /** Asks the server for a description of a file of the user's own (an image or a prepared video, as the
   * forms keep them) and keeps it in the file, as `description`: only in this tab, with the form, which
   * starts one of its texts with it (js/guides.js, autofill). onChange: when it starts and ends. Only
   * once for each file; if it fails the text is just left to the user. Signed out, it's done when they
   * are back signed in. kind: "scene", or "character" to describe only the person. */
  async function describe(file, kind, onChange) {
    if (!file || file.source || file.description != null || describing.has(file) || !UserUploads.ENABLED || !API.currentUser()) return;
    describing.add(file);
    onChange();
    let text = "";
    try {
      const blob = await (await fetch(file.dataUrl)).blob();
      text = await API.describePicture(blob.type.startsWith("video/") ? await RefVideo.middleFrame(blob) : blob, kind);
    } catch (e) {
      console.warn("Description:", e);
    }
    file.description = text;
    describing.delete(file);
    onChange();
  }
  const isDescribing = (file) => describing.has(file);

  // ---------------------------------------------------------------- where an image comes from
  /** A finished image of the user's (new-image.html). */
  const isImage = (r) => r.media === "image" && r.status === "completed";
  function imageName(r) {
    const p = (r.input.prompt || "").trim();
    return p ? `Your image: ${p.length > 60 ? p.slice(0, 60) + "…" : p}` : "Your image";
  }

  async function asFile(url, name, fallbackType, gone) {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || gone);
    const blob = await res.blob();
    return new File([blob], name, { type: blob.type || fallbackType });
  }
  const mineFile = (r) => asFile(API.imageUrl(r, true), imageName(r), "image/png", "Couldn't load that image. It may have been deleted.");
  /** swap: the saved swap it's a copy of, if any (it may have a saved video, js/new.js). */
  const mineSource = (r) => ({ request: r.id, ...(r.swap && { swap: r.swap }) });
  /** The saved swap a visitor got before signing in (API.guestImage). */
  const swapFile = (id) => asFile(API.swapUrl(id), "Your image", "image/png", "Couldn't load that image. It may have been deleted.");
  const libraryFile = (item) => asFile(API.libraryUrl(item.id), item.name, "image/jpeg", "Couldn't load that image.");

  // ---------------------------------------------------------------- the dialog
  let dialog = null;
  function theDialog() {
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.className = "dialog dialog-wide";
    dialog.setAttribute("aria-labelledby", "refs-title");
    dialog.innerHTML = '<h2 id="refs-title"></h2><p class="muted small" id="refs-note"></p><div class="segmented" id="refs-tabs" role="radiogroup" aria-label="Section" hidden></div><div class="mine-list" id="refs-list"></div>' +
      '<div class="dialog-actions"><button type="button" class="btn btn-ghost" id="refs-close">Cancel</button></div>';
    document.body.append(dialog);
    dialog.querySelector("#refs-close").addEventListener("click", () => dialog.close());
    return dialog;
  }

  /** Opens the dialog: load() -> items; each shown with thumb(item) and label(item); picking one
   * calls toFile(item), then onFile(file, source(item), item) and closes. section: with the library's tabs
   * (UI.LIBRARY), showing the images of one at a time, this one first. */
  async function open({ title, note, empty, load, thumb, label, toFile, source = () => null, section = null }, onFile) {
    const d = theDialog();
    d.querySelector("#refs-title").textContent = title;
    d.querySelector("#refs-note").innerHTML = note;
    const list = d.querySelector("#refs-list");
    list.innerHTML = '<span class="muted small">Loading…</span>';
    list.onclick = null;
    const tabs = d.querySelector("#refs-tabs");
    tabs.hidden = true;
    d.showModal();
    let items;
    try {
      items = await load();
    } catch (err) {
      list.innerHTML = `<span class="field-error">${UI.esc(err.message || "Couldn't load the list.")}</span>`;
      return;
    }
    const show = () => {
      const html = items.map((x, i) => (section && x.kind !== section ? "" : `<button type="button" class="mine-item" data-i="${i}" title="${UI.esc(label(x))}">` +
          (thumb(x) ? `<img src="${UI.esc(thumb(x))}" alt="" loading="lazy">` : '<i class="mine-none">▶</i>') + `<span>${UI.esc(label(x))}</span></button>`)).join("");
      list.innerHTML = html || `<span class="muted small">${section && items.length ? `No ${UI.LIBRARY[section].many.toLowerCase()} yet.` : empty}</span>`;
    };
    if (section) {
      tabs.hidden = false;
      tabs.innerHTML = UI.libraryTabs(items, section);
      tabs.onchange = (e) => { section = e.target.value; show(); };
    }
    show();
    list.onclick = async (e) => {
      const b = e.target.closest(".mine-item");
      if (!b || b.classList.contains("busy")) return;
      b.classList.add("busy");
      try {
        const item = items[Number(b.dataset.i)];
        const file = await toFile(item);
        d.close();
        onFile(file, source(item), item);
      } catch (err) {
        UI.toast(err.message, "error");
      }
      b.classList.remove("busy");
    };
  }

  /** The site's library: open to everyone. section: the one shown first, "scene" or "character". */
  const library = (onFile, section = "scene") => open({
    title: "Library", note: "Reference images ready to use.", empty: "The library is empty for now.",
    load: async () => (await API.listLibrary()).images,
    thumb: (i) => API.libraryUrl(i.id, "thumb"), label: (i) => i.name, toFile: libraryFile, source: (i) => ({ library: i.id }), section,
  }, onFile);

  /** What describes something the user made here when it's used as a file: its target scene, as they wrote it. */
  const madeFrom = (r) => Guides.sceneAsFile(r.description);

  /** The user's own finished images (signed in only). onFile(file, source, request): madeFrom(request) describes it. */
  const mine = (onFile) => open({
    title: "Your images",
    note: 'Images you made with <a href="new-image.html">New image</a>. They\'re kept for 24 hours after they\'re made.',
    empty: 'You have no images yet. <a href="new-image.html">Make one</a>, then come back here.',
    load: async () => (await API.listRequests()).filter(isImage),
    thumb: (r) => API.imageUrl(r, true), label: (r) => r.input.prompt || "", toFile: mineFile, source: mineSource,
  }, onFile);

  /** The user's own finished videos (signed in only), for the Video editor. A video has no picture of
   * its own in the list: it shows the first file it was made from, if any. */
  const myVideos = (onFile) => open({
    title: "Your videos",
    note: 'Videos you made with <a href="new.html">New video</a>. They\'re kept for 24 hours after they\'re made.',
    empty: 'You have no videos yet. <a href="new.html">Make one</a>, then come back here.',
    load: async () => (await API.listRequests()).filter((r) => r.media !== "image" && r.status === "completed"),
    thumb: (r) => (r.references[0] || r.reference_video)?.thumb || "",
    label: (r) => `${r.output?.seconds ? `${r.output.seconds} s · ` : ""}${r.input.prompt || ""}`,
    toFile: (r) => {
      const p = (r.input.prompt || "").trim();
      return asFile(API.videoUrl(r), p ? `Your video: ${p.length > 60 ? p.slice(0, 60) + "…" : p}` : "Your video", "video/mp4",
        "Couldn't load that video. It may have been deleted.");
    },
  }, onFile);

  return { prepare, scaled, showUploads, allowed, describe, isDescribing, madeFrom, isImage, imageName, mineFile, mineSource, swapFile, libraryFile, library, mine, myVideos, pick: open };
})();
