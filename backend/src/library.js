// Each user's library of reference images (webapp/library.html): uploaded once, kept until deleted,
// and picked from in the New video form. The form then sends the image as any other (PUT
// /api/uploads), so a request never depends on the library: deleting an image changes no request.
//
// The browser sends the image already small, as a JPEG (webapp/js/library.js): the model never works
// above that, so nothing bigger is stored. The size is read from the file, not trusted.

import { requireUser } from "./auth.js";
import { fail, json, newId, now } from "./util.js";

export const LIBRARY_MAX = 50;          // images per user
const MAX_SHORT_EDGE = 1024;            // as the form sends references (webapp/js/new.js, loadFile)
const MAX_LONG_EDGE = 2048;
const MAX_THUMB_EDGE = 480;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 1024×2048 at JPEG 0.9 is ~0.5-1.5 MB
const MAX_THUMB_BYTES = 200 * 1024;

/** A JPEG's {width, height}, from its frame header; null if it isn't a JPEG. */
export function jpegSize(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }                                  // fill byte
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }   // no length
    // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
      return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
    if (m === 0xd9 || m === 0xda) return null;                          // end, or the data, before a frame header
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return null;
}

/** What the pages see of a library image. */
const toApi = (r) => ({ id: r.id, name: r.name, width: r.width, height: r.height, created_at: r.created_at });

/** GET /api/library: the user's images, newest first, and how many they can have. */
export async function list(request, env) {
  const user = await requireUser(request, env);
  const { results } = await env.DB.prepare("SELECT * FROM library WHERE user_id = ? ORDER BY created_at DESC")
    .bind(user.id).all();
  return json({ max: LIBRARY_MAX, images: results.map(toApi) });
}

/** A JPEG part of the form, checked: {bytes, width, height}. */
async function jpegPart(form, field, maxBytes, check) {
  const part = form.get(field);
  if (!part || typeof part === "string") fail(400, "The image is missing.");
  if (part.size > maxBytes) fail(413, "That image is too large.");
  const bytes = new Uint8Array(await part.arrayBuffer());
  const dims = jpegSize(bytes);
  if (!dims || !dims.width || !dims.height) fail(415, "Please use a JPG, PNG or WebP image.");
  if (!check(Math.min(dims.width, dims.height), Math.max(dims.width, dims.height))) fail(400, "That image is larger than we store.");
  return { bytes, ...dims };
}

/** POST /api/library, multipart: image and thumb (JPEGs, made small by the page), name. */
export async function add(request, env) {
  const user = await requireUser(request, env);
  if (!(request.headers.get("content-type") || "").startsWith("multipart/form-data")) fail(415, "Expected a form.");
  if (Number(request.headers.get("content-length") || 0) > MAX_IMAGE_BYTES + MAX_THUMB_BYTES + 16 * 1024)
    fail(413, "That image is too large.");
  const count = () => env.DB.prepare("SELECT COUNT(*) AS n FROM library WHERE user_id = ?").bind(user.id).first("n");
  const full = `Your library is full (${LIBRARY_MAX} images). Delete some to add more.`;
  if ((await count()) >= LIBRARY_MAX) fail(409, full);

  let form;
  try { form = await request.formData(); } catch { fail(400, "Invalid form."); }
  const image = await jpegPart(form, "image", MAX_IMAGE_BYTES, (s, l) => s <= MAX_SHORT_EDGE && l <= MAX_LONG_EDGE);
  const thumb = await jpegPart(form, "thumb", MAX_THUMB_BYTES, (s, l) => l <= MAX_THUMB_EDGE);
  const name = String(form.get("name") || "image").trim().slice(0, 200) || "image";

  const id = newId("li_");
  const row = { id, user_id: user.id, key: `library/${id}.jpg`, thumb_key: `library/${id}_t.jpg`, name,
                width: image.width, height: image.height, size: image.bytes.length + thumb.bytes.length, created_at: now() };
  const meta = { httpMetadata: { contentType: "image/jpeg" } };
  await Promise.all([env.BUCKET.put(row.key, image.bytes, meta), env.BUCKET.put(row.thumb_key, thumb.bytes, meta)]);
  // Only while under the limit, also with several uploads at once.
  const cols = Object.keys(row);
  const res = await env.DB.prepare(
    `INSERT INTO library (${cols.join(", ")}) SELECT ${cols.map(() => "?").join(", ")}
     WHERE (SELECT COUNT(*) FROM library WHERE user_id = ?) < ?`,
  ).bind(...Object.values(row), user.id, LIBRARY_MAX).run();
  if (!res.meta.changes) {
    await env.BUCKET.delete([row.key, row.thumb_key]);
    fail(409, full);
  }
  return json(toApi(row));
}

async function ownImage(request, env, id) {
  const user = await requireUser(request, env);
  const row = await env.DB.prepare("SELECT * FROM library WHERE id = ? AND user_id = ?").bind(id, user.id).first();
  if (!row) fail(404, "This image isn't in your library (any more).");
  return row;
}

/** DELETE /api/library/:id */
export async function remove(request, env, id) {
  const row = await ownImage(request, env, id);
  await env.BUCKET.delete([row.key, row.thumb_key]);
  await env.DB.prepare("DELETE FROM library WHERE id = ?").bind(row.id).run();
  return json({ ok: true });
}

/** GET /api/library/:id/image and /api/library/:id/thumb: to their owner only. An id's file never
 * changes, so the browser can keep it. */
export async function image(request, env, id, which) {
  const row = await ownImage(request, env, id);
  const obj = await env.BUCKET.get(which === "thumb" ? row.thumb_key : row.key);
  if (!obj) fail(404, "This image is no longer stored.");
  return new Response(obj.body, {
    headers: { "content-type": "image/jpeg", "content-length": String(obj.size), "cache-control": "private, max-age=604800" },
  });
}

/** Everything a user's library has in the bucket (account.js, deleting the account). */
export async function libraryFiles(env, userId) {
  const { results } = await env.DB.prepare("SELECT key, thumb_key FROM library WHERE user_id = ?").bind(userId).all();
  return results.flatMap((r) => [r.key, r.thumb_key]);
}
