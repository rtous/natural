// The admin dashboard's numbers (webapp/admin.html), for users with is_admin = 1.
//
// Requests' rows are erased a few days after they finish (requests.js, cron): archiveRequests()
// adds them to the daily totals in request_stats first, so the numbers here are both together.
// Days are UTC.

import { requireUser } from "./auth.js";
import { fail, json, now } from "./util.js";
import { PAGES } from "./visits.js";

const DAYS = 30;
// The visits charted per day, as visitors (and views as <key>_views): [key, page, signed out only].
const VISIT_SERIES = [
  ["landing_visitors", "landing", false],
  ["new_video_visitors", "new-video", true],
  ["new_image_visitors", "new-image", true],
];
const DAY_MS = 86400e3;
const day = (column) => `date(${column} / 1000, 'unixepoch')`;

// The requests table in request_stats's columns. The size is the priced one, as tier() in credit.js.
const GROUPED = (where) => `
  SELECT ${day("created_at")} AS day, status,
    CASE WHEN media = 'image' THEN 'image'
         WHEN image_use IS NOT NULL THEN image_use
         WHEN runpod_endpoint IS NULL THEN 'reference' -- from before migration 0004
         ELSE 'prompt' END AS kind,
    json_extract(input, '$.quality') AS quality,
    COALESCE(json_extract(input, '$.size'),
      CASE WHEN json_extract(input, '$.height') * json_extract(input, '$.width') <= 320 * 544 THEN 'small'
           WHEN json_extract(input, '$.height') * json_extract(input, '$.width') <= 480 * 832 THEN 'medium'
           ELSE 'large' END) AS size,
    COUNT(*) AS n,
    SUM(CASE WHEN json_extract(payment, '$.refunded') THEN 0 ELSE COALESCE(json_extract(payment, '$.cents'), 0) END) AS cents,
    SUM(CASE WHEN status = 'completed' THEN COALESCE(finished_at - started_at, 0) ELSE 0 END) AS run_ms
  FROM requests WHERE ${where} GROUP BY 1, 2, 3, 4, 5`;

const ADD_TO_STATS = (where) =>
  `INSERT INTO request_stats (day, status, kind, quality, size, n, cents, run_ms) ${GROUPED(where)}
   ON CONFLICT DO UPDATE SET n = n + excluded.n, cents = cents + excluded.cents, run_ms = run_ms + excluded.run_ms`;

/** Erases the requests removed before `t`, adding them to the daily totals. In one transaction, so
 * none is lost or counted twice. */
export async function archiveRequests(env, t) {
  await env.DB.batch([
    env.DB.prepare(ADD_TO_STATS("deleted_at < ?")).bind(t),
    env.DB.prepare("DELETE FROM requests WHERE deleted_at < ?").bind(t),
  ]);
}

/** The statement that adds a user's finished requests to the daily totals: for the batch that deletes
 * the account, and the requests with it (account.js). */
export const archiveUserRequests = (env, userId) =>
  env.DB.prepare(ADD_TO_STATS("user_id = ? AND status NOT IN ('queued', 'running')")).bind(userId);

export async function requireAdmin(request, env) {
  const user = await requireUser(request, env);
  if (!user.is_admin) fail(403, "This page is only for administrators.");
  return user;
}

