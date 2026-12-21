// Adults only: on every page, the landing included, a visitor who hasn't confirmed being 18 or older
// sees a confirmation over the (blurred) page. Only the legal pages do without it, as the confirmation
// links to them. Confirming is remembered in this browser; leaving goes to another site. Loaded in <head>, so the page is never shown unblurred first.
// A self-declaration, not an age verification.
(() => {
  const KEY = "mandy.age_confirmed";
  let confirmed = false;
  try { confirmed = !!localStorage.getItem(KEY); } catch { /* storage blocked: ask every time */ }
  if (confirmed) return;

  document.documentElement.classList.add("age-gate");

  function show() {
    const box = document.createElement("div");
    box.className = "age-overlay";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "age-title");
    box.innerHTML = `
      <div class="age-card">
        <img class="age-icon" src="img/logo_black.png" alt="">
        <h1 id="age-title">Are you 18 or older?</h1>
        <p class="muted">Mandy Videos is for adults only. To continue, confirm that you are at least 18 years old,
          or the age of majority where you live if that is higher.</p>
        <button type="button" class="btn btn-primary btn-block" id="age-yes">I'm 18 or older, continue</button>
        <a class="btn btn-ghost btn-block" href="https://www.google.com/" rel="noreferrer" id="age-no">I'm under 18, leave</a>
        <p class="muted small age-legal"><a href="terms.html">Terms</a> · <a href="acceptable-use.html">Acceptable use</a> · <a href="privacy.html">Privacy</a></p>
      </div>`;
    // The page behind can't be reached with the keyboard either.
    const behind = [...document.body.children].filter((el) => !el.inert);
    behind.forEach((el) => (el.inert = true));
    document.body.appendChild(box);
    box.querySelector("#age-yes").addEventListener("click", () => {
      try { localStorage.setItem(KEY, String(Date.now())); } catch { /* not remembered */ }
      document.documentElement.classList.remove("age-gate");
      behind.forEach((el) => (el.inert = false));
      box.remove();
    });
    box.querySelector("#age-yes").focus();
  }

  if (document.body) show();
  else document.addEventListener("DOMContentLoaded", show);
})();
