// The admin page's "Character swap": the images New image starts with (settings swap_scene and
// swap_character, backend/src/settings.js) and the saved results of combinations (backend/src/swaps.js).
(() => {
  if (!API.currentUser()) return; // common.js is sending them to sign in
  const $ = (id) => document.getElementById(id);
  const PARTS = ["scene", "character"];
  const MAX_EDGE = 2048, THUMB = 480; // the backend checks both
  let library = [];
  let first = {};                              // { scene, character }: ids
  const chosen = { scene: "", character: "" }; // for the next result
  let saved = [];
  const nameOf = (x) => `${x.scene.name} + ${x.character.name}, ${UI.SHAPE[x.aspect]}`;

  /** The two images of a combination, each with buttons to choose it or leave it empty. */
  function pair(box, ids) {
    box.innerHTML = PARTS.map((part) => {
      const item = library.find((i) => i.id === ids[part]);
      return `<div class="swap-part"><div class="small muted">${UI.LIBRARY[part].one}</div>` +
        `<div class="lib-thumb">${item ? `<img src="${API.libraryUrl(item.id, "thumb")}" alt="">` : '<span class="small muted">None</span>'}</div>` +
        `<div class="small lib-name">${item ? UI.esc(item.name) : "&nbsp;"}</div>` +
        `<div class="row-gap"><button type="button" class="link-btn small" data-choose="${part}">Choose</button>` +
        `${item ? `<button type="button" class="link-btn small" data-clear="${part}">Remove</button>` : ""}</div></div>`;
    }).join("");
  }

  function render() {
    pair($("swap-first"), first);
    pair($("swap-new"), chosen);
    const ready = PARTS.every((p) => chosen[p]);
    $("swap-upload").classList.toggle("disabled", !ready);
    $("swap-upload").querySelector("input").disabled = !ready;
    $("swap-list").innerHTML = saved.map((x) => `<div class="lib-item" data-id="${UI.esc(x.id)}">` +
      `<div class="swap-pics">${PARTS.map((p) => `<img src="${API.libraryUrl(x[p].id, "thumb")}" alt="${UI.LIBRARY[p].one}" title="${UI.esc(x[p].name)}" loading="lazy">`).join("")}</div>` +
      `<a class="lib-thumb" href="${API.swapUrl(x.id)}" target="_blank" rel="noopener" title="Open the result"><img src="${API.swapUrl(x.id, "thumb")}" alt="Result" loading="lazy"></a>` +
      `<div class="lib-info"><div class="small">${UI.esc(x.scene.name)} + ${UI.esc(x.character.name)}</div>` +
      `<div class="muted small">${UI.SHAPE[x.aspect]} · ${x.width}×${x.height}</div>` +
      `<div class="lib-actions"><label class="btn btn-ghost btn-sm">Replace<input type="file" accept="image/png,image/jpeg,image/webp" hidden></label>` +
      `<button type="button" class="btn btn-ghost btn-sm danger" data-act="remove">Remove</button></div></div></div>`).join("")
      || '<p class="small muted">No saved results yet.</p>';
  }

  /** Lets the admin choose one of the library's, and calls onPick(id). */
  const choose = (part, onPick) => Refs.library((file, source) => onPick(source.library), part);

  async function saveFirst(part, id) {
    try {
      const s = await API.changeSettings({ [`swap_${part}`]: id });
      first = { scene: s.swap_scene, character: s.swap_character };
      UI.toast("First images saved", "ok");
    } catch (e) {
      UI.toast(e.message, "error");
    }
    render();
  }
  const onPair = (box, set) => box.addEventListener("click", (e) => {
    const { choose: part, clear } = e.target.dataset;
    if (part) choose(part, (id) => set(part, id));
    if (clear) set(clear, "");
  });
  onPair($("swap-first"), saveFirst);
  onPair($("swap-new"), (part, id) => { chosen[part] = id; render(); });

  /** A file as it's stored: a png (with nothing else the file may have in it) and a small preview. */
  async function prepare(file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Please use a JPG, PNG or WebP image.");
    let img;
    try { img = await createImageBitmap(file); } catch { throw new Error("Couldn't read that image."); }
    const draw = (max, type, quality) => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * k));
      c.height = Math.max(1, Math.round(img.height * k));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return new Promise((resolve) => c.toBlob(resolve, type, quality));
    };
    return { image: await draw(MAX_EDGE, "image/png"), thumb: await draw(THUMB, "image/jpeg", 0.8), aspect: aspectOf(img) };
  }
  /** As the backend's (swaps.js). */
  const aspectOf = ({ width: w, height: h }) => (w > h * 1.2 ? "landscape" : h > w * 1.2 ? "portrait" : "square");

  /** Saves a file as the result of a combination. replacing: the saved result it takes the place of, if any. */
  async function save(file, scene, character, replacing = null) {
    if (!file) return;
    try {
      const { aspect, ...files } = await prepare(file);
      const same = saved.find((x) => x.scene.id === scene && x.character.id === character && x.aspect === aspect);
      if (same && same !== replacing && !confirm(`There is a result for ${nameOf(same)} already. Replace it?`)) return;
      if (replacing && !same && !confirm(`The new picture is ${UI.SHAPE[aspect]}, not ${UI.SHAPE[replacing.aspect]}. Use it instead of the old one?`)) return;
      const x = await API.saveSwap({ scene, character, ...files });
      if (replacing && !same) await API.deleteSwap(replacing.id); // the backend replaces only the same shape
      saved = [x, ...saved.filter((y) => y !== same && y !== replacing)];
      if (!replacing) chosen.scene = chosen.character = "";
      UI.toast(`Saved: ${nameOf(x)}`, "ok");
    } catch (e) {
      UI.toast(e.message, "error");
    }
    render();
  }

  $("swap-upload").addEventListener("change", (e) => {
    const [file] = e.target.files;
    e.target.value = "";
    save(file, chosen.scene, chosen.character);
  });
  $("swap-list").addEventListener("change", (e) => {
    const x = saved.find((y) => y.id === e.target.closest("[data-id]").dataset.id);
    save(e.target.files[0], x.scene.id, x.character.id, x);
    e.target.value = "";
  });
  $("swap-list").addEventListener("click", async (e) => {
    if (!e.target.closest('[data-act="remove"]')) return;
    const x = saved.find((y) => y.id === e.target.closest("[data-id]").dataset.id);
    if (!confirm(`Remove the saved result for ${nameOf(x)}? Users will get a new picture for it. Those who already got this one keep it.`)) return;
    try {
      await API.deleteSwap(x.id);
      saved = saved.filter((y) => y !== x);
      UI.toast("Saved result removed", "ok");
    } catch (err) {
      UI.toast(err.message, "error");
    }
    render();
  });

  Promise.all([API.listLibrary(), API.siteSettings(), API.listSwaps()]).then(([{ images }, s, swaps]) => {
    library = images;
    first = { scene: s.swap_scene, character: s.swap_character };
    saved = swaps;
    render();
  }).catch((e) => { $("swap-list").innerHTML = `<p class="field-error">${UI.esc(e.message)}</p>`; });
})();
