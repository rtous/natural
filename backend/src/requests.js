// Video requests: uploading the reference image, creating, listing, cancelling and deleting
// requests, the video download, and RunPod's links (the image it downloads, the webhook it calls).

import { requireUser } from "./auth.js";
import { charge, priceCents, tier } from "./credit.js";
import { ACTIVE, applyJob, cancelJob, refreshFromRunpod, runJob, save } from "./runpod.js";
import { fail, json, newId, now, origin, readJson, sign, verify } from "./util.js";

const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;  // the form scales images to ~1-2 MB; 20 MB as in its own check
const FILE_LINK_SECONDS = 24 * 3600;        // how long RunPod can download the image (queue + retries)
// The form's lengths (webapp/js/common.js, UI.LENGTHS): 1, 2, 3, 5, 10 s as frame counts the model
// takes (17k+5 at 24 fps). The endpoint's MAX_FRAMES must allow the longest (runpod/ENDPOINT.md).
const FRAMES = [22, 56, 73, 124, 243];
const DEFAULT_FRAMES = 22;                  // pages from before the length choice send none

/** The longest length a quality and priced size allow, as UI.maxFrames in webapp/js/common.js:
 * longer would likely pass the endpoint's 900 s timeout or its GPU memory. */
function maxFrames(quality, size) {
  if (quality === "full") return size === "large" ? 56 : 124;
  return size === "large" ? 124 : 243;
}
const STATUS_CHECK_MS = 3000;               // read a job's status from RunPod at most this often per request

// Output limits, as runpod/handler.py's defaults (MAX_PIXELS, MAX_ASPECT, + 6% for rounding).
const MAX_PIXELS = 768 * 1344 * 1.06;
const MAX_ASPECT = 3 * 1.06;

// ---------------------------------------------------------------------------- uploads

