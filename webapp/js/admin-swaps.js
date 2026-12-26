// The admin page's "Character swap": the images New image starts with (settings swap_scene and
// swap_character, backend/src/settings.js) and the saved results of combinations (backend/src/swaps.js).
// And the saved videos that start from one of those results or from a library image (backend/src/saved-videos.js).
// And the example of the landing's animation, one of the results with a video (js/landing-demo.js).
(() => {
  if (!API.currentUser()) return; // common.js is sending them to sign in
  const $ = (id) => document.getElementById(id);
  const PARTS = ["scene", "character"];
  const MAX_EDGE = 2048, THUMB = 480; // the backend checks both
  let library = [];
  let first = {};                              // { scene, character }: ids
  const chosen = { scene: "", character: "" }; // for the next result
  let saved = [];
  let videos = [];
  let example = "";                            // the landing animation's: a saved result's id
  let forVideo = null;                         // the first frame of the next video: { library: id } or { swap: id }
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

  const fileButton = (text) => `<label class="btn btn-ghost btn-sm">${text}<input type="file" accept="video/mp4" data-video hidden></label>`;
  const removeVideo = (v) => `<button type="button" class="btn btn-ghost btn-sm danger" data-act="remove-video" data-video-id="${UI.esc(v.id)}">Remove video</button>`;
  const videoLink = (v) => `<a href="${API.savedVideoUrl(v.id)}" target="_blank" rel="noopener">▶ Video</a> · ${v.seconds} s · ${v.width}×${v.height}`;

  /** A video's first frame, from { library } or { swap }: { name, thumb }, or null if it isn't there (any more). */
  function frameOf({ library: id, swap }) {
    const item = id ? library.find((i) => i.id === id) : saved.find((x) => x.id === swap);
    return item ? { name: id ? item.name : nameOf(item), thumb: id ? API.libraryUrl(id, "thumb") : API.swapUrl(swap, "thumb") } : null;
  }

  function renderVideos() {
    const frame = forVideo && frameOf(forVideo);
    if (!frame) forVideo = null;
    $("video-new").innerHTML = `<div class="swap-part"><div class="small muted">First frame</div>` +
      `<div class="lib-thumb">${frame ? `<img src="${frame.thumb}" alt="">` : '<span class="small muted">None</span>'}</div>` +
      `<div class="small lib-name"${frame ? ` title="${UI.esc(frame.name)}"` : ""}>${frame ? UI.esc(frame.name) : "&nbsp;"}</div></div>` +
      `<div class="video-choose"><button type="button" class="link-btn small" data-first="swap">Choose a saved result</button>` +
      `<button type="button" class="link-btn small" data-first="library">Choose from the library</button>` +
      `${frame ? '<button type="button" class="link-btn small" data-first="">Remove</button>' : ""}</div>`;
    $("video-upload").classList.toggle("disabled", !frame);
    $("video-upload").querySelector("input").disabled = !frame;
    $("video-list").innerHTML = videos.map((v) => {
      const from = frameOf(v);
      return from && `<div class="lib-item" data-video-of="${UI.esc(v.id)}">` +
        `<div class="lib-thumb"><img src="${from.thumb}" alt="First frame" loading="lazy"></div>` +
        `<div class="lib-info"><div class="small">${UI.esc(from.name)}</div><div class="muted small">${v.swap ? "Saved result" : "Library image"}</div><div class="muted small">${videoLink(v)}</div>` +
        `<div class="lib-actions">${fileButton("Replace video")}${removeVideo(v)}</div></div></div>`;
    }).filter(Boolean).join("") || '<p class="small muted">No saved videos yet.</p>';
  }

  function renderExample() {
    const x = saved.find((y) => y.id === example), v = x && videos.find((y) => y.swap === x.id);
    const box = (title, html) => `<div class="swap-part"><div class="small muted">${title}</div><div class="lib-thumb">${html}</div></div>`;
    $("demo-example").innerHTML = (x ? PARTS.map((p) => box(UI.LIBRARY[p].one, `<img src="${API.libraryUrl(x[p].id, "thumb")}" alt="">`)).join("") +
      box("Image", `<img src="${API.swapUrl(x.id, "thumb")}" alt="">`) +
      box("Video", v ? `<video src="${API.savedVideoUrl(v.id)}" muted controls preload="metadata"></video>` : '<span class="small muted">None</span>') : "") +
      `<div class="video-choose"><button type="button" class="link-btn small" data-example="choose">${x ? "Choose another" : "Choose the example"}</button>` +
      `${x ? '<button type="button" class="link-btn small" data-example="">Remove</button>' : ""}</div>` +
      (example && !v ? `<p class="small warn-text">${x ? "This result has no video any more" : "The example chosen was deleted or replaced"}, so the animation isn't shown. ${x ? "Add its video in Saved videos, below, or choose another." : "Choose another."}</p>` : "");
  }
  $("demo-example").addEventListener("click", (e) => {
    const { example: act } = e.target.dataset;
    if (act === undefined) return;
    const set = async (id) => {
      try {
        example = (await API.changeSettings({ landing_demo_swap: id })).landing_demo_swap;
        UI.toast(id ? "Example saved" : "Example removed", "ok");
      } catch (err) {
        UI.toast(err.message, "error");
      }
      render();
    };
    if (!act) return set("");
    Refs.pick({ title: "Saved results with a video", note: "The landing page's animation shows its scene, character, image and video.",
      empty: "No saved result has a video yet. Add one in Saved videos, below.", load: async () => saved.filter((x) => videos.some((v) => v.swap === x.id)),
      thumb: (x) => API.swapUrl(x.id, "thumb"), label: nameOf, toFile: async () => null, source: (x) => x.id }, (file, id) => set(id));
  });

  function render() {
    renderExample();
    renderVideos();
    pair($("swap-first"), first);
    pair($("swap-new"), chosen);
    const ready = PARTS.every((p) => chosen[p]);
    $("swap-upload").classList.toggle("disabled", !ready);
    $("swap-upload").querySelector("input").disabled = !ready;
    const videoOf = (x) => videos.find((v) => v.swap === x.id);
    $("swap-list").innerHTML = saved.map((x) => `<div class="lib-item" data-id="${UI.esc(x.id)}">` +
      `<div class="swap-pics">${PARTS.map((p) => `<img src="${API.libraryUrl(x[p].id, "thumb")}" alt="${UI.LIBRARY[p].one}" title="${UI.esc(x[p].name)}" loading="lazy">`).join("")}</div>` +
      `<a class="lib-thumb" href="${API.swapUrl(x.id)}" target="_blank" rel="noopener" title="Open the result"><img src="${API.swapUrl(x.id, "thumb")}" alt="Result" loading="lazy"></a>` +
      `<div class="lib-info"><div class="small">${UI.esc(x.scene.name)} + ${UI.esc(x.character.name)}</div>` +
      `<div class="muted small">${UI.SHAPE[x.aspect]} · ${x.width}×${x.height}</div>` +
      (videoOf(x) ? `<div class="muted small">${videoLink(videoOf(x))}</div>` : "") +
      `<div class="lib-actions"><label class="btn btn-ghost btn-sm">Replace<input type="file" accept="image/png,image/jpeg,image/webp" hidden></label>` +
      `<button type="button" class="btn btn-ghost btn-sm danger" data-act="remove">Remove</button>${fileButton(videoOf(x) ? "Replace video" : "Add a video")}${videoOf(x) ? removeVideo(videoOf(x)) : ""}</div></div></div>`).join("")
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
  $("video-new").addEventListener("click", (e) => {
    const { first: from } = e.target.dataset;
    if (from === undefined) return;
    const set = (x) => { forVideo = x; render(); };
    if (!from) set(null);
    else if (from === "library") choose("scene", (id) => set({ library: id }));
    else {
      Refs.pick({ title: "Saved results", note: "The images that users get for free in Character swap.", empty: "There are no saved results yet. Upload one in Character swap, above.",
        load: async () => saved, thumb: (x) => API.swapUrl(x.id, "thumb"), toFile: async () => null, source: (x) => ({ swap: x.id }),
        label: (x) => `${nameOf(x)}${videos.some((v) => v.swap === x.id) ? " · has a video" : ""}` }, (file, source) => set(source));
    }
  });

  /** A video's { width, height, seconds }, as the browser reads it. */
  function readVideo(file) {
    return new Promise((resolve, reject) => {
      const v = document.createElement("video"), url = URL.createObjectURL(file);
      const done = (f, x) => { URL.revokeObjectURL(url); f(x); };
      v.preload = "metadata";
      v.onloadedmetadata = () => done(resolve, { width: v.videoWidth, height: v.videoHeight, seconds: v.duration });
      v.onerror = () => done(reject, new Error("Couldn't read that video."));
      v.src = url;
    });
  }

  /** Saves a file as the video of a first frame, { library: id } or { swap: id }, in place of the one it had. */
  async function saveVideo(file, first) {
    if (!file) return;
    try {
      if (file.type !== "video/mp4") throw new Error("Please use an MP4 video.");
      const old = videos.find((v) => (first.library ? v.library === first.library : v.swap === first.swap));
      if (old && !confirm("That image has a video already. Replace it?")) return;
      const v = await API.saveVideo(first, { file, ...(await readVideo(file)) });
      videos = [v, ...videos.filter((x) => x !== old)];
      if (first === forVideo) forVideo = null;
      UI.toast("Video saved", "ok");
    } catch (e) {
      UI.toast(e.message, "error");
    }
    render();
  }
  $("video-upload").addEventListener("change", (e) => {
    const [file] = e.target.files;
    e.target.value = "";
    saveVideo(file, forVideo);
  });
  $("video-list").addEventListener("change", (e) => {
    const { library: id, swap } = videos.find((v) => v.id === e.target.closest("[data-video-of]").dataset.videoOf);
    saveVideo(e.target.files[0], id ? { library: id } : { swap });
  });
  [$("swap-list"), $("video-list")].forEach((list) => list.addEventListener("click", async (e) => {
    const btn = e.target.closest('[data-act="remove-video"]');
    if (!btn || !confirm("Remove this saved video? Those who already got it keep it.")) return;
    try {
      await API.deleteSavedVideo(btn.dataset.videoId);
      videos = videos.filter((v) => v.id !== btn.dataset.videoId);
      UI.toast("Saved video removed", "ok");
    } catch (err) {
      UI.toast(err.message, "error");
    }
    render();
  }));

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
      if (same && same !== replacing && !confirm(`There is a result for ${nameOf(same)} already. Replace it?${videos.some((v) => v.swap === same.id) ? " Its video is removed too." : ""}`)) return;
      const lost = [same, replacing].filter(Boolean).map((y) => y.id);
      if (same && same === replacing && videos.some((v) => v.swap === same.id) && !confirm("Its saved video starts from the old picture, so it's removed too. Continue?")) return;
      if (replacing && !same && !confirm(`The new picture is ${UI.SHAPE[aspect]}, not ${UI.SHAPE[replacing.aspect]}. Use it instead of the old one?`)) return;
      const x = await API.saveSwap({ scene, character, ...files });
      if (replacing && replacing !== same) await API.deleteSwap(replacing.id); // the backend replaces only the same shape
      videos = videos.filter((v) => !lost.includes(v.swap)); // the backend deletes them with their picture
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
    if ("video" in e.target.dataset) return saveVideo(e.target.files[0], { swap: x.id });
    save(e.target.files[0], x.scene.id, x.character.id, x);
    e.target.value = "";
  });
  $("swap-list").addEventListener("click", async (e) => {
    if (!e.target.closest('[data-act="remove"]')) return;
    const x = saved.find((y) => y.id === e.target.closest("[data-id]").dataset.id);
    if (!confirm(`Remove the saved result for ${nameOf(x)}? Users will get a new picture for it.${videos.some((v) => v.swap === x.id) ? " Its video is removed too." : ""} Those who already got this one keep it.`)) return;
    try {
      await API.deleteSwap(x.id);
      saved = saved.filter((y) => y !== x);
      videos = videos.filter((v) => v.swap !== x.id);
      UI.toast("Saved result removed", "ok");
    } catch (err) {
      UI.toast(err.message, "error");
    }
    render();
  });

  Promise.all([API.listLibrary(), API.siteSettings(), API.listSwaps(), API.freeVideos()]).then(([{ images }, s, swaps, vids]) => {
    library = images;
    first = { scene: s.swap_scene, character: s.swap_character };
    example = s.landing_demo_swap;
    saved = swaps;
    videos = vids;
    render();
  }).catch((e) => { $("swap-list").innerHTML = `<p class="field-error">${UI.esc(e.message)}</p>`; });
})();
