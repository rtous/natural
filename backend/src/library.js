// The site's library of reference images: one for everyone. Admins add, rename, move and delete them
// (webapp/library.html); anyone, signed in or not, can list and pick them in the New video form. A
// request uses its own copy of the image (POST /api/uploads, requests.js), so it never depends on the
// library: deleting an image changes no request.
//
// The browser sends the image already small, as a JPEG (webapp/js/library.js): the model never works
// above that, so nothing bigger is stored. The size is read from the file, not trusted.

import { requireAdmin } from "./admin.js";
import { sessionUser } from "./auth.js";
import { fail, json, newId, now, readJson } from "./util.js";

export const LIBRARY_MAX = 500;         // images in all
const KINDS = ["scene", "character"];   // its two sections; the first, unless told
const MAX_DESCRIPTION = 1000;            // characters; also in webapp/library.html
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

/** What the pages see of a library image. The description is for the admins only: forAdmin() has it. */
const toApi = (r) => ({ id: r.id, name: r.name, kind: r.kind, width: r.width, height: r.height, created_at: r.created_at });
const forAdmin = (r) => ({ ...toApi(r), description: r.description });

/** GET /api/library: the images, newest first, and how many there can be. Open to everyone; admins
 * get the descriptions too. */
export async function list(request, env) {
  const { results } = await env.DB.prepare("SELECT * FROM library ORDER BY created_at DESC").all();
  const user = await sessionUser(request, env).catch(() => null);
  return json({ max: LIBRARY_MAX, images: results.map(user?.is_admin ? forAdmin : toApi) });
}

// Names are ref_00000.jpg, ref_00001.png...: the next number, and the extension of the file added, whose
// own name isn't kept. In SQL, so images added at once don't get the same one.
const NUMBERED = "ref_[0-9][0-9][0-9][0-9][0-9].*";
const NEXT_NAME = `(SELECT printf('ref_%05d', COALESCE(MAX(CAST(substr(name, 5, 5) AS INTEGER)), -1) + 1) FROM library
  WHERE name GLOB '${NUMBERED}') || ?`;
const extension = (name) => (String(name || "").toLowerCase().match(/\.(jpe?g|png|webp)$/) || [".jpg"])[0];

function checkKind(kind) {
  if (!KINDS.includes(kind)) fail(400, "An image is either a scene or a character.");
  return kind;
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

/** POST /api/library, multipart: image and thumb (JPEGs, made small by the page), name (only its
 * extension is used: NEXT_NAME), kind. Admins only. */
export async function add(request, env) {
  const user = await requireAdmin(request, env);
  if (!(request.headers.get("content-type") || "").startsWith("multipart/form-data")) fail(415, "Expected a form.");
  if (Number(request.headers.get("content-length") || 0) > MAX_IMAGE_BYTES + MAX_THUMB_BYTES + 16 * 1024)
    fail(413, "That image is too large.");
  const count = () => env.DB.prepare("SELECT COUNT(*) AS n FROM library").first("n");
  const full = `The library is full (${LIBRARY_MAX} images). Delete some to add more.`;
  if ((await count()) >= LIBRARY_MAX) fail(409, full);

  let form;
  try { form = await request.formData(); } catch { fail(400, "Invalid form."); }
  const image = await jpegPart(form, "image", MAX_IMAGE_BYTES, (s, l) => s <= MAX_SHORT_EDGE && l <= MAX_LONG_EDGE);
  const thumb = await jpegPart(form, "thumb", MAX_THUMB_BYTES, (s, l) => l <= MAX_THUMB_EDGE);
  const ext = extension(form.get("name"));
  const kind = checkKind(form.get("kind") ?? KINDS[0]);

  const id = newId("li_");
  const row = { id, added_by: user.id, key: `library/${id}.jpg`, thumb_key: `library/${id}_t.jpg`, name: ext, kind,
                width: image.width, height: image.height, size: image.bytes.length + thumb.bytes.length, created_at: now() };
  const meta = { httpMetadata: { contentType: "image/jpeg" } };
  await Promise.all([env.BUCKET.put(row.key, image.bytes, meta), env.BUCKET.put(row.thumb_key, thumb.bytes, meta)]);
  // Only while under the limit, also with several uploads at once.
  const cols = Object.keys(row);
  const res = await env.DB.prepare(
    `INSERT INTO library (${cols.join(", ")}) SELECT ${cols.map((c) => (c === "name" ? NEXT_NAME : "?")).join(", ")}
     WHERE (SELECT COUNT(*) FROM library) < ?`,
  ).bind(...Object.values(row), LIBRARY_MAX).run();
  if (!res.meta.changes) {
    await env.BUCKET.delete([row.key, row.thumb_key]);
    fail(409, full);
  }
  return json(forAdmin(await findImage(env, id)));
}

export async function findImage(env, id) {
  const row = await env.DB.prepare("SELECT * FROM library WHERE id = ?").bind(id).first();
  if (!row) fail(404, "This image isn't in the library (any more).");
  return row;
}

/** PATCH /api/library/:id {name, kind, description: any of them}: renames it, moves it to the other
 * section, or describes it (it can be empty). Admins only. */
export async function update(request, env, id) {
  await requireAdmin(request, env);
  const row = await findImage(env, id);
  const body = (await readJson(request)) || {};
  if ([body.name, body.kind, body.description].every((x) => x === undefined)) fail(400, "Nothing to change.");
  const name = body.name === undefined ? null : String(body.name || "").trim().slice(0, 200);
  if (name === "") fail(400, "Please give it a name.");
  const kind = body.kind === undefined ? null : checkKind(body.kind);
  const description = body.description === undefined ? null : String(body.description ?? "").trim();
  if (description?.length > MAX_DESCRIPTION) fail(400, `The description is too long (${MAX_DESCRIPTION} characters at most).`);
  // Only what was sent, so a rename and a move at the same time don't undo each other.
  await env.DB.prepare("UPDATE library SET name = COALESCE(?, name), kind = COALESCE(?, kind), description = COALESCE(?, description) WHERE id = ?")
    .bind(name, kind, description, row.id).run();
  return json(forAdmin(await findImage(env, row.id)));
}

/** DELETE /api/library/:id. Admins only. */
export async function remove(request, env, id) {
  await requireAdmin(request, env);
  const row = await findImage(env, id);
  await env.BUCKET.delete([row.key, row.thumb_key]);
  await env.DB.prepare("DELETE FROM library WHERE id = ?").bind(row.id).run();
  return json({ ok: true });
}

/** GET /api/library/:id/image and /api/library/:id/thumb: to everyone. An id's file never changes,
 * so the browser can keep it. */
export async function image(request, env, id, which) {
  const row = await findImage(env, id);
  const obj = await env.BUCKET.get(which === "thumb" ? row.thumb_key : row.key);
  if (!obj) fail(404, "This image is no longer stored.");
  return new Response(obj.body, {
    headers: { "content-type": "image/jpeg", "content-length": String(obj.size), "cache-control": "public, max-age=604800" },
  });
}
