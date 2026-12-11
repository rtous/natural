/*
 * A MOCK of the backend API, for trying the pages without a server: requests live in
 * localStorage and move through the queue on a timer. js/api.js uses it when the pages are
 * opened as files, or with ?mock in the address. The real API is in js/api.js (backend/).
 *
 * The API, as the pages see it (the real one keeps the same functions and request shape):
 *
 *   signUp({name, email, password}) -> user     POST /api/auth/signup
 *   signIn({email, password})       -> user     POST /api/auth/signin
 *   signOut()                                   POST /api/auth/signout
 *   currentUser()                   -> user|null   (from the session; sync here, an API call later)
 *                                                  user: { name, email, plan: null | { name, price, since },
 *                                                          credit_cents }   (prepaid credit; videos are paid from it)
 *   subscribe()                     -> user     POST /api/billing/subscribe   (signed in; real: Stripe Checkout)
 *
 * Every request belongs to a (free) account: it's where its progress and video are.
 *   createRequest(form)   -> request   PUT /api/uploads (the image), then POST /api/requests
 *                                             (monthly-plan users; everyone while payments are off)
 *   payForRequest(form)   -> request   POST   /api/checkout                 (pays one video)
 *                                             real: redirect to Stripe Checkout; its webhook queues the request
 *   listRequests({active})-> request[] GET    /api/requests[?active=1]      (the signed-in user's; active: queued/running only)
 *   cancelRequest(id)     -> request   POST   /api/requests/:id/cancel
 *   deleteRequest(id)                  DELETE /api/requests/:id
 *   videoUrl(request)     -> url       GET    /api/requests/:id/video
 *   PAYMENTS              -> bool      whether paying (one video, monthly plan) is offered
 *
 * A request:
 *   { id, created_at, started_at, finished_at,
 *     status: "queued" | "running" | "completed" | "failed" | "cancelled",
 *     queue_position,           // when queued
 *     progress,                 // 0..1 when running; only grows
 *     stage, step, steps,       // when running, from the endpoint's progress updates (runpod/README.md#progress):
 *                               // stage "loading" | "preparing" | "sampling" | "decoding" | "uploading";
 *                               // step / steps while sampling. All optional: the page shows what it has
 *     error,                    // when failed
 *     input: {                  // what is sent to the RunPod Ref2VA endpoint as "input"
 *       prompt, images: [<url or data URI>], quality,
 *       size,                  // or height + width, for "Reference image's size"
 *       aspect_ratio, match_composition,
 *       frames },              // 22, 56, 73 or 124 (1, 2, 3, 5 s; UI.LENGTHS)
 *     reference: { name, width, height, thumb },   // for display
 *     payment: null | { amount },                  // paid one-off (null: monthly plan)
 *     output: { width, height, frames, seconds } } // when completed
 */
