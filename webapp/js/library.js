// The library page: the site's reference images as a grid, for admins to add, rename and delete them
// (backend/src/library.js, which checks it's an admin). Everyone picks from them in the New video
// form (js/new.js, library picker).
(() => {
  if (!API.currentUser()) return; // common.js is sending them to sign in
  const $ = (id) => document.getElementById(id);
  if (!API.currentUser().admin) {
    $("lib-denied").hidden = false;
    return;
  }
  $("lib-add").hidden = $("lib-help").hidden = false;
  const grid = $("lib-grid");
  const input = $("lib-add").querySelector("input");
  let images = [];      // as the API gives them, newest first
  let max = 500;
  const adding = [];    // names of the files being prepared and sent, shown as placeholders

  // What is stored: the short edge at most 1024 px (as the form sends references, js/new.js) and the
  // long one at most 2048; never enlarged. And a preview for the grid. The backend checks both.
  const SHORT = 1024, LONG = 2048, THUMB = 480;

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Couldn't read ${file.name}.`)); };
      img.src = url;
    });
  }

  function jpeg(img, k, quality) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; // transparent PNGs: white, not black, behind them
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return new Promise((resolve) => c.toBlob(resolve, "image/jpeg", quality));
  }

  async function prepare(file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error(`${file.name}: please use a JPG, PNG or WebP image.`);
    const img = await loadImage(file);
    const w = img.naturalWidth, h = img.naturalHeight;
    const k = Math.min(1, SHORT / Math.min(w, h), LONG / Math.max(w, h));
    const image = await jpeg(img, k, 0.9);
    const thumb = await jpeg(img, Math.min(1, THUMB / Math.max(w, h)), 0.8);
    URL.revokeObjectURL(img.src);
    return { name: file.name, image, thumb };
  }

  /** The images among the files chosen or dropped, ZIP files opened: [{ name, open() -> File }], and
   * how many files were left out (not images). */
  async function sources(files) {
    const out = [];
    let others = 0;
    for (const file of files) {
      if (Zip.isZip(file)) {
        try {
          const zip = await Zip.images(file);
          out.push(...zip.entries);
          others += zip.others;
          if (!zip.total) UI.toast(`${file.name} has no JPG, PNG or WebP images.`, "error");
        } catch (e) {
          UI.toast(e.message, "error");
        }
      } else if (/^image\//.test(file.type)) out.push({ name: file.name, open: async () => file });
      else others++;
    }
    return { list: out, others };
  }

  async function addFiles(files) {
    files = [...files];
    if (!files.length) return;
    if (max - images.length - adding.length <= 0) return UI.toast(`The library is full (${max} images). Delete some to add more.`, "error");
    const { list: found, others } = await sources(files);
    if (!found.length) {
      if (others && !files.some(Zip.isZip)) UI.toast("Please use JPG, PNG or WebP images, or a ZIP file with them.", "error");
      return;
    }
    // Room may have changed while a ZIP was being opened.
    const room = max - images.length - adding.length;
    if (room <= 0) return UI.toast(`The library is full (${max} images). Delete some to add more.`, "error");
    const list = found.slice(0, room);
    const notes = [];
    if (found.length > room) notes.push(`Only ${room} more fit in the library (${max} at most): adding the first ${room} of ${found.length} images.`);
    if (others) notes.push(`${others} file${others > 1 ? "s that aren't" : " that isn't a"} JPG, PNG or WebP image${others > 1 ? "s were" : " was"} skipped.`);
    if (notes.length) UI.toast(notes.join(" "), found.length > room ? "error" : "");
    adding.push(...list.map((f) => f.name));
    render();
    // One at a time: phones have little memory for decoding big photos.
    let added = 0;
    for (const src of list) {
      try {
        const image = await API.addToLibrary(await prepare(await src.open()));
        images.unshift(image);
        added++;
      } catch (e) {
        UI.toast(e.message, "error");
        if (/library is full/.test(e.message)) {
          adding.length = 0; // full after all (another tab): don't try the rest
          break;
        }
      }
      adding.splice(adding.indexOf(src.name), 1);
      render();
    }
    render();
    if (list.length > 1 && added) UI.toast(`Added ${added} image${added > 1 ? "s" : ""} to the library.${found.length > room ? ` ${found.length - room} didn't fit.` : ""}`, "ok");
  }

  input.addEventListener("change", () => { const f = input.files; addFiles(f).finally(() => (input.value = "")); });
  // Drop anywhere on the page.
  const page = $("library");
  ["dragenter", "dragover"].forEach((ev) => page.addEventListener(ev, (e) => { e.preventDefault(); $("lib-empty").classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => page.addEventListener(ev, (e) => { e.preventDefault(); $("lib-empty").classList.remove("drag"); }));
  page.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));

  function render() {
    const total = images.length + adding.length;
    $("lib-count").textContent = `${images.length} of ${max}.`;
    $("lib-add").classList.toggle("disabled", total >= max);
    input.disabled = total >= max;
    $("lib-empty").hidden = total > 0;
    grid.innerHTML =
      adding.map((name) => `<div class="lib-item busy"><div class="lib-thumb"></div><div class="lib-info">` +
        `<div class="lib-name">${UI.esc(name)}</div><div class="muted small">Adding…</div></div></div>`).join("") +
      images.map((i) => `<div class="lib-item" data-id="${UI.esc(i.id)}">` +
        `<div class="lib-thumb"><img src="${API.libraryUrl(i.id, "thumb")}" alt="" loading="lazy"></div>` +
        `<div class="lib-info"><div class="lib-name" title="${UI.esc(i.name)}">${UI.esc(i.name)}</div>` +
        `<div class="muted small">${i.width}×${i.height} · ${UI.esc(Shapes.describe(i.width, i.height))}</div>` +
        `<div class="lib-actions"><a class="btn btn-ghost btn-sm" href="new.html?library=${encodeURIComponent(i.id)}">Use</a>` +
        `<button type="button" class="btn btn-ghost btn-sm" data-act="rename">Rename</button>` +
        `<button type="button" class="btn btn-ghost btn-sm danger" data-act="delete">Delete</button></div></div></div>`).join("");
  }

  // ---------------------------------------------------------------- deleting
  const dialog = $("lib-delete");
  let toDelete = null;
  grid.addEventListener("click", async (e) => {
    const renameBtn = e.target.closest('[data-act="rename"]');
    if (renameBtn) {
      const item = images.find((i) => i.id === renameBtn.closest("[data-id]").dataset.id);
      const name = prompt("The name users see for this image:", item.name);
      if (name == null || !name.trim() || name.trim() === item.name) return;
      try {
        Object.assign(item, await API.renameInLibrary(item.id, name.trim()));
        render();
      } catch (err) {
        UI.toast(err.message, "error");
      }
      return;
    }
    const btn = e.target.closest('[data-act="delete"]');
    if (!btn) return;
    toDelete = images.find((i) => i.id === btn.closest("[data-id]").dataset.id);
    $("lib-delete-text").textContent = `“${toDelete.name}” will be removed from the library for everyone. Videos already made with it don't change.`;
    dialog.showModal();
  });
  $("lib-delete-cancel").addEventListener("click", () => dialog.close());
  $("lib-delete-ok").addEventListener("click", async () => {
    const btn = $("lib-delete-ok");
    btn.disabled = true;
    try {
      await API.deleteFromLibrary(toDelete.id);
      images = images.filter((i) => i !== toDelete);
      render();
      dialog.close();
    } catch (e) {
      UI.toast(e.message, "error");
    }
    btn.disabled = false;
  });

  API.listLibrary()
    .then((r) => { images = r.images; max = r.max; render(); })
    .catch((e) => { grid.innerHTML = `<p class="field-error">${UI.esc(e.message)}</p>`; });
})();
