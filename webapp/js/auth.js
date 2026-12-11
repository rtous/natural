// Sign-in and sign-up pages. After either, go to ?next= (the app page that sent the user here)
// or to the "New video" page.
(() => {
  const form = document.getElementById("auth-form");
  const err = document.getElementById("auth-error");
  const params = new URLSearchParams(location.search);
  // Only same-folder pages (with a simple query), never another site.
  const next = /^[\w-]+\.html(\?[\w=&%.-]*)?$/.test(params.get("next") || "") ? params.get("next") : "new.html";

  // Coming from the form with a video to pay for: say why an account is needed.
  const ctx = document.getElementById("auth-context");
  if (ctx && /^(pay\.html|new\.html\?edit)/.test(next) && Pending.load()) {
    ctx.innerHTML = "Your video is saved. With an account you can follow its progress and download it. " +
      (API.PAYMENTS ? "Payment comes next." : "Then press Generate to send it.");
    ctx.hidden = false;
  }

  if (API.currentUser()) location.replace(next);

  // Switching between sign-in and sign-up keeps where to go afterwards.
  document.querySelectorAll("a[data-keep-next]").forEach((a) => {
    if (params.get("next")) a.href += `?next=${encodeURIComponent(next)}`;
  });

  const forgot = document.getElementById("forgot");
  if (forgot)
    forgot.addEventListener("click", (e) => {
      e.preventDefault();
      showError("Password reset comes with the backend.");
    });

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
    btn.textContent = form.dataset.mode === "signup" ? "Creating account…" : "Signing in…";
    try {
      await (form.dataset.mode === "signup" ? API.signUp(data) : API.signIn(data));
      location.href = next;
    } catch (ex) {
      showError(ex.message);
      btn.disabled = false;
      btn.textContent = label;
    }
  });
})();