/** PUT /api/uploads, body: the image's bytes. Stored in R2 as is; returns {id}. */
export async function upload(request, env) {
  const user = await requireUser(request, env);
  const type = (request.headers.get("content-type") || "").split(";")[0].trim();
  const ext = IMAGE_TYPES[type];
  if (!ext) fail(415, "Please use a JPG, PNG or WebP image.");
  const size = Number(request.headers.get("content-length") || 0);
  if (!size || !request.body) fail(411, "The image is empty.");
  if (size > MAX_UPLOAD_BYTES) fail(413, "That image is over 20 MB.");
  const day = await env.DB.prepare("SELECT COUNT(*) AS n FROM uploads WHERE user_id = ? AND created_at > ?")
    .bind(user.id, now() - 86400e3).first("n");
  if (day >= limit(env, "DAILY_LIMIT", 10) * 5) fail(429, "Too many uploads today. Please try again tomorrow.");

  const id = newId("up_");
  const key = `uploads/${id}.${ext}`;
  await env.BUCKET.put(key, request.body, { httpMetadata: { contentType: type } });
  await env.DB.prepare("INSERT INTO uploads (id, user_id, key, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, user.id, key, type, size, now()).run();
  return json({ id });
}

/** GET /api/files/uploads/<name>?exp=&sig=: a reference image, for RunPod (signed link, no session). */
export async function file(request, env, key) {
  const url = new URL(request.url);
  const exp = Number(url.searchParams.get("exp"));
  if (!(exp > now() / 1000) || !(await verify(env, `file:${key}:${exp}`, url.searchParams.get("sig"))))
    fail(403, "This link is invalid or has expired.");
  const obj = await env.BUCKET.get(key);
  if (!obj) fail(404, "Not found.");
  return new Response(obj.body, {
    headers: { "content-type": obj.httpMetadata?.contentType || "application/octet-stream",
               "content-length": String(obj.size), "cache-control": "private, no-store" },
  });
}

async function fileLink(env, request, key) {
  const exp = Math.floor(now() / 1000) + FILE_LINK_SECONDS;
  return `${origin(env, request)}/api/files/${key}?exp=${exp}&sig=${await sign(env, `file:${key}:${exp}`)}`;
}

// ---------------------------------------------------------------------------- creating

const limit = (env, name, dflt) => Number(env[name]) || dflt;

/** How long a finished request (its video, reference image and prompt) is kept: 24 hours after it
 * finishes, then the cron removes it as if its owner had (remove, below). VIDEO_KEEP_HOURS overrides. */
const keepMs = (env) => limit(env, "VIDEO_KEEP_HOURS", 24) * 3600e3;

/** The endpoint's input from the form's, checked and limited to what the webapp offers. */
function checkInput(i) {
  if (!i || typeof i !== "object") fail(400, "Missing the video's settings.");
  const prompt = String(i.prompt || "").trim();
  if (!prompt) fail(400, "Please write a prompt.");
  if (prompt.length > 2000) fail(400, "The prompt is too long (2000 characters at most).");
  if (!["turbo4", "turbo8", "full"].includes(i.quality)) fail(400, "Unknown quality.");
  if (!["landscape", "portrait", "square", "image"].includes(i.aspect_ratio)) fail(400, "Unknown shape.");
  const input = { prompt, quality: i.quality, aspect_ratio: i.aspect_ratio,
                  match_composition: i.match_composition !== false };
  const frames = i.frames == null ? DEFAULT_FRAMES : Number(i.frames);
  if (!FRAMES.includes(frames)) fail(400, "Unknown video length.");
  input.frames = frames;
  if (i.height != null || i.width != null) {
    // "Reference image's size": explicit dimensions, only with the image's own shape.
    const h = Number(i.height), w = Number(i.width);
    if (i.aspect_ratio !== "image") fail(400, "The reference image's size needs the image's own shape.");
    if (!Number.isInteger(h) || !Number.isInteger(w) || h < 64 || w < 64 || h % 32 || w % 32)
      fail(400, "Height and width must be multiples of 32, at least 64.");
    if (h * w > MAX_PIXELS) fail(400, "That size is above the Large size.");
    if (Math.max(h, w) / Math.min(h, w) > MAX_ASPECT) fail(400, "That shape is more elongated than 3:1.");
    Object.assign(input, { height: h, width: w });
  } else {
    if (!["small", "medium", "large"].includes(i.size)) fail(400, "Unknown size.");
    input.size = i.size;
  }
  const max = maxFrames(input.quality, tier(input));
  if (frames > max) fail(400, `That quality and size allow videos up to ${Math.round(max / 24)} seconds.`);
  return input;
}

function checkReference(r) {
  if (!r || typeof r !== "object") fail(400, "Missing the reference image's details.");
  const thumb = String(r.thumb || "");
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(thumb) || thumb.length > 100_000)
    fail(400, "Invalid thumbnail.");
  const width = Number(r.width), height = Number(r.height);
  if (!(width > 0 && height > 0 && width < 100_000 && height < 100_000)) fail(400, "Invalid image size.");
  return { name: String(r.name || "image").slice(0, 200), width, height, thumb };
}

/** POST /api/requests {upload_id, input, reference}: queues a video. */
export async function create(request, env) {
  const user = await requireUser(request, env);
  const body = await readJson(request);
  const input = checkInput(body.input);
  const reference = checkReference(body.reference);

  const daily = limit(env, "DAILY_LIMIT", 10);
  const today = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND created_at > ? AND status != 'failed'",
  ).bind(user.id, now() - 86400e3).first("n");
  if (today >= daily)
    fail(429, `You've reached the limit of ${daily} videos a day during the beta. Please try again tomorrow.`);
  const busy = await env.DB.prepare("SELECT COUNT(*) AS n FROM requests WHERE status IN ('queued', 'running')").first("n");
  if (busy >= limit(env, "MAX_QUEUE", 30)) fail(503, "We're very busy right now. Please try again in a few minutes.");

  const up = await env.DB.prepare("SELECT * FROM uploads WHERE id = ? AND user_id = ?").bind(String(body.upload_id || ""), user.id).first();
  if (!up) fail(400, "The image upload was not found. Please choose the image again.");
  if (up.used) fail(400, "That image upload was already used. Please choose the image again.");

  // The price comes out of the user's credit now; failed or cancelled-while-queued videos give it back.
  const cents = priceCents(input);
  await charge(env, user.id, cents);
  const row = {
    id: newId("r_"), user_id: user.id, created_at: now(), started_at: null, finished_at: null,
    status: "queued", progress: 0, stage: null, step: null, steps: null, error: null,
    input: JSON.stringify(input), reference: JSON.stringify(reference), output: null,
    payment: JSON.stringify({ amount: cents / 100, cents, method: "credit" }),
    upload_key: up.key, runpod_job_id: null, video_key: null, checked_at: null, deleted_at: null,
  };
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO requests (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
        .bind(...Object.values(row)),
      env.DB.prepare("UPDATE uploads SET used = 1 WHERE id = ?").bind(up.id),
    ]);
  } catch (e) {
    await env.DB.prepare("UPDATE users SET credit_cents = credit_cents + ? WHERE id = ?").bind(cents, user.id).run();
    throw e;
  }

  try {
    const webhook = `${origin(env, request)}/api/runpod/webhook/${row.id}?sig=${await sign(env, `webhook:${row.id}`)}`;
    const jobId = await runJob(env, { ...input, images: [await fileLink(env, request, up.key)] }, webhook);
    await save(env, row, { runpod_job_id: jobId, checked_at: now() });
  } catch (e) {
    console.error(`Request ${row.id}: ${e.stack || e}`);
    await save(env, row, { status: "failed", finished_at: now(), error: "Couldn't reach the GPU service. Please try again." });
  }
  return json(await toApi(env, row));
}

