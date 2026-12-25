// The site's switches, set on the admin page (migration 0015). Public: the pages read them, so
// nothing secret goes here.

import { requireAdmin } from "./admin.js";
import { fail, json, now, readJson } from "./util.js";

// Every setting, with its default. All are on / off.
const DEFAULTS = {
  landing_video: true, // the landing's background video, over the picture (webapp/index.html)
};

async function read(env) {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
  const saved = Object.fromEntries(results.map((r) => [r.key, JSON.parse(r.value)]));
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, saved[k] ?? v]));
}

/** GET /api/settings: anyone. */
export const get = async (request, env) => json(await read(env));

/** PATCH /api/settings {<setting>: true | false, ...}: admins. Answers with all of them. */
export async function update(request, env) {
  await requireAdmin(request, env);
  const changes = Object.entries((await readJson(request, 1024)) || {});
  if (!changes.length) fail(400, "Nothing to change.");
  for (const [k, v] of changes) {
    if (!Object.hasOwn(DEFAULTS, k)) fail(400, "Unknown setting.");
    if (typeof v !== "boolean") fail(400, "A setting must be true or false.");
  }
  const t = now();
  await env.DB.batch(changes.map(([k, v]) => env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(k, JSON.stringify(v), t)));
  return json(await read(env));
}
