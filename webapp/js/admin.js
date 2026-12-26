// The admin dashboard: the numbers of GET /api/admin/stats (backend/src/admin.js), which only
// answers to admins. Read on opening, with Refresh, and every minute while the page is visible.
(() => {
  if (!API.currentUser()) return; // common.js is sending them to sign in
  const $ = (id) => document.getElementById(id);
  const num = (n) => n.toLocaleString("en-US");
  const dayLabel = (d) => new Date(d).toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" });

  const SERIES = [
    { key: "requests", title: "Requests", format: num },
    { key: "signups", title: "Sign-ups", format: num },
    { key: "sales_cents", title: "Credit sold", format: UI.money },
    { key: "landing_visitors", title: "Landing page visitors", format: num },
    { key: "new_video_visitors", title: "New video form, not signed in", format: num },
    { key: "new_image_visitors", title: "New image form, not signed in", format: num },
  ];
  const PAGES = { landing: "Landing page", "new-video": "New video form", "new-image": "New image form" };
  const BREAKDOWN = {
    kind: { title: "Made from", labels: { reference: "References", frames: "First / last frame", prompt: "Prompt only", image: "Image" } },
    quality: { title: "Quality", labels: { full: "Full", turbo8: "Balanced", turbo4: "Fast" } },
    size: { title: "Size", labels: { small: "Small", medium: "Medium", large: "Large" } },
  };

  const SOURCES = { payment: "Payments", generation: "Generation", email: "Email", server: "Server", browser: "Browser", prompt: "Refused prompts" };
  const PURCHASE_STATUS = { paid: ["s-completed", "Paid"], pending: ["s-queued", "Pending"], failed: ["s-failed", "Failed"],
                            expired: ["s-cancelled", "Expired"] };
  // Details worth showing under an error, in this order (errors.js and its callers name them).
  const DETAILS = { route: "Route", status: "Status", session: "Stripe session", pack: "Pack", request: "Request", job: "Job",
                    endpoint: "Endpoint", media: "Media", kind: "Kind", page: "Page", agent: "Browser" };
  let errorFilter = "all";
  let last = null;

  const tile = (label, value, ...notes) =>
    `<div class="card stat"><div class="small muted">${label}</div><div class="stat-value">${value}</div>` +
    notes.map((n) => `<div class="small muted">${n}</div>`).join("") + "</div>";

  function tiles({ users, requests: r, sales, days, visits }) {
    const recent = (key, format) => {
      const sum = (n) => days.slice(-n).reduce((t, d) => t + d[key], 0);
      return `${format(sum(1))} today · ${format(sum(7))} in 7 days`;
    };
    const ended = r.completed + r.failed;
    return [
      tile("Registered users", num(users.total), `${num(users.verified)} with confirmed email`, recent("signups", num)),
      tile("Requests", num(r.total), `${num(r.completed)} completed · ${num(r.cancelled)} cancelled`, recent("requests", num)),
      tile("In progress now", num(r.running + r.queued), `${num(r.running)} generating · ${num(r.queued)} queued`),
      tile("Failed", num(r.failed), ended ? `${((100 * r.failed) / ended).toFixed(1)}% of finished videos` : "No finished videos yet"),
      tile("Credit sold", UI.money(sales.cents), `${num(sales.purchases)} purchases by ${num(sales.buyers)} users`, recent("sales_cents", UI.money)),
      tile("Credit spent on videos", UI.money(r.spent_cents), "Free credit included, refunds not"),
      tile("Unspent credit", UI.money(users.credit_cents), "In all accounts, free credit included"),
      tile("Average generation", r.avg_run_ms ? UI.duration(r.avg_run_ms) : "–", "Completed videos, without the queue"),
      tile("Landing page visitors", num(visits.landing.signed_out.visitors + visits.landing.signed_in.visitors),
           recent("landing_visitors", num), "Per day, added up"),
      tile("New video form, not signed in", num(visits["new-video"].signed_out.visitors), recent("new_video_visitors", num), "Visitors per day, added up"),
      tile("New image form, not signed in", num(visits["new-image"].signed_out.visitors), recent("new_image_visitors", num), "Visitors per day, added up"),
    ].join("");
  }

  function chart({ key, title, format }, days) {
    const max = Math.max(...days.map((d) => d[key]));
    const bars = days.map((d) => `<div class="bar-slot" data-tip="${dayLabel(d.day)}: ${format(d[key])}">` +
      (d[key] ? `<span style="height:${(100 * d[key]) / max}%"></span>` : "") + "</div>").join("");
    const total = days.reduce((t, d) => t + d[key], 0);
    return `<figure class="card dash-chart">
      <figcaption class="row-between"><b>${title}</b><span class="small muted" data-readout data-default="${format(total)} in total">${format(total)} in total</span></figcaption>
      <div class="small muted bar-max">${max ? format(max) : "&nbsp;"}</div>
      <div class="bars" role="img" aria-label="${title} per day, ${format(total)} in the last 30 days. The table below has every day.">${bars}</div>
      <div class="row-between small muted"><span>${dayLabel(days[0].day)}</span><span>${dayLabel(days.at(-1).day)}</span></div>
    </figure>`;
  }

  function breakdown(by, total) {
    return Object.entries(BREAKDOWN).map(([key, { title, labels }]) => `<div class="card"><b>${title}</b>` +
      Object.entries(labels).filter(([k]) => k !== "turbo8" || by[key][k]).map(([k, label]) => {
        const n = by[key][k] || 0;
        const pct = total ? (100 * n) / total : 0;
        return `<div class="share"><div class="row-between small"><span>${label}</span><span class="muted">${num(n)} · ${Math.round(pct)}%</span></div>
          <div class="share-bar"><span style="width:${pct}%"></span></div></div>`;
      }).join("") + "</div>").join("");
  }

  // classes: a class for each column's cells, or none.
  const table = (head, rows, classes = []) => `<thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${classes[i] ? ` class="${classes[i]}"` : ""}>${c}</td>`).join("")}</tr>`).join("")}</tbody>`;

  const who = (r) => (r.email ? `${UI.esc(r.name || "")}<span class="small muted">${UI.esc(r.email)}</span>` : '<span class="muted">–</span>');
  const when = (t) => `<span title="${new Date(t).toLocaleString()}">${UI.ago(t)}</span>`;

  function payAlert({ by_source }) {
    const p = by_source.payment || { day: 0, week: 0 };
    $("pay-alert").hidden = !p.week;
    $("pay-alert").innerHTML = `<div class="alert-icon">⚠</div><div><b>${num(p.week)} payment problem${p.week === 1 ? "" : "s"} in the last 7 days</b>
      (${num(p.day)} in the last 24 h). They may mean something in the Stripe setup is wrong: see Errors below, under Payments.</div>`;
  }

  function errorFilters({ by_source }) {
    const all = Object.values(by_source).reduce((t, n) => t + n.total, 0);
    const opts = [["all", "All", all], ...Object.entries(SOURCES).filter(([k]) => by_source[k]).map(([k, l]) => [k, l, by_source[k].total])];
    if (!opts.some(([k]) => k === errorFilter)) errorFilter = "all";
    $("error-filter").innerHTML = opts.map(([k, label, n]) =>
      `<label><input type="radio" name="error-filter" value="${k}"${k === errorFilter ? " checked" : ""}><span>${label} <small>${num(n)}</small></span></label>`).join("");
  }

  function errorRows({ latest }) {
    const rows = latest.filter((e) => errorFilter === "all" || e.source === errorFilter);
    if (!rows.length) return '<tbody><tr><td class="muted">No errors.</td></tr></tbody>';
    return table(["When", "Where", "User", "Error"], rows.map((e) => {
      const d = e.details || {};
      const extra = Object.entries(DETAILS).filter(([k]) => d[k] != null && d[k] !== "")
        .map(([k, label]) => `${label}: ${UI.esc(String(d[k]))}`).join(" · ");
      const times = e.count > 1 ? `<span class="small muted">×${num(e.count)}, first ${UI.ago(e.created_at)}</span>` : "";
      const fromPage = d.from === "browser" && e.source !== "browser" ? '<span class="small muted">seen by the page</span>' : "";
      return [when(e.last_at) + times, (SOURCES[e.source] || UI.esc(e.source)) + fromPage,
              who(e), `${UI.esc(e.message)}${extra ? `<span class="small muted">${extra}</span>` : ""}`];
    }), ["", "", "", "wrap"]);
  }

  function purchaseRows(purchases) {
    if (!purchases.length) return '<tbody><tr><td class="muted">No purchases yet.</td></tr></tbody>';
    return table(["Started", "User", "Pack", "Mode", "Status", "Paid"], purchases.map((p) => {
      const [cls, label] = PURCHASE_STATUS[p.status] || ["", UI.esc(p.status)];
      return [when(p.created_at), who(p), UI.money(p.amount_cents), p.livemode ? "Live" : '<span class="muted">Sandbox</span>',
              `<span class="status ${cls}">${label}</span>`, p.paid_at ? when(p.paid_at) : '<span class="muted">–</span>'];
    }));
  }

  function visitRows(visits) {
    const since = Object.values(visits).flatMap((v) => [v.signed_out.since, v.signed_in.since]).filter(Boolean).sort()[0];
    if (!since) return '<tbody><tr><td class="muted">No visits counted yet.</td></tr></tbody>';
    return `<caption class="small muted">Since ${dayLabel(since)}.</caption>` +
      table(["Page", "Visitors, not signed in", "Views, not signed in", "Visitors, signed in", "Views, signed in"],
      Object.entries(PAGES).map(([k, label]) => {
        const { signed_out: o, signed_in: i } = visits[k];
        return [label, num(o.visitors), num(o.views), num(i.visitors), num(i.views)];
      }));
  }

  function libraryRows(library) {
    if (!library.length) return '<tbody><tr><td class="muted">The library is empty.</td></tr></tbody>';
    return table(["", "Reference", "Type", "Uses", "Last used", "Added"], library.map((l) => [
      `<img class="dash-thumb" src="${API.libraryUrl(l.id, "thumb")}" alt="" loading="lazy">`, UI.esc(l.name), UI.LIBRARY[l.kind].one, num(l.uses),
      l.last_used_at ? when(l.last_used_at) : '<span class="muted">Never</span>', when(l.created_at),
    ]), ["", "wrap"]);
  }

  function render(s) {
    last = s;
    $("tiles").innerHTML = tiles(s);
    $("charts").innerHTML = SERIES.map((x) => chart(x, s.days)).join("");
    $("breakdown").innerHTML = breakdown(s.requests.by, s.requests.total);
    $("days").innerHTML = table(["Day", ...SERIES.map((x) => x.title)],
      [...s.days].reverse().map((d) => [dayLabel(d.day), ...SERIES.map((x) => x.format(d[x.key]))]));
    $("users").innerHTML = table(["Name", "Email", "Joined", "Email confirmed", "Credit", "Bought"],
      s.latest_users.map((u) => [UI.esc(u.name), UI.esc(u.email), UI.ago(u.created_at), u.verified ? "Yes" : "No",
                                 UI.money(u.credit_cents), UI.money(u.bought_cents)]));
    payAlert(s.errors);
    errorFilters(s.errors);
    $("errors").innerHTML = errorRows(s.errors);
    $("purchases").innerHTML = purchaseRows(s.purchases);
    $("visits").innerHTML = visitRows(s.visits);
    $("library").innerHTML = libraryRows(s.library);
    $("updated").textContent = `Updated at ${new Date(s.generated_at).toLocaleTimeString()}. Days are in UTC.`;
    $("dash").hidden = false;
  }

  // The day under the pointer, in the chart's corner.
  $("charts").addEventListener("pointerover", (e) => {
    const fig = e.target.closest(".dash-chart");
    if (!fig) return;
    const out = fig.querySelector("[data-readout]");
    out.textContent = e.target.closest(".bar-slot")?.dataset.tip || out.dataset.default;
  });
  $("charts").addEventListener("pointerout", (e) => {
    const out = e.target.closest(".dash-chart")?.querySelector("[data-readout]");
    if (out) out.textContent = out.dataset.default;
  });

  $("error-filter").addEventListener("change", (e) => {
    errorFilter = e.target.value;
    if (last) $("errors").innerHTML = errorRows(last.errors);
  });

  // The site's settings. A switch is saved as soon as it's changed (a failed save puts it back);
  // the landing's subtitle, with its button.
  const video = $("landing-video");
  const uploads = $("user-uploads");
  const demo = $("landing-demo"); // its example: js/admin-swaps.js
  const subtitle = $("landing-subtitle");
  async function loadSettings() {
    try {
      const settings = await API.siteSettings();
      video.checked = settings.landing_video;
      subtitle.value = settings.landing_subtitle;
      uploads.checked = settings.user_uploads;
      demo.checked = settings.landing_demo;
      demo.disabled = video.disabled = uploads.disabled = subtitle.disabled = $("subtitle-save").disabled = false;
    } catch (e) {
      UI.toast(e.message, "error");
    }
  }
  const onSwitch = (el, key, name) => el.addEventListener("change", async () => {
    const on = el.checked;
    el.disabled = true;
    try {
      el.checked = (await API.changeSettings({ [key]: on }))[key];
      UI.toast(`${name} ${el.checked ? "on" : "off"}`);
    } catch (e) {
      el.checked = !on;
      UI.toast(e.message, "error");
    }
    el.disabled = false;
  });
  onSwitch(video, "landing_video", "Landing background video");
  onSwitch(demo, "landing_demo", "Landing animation");
  onSwitch(uploads, "user_uploads", "Uploads");
  $("subtitle-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    subtitle.disabled = $("subtitle-save").disabled = true;
    try {
      subtitle.value = (await API.changeSettings({ landing_subtitle: subtitle.value })).landing_subtitle;
      UI.toast(subtitle.value ? "Landing subtitle saved" : "Landing subtitle removed");
    } catch (err) {
      UI.toast(err.message, "error");
    }
    subtitle.disabled = $("subtitle-save").disabled = false;
  });
  loadSettings();

  async function load() {
    $("refresh").disabled = true;
    try {
      render(await API.adminStats());
    } catch (e) {
      if ($("dash").hidden) $("updated").textContent = e.message;
      else UI.toast(e.message, "error");
    }
    $("refresh").disabled = false;
  }
  $("refresh").addEventListener("click", load);
  load();
  setInterval(() => { if (!document.hidden && !$("dash").hidden) load(); }, 60e3);
})();
