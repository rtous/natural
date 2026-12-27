/*
 * The backend API (backend/, a Cloudflare Worker serving these pages).
 *
 * The session is an HttpOnly cookie. currentUser() is synchronous for the pages, so the signed-in
 * user is cached in localStorage and checked against the server on each page load.
 *
 * The API, as the pages see it:
 *
 *   signUp({name, email, password}) -> user     POST /api/auth/signup
 *   signIn({email, password})       -> user     POST /api/auth/signin
 *   signOut()                                   POST /api/auth/signout
 *   currentUser()                   -> user|null   (cached; see above)
 *                                                  user: { name, email, credit_cents, verified, welcome_cents }
 *                                                  (prepaid credit; videos are paid from it. verified: the email is
 *                                                  confirmed; welcome_cents: the free credit that confirming it gives)
 *   resendConfirmation()                        POST /api/auth/resend
 *   confirmEmail(token)  -> { given_cents, already }   POST /api/auth/confirm   (from the email's link)
 *   forgotPassword(email)                       POST /api/auth/forgot    (the same answer with or without an account)
 *   resetPassword({token, password}) -> user    POST /api/auth/reset     (from the email's link; signs in)
 *                                                  (admin: true, only for admins: shows the Admin button)
 *   deleteAccount(password)                     DELETE /api/account      (the account and everything in it, for good)
 *   adminStats()                    -> numbers  GET /api/admin/stats   (admins only; backend/src/admin.js)
 *   siteSettings()                  -> { landing_video, landing_subtitle, landing_demo, landing_demo_swap, user_uploads, swap_scene, swap_character }   GET /api/settings   (no sign-in needed; backend/src/settings.js)
 *   changeSettings({<any of them>}) -> all of them         PATCH /api/settings (admins)
 *   (on loading the landing, new.html or new-image.html: POST /api/visit {page}, counted for the admin page)
 *   reportError(message, kind)                  POST /api/errors   (to the admin page's error log; best effort, never throws.
 *                                                  kind: "script" | "network" | "payment" | "prompt")
 *   creditPacks()                   -> { enabled, test_mode, packs }   GET /api/credit/packs
 *   buyCredit(pack, back)                       POST /api/credit/checkout   (goes to Stripe Checkout; back "image":
 *                                                  comes back to new-image.html, else to new.html)
 *
 * The library: the site's reference images, the same for everyone; admins manage them (backend/src/library.js).
 *   listLibrary()         -> { max, images: [{ id, name, kind, width, height, created_at, description }] }   GET /api/library   (no sign-in needed)
 *                                                  kind: "scene" | "character" (UI.LIBRARY)
 *   addToLibrary({name, kind, image, thumb}) -> image   POST /api/library   (admins; image, thumb: JPEG blobs, made small by js/library.js)
 *   changeInLibrary(id, {name, kind, description}) -> image   PATCH /api/library/:id   (admins; any of them; kind: moves it)
 *   suggestDescription(id) -> text                 POST /api/library/:id/describe   (admins; written by an AI model, not saved)
 *   describePicture(jpeg, kind) -> text            POST /api/describe   (the same for a JPEG Blob of the user's own, or their
 *                                                  video's middle frame: js/refs.js, describe. Signed in, if uploads are on)
 *   deleteFromLibrary(id)                          DELETE /api/library/:id  (admins)
 *   libraryUrl(id, "image" | "thumb") -> url       GET /api/library/:id/image|thumb   (no sign-in needed)
 *
 * Every request belongs to a (free) account: it's where its progress and video are.
 *   createRequest(form)   -> request   POST /api/uploads (each image; PUT for the user's own files, if allowed), then POST /api/requests
 *                                             (its price is taken from the account's credit)
 *   listRequests({active})-> request[] GET    /api/requests[?active=1]      (the signed-in user's; active: queued/running only)
 *   cancelRequest(id)     -> request   POST   /api/requests/:id/cancel
 *   deleteRequest(id)                  DELETE /api/requests/:id
 *   videoUrl(request)     -> url       GET    /api/requests/:id/video
 *   freeSwaps()  -> [{ scene, character, aspect }]   GET /api/swaps   (library ids; combinations with a saved result, free; also id, width, height)
 *   freeVideos() -> [{ id, library | swap, width, height, seconds }]   GET /api/videos   (saved videos, free, by their first frame:
 *                                                  a library image or a saved swap; backend/src/saved-videos.js)
 *   saveVideo(first, video), deleteSavedVideo(id), savedVideoUrl(id)   admins (the videos are public)
 *   guestImage(input, images, swap), guestVideo(id, frame) -> request, guestRequests() -> request[], deleteGuestRequest(id)   the free ones of visitors who
 *                                                  aren't signed in: kept in this browser only, 24 h, with guest: true
 *   listSwaps, saveSwap({scene, character, image, thumb}), deleteSwap(id), swapUrl(id, which)   the saved results of character
 *                                                  swaps (admins; /api/admin/swaps, backend/src/swaps.js; the pictures are public, /api/swaps/:id/image|thumb)
 *   createImage(input, images, swap, free) -> request (swap: a character swap with the form's own texts; free: shown as free, so never charged)   POST /api/uploads (each reference image), then POST /api/requests
 *                                             {media: "image", input[, image_use: "reference", upload_ids, references]}
 *                                             (free at Low quality; references: Max only, on Ref2VA)
 *   imageUrl(request, inline) -> url   GET    /api/requests/:id/image[?inline=1]
 *
 * A request:
 *   { id, media: "video" | "image", created_at, started_at, finished_at,
 *     status: "queued" | "running" | "completed" | "failed" | "cancelled",
 *     queue_position,           // when queued
 *     server_starting,          // queued while its GPU server starts (4 to 9 minutes)
 *     progress,                 // 0..1 when running; only grows
 *     stage, step, steps,       // when running, from the endpoint's progress updates (runpod/README.md#progress):
 *                               // stage "loading" | "preparing" | "sampling" | "decoding" | "uploading";
 *                               // step / steps while sampling. All optional: the page shows what it has
 *     error,                    // when failed
 *     description,              // the target scene, in the user's words (js/guides.js, targetScene): describes it when used as a file
 *     input: {                  // what is sent to the RunPod endpoint as "input" (Ref2VA with
 *                              // reference images; FL2VA with a first/last frame, or no images)
 *       prompt, audio_prompt, quality,
 *       camera_prompt, technical_prompt,   // the form's camera angle and framing as one text (Guides.camera), and its Technical text: the backend
 *                              // adds them after the prompt, or to a guided prompt's description of the shot
 *       manual_prompt,         // true: `prompt` is the form's manual one, which the model gets as it is
 *       guide: { task, fields },   // a guided prompt (js/guides.js), instead of the user's own: the backend
 *                              // writes what the model gets, and `prompt` is its summary to show
 *       seed,                  // 0 to 2^31 - 1: the form's, random unless the user typed one (js/common.js, SeedField)
 *       size,                  // or height + width, for "Image's own size"
 *       aspect_ratio, match_composition,   // match_composition: with references only
 *       frames },              // 22, 56, 73 or 124 (1, 2, 3, 5 s; UI.LENGTHS)
 *     expires_at,               // when finished: finished_at + 24 h, when it is deleted (UI.KEEP_HOURS)
 *     image_use,                // "reference" | "frames" (first and last) | null: no images
 *     references: [{ name, width, height, thumb }],   // the 0 to 2 images, for display
 *     reference_video: { name, width, height, seconds, thumb } | null,
 *     payment: { amount, cents, method },          // what was taken from the credit
 *     output: { width, height, frames, seconds } } // when completed (an image's: width, height)
 *   An image's input: { prompt, quality: "max" | "full" | "turbo4" (Max, Medium, Low; shown as in UI.IMAGE_QUALITY), size: "small" | "medium" | "large",
 *                       aspect_ratio: "landscape" | "portrait" | "square", seed }; no images, no frames.
 */