// ---------------------------------------------------------------------------- reading

/** The request as the pages see it (webapp/js/api.js, top). */
async function toApi(env, row, positions) {
  if (row.status === "queued" && !positions) positions = await queuePositions(env);
  const parse = (s) => (s ? JSON.parse(s) : null);
  return {
    id: row.id, created_at: row.created_at, started_at: row.started_at, finished_at: row.finished_at,
    status: row.status, queue_position: row.status === "queued" ? positions?.get(row.id) ?? null : null,
    progress: row.progress, stage: row.stage, step: row.step, steps: row.steps, error: row.error,
    input: parse(row.input), reference: parse(row.reference), payment: parse(row.payment), output: parse(row.output),
    expires_at: row.finished_at && !ACTIVE.has(row.status) ? row.finished_at + keepMs(env) : null,
  };
}

/** Each queued request's place in the queue, among all users' (as RunPod runs them, oldest first). */
async function queuePositions(env) {
  const { results } = await env.DB.prepare("SELECT id FROM requests WHERE status = 'queued' ORDER BY created_at").all();
  return new Map(results.map((r, i) => [r.id, i + 1]));
}

/** GET /api/requests[?active=1]: the user's requests, newest first; active ones refreshed from RunPod. */
export async function list(request, env) {
  const user = await requireUser(request, env);
  const activeOnly = new URL(request.url).searchParams.get("active") === "1";
  const { results: rows } = await env.DB.prepare(
    `SELECT * FROM requests WHERE user_id = ? AND deleted_at IS NULL ${activeOnly ? "AND status IN ('queued', 'running')" : ""}
     ORDER BY created_at DESC LIMIT 200`,
  ).bind(user.id).all();
  const due = rows.filter((r) => ACTIVE.has(r.status) && r.runpod_job_id && !(now() - (r.checked_at || 0) < STATUS_CHECK_MS));
  await Promise.all(due.slice(0, 10).map((r) => refreshFromRunpod(env, r).catch((e) => console.error(e.stack || e))));
  const positions = rows.some((r) => r.status === "queued") ? await queuePositions(env) : null;
  const shown = activeOnly ? rows.filter((r) => ACTIVE.has(r.status)) : rows;
  return json(await Promise.all(shown.map((r) => toApi(env, r, positions))));
}

