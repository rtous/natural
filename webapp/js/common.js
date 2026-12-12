// Shared helpers for both pages.
const UI = {
  QUALITY: {
    full: { label: "Full", wait: "Long: can take 30+ min" },
    turbo8: { label: "Balanced", wait: "Medium: about 2× Fast" },
    turbo4: { label: "Fast", wait: "Shortest" },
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
  maxFrames(quality, tier) {
    if (quality === "full") return tier === "large" ? 56 : 124;
    return tier === "large" ? 73 : 243; // large at 124 ran out of memory on 48 GB (2026-12-11)
  },
  lengthLabel(frames) {
    return `${frames} frames · ${Math.round((frames / 24) * 10) / 10} s`;
  },
  /** An amount in cents as dollars: 100000 -> "$1,000.00". */
  money(cents) {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format((cents || 0) / 100);
  },
  SIZE: { small: "Small", medium: "Medium", large: "Large", reference: "Image's own size" },
  SHAPE: { landscape: "Landscape", portrait: "Portrait", square: "Square", image: "As the image" },

  /** What a request's images are for (image_use: "reference", "frames" or null). */
  imagesLabel(use, n) {
    if (!use || !n) return "Prompt only";
    if (use === "frames") return n === 2 ? "First and last frame" : "First frame";
    return n === 2 ? "2 references" : "1 reference";
  },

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
  document.getElementById("user-name").title = user.email;
  document.getElementById("sign-out").addEventListener("click", async () => {
    await API.signOut();
    location.href = "index.html";
  });
  // "My requests" updates the badge itself as it refreshes.
  if (!document.getElementById("list")) {
    UI.refreshNavBadge();
    setInterval(UI.refreshNavBadge, 15000);
  }
})();

// The filled-in form, kept while the user signs up or buys credit (this tab only).
const Pending = {
  KEY: "naturalai.pending",
  save(p) { sessionStorage.setItem(this.KEY, JSON.stringify(p)); },
  load() { return JSON.parse(sessionStorage.getItem(this.KEY) || "null"); },
  clear() { sessionStorage.removeItem(this.KEY); },
};
