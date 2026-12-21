// The error log the admin dashboard shows (table error_log, migration 0013): what went wrong for
// users, with the technical reason they aren't told. Also written to the Worker's log, as before.

import { sessionUser } from "./auth.js";
import { fail, json, now, readJson } from "./util.js";

const REPEAT_MS = 10 * 60e3;       // the same error again within this: counted on the same row
const KEEP_MS = 90 * 86400e3;
const MAX_BROWSER_PER_HOUR = 100;  // reports from pages (POST /api/errors) anyone can send

/** Records an error. Never throws: logging must not break what the user is doing.
 * source: payment | generation | email | server | browser | prompt (refused: it refers to a minor). */
export async function logError(env, source, message, { user_id = null, ...details } = {}) {
  message = String(message || "Unknown error").slice(0, 1000);
  const extra = Object.keys(details).length ? JSON.stringify(details).slice(0, 2000) : null;
  console.error(`[${source}] ${message}${user_id ? ` (user ${user_id})` : ""}${extra ? ` ${extra}` : ""}`);
  try {
    const t = now();
    const r = await env.DB.prepare(
      `UPDATE error_log SET count = count + 1, last_at = ?, details = COALESCE(?, details)
       WHERE id = (SELECT id FROM error_log WHERE source = ? AND message = ? AND user_id IS ? AND last_at > ? ORDER BY id DESC LIMIT 1)`,
    ).bind(t, extra, source, message, user_id, t - REPEAT_MS).run();
    if (!r.meta.changes) {
      await env.DB.prepare("INSERT INTO error_log (source, message, user_id, details, created_at, last_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(source, message, user_id, extra, t, t).run();
    }
  } catch (e) {
    console.error(`error_log: ${e.stack || e}`);
  }
}

/** Logs the error, then stops the request with a message for the user (fail in util.js), without
 * the generic log in index.js logging it again. */
export async function logAndFail(env, status, userMessage, source, message, details) {
  await logError(env, source, message, details);
  fail(status, userMessage, { logged: true });
}

/** The cron: erases what is older than 90 days. */
export const pruneErrors = (env, t) => env.DB.prepare("DELETE FROM error_log WHERE last_at < ?").bind(t - KEEP_MS).run();

/** POST /api/errors {message, page, kind}: trouble a page saw (js/api.js, reportError): an error in
 * its JavaScript, the server out of reach, or a payment whose credit didn't come. Signed in or not; a limited number per hour, so it can't fill the table. */
export async function browserError(request, env) {
  const body = await readJson(request, 8 * 1024);
  const n = await env.DB.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM error_log WHERE json_extract(details, '$.from') = 'browser' AND last_at > ?")
    .bind(now() - 3600e3).first("n");
  if (n < MAX_BROWSER_PER_HOUR) {
    const user = await sessionUser(request, env).catch(() => null);
    // A page's payment trouble (back from Stripe, no credit) is listed with the server's, and so are
    // the prompts it refused (js/minors.js).
    const kind = String(body.kind || "").slice(0, 40);
    await logError(env, ["payment", "prompt"].includes(kind) ? kind : "browser", String(body.message || "").slice(0, 500), {
      user_id: user?.id ?? null, page: String(body.page || "").slice(0, 200), from: "browser", kind,
      agent: (request.headers.get("user-agent") || "").slice(0, 200),
    });
  }
  return json({ ok: true });
}
