// Saved results of character swaps (table swaps, migration 0019): for some combinations of two library
// images, a scene and a character, the admins upload the picture on the admin page, and a user who asks
// for that combination gets a copy of it, free, instead of a new one (requests.js, createImage). One for each
// shape, as users choose it.

import { requireAdmin } from "./admin.js";
import { findImage, jpegPart, MAX_THUMB_BYTES } from "./library.js";
import { deleteFiles as deleteVideoFiles } from "./saved-videos.js";
import { fail, json, newId, now } from "./util.js";

const MAX_BYTES = 12 * 1024 * 1024; // a png of 1344x768 is ~2 MB
const MAX_EDGE = 2048;              // as the page scales it (webapp/js/admin-swaps.js)

/** A PNG's {width, height}, from its header; null if it isn't one. */
export function pngSize(b) {
  if (b.length < 24 || ![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return null;
  const v = new DataView(b.buffer, b.byteOffset);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/** The form's shape a picture has. */
export const aspectOf = ({ width, height }) => (width > height * 1.2 ? "landscape" : height > width * 1.2 ? "portrait" : "square");

const toApi = (r) => ({ id: r.id, aspect: r.aspect, width: r.width, height: r.height, created_at: r.created_at,
  scene: { id: r.scene_id, name: r.scene_name }, character: { id: r.character_id, name: r.character_name } });
const SELECT = `SELECT s.*, a.name AS scene_name, b.name AS character_name FROM swaps s
  JOIN library a ON a.id = s.scene_id JOIN library b ON b.id = s.character_id`;

/** GET /api/admin/swaps: all of them, newest first. Admins only, as the rest here. */
export async function list(request, env) {
  await requireAdmin(request, env);
  const { results } = await env.DB.prepare(`${SELECT} ORDER BY s.created_at DESC`).all();
  return json(results.map(toApi));
}

/** POST /api/admin/swaps, multipart: scene and character (library ids), image (PNG) and thumb (JPEG).
 * Replaces the one the combination had in that shape, whose saved video goes too: its first frame was that one. */
export async function put(request, env) {
  await requireAdmin(request, env);
  if (!(request.headers.get("content-type") || "").startsWith("multipart/form-data")) fail(415, "Expected a form.");
  if (Number(request.headers.get("content-length") || 0) > MAX_BYTES + MAX_THUMB_BYTES + 16 * 1024) fail(413, "That image is too large.");
  let form;
  try { form = await request.formData(); } catch { fail(400, "Invalid form."); }
  const [scene, character] = [await findImage(env, String(form.get("scene"))), await findImage(env, String(form.get("character")))];
  const file = form.get("image");
  if (!file || typeof file === "string") fail(400, "The image is missing.");
  if (file.size > MAX_BYTES) fail(413, "That image is too large.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const size = pngSize(bytes);
  if (!size?.width || !size.height) fail(415, "The result must be a PNG image.");
  if (Math.max(size.width, size.height) > MAX_EDGE) fail(400, "That image is larger than we store.");
  const thumb = await jpegPart(form, "thumb", MAX_THUMB_BYTES, (s, l) => l <= 480);

  const id = newId("sw_"), aspect = aspectOf(size);
  const row = { id, scene_id: scene.id, character_id: character.id, aspect, key: `swaps/${id}.png`, thumb_key: `swaps/${id}_t.jpg`, ...size, created_at: now() };
  await Promise.all([env.BUCKET.put(row.key, bytes, { httpMetadata: { contentType: "image/png" } }),
    env.BUCKET.put(row.thumb_key, thumb.bytes, { httpMetadata: { contentType: "image/jpeg" } })]);
  const old = env.DB.prepare("SELECT key, thumb_key FROM swaps WHERE scene_id = ? AND character_id = ? AND aspect = ?").bind(scene.id, character.id, aspect);
  const cols = Object.keys(row);
  const oldVideo = env.DB.prepare(`DELETE FROM videos WHERE swap_id IN
    (SELECT id FROM swaps WHERE scene_id = ? AND character_id = ? AND aspect = ?) RETURNING key`).bind(scene.id, character.id, aspect);
  const [{ results: videos }, { results: replaced }] = await env.DB.batch([oldVideo, old,
    env.DB.prepare(`INSERT OR REPLACE INTO swaps (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...Object.values(row))]);
  await deleteFiles(env, replaced);
  await deleteVideoFiles(env, videos);
  return json(toApi({ ...row, scene_name: scene.name, character_name: character.name }));
}

export async function find(env, id) {
  const row = await env.DB.prepare("SELECT * FROM swaps WHERE id = ?").bind(id).first();
  if (!row) fail(404, "This result doesn't exist (any more).");
  return row;
}

const deleteFiles = async (env, rows) => { if (rows.length) await env.BUCKET.delete(rows.flatMap((r) => [r.key, r.thumb_key])); };

/** DELETE /api/admin/swaps/:id, with its saved video. Users who were given it keep their copy. */
export async function remove(request, env, id) {
  await requireAdmin(request, env);
  const row = await find(env, id);
  const [{ results: videos }] = await env.DB.batch([
    env.DB.prepare("DELETE FROM videos WHERE swap_id = ? RETURNING key").bind(row.id),
    env.DB.prepare("DELETE FROM swaps WHERE id = ?").bind(row.id)]);
  await deleteFiles(env, [row]);
  await deleteVideoFiles(env, videos);
  return json({ ok: true });
}

/** GET /api/swaps/:id/image|thumb. Public: visitors who aren't signed in get the results too. */
export async function image(request, env, id, which) {
  const row = await find(env, id);
  const obj = await env.BUCKET.get(which === "thumb" ? row.thumb_key : row.key);
  if (!obj) fail(404, "This image is no longer stored.");
  return new Response(obj.body, { headers: { "content-type": which === "thumb" ? "image/jpeg" : "image/png",
    "content-length": String(obj.size), "cache-control": "private, max-age=604800" } });
}

/** Deletes a library image's saved results, and the videos that start from it or from them: it's being deleted (library.js). */
export async function removeOf(env, libraryId) {
  const [{ results: videos }, { results: swaps }] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM videos WHERE library_id = ?1
      OR swap_id IN (SELECT id FROM swaps WHERE scene_id = ?1 OR character_id = ?1) RETURNING key`).bind(libraryId),
    env.DB.prepare("DELETE FROM swaps WHERE scene_id = ?1 OR character_id = ?1 RETURNING key, thumb_key").bind(libraryId)]);
  await deleteFiles(env, swaps);
  await deleteVideoFiles(env, videos);
}

/** GET /api/swaps: the combinations that have a saved result, so that the form shows them as free, and gives
 * them to visitors who aren't signed in (webapp/js/api.js, guestImage). Public. */
export async function combinations(request, env) {
  const { results } = await env.DB.prepare("SELECT id, scene_id AS scene, character_id AS character, aspect, width, height FROM swaps").all();
  return json(results);
}

/** The saved result for a swap, or null: ups are its uploads, copied from the library, scene first. */
export async function savedFor(env, ups, aspect) {
  if (ups.length !== 2 || !ups.every((u) => u.library_id)) return null;
  return env.DB.prepare("SELECT * FROM swaps WHERE scene_id = ? AND character_id = ? AND aspect = ?")
    .bind(ups[0].library_id, ups[1].library_id, aspect).first();
}
