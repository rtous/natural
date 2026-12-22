// Visits to the landing and the New video / New image forms (migration 0014), for the admin
// dashboard: each of those pages sends POST /api/visit when it loads (webapp/js/api.js, visit).
// Counted per UTC day: every view, and different visitors, signed in or not. A visitor is a keyed
// hash of the day, IP address and browser: no cookie, and nothing that leads back to the address.

import { sessionUser } from "./auth.js";
import { fail, json, now, readJson, sign } from "./util.js";

export const PAGES = ["landing", "new-video", "new-image"];
// Crawlers and previews that run scripts: not visitors.
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|pingdom|monitor|facebookexternalhit|curl|wget|python/i;
// Different visitors counted per page and day, so a flood of fake ones can't fill the table.
const MAX_VISITORS_PER_DAY = 50000;

/** POST /api/visit {page}: counts a view of one of PAGES. Anyone can send it. */
export async function visit(request, env) {
  const page = String((await readJson(request, 1024)).page || "");
  if (!PAGES.includes(page)) fail(400, "Unknown page.");
  const agent = request.headers.get("user-agent") || "";
  if (!agent || BOT.test(agent)) return json({ ok: true });

  const signedIn = (await sessionUser(request, env).catch(() => null)) ? 1 : 0;
  const day = new Date(now()).toISOString().slice(0, 10);
  const ip = request.headers.get("cf-connecting-ip") || "";
  const visitor = (await sign(env, `visit:${day}:${ip}:${agent}`)).slice(0, 22);
  const first = await env.DB.prepare(
    `INSERT OR IGNORE INTO page_visitors (day, page, signed_in, visitor) SELECT ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM page_visitors WHERE day = ? AND page = ?) < ?`,
  ).bind(day, page, signedIn, visitor, day, page, MAX_VISITORS_PER_DAY).run();
  await env.DB.prepare(
    `INSERT INTO page_views (day, page, signed_in, views, visitors) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT DO UPDATE SET views = views + 1, visitors = visitors + excluded.visitors`,
  ).bind(day, page, signedIn, first.meta.changes ? 1 : 0).run();
  return json({ ok: true });
}

/** The cron: only today's visitors are needed (days are UTC); they're kept two days. */
export const pruneVisitors = (env, t) =>
  env.DB.prepare("DELETE FROM page_visitors WHERE day < ?").bind(new Date(t - 2 * 86400e3).toISOString().slice(0, 10)).run();
