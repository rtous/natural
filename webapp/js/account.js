// Account settings: who is signed in, and deleting the account (backend/src/account.js).
(() => {
  if (!API.currentUser()) return; // common.js is sending them to sign in
  const $ = (id) => document.getElementById(id);
  const dialog = $("delete-dialog"), form = $("delete-form"), error = $("delete-error"), submit = $("delete-submit");

  function show() {
    const user = API.currentUser();
    if (!user) return;
    $("account-name").textContent = user.name;
    $("account-email").textContent = user.email;
    $("account-credit").textContent = UI.money(user.credit_cents);
    $("delete-credit").hidden = !user.credit_cents;
    $("delete-credit").innerHTML = `You'll lose your <b>${UI.money(user.credit_cents)}</b> of credit. If you want a refund of credit you bought, ` +
      `<a href="refunds.html">ask for it</a> before deleting the account.`;
  }
  show();
  window.addEventListener("naturalai:user", show); // the credit changed

  // Shown where the top bar has no room for its own (style.css, with-admin).
  $("account-sign-out").addEventListener("click", () => $("sign-out").click());

  $("delete-open").addEventListener("click", () => {
    form.reset();
    error.hidden = true;
    dialog.showModal();
  });
  $("delete-cancel").addEventListener("click", () => dialog.close());
  form.addEventListener("input", () => (error.hidden = true));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    submit.textContent = "Deleting…";
    try {
      await API.deleteAccount(form.elements.password.value);
      Pending.clear();
      location.replace("index.html#account-deleted");
    } catch (ex) {
      error.textContent = ex.message;
      error.hidden = false;
      submit.disabled = false;
      submit.textContent = "Delete account";
    }
  });
})();