const MockAPI = (() => {
  const SESSION = "naturalai.mock.session";
  const USERS = "naturalai.mock.users";
  // Each user has their own requests.
  const bucket = () => MockAPI.currentUser()?.email || "signed-out";
  const key = (b = bucket()) => "naturalai.mock.requests." + b;
  // Mock run times in seconds, per quality. Real ones are minutes (turbo4) to an hour (full).
  const MOCK_SECONDS = { turbo4: 20, turbo8: 35, full: 90 };
  // Mock accounts start with this credit (cents), so the demo can generate; real ones start at 0.
  const MOCK_CREDIT = 1000_00;

  const load = (b) => JSON.parse(localStorage.getItem(key(b)) || "null");
  const save = (list, b) => {
    try {
      localStorage.setItem(key(b), JSON.stringify(list));
    } catch {
      // localStorage is ~5 MB: keep only the thumbnails of the requests' images.
      list.forEach((x) => { if (x.input.images) x.input.images = ["(stored on server)"]; });
      localStorage.setItem(key(b), JSON.stringify(list));
    }
  };
  const now = () => Date.now();
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  // Advances the fake queue: one request runs at a time, in creation order.
  function tick(list) {
    const t = now();
    for (const r of list) {
      if (r.status !== "running") continue;
      const dur = MOCK_SECONDS[r.input.quality] * 1000;
      r.progress = Math.min(1, (t - r.started_at) / dur);
      // Same stages and split as runpod/handler.py: sampling from 10% to 85%, one part per step.
      const steps = { turbo4: 4, turbo8: 8, full: 30 }[r.input.quality];
      const s = Math.max(0, Math.min(steps, Math.floor(((r.progress - 0.10) / 0.75) * steps)));
      Object.assign(r, r.progress < 0.10 ? { stage: "preparing", step: null, steps: null }
        : r.progress < 0.85 ? { stage: "sampling", step: s, steps }
        : r.progress < 0.95 ? { stage: "decoding", step: null, steps: null }
        : { stage: "uploading", step: null, steps: null });
      if (r.progress >= 1) {
        if (r.mock_fail) {
          r.status = "failed";
          r.error = "CUDA out of memory (mock error)";
        } else {
          r.status = "completed";
          const frames = r.input.frames || 22;
          r.output = { ...Shapes.outputDims(r.input, r.reference), frames, seconds: Math.round((frames / 24) * 10) / 10 };
        }
        r.finished_at = r.started_at + dur;
      }
    }
    const queued = list.filter((r) => r.status === "queued").sort((a, b) => a.created_at - b.created_at);
    if (!list.some((r) => r.status === "running") && queued.length) {
      queued[0].status = "running";
      queued[0].started_at = t;
      queued[0].progress = 0;
      queued.shift();
    }
    queued.forEach((r, i) => (r.queue_position = i + 1));
    return list;
  }

  function seed() {
    const t = now();
    const thumb = (hue, w, h) => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const g = c.getContext("2d");
      const grad = g.createLinearGradient(0, 0, w, h);
      // Demo thumbnails in the retro palette (keyed by the old hue argument).
      const pal = { 20: ["#e3a92b", "#d0532a"], 200: ["#5f9e98", "#2e6f6b"], 110: ["#c9b27a", "#6b7d3a"],
                    330: ["#d0532a", "#7a2e1c"], 260: ["#2e6f6b", "#231f1a"] }[hue] || ["#e3a92b", "#2e6f6b"];
      grad.addColorStop(0, pal[0]);
      grad.addColorStop(1, pal[1]);
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      g.fillStyle = "#f2e8d5";
      g.beginPath(); g.arc(w / 2, h * 0.42, Math.min(w, h) * 0.18, 0, 7); g.fill();
      g.fillRect(w * 0.3, h * 0.62, w * 0.4, h * 0.38);
      return c.toDataURL("image/jpeg", 0.8);
    };
    const base = { started_at: null, finished_at: null, queue_position: null, progress: 0, error: null, output: null };
    return [
      { ...base, id: "r_demo1", created_at: t - 26 * 3600e3, status: "completed",
        started_at: t - 26 * 3600e3 + 60e3, finished_at: t - 25.3 * 3600e3,
        input: { prompt: "The woman in image 1 walks along a beach at sunset, smiles at the camera and says \"What a beautiful evening.\"", quality: "full", size: "small", aspect_ratio: "image", match_composition: true },
        reference: { name: "beach_portrait.jpg", width: 900, height: 1200, thumb: thumb(20, 90, 120) },
        output: { width: 352, height: 480, frames: 22, seconds: 0.9 } },
      { ...base, id: "r_demo2", created_at: t - 5 * 3600e3, status: "failed",
        started_at: t - 5 * 3600e3 + 30e3, finished_at: t - 4.9 * 3600e3, error: "Worker lost connection (mock error)",
        input: { prompt: "The robot in image 1 raises its right arm and waves at the camera.", quality: "turbo4", size: "medium", aspect_ratio: "landscape", match_composition: false },
        reference: { name: "robot.jpg", width: 800, height: 800, thumb: thumb(200, 100, 100) } },
      { ...base, id: "r_demo3", created_at: t - 2 * 3600e3, status: "cancelled", finished_at: t - 1.9 * 3600e3,
        input: { prompt: "The dog in image 1 runs toward the camera through tall grass.", quality: "full", size: "small", aspect_ratio: "portrait", match_composition: true },
        reference: { name: "dog.jpg", width: 1600, height: 1000, thumb: thumb(110, 128, 80) } },
      { ...base, id: "r_demo4", created_at: t - 40e3, status: "running", started_at: t - 30e3,
        input: { prompt: "The chef in image 1 flips a pancake in a sunny kitchen and laughs.", quality: "full", size: "small", aspect_ratio: "image", match_composition: true },
        reference: { name: "chef.jpg", width: 1200, height: 900, thumb: thumb(330, 120, 90) } },
      { ...base, id: "r_demo5", created_at: t - 20e3, status: "queued",
        input: { prompt: "The cat in image 1 slowly blinks and yawns on a windowsill.", quality: "turbo4", size: "medium", aspect_ratio: "square", match_composition: false },
        reference: { name: "cat.jpg", width: 1000, height: 1000, thumb: thumb(260, 100, 100) } },
    ];
  }

  // A bucket's requests, advanced to now. Signed-in users start with demo requests.
  function all(b = bucket()) {
    let list = load(b);
    if (!list) list = seed();
    tick(list);
    save(list, b);
    return list;
  }

  function find(id) {
    const list = all();
    return { list, r: list.find((x) => x.id === id) };
  }

  function newRequest(form, payment) {
    return {
      id: "r_" + Math.random().toString(36).slice(2, 10),
      created_at: now(), started_at: null, finished_at: null,
      status: "queued", queue_position: null, progress: 0, error: null, output: null,
      input: {
        prompt: form.prompt,
        images: [form.imageDataUrl],
        quality: form.quality,
        ...(form.height ? { height: form.height, width: form.width } : { size: form.size }),
        aspect_ratio: form.aspect_ratio,
        match_composition: form.match_composition,
        frames: form.frames || 22,
      },
      reference: form.reference,
      payment,
      mock_fail: /\bfail\b/i.test(form.prompt), // put "fail" in a prompt to see a failure
    };
  }

  function queue(r, b = bucket()) {
    const list = all(b);
    list.push(r);
    tick(list);
    save(list, b);
    return r;
  }

  function setSession(user) {
    localStorage.setItem(SESSION, JSON.stringify(user));
    const us = users();
    us[user.email] = user;
    localStorage.setItem(USERS, JSON.stringify(us));
  }

  // Mock accounts: kept in this browser, passwords unchecked except on sign-up. Any email and
  // password sign in (an unknown email gets an account), so the demo has no dead ends.
  const users = () => JSON.parse(localStorage.getItem(USERS) || "{}");
  const nameFromEmail = (email) => email.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

  return {
    PAYMENTS: false, // as the real API: no payments, videos are paid from the account's credit

    currentUser() {
      return JSON.parse(localStorage.getItem(SESSION) || "null");
    },

    async signUp({ name, email, password }) {
      await delay(500);
      email = email.trim().toLowerCase();
      if (!name.trim()) throw new Error("Please enter your name.");
      if (!validEmail(email)) throw new Error("Please enter a valid email address.");
      if (password.length < 8) throw new Error("The password needs at least 8 characters.");
      const all = users();
      if (all[email]) throw new Error("There is already an account with this email. Sign in instead.");
      setSession({ name: name.trim(), email, plan: null, credit_cents: MOCK_CREDIT });
      return MockAPI.currentUser();
    },

    async signIn({ email, password }) {
      await delay(500);
      email = email.trim().toLowerCase();
      if (!validEmail(email)) throw new Error("Please enter a valid email address.");
      if (!password) throw new Error("Please enter your password.");
      setSession(users()[email] || { name: nameFromEmail(email), email, plan: null, credit_cents: MOCK_CREDIT });
      return MockAPI.currentUser();
    },

    async signOut() {
      await delay(150);
      localStorage.removeItem(SESSION);
    },

    async subscribe() {
      await delay(900);
      const user = MockAPI.currentUser();
      if (!user) throw new Error("Please sign in.");
      user.plan = { name: Pricing.SUBSCRIPTION.name, price: Pricing.SUBSCRIPTION.price, since: now() };
      setSession(user);
      return user;
    },

    async refreshUser() {},

    // Buying credit: the real API goes to Stripe's page and back; the mock adds it at once.
    async creditPacks() {
      return { enabled: true, test_mode: true,
               packs: [1000, 2500, 5000].map((c) => ({ id: "p" + c / 100, amount_cents: c, credit_cents: c })) };
    },
    async buyCredit(pack) {
      await delay(600);
      const user = MockAPI.currentUser();
      user.credit_cents = (user.credit_cents || 0) + Number(pack.slice(1)) * 100;
      setSession(user);
      location.href = "new.html?credit=paid";
    },

    // Paid from the account's credit, as the real API (backend/src/credit.js).
    async createRequest(form) {
      await delay(400);
      const user = MockAPI.currentUser();
      if (!user) throw new Error("Please sign in.");
      const cents = Math.round(Pricing.price(form) * 100);
      if ((user.credit_cents || 0) < cents) throw new Error("You don't have enough credit for this video.");
      user.credit_cents -= cents;
      setSession(user);
      return queue(newRequest(form, { amount: cents / 100, cents, method: "credit" }));
    },

    // One video, paid once.
    async payForRequest(form) {
      await delay(1200);
      if (!MockAPI.currentUser()) throw new Error("Please sign in.");
      return queue(newRequest(form, { amount: Pricing.price(form) }));
    },

    async listRequests() {
      await delay(150);
      return all().slice().sort((a, b) => b.created_at - a.created_at);
    },

    async cancelRequest(id) {
      await delay(300);
      const { list, r } = find(id);
      if (!r || !["queued", "running"].includes(r.status)) throw new Error("This request can't be cancelled any more.");
      r.status = "cancelled";
      r.finished_at = now();
      tick(list);
      save(list);
      return r;
    },

    async deleteRequest(id) {
      await delay(200);
      save(all().filter((x) => x.id !== id));
    },

    videoUrl(r) {
      return null; // mock: no real video. Real backend: `/api/requests/${r.id}/video`
    },

    resetDemo() {
      localStorage.removeItem(key());
    },
  };
})();
