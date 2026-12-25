// Shared helpers for both pages.
const UI = {
  QUALITY: {
    full: { label: "Full", wait: "About 3 to 10 min" },
    turbo8: { label: "Balanced", wait: "About 1 to 5 min" },
    turbo4: { label: "Fast", wait: "About 1 to 3 min" },
  },
  // Video lengths offered, as frame counts the model takes (17k+5 at 24 fps); the backend accepts
  // only these (backend/src/requests.js, FRAMES).
  LENGTHS: [
    { seconds: 1, frames: 22 },
    { seconds: 2, frames: 56 },
    { seconds: 3, frames: 73 },
    { seconds: 5, frames: 124 },
    { seconds: 10, frames: 243 },
  ],
  /** The longest length (frames) a quality and priced size allow: longer would likely pass the
   * endpoint's 900 s timeout or its GPU memory. The backend checks the same (requests.js, maxFrames). */
  maxFrames(quality, tier, withVideo) {
    // A reference video takes memory and time too (estimated, not measured).
    // The owner's decisions (2026-12-17): without a reference video, 10 s everywhere but Full / large;
    // with one, 5 s or more. Full / large: 3 s, with or without (a 5 s one failed on 2026-12-17). Long ones at large may run out of memory or time out.
    if (quality === "full" && tier === "large") return 73;
    if (!withVideo) return 243;
    if (tier === "medium") return 124;
    return quality === "full" || tier === "large" ? 124 : 243;
  },
  lengthLabel(frames) {
    return `${frames} frames · ${Math.round((frames / 24) * 10) / 10} s`;
  },
  /** An amount in cents as dollars: 100000 -> "$1,000.00". */
  money(cents) {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format((cents || 0) / 100);
  },
  SIZE: { small: "Small", medium: "Medium", large: "Large", reference: "Image's own size" },

  // Images (new-image.html): their own qualities and sizes. Times once a server is up, measured on
  // the image endpoint's A40 (image_generation/runpod/DEPLOY.md): Medium 54 s at Medium size, 99 s at
  // Large; Low 4 to 8 s. Max is a 1 s Full / Large video (backend/src/requests.js, imageJob): not yet
  // measured, an estimate.
  IMAGE_QUALITY: {
    max: { label: "AI MODEL 1 (high quality)", wait: "About 3 to 5 min" },
    full: { label: "AI MODEL 2 (medium quality)", wait: "About 1 to 2 min" },
    turbo4: { label: "AI MODEL 2 (low quality)", wait: "A few seconds" },
  },
  /** [width, height] of an image: the videos' sizes (Shapes.SIZES), except Large at Medium and Low
   * quality, which is the image model's own (backend/src/requests.js, imageJob). */
  IMAGE_DIMS_LARGE: { landscape: [1280, 720], portrait: [720, 1280], square: [960, 960] },
  imageDims(quality, size, aspect) {
    if (quality !== "max" && size === "large") return UI.IMAGE_DIMS_LARGE[aspect];
    const [h, w] = Shapes.SIZES[size][aspect];
    return [w, h];
  },
  SHAPE: { landscape: "Landscape", portrait: "Portrait", square: "Square", image: "As the image", video: "As the video" },

  /** What a request's images are for (image_use: "reference", "frames" or null). */
  imagesLabel(use, n, withVideo) {
    if (withVideo) return n ? `${n} image${n > 1 ? "s" : ""} + video` : "1 video";
    if (!use || !n) return "Prompt only";
    if (use === "frames") return n === 2 ? "First and last frame" : "First frame";
    return n === 2 ? "2 images" : "1 image";
  },

  // The library's two sections (backend/src/library.js, KINDS).
  LIBRARY: { scene: { one: "Scene", many: "Scenes" }, character: { one: "Character", many: "Characters" } },
  /** The choice of section, for a .segmented box: with how many images each has. */
  libraryTabs: (images, chosen) => Object.entries(UI.LIBRARY).map(([k, { many }]) =>
    `<label><input type="radio" name="library-kind" value="${k}"${k === chosen ? " checked" : ""}><span>${many} <small>${images.filter((i) => i.kind === k).length}</small></span></label>`).join(""),

  toast(msg, kind = "") {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.className = "toast " + kind;
    el.hidden = false;
    clearTimeout(UI._t);
    UI._t = setTimeout(() => (el.hidden = true), 3500);
  },

  ago(ts) {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 45) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  },

  // Finished requests (video, images, prompt) are deleted this long after they finish
  // (backend/src/requests.js, keepMs).
  KEEP_HOURS: 24,

  /** "in 5 h", "in 40 min": how long until a time, rounded down. */
  until(ts) {
    const m = Math.floor((ts - Date.now()) / 60000);
    if (m < 1) return "soon";
    if (m < 60) return `in ${m} min`;
    return `in ${Math.floor(m / 60)} h`;
  },

  duration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ${s % 60} s`;
    return `${Math.floor(m / 60)} h ${m % 60} min`;
  },

  esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  },

  // Number of queued + running requests, next to "My requests" in the top bar.
  async refreshNavBadge() {
    const el = document.getElementById("nav-active");
    if (!el) return;
    if (document.hidden) return;
    const n = (await API.listRequests({ active: true })).filter((r) => ["queued", "running"].includes(r.status)).length;
    UI.setNavBadge(n);
  },

  setNavBadge(n) {
    const el = document.getElementById("nav-active");
    if (!el) return;
    el.textContent = n;
    el.hidden = n === 0;
  },
};

// Pages and sign-in:
//   data-auth="required": signed-out users go to sign-in and come back afterwards.
//   data-auth="optional": anyone; the top bar offers sign-in/sign-up when signed out.
// The page's file name (with ".html": Cloudflare serves /new.html as /new) and query.
UI.here = () => {
  const name = location.pathname.split("/").pop() || "index.html";
  return (name.includes(".") ? name : name + ".html") + location.search;
};
(() => {
  const mode = document.body.dataset.auth;
  if (!mode) return;
  const user = API.currentUser();
  if (!user && mode === "required") {
    location.replace(`signin.html?next=${encodeURIComponent(UI.here())}`);
    return;
  }
  document.getElementById("user-in").hidden = !user;
  document.getElementById("user-out").hidden = !!user;
  if (!user) {
    // Come back here after signing in or up.
    document.querySelectorAll("#user-out a").forEach((a) => (a.href += `?next=${encodeURIComponent(UI.here())}`));
    return;
  }
  const initials = user.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  document.getElementById("user-avatar").textContent = initials;
  document.getElementById("user-name").textContent = user.name;
  document.getElementById("user-link").title = `Account settings · ${user.email}`;
  if (user.admin) {
    const a = document.createElement("a");
    a.href = "admin.html";
    a.textContent = "Admin";
    if (UI.here().startsWith("admin.html")) a.className = "active";
    document.querySelector(".topbar nav").append(a);
    document.querySelector(".topbar").classList.add("with-admin");
  }
  document.getElementById("sign-out").addEventListener("click", async () => {
    Pending.clear();
    sessionStorage.removeItem("naturalai.pending.image"); // the New image form's (js/new-image.js)
    await API.signOut();
    location.href = "index.html";
  });
  // "My requests" updates the badge itself as it refreshes.
  if (!document.getElementById("list")) {
    UI.refreshNavBadge();
    setInterval(UI.refreshNavBadge, 15000);
  }
})();

// The filled-in form, kept in this browser tab only: while the user signs up or buys credit, and after
// sending a video, to make variations of it. `user` is who filled it in (null: signed out).
const Pending = {
  KEY: "naturalai.pending",
  save(p) { sessionStorage.setItem(this.KEY, JSON.stringify(p)); },
  load() { return JSON.parse(sessionStorage.getItem(this.KEY) || "null"); },
  clear() { sessionStorage.removeItem(this.KEY); },
};

// The seed, in both forms: shown before generating, and editable. A random one is new for each
// request; one the user typed (`own`) stays for the next ones until they ask for a random one.
const SeedField = {
  MAX: 2 ** 31 - 1, // the backend checks the same (backend/src/requests.js, checkSeed)
  own: false,
  init(onChange) {
    this.el = document.getElementById("seed");
    this.random();
    this.el.addEventListener("input", () => {
      this.el.value = this.el.value.replace(/\D/g, "");
      this.own = true;
      onChange();
    });
    this.el.addEventListener("change", () => { this.value(); onChange(); });
    // Enter would send the form, and charge for it.
    this.el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); this.el.blur(); } });
    document.getElementById("seed-new").addEventListener("click", () => { this.random(); onChange(); });
  },
  random() {
    this.el.value = crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
    this.own = false;
  },
  /** The seed to use, also put in the field: left empty, a random one; above the limit, the limit. */
  value() {
    if (!this.el.value) this.random();
    else this.el.value = Math.min(Number(this.el.value), this.MAX);
    return Number(this.el.value);
  },
  render() {
    document.getElementById("seed-note").textContent = this.own
      ? "Your own seed: it's kept for your next ones too, until you press New random seed."
      : "Random: you'll get a new one each time, so repeating a request gives another result.";
    document.getElementById("sum-seed").textContent = this.el.value || "Random";
  },
  /** To keep with the form. Once sent, a random one isn't kept: the next request gets another. */
  save(sent) { return this.own || !sent ? { value: this.value(), own: this.own } : null; },
  restore(kept) { if (kept) { this.el.value = kept.value; this.own = kept.own; } },
};

// Errors in this site's own scripts go to the admin page's error log (backend/src/errors.js).
// Others' (browser extensions, injected scripts) are left out.
(() => {
  let sent = 0;
  const report = (message, where) => {
    if (sent++ < 5) API.reportError(`${message}${where ? ` (${where})` : ""}`, "script");
  };
  window.addEventListener("error", (e) => {
    if (!e.filename?.startsWith(location.origin)) return;
    report(e.message, `${e.filename.slice(location.origin.length)}:${e.lineno}:${e.colno}`);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    const stack = String(r?.stack || "");
    if (stack && !stack.includes(location.origin)) return;
    report(`Unhandled: ${r?.message || r}`, stack.split("\n").find((l) => l.includes(location.origin))?.trim());
  });
})();