/** GET /api/admin/stats */
export async function stats(request, env) {
  await requireAdmin(request, env);
  const t = now();
  const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
  const first = dayOf(t - (DAYS - 1) * DAY_MS);
  const since = Date.parse(first);

  // Only live payments: the Stripe sandbox's are no money.
  const [users, signups, requests, money, sales, latest, errorCounts, errors, purchases, views, viewTotals, library] = (await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS total, COUNT(verified_at) AS verified, COALESCE(SUM(credit_cents), 0) AS credit_cents FROM users`),
    env.DB.prepare(`SELECT ${day("created_at")} AS day, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY 1`).bind(since),
    env.DB.prepare(`${GROUPED("1")} UNION ALL SELECT day, status, kind, quality, size, n, cents, run_ms FROM request_stats`),
    env.DB.prepare(`SELECT COUNT(*) AS purchases, COUNT(DISTINCT user_id) AS buyers, COALESCE(SUM(amount_cents), 0) AS cents
                    FROM credit_purchases WHERE status = 'paid' AND livemode = 1`),
    env.DB.prepare(`SELECT ${day("paid_at")} AS day, SUM(amount_cents) AS cents FROM credit_purchases
                    WHERE status = 'paid' AND livemode = 1 AND paid_at >= ? GROUP BY 1`).bind(since),
    env.DB.prepare(`SELECT u.name, u.email, u.created_at, u.verified_at IS NOT NULL AS verified, u.credit_cents,
                      (SELECT COALESCE(SUM(amount_cents), 0) FROM credit_purchases p
                       WHERE p.user_id = u.id AND p.status = 'paid' AND p.livemode = 1) AS bought_cents
                    FROM users u ORDER BY u.created_at DESC LIMIT 20`),
    // The error log (errors.js): counts by source, and the latest 100.
    env.DB.prepare(`SELECT source, SUM(CASE WHEN last_at >= ? THEN count ELSE 0 END) AS day,
                      SUM(CASE WHEN last_at >= ? THEN count ELSE 0 END) AS week, SUM(count) AS total
                    FROM error_log GROUP BY source`).bind(t - DAY_MS, t - 7 * DAY_MS),
    env.DB.prepare(`SELECT e.id, e.source, e.message, e.details, e.count, e.created_at, e.last_at, u.name, u.email
                    FROM error_log e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.last_at DESC LIMIT 100`),
    // Sandbox ones too: a test purchase is how the Stripe setup is checked.
    env.DB.prepare(`SELECT p.id, p.pack, p.amount_cents, p.status, p.livemode, p.created_at, p.paid_at, u.name, u.email
                    FROM credit_purchases p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT 30`),
    // Page visits (visits.js): per day for the charts, and since counting began.
    env.DB.prepare(`SELECT day, page, signed_in, views, visitors FROM page_views WHERE day >= ?`).bind(first),
    env.DB.prepare(`SELECT page, signed_in, SUM(views) AS views, SUM(visitors) AS visitors, MIN(day) AS since
                    FROM page_views GROUP BY 1, 2`),
    // How often each library image was used in a request (requests.js, insertAndRun).
    env.DB.prepare(`SELECT id, name, kind, uses, last_used_at, created_at FROM library ORDER BY uses DESC, created_at DESC`),
  ])).map((r) => r.results);

  const days = new Map();
  const visitKeys = VISIT_SERIES.map(([key]) => key);
  for (let i = 0; i < DAYS; i++) {
    days.set(dayOf(since + i * DAY_MS), { signups: 0, requests: 0, sales_cents: 0, ...Object.fromEntries(visitKeys.map((k) => [k, 0])) });
  }
  for (const r of signups) if (days.has(r.day)) days.get(r.day).signups = r.n;
  for (const r of views) {
    if (!days.has(r.day)) continue;
    for (const [key, page, signedOutOnly] of VISIT_SERIES) {
      if (r.page !== page || (signedOutOnly && r.signed_in)) continue;
      days.get(r.day)[key] += r.visitors;
      days.get(r.day)[`${key}_views`] = (days.get(r.day)[`${key}_views`] || 0) + r.views;
    }
  }
  for (const r of sales) if (days.has(r.day)) days.get(r.day).sales_cents = r.cents;

  const total = { total: 0, queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0, spent_cents: 0 };
  const by = { kind: {}, quality: {}, size: {} };
  let runMs = 0;
  for (const r of requests) {
    total.total += r.n;
    total[r.status] += r.n;
    total.spent_cents += r.cents;
    runMs += r.run_ms;
    for (const k of Object.keys(by)) by[k][r[k]] = (by[k][r[k]] || 0) + r.n;
    if (days.has(r.day)) days.get(r.day).requests += r.n;
  }
  return json({
    generated_at: t,
    users: users[0],
    requests: { ...total, avg_run_ms: total.completed ? Math.round(runMs / total.completed) : null, by },
    sales: money[0],
    days: [...days].map(([d, v]) => ({ day: d, ...v })),
    latest_users: latest.map((u) => ({ ...u, verified: !!u.verified })),
    errors: {
      by_source: Object.fromEntries(errorCounts.map(({ source, ...n }) => [source, n])),
      latest: errors.map((e) => ({ ...e, details: e.details ? JSON.parse(e.details) : null })),
    },
    purchases: purchases.map((p) => ({ ...p, livemode: !!p.livemode })),
    // Per page, signed in and signed out: {views, visitors, since} (since: the first day counted).
    visits: Object.fromEntries(PAGES.map((page) => {
      const of = (signedIn) => viewTotals.find((v) => v.page === page && v.signed_in === signedIn) || { views: 0, visitors: 0, since: null };
      const strip = ({ views: v, visitors, since: d }) => ({ views: v, visitors, since: d });
      return [page, { signed_out: strip(of(0)), signed_in: strip(of(1)) }];
    })),
    library: library,
  });
}
