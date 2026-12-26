// Videos saved for a first frame (table videos, migration 0020), as the saved results of character swaps
// (swaps.js): the admins upload them on the admin page, for a library image or for a swap's saved result,
// and a user who asks for a video from that first frame, with the form's own settings and texts, gets a
// copy of it, free, instead of a new one (requests.js, createSavedVideo). One for each first frame.

import { requireAdmin } from "./admin.js";
import { findImage } from "./library.js";
import { find as findSwap } from "./swaps.js";
import { fail, json, newId, now } from "./util.js";

const MAX_BYTES = 50 * 1024 * 1024;

const toApi = (r) => ({ id: r.id, library: r.library_id, swap: r.swap_id, width: r.width, height: r.height, seconds: r.seconds });

/** GET /api/videos: all of them, without their files, so that the forms show them as free, and give them to
 * visitors who aren't signed in (webapp/js/api.js, guestVideo). Public. */
export async function list(request, env) {
  const { results } = await env.DB.prepare("SELECT * FROM videos ORDER BY created_at DESC").all();
  return json(results.map(toApi));
}

/** POST /api/admin/videos?library=<id> or ?swap=<id>, &width=&height=&seconds= (read by the admin's
 * browser); body: the mp4. Replaces the one that first frame had. Admins only. */
export async function put(request, env) {
  await requireAdmin(request, env);
  const q = new URL(request.url).searchParams;
  if (!!q.get("library") === !!q.get("swap")) fail(400, "Please choose the video's first frame.");
  const library_id = q.get("library") ? (await findImage(env, q.get("library"))).id : null;
  const swap_id = q.get("swap") ? (await findSwap(env, q.get("swap"))).id : null;
  const [width, height, seconds] = ["width", "height", "seconds"].map((k) => Number(q.get(k)));
  if (!Number.isInteger(width) || !Number.isInteger(height) || !(width > 0 && height > 0 && width <= 4096 && height <= 4096) || !(seconds > 0 && seconds <= 60))
    fail(400, "Invalid video size or length.");
  if ((request.headers.get("content-type") || "").split(";")[0].trim() !== "video/mp4") fail(415, "The video must be an MP4.");
  const size = Number(request.headers.get("content-length") || 0);
  if (!size || !request.body) fail(411, "The file is empty.");
  if (size > MAX_BYTES) fail(413, `That video is over ${MAX_BYTES / 1024 / 1024} MB.`);

  const id = newId("sv_");
  const row = { id, library_id, swap_id, key: `saved-videos/${id}.mp4`, width, height, seconds: Math.round(seconds * 10) / 10, created_at: now() };
  await env.BUCKET.put(row.key, request.body, { httpMetadata: { contentType: "video/mp4" } });
  // Not read here, as it can be large: only its first bytes, to see that it's an mp4.
  const head = await (await env.BUCKET.get(row.key, { range: { offset: 0, length: 12 } })).text();
  if (head.slice(4, 8) !== "ftyp") {
    await env.BUCKET.delete(row.key);
    fail(415, "The video must be an MP4.");
  }
  const cols = Object.keys(row);
  const [{ results: replaced }] = await env.DB.batch([
    env.DB.prepare("DELETE FROM videos WHERE library_id = ? OR swap_id = ? RETURNING key").bind(library_id, swap_id),
    env.DB.prepare(`INSERT INTO videos (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...Object.values(row))]);
  await deleteFiles(env, replaced);
  return json(toApi(row));
}

export const deleteFiles = async (env, rows) => { if (rows.length) await env.BUCKET.delete(rows.map((r) => r.key)); };

/** DELETE /api/admin/videos/:id. Users who were given it keep their copy. */
export async function remove(request, env, id) {
  await requireAdmin(request, env);
  const { results } = await env.DB.prepare("DELETE FROM videos WHERE id = ? RETURNING key").bind(id).all();
  if (!results.length) fail(404, "This video doesn't exist (any more).");
  await deleteFiles(env, results);
  return json({ ok: true });
}

/** GET /api/videos/:id/video. Public, as the swaps' results. */
export async function video(request, env, id) {
  const row = await env.DB.prepare("SELECT key FROM videos WHERE id = ?").bind(id).first();
  const obj = row && await env.BUCKET.get(row.key);
  if (!obj) fail(404, "This video is no longer stored.");
  return new Response(obj.body, { headers: { "content-type": "video/mp4", "content-length": String(obj.size), "cache-control": "private, max-age=604800" } });
}

/** The saved video for a first frame, or null: up is its upload, a copy of a library image or of a saved swap. */
export const savedVideoFor = (env, up) =>
  env.DB.prepare("SELECT * FROM videos WHERE library_id = ? OR swap_id = ?").bind(up.library_id ?? null, up.swap_id ?? null).first();
