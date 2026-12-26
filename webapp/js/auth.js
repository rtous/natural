// Sign-in and sign-up pages. After either, go to ?next= (the app page that sent the user here)
// or to the "New image" page. Also the pages for a forgotten password (forgot.html, and reset.html
// from the email's link) and for confirming an email address (confirm.html, from its link).
(() => {
  // The links end in #token: take it, and remove it from the address bar and the history.
  const token = location.hash.slice(1);
  window.addEventListener("hashchange", () => location.reload()); // another link, opened in this same tab
  if (token) history.replaceState(null, "", location.pathname + location.search);

  if (document.getElementById("confirm")) return void confirmEmail();
  async function confirmEmail() {
    const show = (title, text) => {
      document.getElementById("confirm-title").textContent = title;
      document.getElementById("confirm-text").textContent = text;
      document.getElementById("confirm-go").hidden = false;
    };
    try {
      const r = await API.confirmEmail(token);
      const back = " You can go back to the tab where you were, or continue here.";
      if (r.given_cents) show("Email confirmed", `${UI.money(r.given_cents)} of free credit is in your account.${back}`);
      else if (r.already) show("Email confirmed", `Your email address was already confirmed.${back}`);
      else show("Email confirmed", "The free credit was already given to this email address, so it wasn't added again.");
    } catch (e) {
      show("We couldn't confirm your email", `${e.message} If you're signed in, you can ask for a new link on the New video page.`);
    }
  }

  const form = document.getElementById("auth-form");
  const mode = form.dataset.mode;
  const err = document.getElementById("auth-error");
  const params = new URLSearchParams(location.search);
  // Only same-folder pages (with a simple query), never another site.
  const next = /^[\w-]+\.html(\?[\w=&%.-]*)?$/.test(params.get("next") || "") ? params.get("next") : "new-image.html";

  // Coming from the form with a video ready: say why an account is needed.
  const ctx = document.getElementById("auth-context");
  if (ctx && /^new\.html\?edit/.test(next) && Pending.load()) {
    ctx.innerHTML = "Your video is saved. With an account you can follow its progress and download it. " +
      "Then press Generate to send it.";
    ctx.hidden = false;
  }

  if (API.currentUser() && (mode === "signin" || mode === "signup")) location.replace(next);

  // Switching between sign-in and sign-up keeps where to go afterwards.
  document.querySelectorAll("a[data-keep-next]").forEach((a) => {
    if (params.get("next")) a.href += `?next=${encodeURIComponent(next)}`;
  });

  const BUSY = { signup: "Creating account…", signin: "Signing in…", forgot: "Sending…", reset: "Saving…" };
  const SEND = {
    signup: (data) => API.signUp(data),
    signin: (data) => API.signIn(data),
    reset: ({ password }) => API.resetPassword({ token, password }),
    async forgot({ email }) {
      await API.forgotPassword(email);
      form.hidden = true;
      document.getElementById("auth-intro").textContent =
        `If there's an account for ${email.trim()}, we've sent it a link to choose a new password. It works for 1 hour. If it doesn't arrive in a few minutes, check your spam folder.`;
      return false; // stays on this page
    },
  };

  function showError(msg) {
    err.textContent = msg;
    err.hidden = false;
  }

  form.addEventListener("input", () => (err.hidden = true));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const btn = form.querySelector('button[type="submit"]');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = BUSY[mode];
    try {
      if ((await SEND[mode](data)) !== false) location.href = next;
    } catch (ex) {
      showError(ex.message);
      btn.disabled = false;
      btn.textContent = label;
    }
  });
})();