async function ownRequest(request, env, id) {
  const user = await requireUser(request, env);
  const row = await env.DB.prepare("SELECT * FROM requests WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
    .bind(id, user.id).first();
  if (!row) fail(404, "This request doesn't exist (any more).");
  return row;
}

/** POST /api/requests/:id/cancel */
export async function cancel(request, env, id) {
  const row = await ownRequest(request, env, id);
  if (!ACTIVE.has(row.status)) fail(409, "This request can't be cancelled any more.");
  if (row.runpod_job_id) await cancelJob(env, row.runpod_job_id);
  await save(env, row, { status: "cancelled", finished_at: now(), stage: null });
  return json(await toApi(env, row));
}

/** DELETE /api/requests/:id: hides the request and deletes its files. The row stays two days
 * (deleted_at), so deleting videos doesn't make room under the daily limit. */
export async function remove(request, env, id) {
  const row = await ownRequest(request, env, id);
  const t = now();
  if (ACTIVE.has(row.status)) {
    if (row.runpod_job_id) await cancelJob(env, row.runpod_job_id);
    await save(env, row, { status: "cancelled", finished_at: t, stage: null });
  }
  await purge(env, [row], t);
  return json({ ok: true });
}

/** Deletes finished requests' files (video, reference image) and hides them. Their rows, with the
 * prompt, are erased two days later by the cron (deleted_at), as are the upload records now. */
async function purge(env, rows, t) {
  const keys = rows.flatMap((r) => [r.upload_key, r.video_key, ...(r.runpod_job_id ? [`${r.runpod_job_id}/video.mp4`, `${r.runpod_job_id}/preview.png`] : [])]);
  const unique = [...new Set(keys.filter(Boolean))];
  if (unique.length) await env.BUCKET.delete(unique);
  for (const r of rows) {
    if (r.upload_key) await env.DB.prepare("DELETE FROM uploads WHERE key = ?").bind(r.upload_key).run();
    await save(env, r, { deleted_at: t, video_key: null, upload_key: null, reference: JSON.stringify({}) });
  }
}

/** GET /api/requests/:id/video: the mp4, to its owner only. */
export async function video(request, env, id) {
  const row = await ownRequest(request, env, id);
  if (row.status !== "completed" || !row.video_key) fail(404, "This video isn't ready.");
  const obj = await env.BUCKET.get(row.video_key);
  if (!obj) fail(404, "This video is no longer stored.");
  return new Response(obj.body, {
    headers: { "content-type": "video/mp4", "content-length": String(obj.size),
               "content-disposition": `attachment; filename="natural_${row.id}.mp4"`, "cache-control": "private, max-age=3600" },
  });
}

// ---------------------------------------------------------------------------- RunPod's webhook

/** POST /api/runpod/webhook/:id?sig=: RunPod calls it when the job ends, with the job's state. */
export async function webhook(request, env, id) {
  if (!(await verify(env, `webhook:${id}`, new URL(request.url).searchParams.get("sig")))) fail(403, "Bad signature.");
  const job = await request.json().catch(() => null);
  const row = await env.DB.prepare("SELECT * FROM requests WHERE id = ?").bind(id).first();
  // A deleted request, or a job that isn't this request's: nothing to do (200, so RunPod doesn't retry).
  if (row && !row.deleted_at && job && job.id === row.runpod_job_id) await applyJob(env, row, job);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------- every few minutes

/** Fallback when a webhook is lost, and cleanup. */
export async function cron(env) {
  const t = now();
  const { results: due } = await env.DB.prepare(
    `SELECT * FROM requests WHERE status IN ('queued', 'running') AND runpod_job_id IS NOT NULL
     AND deleted_at IS NULL AND (checked_at IS NULL OR checked_at < ?) ORDER BY checked_at LIMIT 40`,
  ).bind(t - 60e3).all();
  await Promise.all(due.map((r) => refreshFromRunpod(env, r).catch((e) => console.error(e.stack || e))));

  // Created but never sent to RunPod (the Worker stopped in between): failed, and refunded.
  const { results: unsent } = await env.DB.prepare(
    "SELECT * FROM requests WHERE status = 'queued' AND runpod_job_id IS NULL AND created_at < ? LIMIT 40",
  ).bind(t - 10 * 60e3).all();
  for (const r of unsent)
    await save(env, r, { status: "failed", finished_at: t, error: "It could not be sent to the GPU service. Please try again." });

  // Images uploaded but never used, after a day.
  const { results: old } = await env.DB.prepare("SELECT id, key FROM uploads WHERE used = 0 AND created_at < ? LIMIT 100")
    .bind(t - 86400e3).all();
  if (old.length) {
    await env.BUCKET.delete(old.map((u) => u.key));
    await env.DB.batch(old.map((u) => env.DB.prepare("DELETE FROM uploads WHERE id = ?").bind(u.id)));
  }
  // Finished requests, 24 hours after they finished (keepMs): video, image and request removed.
  const { results: expired } = await env.DB.prepare(
    `SELECT * FROM requests WHERE status IN ('completed', 'failed', 'cancelled') AND deleted_at IS NULL
     AND finished_at < ? ORDER BY finished_at LIMIT 50`,
  ).bind(t - keepMs(env)).all();
  if (expired.length) await purge(env, expired, t);

  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(t).run();
  await env.DB.prepare("DELETE FROM requests WHERE deleted_at < ?").bind(t - 2 * 86400e3).run();
}
