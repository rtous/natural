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
  ];
  const BREAKDOWN = {
    kind: { title: "Made from", labels: { reference: "References", frames: "First / last frame", prompt: "Prompt only", image: "Image" } },
    quality: { title: "Quality", labels: { full: "Full", turbo8: "Balanced", turbo4: "Fast" } },
    size: { title: "Size", labels: { small: "Small", medium: "Medium", large: "Large" } },
  };

  const tile = (label, value, ...notes) =>
    `<div class="card stat"><div class="small muted">${label}</div><div class="stat-value">${value}</div>` +
    notes.map((n) => `<div class="small muted">${n}</div>`).join("") + "</div>";

  function tiles({ users, requests: r, sales, days }) {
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

  const table = (head, rows) => `<thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>`;

  function render(s) {
    $("tiles").innerHTML = tiles(s);
    $("charts").innerHTML = SERIES.map((x) => chart(x, s.days)).join("");
    $("breakdown").innerHTML = breakdown(s.requests.by, s.requests.total);
    $("days").innerHTML = table(["Day", ...SERIES.map((x) => x.title)],
      [...s.days].reverse().map((d) => [dayLabel(d.day), ...SERIES.map((x) => x.format(d[x.key]))]));
    $("users").innerHTML = table(["Name", "Email", "Joined", "Email confirmed", "Credit", "Bought"],
      s.latest_users.map((u) => [UI.esc(u.name), UI.esc(u.email), UI.ago(u.created_at), u.verified ? "Yes" : "No",
                                 UI.money(u.credit_cents), UI.money(u.bought_cents)]));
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