const API = (() => {
  const USER = "naturalai.user";
  const here = () => {
    const name = location.pathname.split("/").pop() || "index.html"; // Cloudflare serves /new.html as /new
    return (name.includes(".") ? name : name + ".html") + location.search;
  };

  function setUser(u) {
    if (u) localStorage.setItem(USER, JSON.stringify(u));
    else localStorage.removeItem(USER);
  }

  // The free images and videos of visitors who aren't signed in (guestImage, guestVideo).
  const GUEST = "naturalai.guest", GUEST_MS = 24 * 3600e3, MAX_GUEST = 50;
  const guest = () => {
    try { return JSON.parse(localStorage.getItem(GUEST) || "[]").filter((r) => r.expires_at > Date.now()); } catch { return []; }
  };
  const setGuest = (rs) => (rs.length ? localStorage.setItem(GUEST, JSON.stringify(rs.slice(0, MAX_GUEST))) : localStorage.removeItem(GUEST));

  function addGuest(details) {
    const t = Date.now();
    const r = { id: `g_${t.toString(36)}${Math.random().toString(36).slice(2, 8)}`, guest: true, status: "completed", progress: 1,
      created_at: t, started_at: t, finished_at: t, expires_at: t + GUEST_MS, reference_video: null,
      payment: { amount: 0, cents: 0, method: "credit" }, ...details };
    setGuest([r, ...guest()]);
    return r;
  }

  async function call(method, path, body) {
    const opts = { method, headers: {}, credentials: "same-origin" };
    if (body instanceof FormData) {
      opts.body = body; // the browser sets the type, with its boundary
    } else if (body instanceof Blob) {
      opts.body = body;
      opts.headers["content-type"] = body.type;
    } else if (body !== undefined) {
      opts.body = JSON.stringify(body);
      opts.headers["content-type"] = "application/json";
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch (e) {
      // Sent when the connection is back, if it was the user's; reaching it means it was ours.
      reportError(`Couldn't reach ${method} ${path.split("?")[0]}: ${e.message || e}`, "network");
      throw new Error("Can't reach the server. Please check your connection and try again.");
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.startsWith("/api/auth/signin")) {
      // Signed out meanwhile (expired, or signed out in another tab).
      setUser(null);
      if (document.body?.dataset.auth === "required") location.replace(`signin.html?next=${encodeURIComponent(here())}`);
    }
    if (!res.ok) throw new Error(data.error || `Server error (${res.status}). Please try again.`);
    return data;
  }

  function reportError(message, kind) {
    try {
      const body = JSON.stringify({ message: String(message).slice(0, 500), kind, page: here().slice(0, 200) });
      fetch("/api/errors", { method: "POST", headers: { "content-type": "application/json" }, body,
                             credentials: "same-origin", keepalive: true }).catch(() => {});
    } catch { /* never */ }
  }

  /** Puts a request's image (or video) on the server: copied there from its source (js/refs.js), or,
   * a file of the user's own, uploaded. Returns {id}. */
  const sendFile = (i) => (i.source ? call("POST", "/api/uploads", i.source) : call("PUT", "/api/uploads", dataUrlToBlob(i.dataUrl)));

  function dataUrlToBlob(dataUrl) {
    const [head, b64] = dataUrl.split(",");
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: head.slice(5).split(";")[0] });
  }

  // The cached user may be stale (the session expired, or changed in another tab): check it, and
  // reload once if it changed, so the page shows the right state. Also called after buying credit.
  const refreshUser = () => fetch("/api/auth/me", { credentials: "same-origin" })
    .then(async (res) => {
      if (res.status !== 200 && res.status !== 401) return; // server trouble: keep the cache
      const fresh = res.ok ? await res.json() : null;
      const cached = JSON.parse(localStorage.getItem(USER) || "null");
      // Only the credit changed (a video paid or refunded), or the email was confirmed: update it in
      // place, no reload (it would lose what is in the form).
      const account = (u) => JSON.stringify(u && { ...u, credit_cents: undefined, verified: undefined, welcome_cents: undefined });
      if (account(fresh) !== account(cached)) {
        setUser(fresh);
        location.reload();
      } else if (fresh && JSON.stringify(fresh) !== JSON.stringify(cached)) {
        setUser(fresh);
        window.dispatchEvent(new Event("naturalai:user"));
      }
    })
    .catch(() => {});
  refreshUser();

  // A visit to the landing or to a New video / New image form, counted for the admin page (backend/src/visits.js;
  // the server knows from the session cookie whether the visitor is signed in). Best effort.
  const VISITED = { "": "landing", index: "landing", new: "new-video", "new-image": "new-image" };
  const visited = VISITED[location.pathname.replace(/^\/|\.html$/g, "")];
  if (visited) {
    fetch("/api/visit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page: visited }),
                          credentials: "same-origin", keepalive: true }).catch(() => {});
  }

  // Another tab read a newer one (the email's link opens in its own tab): the pages here show it too.
  window.addEventListener("storage", (e) => {
    if (e.key !== USER || !e.newValue || !e.oldValue) return;
    if (JSON.parse(e.newValue).email === JSON.parse(e.oldValue).email) window.dispatchEvent(new Event("naturalai:user"));
  });

  return {
    currentUser() {
      return JSON.parse(localStorage.getItem(USER) || "null");
    },

    async signUp({ name, email, password }) {
      const u = await call("POST", "/api/auth/signup", { name, email, password });
      setUser(u);
      return u;
    },

    async signIn({ email, password }) {
      const u = await call("POST", "/api/auth/signin", { email, password });
      setUser(u);
      return u;
    },

    async resendConfirmation() {
      return call("POST", "/api/auth/resend", {});
    },
    async confirmEmail(token) {
      const r = await call("POST", "/api/auth/confirm", { token });
      refreshUser(); // if signed in here
      return r;
    },
    async forgotPassword(email) {
      return call("POST", "/api/auth/forgot", { email });
    },
    async resetPassword({ token, password }) {
      const u = await call("POST", "/api/auth/reset", { token, password });
      setUser(u);
      return u;
    },

    async signOut() {
      try {
        await call("POST", "/api/auth/signout");
      } finally {
        setUser(null);
        setGuest([]);
      }
    },

    async deleteAccount(password) {
      await call("DELETE", "/api/account", { password });
      setUser(null);
      setGuest([]);
    },

    refreshUser,
    reportError,

    // Credit packs and buying one with Stripe Checkout: the browser goes to Stripe's page, and
    // comes back to new.html?credit=paid (or =cancelled). The credit is added by Stripe's webhook.
    async creditPacks() {
      return call("GET", "/api/credit/packs");
    },
    async buyCredit(pack, back) {
      const { url } = await call("POST", "/api/credit/checkout", { pack, back });
      location.href = url;
    },

    // The images go first (sendFile), then the request with the uploads' ids.
    async createRequest(form) {
      const { images, image_use, video, free, ...input } = form; // free: shown as free, so never charged
      const ups = await Promise.all([...images, ...(video ? [video] : [])].map(sendFile));
      const references = images.map(({ name, width, height, thumb }) => ({ name, width, height, thumb }));
      const ids = ups.map((u) => u.id);
      const body = { input, image_use, upload_ids: ids.slice(0, images.length), references, ...(free && { free }) };
      if (video) {
        const { name, width, height, seconds, thumb } = video;
        Object.assign(body, { video_upload_id: ids[images.length], reference_video: { name, width, height, seconds, thumb } });
      }
      return call("POST", "/api/requests", body);
    },

    async createImage(input, images = [], swap = false, free = false) {
      if (!images.length) return call("POST", "/api/requests", { media: "image", input });
      const ups = await Promise.all(images.map(sendFile));
      return call("POST", "/api/requests", { media: "image", input, ...(swap && { swap }), ...(free && { free }), image_use: "reference", upload_ids: ups.map((u) => u.id),
        references: images.map(({ name, width, height, thumb }) => ({ name, width, height, thumb })) });
    },

    async listLibrary() {
      return call("GET", "/api/library");
    },

    async addToLibrary({ name, kind, image, thumb }) {
      const form = new FormData();
      form.append("name", name);
      form.append("kind", kind);
      form.append("image", image, "image.jpg");
      form.append("thumb", thumb, "thumb.jpg");
      return call("POST", "/api/library", form);
    },

    async changeInLibrary(id, changes) {
      return call("PATCH", `/api/library/${encodeURIComponent(id)}`, changes);
    },

    async suggestDescription(id) {
      return (await call("POST", `/api/library/${encodeURIComponent(id)}/describe`)).description;
    },

    async describePicture(jpeg, kind) {
      return (await call("POST", `/api/describe?kind=${encodeURIComponent(kind)}`, jpeg)).description;
    },

    async deleteFromLibrary(id) {
      await call("DELETE", `/api/library/${encodeURIComponent(id)}`);
    },

    async freeSwaps() {
      return call("GET", "/api/swaps");
    },

    async freeVideos() {
      return call("GET", "/api/videos");
    },

    savedVideoUrl(id) {
      return `/api/videos/${encodeURIComponent(id)}/video`;
    },

    /** first: { library: id } or { swap: id }; video: { file, width, height, seconds }. */
    async saveVideo(first, { file, width, height, seconds }) {
      return call("POST", `/api/admin/videos?${new URLSearchParams({ ...first, width, height, seconds })}`, file);
    },

    async deleteSavedVideo(id) {
      await call("DELETE", `/api/admin/videos/${encodeURIComponent(id)}`);
    },

    /** A saved result for a visitor who isn't signed in: nothing is sent to the server. swap: its id. */
    async guestImage(input, images, swap) {
      const s = (await this.freeSwaps()).find((x) => x.id === swap);
      if (!s) throw new Error("This image isn't free any more. Please check the price and press Generate again.");
      return addGuest({ media: "image", swap, input, image_use: "reference",
        references: images.map(({ name, width, height }) => ({ name, width, height })), output: { width: s.width, height: s.height } });
    },

    /** The same with a saved video. frame: its first frame, { name, width, height, thumb }, with the thumb's address. */
    async guestVideo(id, frame) {
      const v = (await this.freeVideos()).find((x) => x.id === id);
      if (!v) throw new Error("This video isn't free any more. Please check the price and press Generate again.");
      const frames = Math.round(v.seconds * 24);
      // As the backend's for signed-in users (requests.js, createSavedVideo).
      return addGuest({ media: "video", saved_video: id, image_use: "frames", references: [frame],
        input: { prompt: "Bring the image to life", quality: "full", size: "small", aspect_ratio: "image", frames },
        output: { width: v.width, height: v.height, frames, seconds: v.seconds } });
    },

    /** Without those whose result the admins have deleted since. An image that has a saved video, with its id: `video`. */
    async guestRequests() {
      if (!guest().length) return [];
      const [swaps, videos] = await Promise.all([this.freeSwaps(), this.freeVideos()]);
      setGuest(guest().filter((r) => (r.media === "video" ? videos.some((x) => x.id === r.saved_video) : swaps.some((x) => x.id === r.swap))));
      return guest().map((r) => (r.media === "image" ? { ...r, video: videos.find((x) => x.swap === r.swap)?.id } : r));
    },

    deleteGuestRequest(id) {
      setGuest(guest().filter((r) => r.id !== id));
    },

    async listSwaps() {
      return call("GET", "/api/admin/swaps");
    },

    async saveSwap({ scene, character, image, thumb }) {
      const form = new FormData();
      form.append("scene", scene);
      form.append("character", character);
      form.append("image", image, "image.png");
      form.append("thumb", thumb, "thumb.jpg");
      return call("POST", "/api/admin/swaps", form);
    },

    async deleteSwap(id) {
      await call("DELETE", `/api/admin/swaps/${encodeURIComponent(id)}`);
    },

    swapUrl(id, which = "image") {
      return `/api/swaps/${encodeURIComponent(id)}/${which}`;
    },

    libraryUrl(id, which = "image") {
      return `/api/library/${encodeURIComponent(id)}/${which}`;
    },

    async adminStats() {
      return call("GET", "/api/admin/stats");
    },

    async siteSettings() {
      return call("GET", "/api/settings");
    },

    async changeSettings(changes) {
      return call("PATCH", "/api/settings", changes);
    },

    async listRequests({ active = false } = {}) {
      return call("GET", `/api/requests${active ? "?active=1" : ""}`);
    },

    async cancelRequest(id) {
      return call("POST", `/api/requests/${encodeURIComponent(id)}/cancel`);
    },

    async deleteRequest(id) {
      await call("DELETE", `/api/requests/${encodeURIComponent(id)}`);
    },

    videoUrl(r) {
      if (r.guest) return this.savedVideoUrl(r.saved_video);
      return `/api/requests/${encodeURIComponent(r.id)}/video`;
    },

    imageUrl(r, inline = false) {
      if (r.guest) return this.swapUrl(r.swap);
      return `/api/requests/${encodeURIComponent(r.id)}/image${inline ? "?inline=1" : ""}`;
    },
  };
})();
