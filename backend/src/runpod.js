// The RunPod endpoints (Ref2VA and FL2VA for videos, endpointFor; images have their own): sending jobs, reading their status, and turning a job's state into
// the request's. Job states: IN_QUEUE, IN_PROGRESS (with the handler's progress as `output`),
// COMPLETED (`output`: {video, preview, encoding, meta}, or {image, encoding, meta} from the image
// endpoint), FAILED (`error`), CANCELLED, TIMED_OUT. See runpod/README.md and image_generation/runpod/README.md.

import { refund } from "./credit.js";
import { logError } from "./errors.js";
import { fromBase64, now } from "./util.js";

export const ACTIVE = new Set(["queued", "running"]);

/** The endpoint a request runs on: reference images need Ref2VA; a first (and last) frame, or no
 * image at all, FL2VA. Undefined when that endpoint isn't configured. */
export const endpointFor = (env, imageUse) =>
  imageUse === "reference" ? env.RUNPOD_ENDPOINT_ID : env.RUNPOD_FL2VA_ENDPOINT_ID;

/** The endpoint a request's job was sent to (rows from before there were two: Ref2VA's). */
export const endpointOf = (env, row) => row.runpod_endpoint || env.RUNPOD_ENDPOINT_ID;

/** "video" or "image": what a request makes, for the messages. */
export const mediaOf = (row) => (row.media === "image" ? "image" : "video");

