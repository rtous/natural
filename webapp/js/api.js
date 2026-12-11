/*
 * The backend API (backend/, a Cloudflare Worker serving these pages). The functions, endpoints
 * and request object are listed at the top of js/api-mock.js, which is used instead when the
 * pages are opened as files or with ?mock in the address (kept for the rest of that tab).
 *
 * The session is an HttpOnly cookie. currentUser() is synchronous for the pages, so the signed-in
 * user is cached in localStorage and checked against the server on each page load.
 */
const API = (() => {
  const params = new URLSearchParams(location.search);
  if (params.has("mock")) sessionStorage.setItem("naturalai.useMock", "1");
  if (location.protocol === "file:" || sessionStorage.getItem("naturalai.useMock")) return MockAPI;

  const USER = "naturalai.user";
  const here = () => {
    const name = location.pathname.split("/").pop() || "index.html"; // Cloudflare serves /new.html as /new
    return (name.includes(".") ? name : name + ".html") + location.search;
  };

  function setUser(u) {
    if (u) localStorage.setItem(USER, JSON.stringify(u));
    else localStorage.removeItem(USER);
  }

  async function call(method, path, body) {
    const opts = { method, headers: {}, credentials: "same-origin" };
    if (body instanceof Blob) {
      opts.body = body;
      opts.headers["content-type"] = body.type;
    } else if (body !== undefined) {
      opts.body = JSON.stringify(body);
      opts.headers["content-type"] = "application/json";
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch {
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
      // Only the credit changed (a video paid or refunded): update it in place, no reload.
      const withoutCredit = (u) => JSON.stringify(u && { ...u, credit_cents: undefined });
      if (withoutCredit(fresh) !== withoutCredit(cached)) {
        setUser(fresh);
        location.reload();
      } else if (fresh && fresh.credit_cents !== cached.credit_cents) {
        setUser(fresh);
        window.dispatchEvent(new Event("naturalai:user"));
      }
    })
    .catch(() => {});
  refreshUser();

  const noPayments = async () => {
    throw new Error("Payments aren't available yet.");
  };

  return {
    PAYMENTS: false, // the beta has no payments: signed-in users queue videos, with a daily limit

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

    async signOut() {
      try {
        await call("POST", "/api/auth/signout");
      } finally {
        setUser(null);
      }
    },

    refreshUser,

    // Credit packs and buying one with Stripe Checkout: the browser goes to Stripe's page, and
    // comes back to new.html?credit=paid (or =cancelled). The credit is added by Stripe's webhook.
    async creditPacks() {
      return call("GET", "/api/credit/packs");
    },
    async buyCredit(pack) {
      const { url } = await call("POST", "/api/credit/checkout", { pack });
      location.href = url;
    },

    subscribe: noPayments,
    payForRequest: noPayments,

    // The image goes first (its bytes, to R2), then the request with the upload's id.
    async createRequest(form) {
      const { imageDataUrl, reference, ...input } = form;
      const { id } = await call("PUT", "/api/uploads", dataUrlToBlob(imageDataUrl));
      return call("POST", "/api/requests", { upload_id: id, input, reference });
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
      return `/api/requests/${encodeURIComponent(r.id)}/video`;
    },
  };
})();
