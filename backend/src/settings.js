// The site's settings, set on the admin page (migration 0015). Public: the pages read them, so
// nothing secret goes here.

import { requireAdmin } from "./admin.js";
import { findImage } from "./library.js";
import { find as findSwap } from "./swaps.js";
import { fail, json, now, readJson } from "./util.js";

// Every setting, with its default. A new value must be of the same type: on / off, or a text.
const DEFAULTS = {
  landing_video: true, // the landing's background video, over the picture (webapp/index.html)
  // The text under the landing's title; empty: none. index.html has the same default, for when the settings can't be read.
  landing_subtitle: "Fast, low-cost AI videos. No subscription.",
  // The landing's animation of the two steps, an image and then a video (webapp/js/landing-demo.js), and its example:
  // a character swap's saved result, by its id, that has a saved video. Without one, or once it's deleted, there is no animation.
  landing_demo: false,
  landing_demo_swap: "",
  // Whether users can use files of their own: images and reference videos in the forms, videos in the
  // editor. Off for the advertising networks' rules. The forms get it from uploadsScript, below;
  // requests.js (upload) enforces it.
  user_uploads: false,
  // The library images that New image's Character swap starts with, for visitors who aren't signed in:
  // their ids; empty: none. One deleted from the library since then is as none.
  swap_scene: "",
  swap_character: "",
};
const MAX_TEXT = 200; // also the maxlength in webapp/admin.html

/** All the settings, as they are now. */
export async function read(env) {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
  const saved = Object.fromEntries(results.map((r) => [r.key, JSON.parse(r.value)]));
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, saved[k] ?? v]));
}

/** GET /api/settings: anyone. */
export const get = async (request, env) => json(await read(env));

/** GET /api/uploads.js: anyone. user_uploads as a script, which the pages load after js/uploads.js (that one says
 * no, and stays if this fails), so that their scripts know it from the start. */
export const uploadsScript = async (request, env) =>
  new Response(`globalThis.UserUploads = { ENABLED: ${(await read(env)).user_uploads === true} };\n`,
    { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });

/** PATCH /api/settings {<setting>: true | false | text, ...}: admins. Answers with all of them. */
export async function update(request, env) {
  await requireAdmin(request, env);
  const changes = Object.entries((await readJson(request, 4096)) || {});
  if (!changes.length) fail(400, "Nothing to change.");
  for (const [k, v] of changes) {
    if (!Object.hasOwn(DEFAULTS, k)) fail(400, "Unknown setting.");
    if (typeof v !== typeof DEFAULTS[k]) fail(400, `This setting must be ${typeof DEFAULTS[k] === "string" ? "a text" : "true or false"}.`);
    if (typeof v === "string" && v.length > MAX_TEXT) fail(400, `The text can have up to ${MAX_TEXT} characters.`);
    if (k.startsWith("swap_") && v) await findImage(env, v);
    if (k === "landing_demo_swap" && v) await findSwap(env, v);
  }
  const t = now();
  await env.DB.batch(changes.map(([k, v]) => env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(k, JSON.stringify(typeof v === "string" ? v.replace(/\s+/g, " ").trim() : v), t)));
  return json(await read(env));
}