async function call(env, endpoint, method, path, body) {
  if (!env.RUNPOD_API_KEY || !endpoint) throw new Error("RunPod isn't configured (RUNPOD_API_KEY, RUNPOD_ENDPOINT_ID, RUNPOD_FL2VA_ENDPOINT_ID)");
  const res = await fetch(`${env.RUNPOD_API_BASE}/${endpoint}/${path}`, {
    method,
    headers: { authorization: `Bearer ${env.RUNPOD_API_KEY}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, data, text };
}

/** Queues a job on an endpoint; returns RunPod's job id. */
export async function runJob(env, endpoint, input, webhook) {
  const r = await call(env, endpoint, "POST", "run", { input, webhook });
  if (!r.ok || !r.data?.id) throw new Error(`RunPod /run answered ${r.status}: ${r.text.slice(0, 300)}`);
  return r.data.id;
}

export async function cancelJob(env, row) {
  const r = await call(env, endpointOf(env, row), "POST", `cancel/${row.runpod_job_id}`);
  if (!r.ok) console.error(`RunPod /cancel ${row.runpod_job_id} answered ${r.status}: ${r.text.slice(0, 300)}`);
}

/** How many jobs an endpoint is generating right now, or null if RunPod doesn't say. Its worker
 * counts don't help to tell a cold start: "idle" is a worker that is shut down, "running" includes
 * one still loading the models. */
export async function jobsInProgress(env, endpoint) {
  try {
    const n = (await call(env, endpoint, "GET", "health")).data?.jobs?.inProgress;
    return typeof n === "number" ? n : null;
  } catch (e) {
    console.error(`RunPod /health ${endpoint}: ${e}`);
    return null;
  }
}

/** Reads a request's job from RunPod and saves what changed. Returns the updated row. */
export async function refreshFromRunpod(env, row) {
  const r = await call(env, endpointOf(env, row), "GET", `status/${row.runpod_job_id}`);
  if (r.ok && r.data) return applyJob(env, row, r.data);
  // RunPod forgets finished jobs after a while; if it doesn't know one we think is active, and
  // the webhook never came, give up on it after an hour.
  const patch = { checked_at: now() };
  if (r.status === 404 && now() - row.created_at > 3600e3) {
    await logError(env, "generation", "RunPod no longer knows the job, and its webhook never came",
      { user_id: row.user_id, request: row.id, job: row.runpod_job_id, endpoint: endpointOf(env, row) });
    Object.assign(patch, { status: "failed", error: `Something went wrong and this ${mediaOf(row)} couldn't be generated. Please try again.`, finished_at: now() });
  } else if (!r.ok) console.error(`RunPod /status ${row.runpod_job_id} answered ${r.status}: ${r.text.slice(0, 300)}`);
  return save(env, row, patch);
}

/** Applies a job's state (from /status or the webhook) to its request row. */
export async function applyJob(env, row, job) {
  return save(env, row, { checked_at: now(), ...(await patchFromJob(env, row, job)) });
}

async function patchFromJob(env, row, job) {
  if (!ACTIVE.has(row.status)) return {}; // finished here already (e.g. cancelled by the user): keep it
  const t = now();
  // When it ended before we saw it running (e.g. only the webhook came), RunPod's executionTime
  // (ms on the worker) tells when it started.
  const startedAt = row.started_at || (job.executionTime > 0 ? t - job.executionTime : t);
  switch (job.status) {
    case "IN_QUEUE":
      return {};
    case "IN_PROGRESS": {
      const o = job.output && typeof job.output === "object" ? job.output : {};
      const patch = { status: "running", started_at: row.started_at || t };
      // Progress updates can arrive out of order (runpod/README.md#progress): keep the highest.
      if (typeof o.progress === "number" && o.progress >= (row.progress || 0)) {
        Object.assign(patch, { progress: Math.min(o.progress, 0.99), stage: o.stage || null,
                               step: o.step ?? null, steps: o.steps ?? null });
      }
      return patch;
    }
    case "COMPLETED": {
      const out = job.output || {};
      if (out.error) return { ...(await failed(env, row, out.error)), started_at: startedAt };
      const videoKey = await storeResult(env, row, job, out);
      if (!videoKey) return failed(env, row, `The ${mediaOf(row)} was made but isn't in the bucket.`);
      const meta = out.meta || {};
      if (row.media === "image") {
        return {
          status: "completed", progress: 1, stage: null, step: null, steps: null,
          started_at: startedAt, finished_at: t, video_key: videoKey,
          output: JSON.stringify({ width: meta.width, height: meta.height }),
        };
      }
      const frames = meta.frames_used || meta.frames || null;
      return {
        status: "completed", progress: 1, stage: null, step: null, steps: null,
        started_at: startedAt, finished_at: t, video_key: videoKey,
        output: JSON.stringify({ width: meta.width, height: meta.height, frames,
                                 seconds: frames ? Math.round((frames / 24) * 10) / 10 : null }),
      };
    }
    case "CANCELLED":
      return { status: "cancelled", finished_at: t };
    case "TIMED_OUT":
      return { ...(await failed(env, row, "Execution timed out.")), started_at: startedAt };
    case "FAILED":
      return { ...(await failed(env, row, job.error)), started_at: startedAt };
    default:
      return {};
  }
}

async function failed(env, row, error) {
  const raw = rawError(error);
  await logError(env, "generation", raw, { user_id: row.user_id, request: row.id, job: row.runpod_job_id,
    endpoint: endpointOf(env, row), media: mediaOf(row) });
  return { status: "failed", finished_at: now(), stage: null, error: userError(raw, mediaOf(row)) };
}

/** What the user is told. The real error goes to the logs only (the admin page's error log, and
 * `npx wrangler tail` or the Worker's logs in Cloudflare): it's technical, and says how the Service works. */
function userError(raw, media = "video") {
  if (media === "image") {
    if (/out of memory|OutOfMemory|timed? ?out/i.test(raw)) return "This image was too demanding to generate. Please try again, or a smaller size or lower quality.";
    return "Something went wrong and this image couldn't be generated. Please try again.";
  }
  if (/out of memory|OutOfMemory/i.test(raw)) return "This video was too demanding to generate. Please try a shorter length or a smaller size.";
  if (/timed? ?out/i.test(raw)) return "This video took too long to generate and was stopped. Please try a shorter length, a smaller size or Fast quality.";
  return "Something went wrong and this video couldn't be generated. Please try again.";
}

/** The handler's errors are "ValueError: ..." strings; a crash comes as JSON with error_message. */
function rawError(error) {
  let msg = error;
  if (typeof msg === "string" && msg.trim().startsWith("{")) {
    try { msg = JSON.parse(msg).error_message || msg; } catch { /* keep it */ }
  }
  if (msg && typeof msg === "object") msg = msg.error_message || JSON.stringify(msg);
  msg = String(msg || "Unknown error").trim();
  return msg.length > 500 ? msg.slice(0, 500) + "…" : msg;
}

/** Where the result (mp4 or png) is in the bucket. The endpoints upload it, the video one as
 * <job id>/video.mp4 (or <job id>/image.png, a Max image: requests.js, imageJob) and the image one as
 * images/<job id>/image.png, and return a presigned link;
 * without a bucket they return base64, which is stored here. */
async function storeResult(env, row, job, out) {
  const image = row.media === "image";
  const data = image ? out.image : out.video;
  if (!data) return null;
  if (out.encoding === "base64") {
    const key = image ? `images/${row.id}.png` : `videos/${row.id}.mp4`;
    await env.BUCKET.put(key, fromBase64(data), { httpMetadata: { contentType: image ? "image/png" : "video/mp4" } });
    return key;
  }
  let candidates = image ? [`images/${job.id}/image.png`, `${job.id}/image.png`] : [`${job.id}/video.mp4`];
  try {
    const parts = new URL(data).pathname.split("/").filter(Boolean).map(decodeURIComponent);
    // Path-style links start with the bucket's name, virtual-hosted ones don't.
    candidates = [parts.slice(1).join("/"), parts.join("/"), ...candidates];
  } catch { /* not a URL */ }
  for (const key of new Set(candidates)) if (await env.BUCKET.head(key)) return key;
  return null;
}

/** Deletes the images and reference video a request was made from. Returns the columns to clear;
 * if the bucket fails, none: they are tried again when the request is removed (requests.js, purge). */
async function deleteUploads(env, row) {
  const keys = [row.upload_key, row.upload_key_2, row.upload_key_video].filter(Boolean);
  if (!keys.length) return {};
  try {
    await env.BUCKET.delete(keys);
    for (const key of keys) await env.DB.prepare("DELETE FROM uploads WHERE key = ?").bind(key).run();
    return { upload_key: null, upload_key_2: null, upload_key_video: null };
  } catch (e) {
    console.error(`Request ${row.id}: its uploads weren't deleted: ${e}`);
    return {};
  }
}

/** Writes the changed columns and returns the row with them. A request that fails, or is
 * cancelled before it started, gets its price back (src/credit.js). When it ends, however it ends,
 * its uploads are deleted: the Privacy Policy says so (webapp/privacy.html, section 5). */
export async function save(env, row, patch) {
  if (patch.status === "failed" || (patch.status === "cancelled" && row.status === "queued")) {
    if (row.status !== patch.status) patch = { ...patch, payment: await refund(env, row) };
  }
  if (patch.status && !ACTIVE.has(patch.status) && ACTIVE.has(row.status)) patch = { ...patch, ...(await deleteUploads(env, row)) };
  const cols = Object.keys(patch).filter((k) => patch[k] !== row[k]);
  if (cols.length) {
    await env.DB.prepare(`UPDATE requests SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
      .bind(...cols.map((c) => patch[c] ?? null), row.id).run();
  }
  return Object.assign(row, patch);
}
