// The library page: the user's reference images as a grid, adding and deleting them
// (backend/src/library.js). The New video form picks from them (js/new.js, library picker).
(() => {
  if (!API.currentUser()) return; // common.js is sending them to sign in
  const $ = (id) => document.getElementById(id);
  const grid = $("lib-grid");
  const input = $("lib-add").querySelector("input");
  let images = [];      // as the API gives them, newest first
  let max = 50;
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

  async function addFiles(files) {
    files = [...files];
    if (!files.length) return;
    const room = max - images.length - adding.length;
    if (room <= 0) return UI.toast(`Your library is full (${max} images). Delete some to add more.`, "error");
    if (files.length > room) UI.toast(`Only ${room} more fit in your library (${max} at most): adding the first ${room}.`, "error");
    files = files.slice(0, room);
    adding.push(...files.map((f) => f.name));
    render();
    // One at a time: phones have little memory for decoding big photos.
    for (const file of files) {
      try {
        const added = await API.addToLibrary(await prepare(file));
        images.unshift(added);
      } catch (e) {
        UI.toast(e.message, "error");
      }
      adding.splice(adding.indexOf(file.name), 1);
      render();
    }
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
        `<button type="button" class="btn btn-ghost btn-sm danger" data-act="delete">Delete</button></div></div></div>`).join("");
  }

  // ---------------------------------------------------------------- deleting
  const dialog = $("lib-delete");
  let toDelete = null;
  grid.addEventListener("click", (e) => {
    const btn = e.target.closest('[data-act="delete"]');
    if (!btn) return;
    toDelete = images.find((i) => i.id === btn.closest("[data-id]").dataset.id);
    $("lib-delete-text").textContent = `“${toDelete.name}” will be removed from your library. Videos already made with it don't change.`;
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
