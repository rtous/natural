// Video and image requests: uploading the images, creating, listing, cancelling and deleting
// requests, the video or image download, and RunPod's links (the image it downloads, the webhook it
// calls). Images (`media` "image", createImage) are made from a prompt alone, on their own endpoint.

import { archiveRequests } from "./admin.js";
import { requireUser } from "./auth.js";
import { logError, pruneErrors } from "./errors.js";
import { reconcile } from "./stripe.js";
import { pruneVisitors } from "./visits.js";
import { checkPrompt } from "./moderation.js";
import { findImage } from "./library.js";
import { read as readSettings } from "./settings.js";
import { find as findSwap, savedFor } from "./swaps.js";
import { savedVideoFor } from "./saved-videos.js";
import { charge, imagePriceCents, priceCents, tier } from "./credit.js";
import { ACTIVE, applyJob, cancelJob, endpointFor, endpointOf, jobsInProgress, mediaOf, refreshFromRunpod, runJob, save } from "./runpod.js";
import { fail, json, newId, now, origin, readJson, sign, verify } from "./util.js";
import "../../webapp/js/guides.js"; // the guided prompts, shared with the form: a plain script, sets globalThis.Guides

const { Guides } = globalThis;

const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
// The browser sends reference videos already small: 320p, 24 fps, 10 s, ~1-2 MB (webapp/js/video.js).
const VIDEO_TYPE = "video/mp4";
const MAX_VIDEO_BYTES = 10 * 1024 * 1024;
// The short edge the endpoint resizes a reference video to, as the Small size (its default is 768).
const REF_VIDEO_SHORT_EDGE = 320;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;  // the form scales images to ~1-2 MB; 20 MB as in its own check
const FILE_LINK_SECONDS = 24 * 3600;        // how long RunPod can download the image (queue + retries)
// The form's lengths (webapp/js/common.js, UI.LENGTHS): 1, 2, 3, 5, 10 s as frame counts the model
// takes (17k+5 at 24 fps). The endpoint's MAX_FRAMES must allow the longest (runpod/ENDPOINT.md).
const FRAMES = [22, 56, 73, 124, 243];
const DEFAULT_FRAMES = 22;                  // pages from before the length choice send none

/** The longest length a quality and priced size allow, as UI.maxFrames in webapp/js/common.js:
 * longer would likely pass the endpoint's 900 s timeout or its GPU memory. */
function maxFrames(quality, size, withVideo) {
  // A reference video takes memory and time too, like as many more frames at 320p. Estimated from
  // what is known to fit (Medium, 243 frames); not measured.
  // The owner's decisions (2026-12-17): without a reference video, 10 s everywhere but Full / large;
  // with one, 5 s or more. Full / large: 3 s, with or without (a 5 s one failed on 2026-12-17). Fast / large ran out of memory at 124 on 48 GB (2026-12-11)
  // and Full / large took 518 s at 56 frames, so long ones at large (and Full at medium) may run out
  // of memory or time out (refunded).
  if (quality === "full" && size === "large") return 73;
  if (!withVideo) return 243;
  if (size === "medium") return 124;
  return quality === "full" || size === "large" ? 124 : 243;
}
// A queued job starts within this on a server that is up (measured: 0-30 s); see startingEndpoints.
const WARM_START_MS = 30e3;
const STATUS_CHECK_MS = 3000;               // read a job's status from RunPod at most this often per request

// Output limits, as runpod/handler.py's defaults (MAX_PIXELS, MAX_ASPECT, + 6% for rounding).
const MAX_PIXELS = 768 * 1344 * 1.06;
const MAX_ASPECT = 3 * 1.06;

// ---------------------------------------------------------------------------- uploads

/** PUT /api/uploads, body: an image's bytes, or a reference video's (mp4). Stored in R2 as is; returns {id}.
 * Refused while users can't send files of their own (the admin page's switch, settings.js). */
export async function upload(request, env) {
  const user = await requireUser(request, env);
  if (!(await readSettings(env)).user_uploads) fail(403, "Uploading files isn't available. Please choose an image from the library or one of your own images.");
  const type = (request.headers.get("content-type") || "").split(";")[0].trim();
  const isVideo = type === VIDEO_TYPE;
  const ext = isVideo ? "mp4" : IMAGE_TYPES[type];
  if (!ext) fail(415, "Please use a JPG, PNG or WebP image.");
  const size = Number(request.headers.get("content-length") || 0);
  if (!size || !request.body) fail(411, "The file is empty.");
  if (isVideo && size > MAX_VIDEO_BYTES) fail(413, "That video is over 10 MB.");
  if (size > MAX_UPLOAD_BYTES) fail(413, "That image is over 20 MB.");
  await checkUploadsToday(env, user);
  return json({ id: await storeUpload(env, user, request.body, { type, ext, size }) });
}

/** POST /api/uploads {library: id}, {request: id} or {swap: id}: a copy of a library image, of an image the user
 * made here, or of a saved swap (one they got before signing in), to use in a request; returns {id}, as an upload's. The file never comes from the browser. */
export async function copyUpload(request, env) {
  const user = await requireUser(request, env);
  const body = await readJson(request);
  let key, swapId = null;
  if (body.library) key = (await findImage(env, String(body.library))).key;
  else if (body.request) {
    const row = await ownRequest(request, env, String(body.request));
    if (mediaOf(row) !== "image" || row.status !== "completed") fail(400, "Only finished images can be used.");
    key = row.video_key;
    swapId = row.saved_swap; // it may have a saved video (saved-videos.js)
  } else if (body.swap) ({ key, id: swapId } = await findSwap(env, String(body.swap)));
  else fail(400, "Please choose an image.");
  await checkUploadsToday(env, user);
  const obj = key && await env.BUCKET.get(key);
  if (!obj) fail(404, "This image is no longer stored. Please choose another one.");
  const [type, ext] = body.library ? ["image/jpeg", "jpg"] : ["image/png", "png"];
  return json({ id: await storeUpload(env, user, obj.body, { type, ext, size: obj.size, libraryId: body.library ? String(body.library) : null, swapId }) });
}

async function checkUploadsToday(env, user) {
  const day = await env.DB.prepare("SELECT COUNT(*) AS n FROM uploads WHERE user_id = ? AND created_at > ?")
    .bind(user.id, now() - 86400e3).first("n");
  // Uploads are free, unlike videos: a ceiling no real use reaches, against abuse of the storage.
  if (day >= limit(env, "MAX_UPLOADS_PER_DAY", 500)) fail(429, "Too many uploads today. Please try again tomorrow.");
}

/** libraryId: the library image it's a copy of, counted when a request uses it (insert). swapId: the saved swap. */
async function storeUpload(env, user, data, { type, ext, size, libraryId = null, swapId = null }) {
  const id = newId("up_");
  const key = `uploads/${id}.${ext}`;
  await env.BUCKET.put(key, data, { httpMetadata: { contentType: type } });
  await env.DB.prepare("INSERT INTO uploads (id, user_id, key, content_type, size, library_id, swap_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, user.id, key, type, size, libraryId, swapId, now()).run();
  return id;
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

const LANDSCAPE = { small: [320, 544], medium: [480, 832], large: [768, 1344] }; // infer.py, SIZES

/** {height, width} with a file's shape at a size, as dims_from_image in infer.py and fromImage in
 * webapp/js/shapes.js. The endpoint takes the shape of an image, not of a video: it gets these. */
function dimsLike(size, { width: w, height: h }) {
  const [bh, bw] = LANDSCAPE[size];
  const r = Math.min(Math.max(w / h, 1 / 3), 3);
  const height = Math.max(32, Math.round(Math.sqrt((bh * bw) / r) / 32) * 32);
  return { height, width: Math.max(32, Math.round((height * r) / 32) * 32) };
}

const MAX_MANUAL_PROMPT = 10_000; // as the forms': room for any prompt the guides write, to edit it

/** The forms' manual prompt (manual_prompt: true): `prompt` is what the model gets, as it is, so the texts
 * that would be added to it are dropped. Null if the request has none. */
function checkManual(i) {
  if (i.manual_prompt !== true) return null;
  const prompt = String(i.prompt || "").trim();
  if (prompt.length > MAX_MANUAL_PROMPT) fail(400, `The manual prompt is too long (${MAX_MANUAL_PROMPT} characters at most).`);
  return { ...i, prompt, guide: undefined, audio_prompt: "", camera_prompt: "", technical_prompt: "" };
}

/** A guided prompt, {task, fields} (webapp/js/guides.js), checked; null for the user's own prompt. */
function checkGuide(i, files) {
  if (!i.guide) return null;
  const { task, fields } = i.guide;
  const problem = !fields || typeof fields !== "object" ? "Please fill in the guided prompt." : Guides.problem(task, fields, files);
  if (problem) fail(400, problem);
  return { task, fields: Guides.pick(task, fields, files) };
}

/** The camera (angle and framing, Guides.camera) and technical texts of both forms, checked: added to the prompt,
 * or to a guided prompt's description of the shot, when the job is made. */
function checkLook(i) {
  const camera = String(i.camera_prompt || "").trim();
  const technical = String(i.technical_prompt || "").trim();
  if (camera.length > 500) fail(400, "The camera prompt is too long (500 characters at most).");
  if (technical.length > 1000) fail(400, "The technical prompt is too long (1000 characters at most).");
  return { camera, technical };
}

const MAX_SEED = 2 ** 31 - 1; // as the forms' (webapp/js/common.js, SeedField)

/** The request's seed: the form's (random unless the user typed one), or a random one if none is sent
 * (pages loaded before the forms had it). Never left out: the endpoints' own default is always 42. */
function checkSeed(i) {
  if (i.seed == null) return crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
  if (!Number.isInteger(i.seed) || i.seed < 0 || i.seed > MAX_SEED) fail(400, `The seed must be a whole number from 0 to ${MAX_SEED}.`);
  return i.seed;
}

/** The endpoint's input from the form's, checked and limited to what the webapp offers.
 * imageUse: "reference", "frames" or null (nothing); see checkImages.
 * images: how many; withVideo: whether there is a reference video. */
function checkInput(i, imageUse, images, withVideo) {
  if (!i || typeof i !== "object") fail(400, "Missing the video's settings.");
  const manual = checkManual(i);
  if (manual) i = manual;
  const withImages = images > 0;
  const guide = checkGuide(i, { use: imageUse, images, video: withVideo });
  // With a guide, `prompt` is only what the user sees: the one for the model is written in create().
  const prompt = guide ? Guides.describe(guide.task, guide.fields) : String(i.prompt || "").trim();
  if (!prompt) fail(400, "Please write a prompt.");
  if (!guide && !manual && prompt.length > 2000) fail(400, "The prompt is too long (2000 characters at most).");
  const audio = String(i.audio_prompt || "").trim();
  if (audio.length > 500) fail(400, "The audio prompt is too long (500 characters at most).");
  const { camera, technical } = checkLook(i);
  if (!["turbo4", "turbo8", "full"].includes(i.quality)) fail(400, "Unknown quality.");
  if (!["landscape", "portrait", "square", "image", "video"].includes(i.aspect_ratio)) fail(400, "Unknown shape.");
  if (!withImages && i.aspect_ratio === "image") fail(400, "Without an image, please choose the video's shape.");
  if (!withVideo && i.aspect_ratio === "video") fail(400, "Without a reference video, please choose the video's shape.");
  // Another shape would leave black bars in every frame (docs/TESTS.md, round 3).
  if (imageUse === "frames" && i.aspect_ratio !== "image") fail(400, "With a first frame, the video takes that image's shape.");
  const input = { prompt, quality: i.quality, aspect_ratio: i.aspect_ratio, seed: checkSeed(i) };
  if (manual) input.manual_prompt = true;
  if (guide) input.guide = guide;
  if (audio) input.audio_prompt = audio;
  if (camera) input.camera_prompt = camera;
  if (technical) input.technical_prompt = technical;
  if (imageUse === "reference" && withImages) input.match_composition = i.match_composition !== false; // Ref2VA only
  const frames = i.frames == null ? DEFAULT_FRAMES : Number(i.frames);
  if (!FRAMES.includes(frames)) fail(400, "Unknown video length.");
  input.frames = frames;
  if (i.height != null || i.width != null) {
    // "Reference image's size": explicit dimensions, only with the image's own shape.
    const h = Number(i.height), w = Number(i.width);
    if (i.aspect_ratio !== "image") fail(400, "The image's own size needs the image's own shape.");
    if (!Number.isInteger(h) || !Number.isInteger(w) || h < 64 || w < 64 || h % 32 || w % 32)
      fail(400, "Height and width must be multiples of 32, at least 64.");
    if (h * w > MAX_PIXELS) fail(400, "That size is above the Large size.");
    if (Math.max(h, w) / Math.min(h, w) > MAX_ASPECT) fail(400, "That shape is more elongated than 3:1.");
    Object.assign(input, { height: h, width: w });
  } else {
    if (!["small", "medium", "large"].includes(i.size)) fail(400, "Unknown size.");
    input.size = i.size;
  }
  const max = maxFrames(input.quality, tier(input), withVideo);
  if (frames > max) fail(400, `That quality and size${withVideo ? ", with a reference video," : ""} allow videos up to ${Math.round(max / 24)} seconds.`);
  return input;
}

const MAX_IMAGES = 2;

/** The request's images: {imageUse, uploadIds, references}. 0 to 2 images, used as references or as
 * the first (and last) frame. Also takes one image as {upload_id, reference}, from pages loaded
 * before there could be two. */
function checkImages(body) {
  const uploadIds = body.upload_ids ?? (body.upload_id ? [body.upload_id] : []);
  const references = body.references ?? (body.reference ? [body.reference] : []);
  if (!Array.isArray(uploadIds) || !Array.isArray(references) || uploadIds.length !== references.length)
    fail(400, "The images are incomplete. Please choose them again.");
  if (uploadIds.length > MAX_IMAGES) fail(400, `${MAX_IMAGES} images at most.`);
  const imageUse = body.image_use ?? "reference";
  if (!["reference", "frames"].includes(imageUse)) fail(400, "Unknown use of the images.");
  return { imageUse: uploadIds.length ? imageUse : null, uploadIds: uploadIds.map(String),
           references: references.map(checkReference) };
}

/** The reference video: {uploadId, video} or null. One at most, only as a reference (Ref2VA). */
function checkVideo(body) {
  if (!body.video_upload_id) return null;
  if ((body.image_use ?? "reference") !== "reference") fail(400, "A reference video can't be used with a first or last frame.");
  const seconds = Number(body.reference_video?.seconds);
  if (!(seconds >= 0.9 && seconds < 60)) // trimmed for a 1 s video: 22 frames, 0.9 s
    fail(400, "The reference video must be at least 1 second long.");
  return { uploadId: String(body.video_upload_id), video: { ...checkReference(body.reference_video), seconds } };
}

function checkReference(r) {
  if (!r || typeof r !== "object") fail(400, "Missing the image's details.");
  const thumb = String(r.thumb || "");
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(thumb) || thumb.length > 100_000)
    fail(400, "Invalid thumbnail.");
  const width = Number(r.width), height = Number(r.height);
  if (!(width > 0 && height > 0 && width < 100_000 && height < 100_000)) fail(400, "Invalid image size.");
  return { name: String(r.name || "image").slice(0, 200), width, height, thumb };
}

// ---------------------------------------------------------------------------- images

const IMAGE_QUALITIES = ["turbo4", "full", "max"]; // Low, Medium and Max; the names users see: UI.IMAGE_QUALITY in webapp/js/common.js

/** Which model makes an image, by its quality, and what its endpoint is sent:
 *   turbo4 (Low) and full (Medium): image_generation/ (Wan 2.2 T2V-A14B), on RUNPOD_IMAGE_ENDPOINT_ID.
 *   max (Max): a frame of a 1 s video (22 frames, the fewest it makes) by the video model (MiniMax H3)
 *       at Full quality and the size chosen, on the FL2VA endpoint, as images are prompt-only. The
 *       worker returns frame IMAGE_STILL_FRAME (default 0, the first; -1 the last) as a png.
 * The sizes are the videos' (LANDSCAPE, above). Wan's endpoint has other ones under the same names, so
 * Small and Medium go to it as height and width. Large is its own: 1280x720 (or 960x960), as the
 * videos' 1344x768 is above its limit (image_generation/runpod/handler.py, MAX_PIXELS).
 * Both answer {image, encoding, meta}, so the rest (result, progress, refunds) is the same. */
export function imageJob(env, input, references = 0) {
  if (input.quality === "max") {
    const still = Number(env.IMAGE_STILL_FRAME ?? 0);
    const job = { ...input, quality: "full", frames: DEFAULT_FRAMES, still_frame: Number.isInteger(still) ? still : 0 };
    // With reference images: Ref2VA, which keeps who or what is in them. Without: FL2VA, from the
    // prompt alone. The prompt is the model's, written by createImage.
    if (references) return { endpoint: env.RUNPOD_ENDPOINT_ID, job };
    return { endpoint: env.RUNPOD_FL2VA_ENDPOINT_ID, job };
  }
  const { size, ...job } = input;
  if (size === "large") job.size = size;
  else {
    const [short, long] = LANDSCAPE[size];
    job.height = input.aspect_ratio === "portrait" ? long : short;
    job.width = input.aspect_ratio === "landscape" ? long : short;
  }
  return { endpoint: env.RUNPOD_IMAGE_ENDPOINT_ID, job };
}

/** POST /api/requests {media: "image", input: {prompt, quality, size, aspect_ratio, camera_prompt,
 * technical_prompt[, seed][, guide]}[, image_use: "reference", upload_ids, references]}: queues an image.
 * Reference images (1 or 2, uploaded as a video's)
 * only with Max; with them, a guided prompt (webapp/js/guides.js) can replace the user's own. Free ones (Low quality) need a confirmed email, and are limited per day (MAX_FREE_IMAGES_PER_DAY),
 * since they cost GPU time and nothing else limits them.
 * swap: true: a character swap with the texts the form writes. If its two images are the library's and
 * there is a saved result (swaps.js), that's what the user gets, free: it costs no GPU time, so it needs no
 * confirmed email and has its own count for the daily limit. free: true: the form showed it as free, so it's
 * refused, not charged, if the result is gone meanwhile. */
async function createImage(request, env, user, body) {
  let i = body.input;
  if (!i || typeof i !== "object") fail(400, "Missing the image's settings.");
  const manual = checkManual(i);
  if (manual) i = manual;
  const { uploadIds, references } = checkImages(body);
  const n = uploadIds.length;
  if (n && (body.image_use ?? "reference") !== "reference") fail(400, "Images can only be used as references.");
  if (i.guide && !n) fail(400, "Guided prompts need reference images.");
  const guide = checkGuide(i, { use: "reference", images: n, video: false, still: true });
  // With a guide, `prompt` is only what the user sees: the model's is written below.
  const prompt = guide ? Guides.describe(guide.task, guide.fields, true) : String(i.prompt || "").trim();
  if (!prompt) fail(400, "Please write a prompt.");
  if (!guide && !manual && prompt.length > 2000) fail(400, "The prompt is too long (2000 characters at most).");
  if (!IMAGE_QUALITIES.includes(i.quality)) fail(400, "Unknown quality.");
  if (!["small", "medium", "large"].includes(i.size)) fail(400, "Unknown size.");
  if (!["landscape", "portrait", "square"].includes(i.aspect_ratio)) fail(400, "Unknown shape.");
  if (n && i.quality !== "max") fail(400, "Reference images need AI MODEL 1 (high quality).");
  const { camera, technical } = checkLook(i);
  const input = { prompt, quality: i.quality, size: i.size, aspect_ratio: i.aspect_ratio, seed: checkSeed(i) };
  if (manual) input.manual_prompt = true;
  if (guide) input.guide = guide;
  if (camera) input.camera_prompt = camera;
  if (technical) input.technical_prompt = technical;
  const modelPrompt = Guides.modelPrompt({ prompt, manual: !!manual, guide, camera, technical, images: n, frames: DEFAULT_FRAMES });
  const saved = body.swap === true && guide?.task === "person" ? await savedFor(env, await takeUploads(env, user, uploadIds), i.aspect_ratio) : null;
  if (body.free === true && !saved) fail(409, "This image isn't free any more. Please check the price and press Generate again.");
  if (!saved) await checkPrompt(env, user, modelPrompt, "image");
  const { manual_prompt: _m, guide: _g, camera_prompt: _c, technical_prompt: _t, ...sent } = input; // the endpoints take one prompt
  const { endpoint, job } = imageJob(env, { ...sent, prompt: modelPrompt }, n);
  if (!endpoint && !saved) fail(503, "Images aren't available yet.");

  const cents = saved ? 0 : imagePriceCents(input);
  if (saved) await checkSavedToday(env, user);
  else if (!cents) {
    if (!user.verified_at) fail(403, "Please confirm your email to make free images. We sent you a link.");
    const today = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND media = 'image' AND created_at > ?
       AND COALESCE(json_extract(payment, '$.cents'), 0) = 0 AND saved_swap IS NULL`,
    ).bind(user.id, now() - 86400e3).first("n");
    if (today >= limit(env, "MAX_FREE_IMAGES_PER_DAY", 50))
      fail(429, "You've made a lot of free images today. Please try again tomorrow, or use a paid quality.");
  }
  if (!saved) await checkBusy(env);
  const ups = await takeUploads(env, user, uploadIds);
  await charge(env, user.id, cents, "image");
  const row = newRow(user, { media: "image", input, cents, endpoint, imageUse: ups.length ? "reference" : null, references, imageUps: ups });
  if (saved) {
    Object.assign(row, { runpod_endpoint: null, saved_swap: saved.id }); // no endpoint: it says nothing of its servers
    await insert(env, row, ups);
    await giveSaved(env, row, saved);
    return json(await toApi(env, row));
  }
  await insertAndRun(env, request, row, endpoint, async () => (ups.length
    ? { ...job, images: await Promise.all(ups.map((up) => fileLink(env, request, up.key))) } : job), ups);
  return json(await toApi(env, row));
}

/** Saved results, images (swaps.js) and videos (saved-videos.js) together, are free but limited per day too. */
async function checkSavedToday(env, user) {
  const today = await env.DB.prepare("SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND created_at > ? AND (saved_swap IS NOT NULL OR saved_video IS NOT NULL)")
    .bind(user.id, now() - 86400e3).first("n");
  if (today >= limit(env, "MAX_FREE_IMAGES_PER_DAY", 50)) fail(429, "You've made a lot of free images and videos today. Please try again tomorrow.");
}

/** POST /api/requests {free: true, image_use: "frames", upload_ids, references}: a video from a first frame
 * that has a saved one (saved-videos.js), as the form says when its settings and texts are all its own.
 * Refused, not charged, if there is none (any more). */
async function createSavedVideo(env, user, body) {
  const { imageUse, uploadIds, references } = checkImages(body);
  const ups = await takeUploads(env, user, uploadIds);
  const saved = imageUse === "frames" && ups.length === 1 && !body.video_upload_id ? await savedVideoFor(env, ups[0]) : null;
  if (!saved) fail(409, "This video isn't free any more. Please check the price and press Generate again.");
  await checkSavedToday(env, user);
  // What the form has chosen, for the details; the length is the video's.
  const input = { prompt: Guides.find("animate").title, quality: "full", size: "small", aspect_ratio: "image", frames: Math.round(saved.seconds * 24) };
  const row = newRow(user, { media: "video", input, cents: 0, endpoint: null, imageUse, references, imageUps: ups });
  row.saved_video = saved.id;
  await insert(env, row, ups);
  await giveSaved(env, row, saved);
  return json(await toApi(env, row));
}

/** Completes a request with a saved result: a copy, so that it's deleted with the request, and stays if the
 * admins remove theirs. */
async function giveSaved(env, row, saved) {
  try {
    const obj = await env.BUCKET.get(saved.key);
    if (!obj) throw new Error(`${saved.key} isn't in the bucket`);
    const isVideo = mediaOf(row) === "video";
    const key = isVideo ? `videos/${row.id}.mp4` : `images/${row.id}.png`;
    await env.BUCKET.put(key, obj.body, { httpMetadata: { contentType: isVideo ? "video/mp4" : "image/png" } });
    const t = now();
    await save(env, row, { status: "completed", progress: 1, started_at: row.created_at, finished_at: t, video_key: key,
      output: JSON.stringify({ width: saved.width, height: saved.height, ...(isVideo && { frames: JSON.parse(row.input).frames, seconds: saved.seconds }) }) });
  } catch (e) {
    await logError(env, "generation", `Couldn't give a saved ${mediaOf(row)}: ${e.message || e}`, { user_id: row.user_id, request: row.id });
    await save(env, row, { status: "failed", finished_at: now(), error: `We couldn't make this ${mediaOf(row)}. Please try again.` });
  }
}

async function checkBusy(env) {
  const busy = await env.DB.prepare("SELECT COUNT(*) AS n FROM requests WHERE status IN ('queued', 'running')").first("n");
  if (busy >= limit(env, "MAX_QUEUE", 30)) fail(503, "We're very busy right now. Please try again in a few minutes.");
}

function newRow(user, { media, input, cents, endpoint, imageUse, references, imageUps = [], videoUp = null, refVideo = null }) {
  return {
    id: newId("r_"), user_id: user.id, created_at: now(), started_at: null, finished_at: null,
    status: "queued", progress: 0, stage: null, step: null, steps: null, error: null,
    input: JSON.stringify(input), reference: JSON.stringify(references), image_use: imageUse, output: null,
    payment: JSON.stringify({ amount: cents / 100, cents, method: "credit" }),
    upload_key: imageUps[0]?.key ?? null, upload_key_2: imageUps[1]?.key ?? null,
    upload_key_video: videoUp?.key ?? null, reference_video: refVideo && JSON.stringify(refVideo.video),
    runpod_endpoint: endpoint, runpod_job_id: null, video_key: null, checked_at: null, deleted_at: null, media,
  };
}

/** Saves a new request, its price already taken. If that fails the price goes back. */
async function insert(env, row, ups) {
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO requests (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
        .bind(...Object.values(row)),
      ...ups.map((up) => env.DB.prepare("UPDATE uploads SET used = 1 WHERE id = ?").bind(up.id)),
      // The library images it uses: for the admin dashboard (admin.js). Gone from the library meanwhile: nothing.
      ...ups.filter((up) => up.library_id).map((up) =>
        env.DB.prepare("UPDATE library SET uses = uses + 1, last_used_at = ? WHERE id = ?").bind(row.created_at, up.library_id)),
    ]);
  } catch (e) {
    const { cents } = JSON.parse(row.payment);
    if (cents) await env.DB.prepare("UPDATE users SET credit_cents = credit_cents + ? WHERE id = ?").bind(cents, row.user_id).run();
    throw e;
  }
}

/** Saves a new request and sends its job: makeJob() returns the endpoint's input. If sending fails the
 * request fails, and save() refunds it. */
async function insertAndRun(env, request, row, endpoint, makeJob, ups) {
  await insert(env, row, ups);
  try {
    const webhook = `${origin(env, request)}/api/runpod/webhook/${row.id}?sig=${await sign(env, `webhook:${row.id}`)}`;
    const jobId = await runJob(env, endpoint, await makeJob(), webhook);
    await save(env, row, { runpod_job_id: jobId, checked_at: now() });
  } catch (e) {
    await logError(env, "generation", `Couldn't send the job to RunPod: ${e.message || e}`, { user_id: row.user_id, request: row.id, endpoint });
    await save(env, row, { status: "failed", finished_at: now(), error: `We couldn't start this ${mediaOf(row)}. Please try again.` });
  }
}

/** The user's unused uploads for these image ids (and the reference video's), checked: images first. */
async function takeUploads(env, user, uploadIds, videoId = null) {
  const ups = [];
  for (const id of [...uploadIds, ...(videoId ? [videoId] : [])]) {
    const up = await env.DB.prepare("SELECT * FROM uploads WHERE id = ? AND user_id = ?").bind(id, user.id).first();
    if (up && (up.content_type === VIDEO_TYPE) !== (ups.length === uploadIds.length)) fail(400, "That file is of the wrong kind.");
    if (!up) fail(400, "An upload was not found. Please choose the file again.");
    if (up.used || ups.some((u) => u.id === up.id)) fail(400, "That upload was already used. Please choose the file again.");
    ups.push(up);
  }
  return ups;
}

// ---------------------------------------------------------------------------- videos

/** POST /api/requests {input, image_use, upload_ids, references, video_upload_id, reference_video}:
 * queues a video (checkImages, checkVideo); with {media: "image", input}, an image (createImage). */
export async function create(request, env) {
  const user = await requireUser(request, env);
  const body = await readJson(request);
  if (body.media === "image") return createImage(request, env, user, body);
  if (body.free === true) return createSavedVideo(env, user, body);
  const { imageUse: use, uploadIds, references } = checkImages(body);
  const refVideo = checkVideo(body);
  const imageUse = refVideo ? "reference" : use;
  const input = checkInput(body.input, imageUse, uploadIds.length, !!refVideo);
  const endpoint = endpointFor(env, imageUse);
  if (!endpoint) fail(503, "Videos without a reference image aren't available yet.");
  const { manual_prompt, audio_prompt, camera_prompt, technical_prompt, guide, ...sent } = input; // the endpoint takes one prompt
  const modelPrompt = Guides.modelPrompt({ prompt: input.prompt, manual: manual_prompt, guide, camera: camera_prompt, technical: technical_prompt,
    audio: audio_prompt, images: uploadIds.length, video: !!refVideo, frames: input.frames });
  await checkPrompt(env, user, modelPrompt, "video");

  await checkBusy(env);

  const ups = await takeUploads(env, user, uploadIds, refVideo?.uploadId);
  const imageUps = ups.slice(0, uploadIds.length);
  const videoUp = ups[uploadIds.length];

  // The price comes out of the user's credit now; failed or cancelled-while-queued videos give it back.
  const cents = priceCents(input);
  await charge(env, user.id, cents);
  const row = newRow(user, { media: "video", input, cents, endpoint, imageUse, references, imageUps, videoUp, refVideo });
  await insertAndRun(env, request, row, endpoint, async () => {
    const job = { ...sent, prompt: modelPrompt };
    if (job.aspect_ratio === "video") {
      Object.assign(job, dimsLike(job.size, refVideo.video));
      delete job.aspect_ratio;
    }
    if (imageUps.length) job.images = await Promise.all(imageUps.map((up) => fileLink(env, request, up.key)));
    if (videoUp) Object.assign(job, { video: await fileLink(env, request, videoUp.key), ref_video_short_edge: REF_VIDEO_SHORT_EDGE });
    return job;
  }, ups);
  return json(await toApi(env, row));
}

// ---------------------------------------------------------------------------- reading

/** The request as the pages see it (webapp/js/api.js, top). */
async function toApi(env, row, positions, starting) {
  if (row.status === "queued" && !positions) positions = await queuePositions(env);
  const parse = (s) => (s ? JSON.parse(s) : null);
  const ref = parse(row.reference);
  const input = parse(row.input);
  const references = Array.isArray(ref) ? ref : ref?.thumb ? [ref] : []; // one object before migration 0004
  return {
    id: row.id, media: mediaOf(row), created_at: row.created_at, started_at: row.started_at, finished_at: row.finished_at,
    status: row.status, queue_position: row.status === "queued" ? positions?.get(row.id) ?? null : null,
    server_starting: row.status === "queued" && !!starting?.has(endpointOf(env, row)),
    progress: row.progress, stage: row.stage, step: row.step, steps: row.steps, error: row.error,
    // Read from the input, so it's erased with the prompt (purge).
    input, description: Guides.targetScene(input), references, reference_video: parse(row.reference_video),
    image_use: references.length || row.reference_video ? row.image_use || "reference" : null,
    payment: parse(row.payment), output: parse(row.output),
    ...(row.saved_swap && { swap: row.saved_swap }), // it may have a saved video, free
    expires_at: row.finished_at && !ACTIVE.has(row.status) ? row.finished_at + keepMs(env) : null,
  };
}

/** Each queued request's place in its endpoint's queue, among all users' (as RunPod runs them, oldest first). */
async function queuePositions(env) {
  const { results } = await env.DB.prepare("SELECT id, runpod_endpoint FROM requests WHERE status = 'queued' ORDER BY created_at").all();
  const counts = {};
  return new Map(results.map((r) => {
    const e = endpointOf(env, r);
    return [r.id, (counts[e] = (counts[e] || 0) + 1)];
  }));
}

/** The endpoints, among those of these queued requests, that are starting a server (4 to 9 minutes:
 * the models load before the first job): jobs have waited longer than a server that is up takes,
 * and RunPod is generating nothing there. */
async function startingEndpoints(env, queued) {
  const starting = new Set();
  for (const e of new Set(queued.map((r) => endpointOf(env, r)))) {
    const oldest = Math.min(...queued.filter((r) => endpointOf(env, r) === e).map((r) => r.created_at));
    // Between two jobs nothing is in progress for a moment: count from the last one's end.
    const ended = await env.DB.prepare(
      "SELECT MAX(finished_at) AS t FROM requests WHERE runpod_endpoint = ? AND started_at IS NOT NULL",
    ).bind(e).first("t");
    if (now() - Math.max(oldest, ended || 0) > WARM_START_MS && (await jobsInProgress(env, e)) === 0) starting.add(e);
  }
  return starting;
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
  const starting = await startingEndpoints(env, rows.filter((r) => r.status === "queued" && r.runpod_job_id));
  const shown = activeOnly ? rows.filter((r) => ACTIVE.has(r.status)) : rows;
  return json(await Promise.all(shown.map((r) => toApi(env, r, positions, starting))));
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
  if (row.runpod_job_id) await cancelJob(env, row);
  await save(env, row, { status: "cancelled", finished_at: now(), stage: null });
  return json(await toApi(env, row));
}

/** DELETE /api/requests/:id: hides the request and deletes its files. Its row stays two
 * more days (deleted_at), then the cron erases it. */
export async function remove(request, env, id) {
  const row = await ownRequest(request, env, id);
  const t = now();
  if (ACTIVE.has(row.status)) {
    if (row.runpod_job_id) await cancelJob(env, row);
    await save(env, row, { status: "cancelled", finished_at: t, stage: null });
  }
  await purge(env, [row], t);
  return json({ ok: true });
}

/** Everything a request may have in the bucket. */
export const filesOf = (r) => [r.upload_key, r.upload_key_2, r.upload_key_video, r.video_key, ...jobFiles(r.runpod_job_id)].filter(Boolean);
const jobFiles = (jobId) => (jobId ? [`${jobId}/video.mp4`, `${jobId}/preview.png`, `images/${jobId}/image.png`, `${jobId}/image.png`] : []);

/** Deletes finished requests' files and prompt, and hides them. What is left of the row (settings,
 * price, dates) is erased two days later by the cron (deleted_at). */
async function purge(env, rows, t) {
  const unique = [...new Set(rows.flatMap(filesOf))];
  if (unique.length) await env.BUCKET.delete(unique);
  for (const r of rows) {
    for (const key of [r.upload_key, r.upload_key_2, r.upload_key_video])
      if (key) await env.DB.prepare("DELETE FROM uploads WHERE key = ?").bind(key).run();
    await save(env, r, { deleted_at: t, video_key: null, upload_key: null, upload_key_2: null, upload_key_video: null,
      reference: "[]", reference_video: null, input: JSON.stringify({ ...JSON.parse(r.input), prompt: "", audio_prompt: undefined, camera_prompt: undefined, technical_prompt: undefined, guide: undefined }), error: null });
  }
}

/** GET /api/requests/:id/video (or /image): the mp4 or png, to its owner only. ?inline=1: to show
 * it in the page rather than download it. */
export async function video(request, env, id) {
  const row = await ownRequest(request, env, id);
  const media = mediaOf(row);
  if (row.status !== "completed" || !row.video_key) fail(404, `This ${media} isn't ready.`);
  const obj = await env.BUCKET.get(row.video_key);
  if (!obj) fail(404, `This ${media} is no longer stored.`);
  const [type, ext] = media === "image" ? ["image/png", "png"] : ["video/mp4", "mp4"];
  const inline = new URL(request.url).searchParams.get("inline") === "1";
  return new Response(obj.body, {
    headers: { "content-type": type, "content-length": String(obj.size),
               "content-disposition": `${inline ? "inline" : "attachment"}; filename="natural_${row.id}.${ext}"`,
               "cache-control": "private, max-age=3600" },
  });
}

// ---------------------------------------------------------------------------- RunPod's webhook

/** POST /api/runpod/webhook/:id?sig=: RunPod calls it when the job ends, with the job's state. */
export async function webhook(request, env, id) {
  if (!(await verify(env, `webhook:${id}`, new URL(request.url).searchParams.get("sig")))) fail(403, "Bad signature.");
  const job = await request.json().catch(() => null);
  const row = await env.DB.prepare("SELECT * FROM requests WHERE id = ?").bind(id).first();
  // The request was removed, or its account deleted, too late to stop the job: the video it has just
  // uploaded isn't anyone's.
  if (!row || row.deleted_at) {
    if (/^[\w-]+$/.test(job?.id || "")) await env.BUCKET.delete(jobFiles(job.id));
  } else if (job && job.id === row.runpod_job_id) await applyJob(env, row, job);
  // Else a job that isn't this request's: nothing to do (200, so RunPod doesn't retry).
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
  for (const r of unsent) {
    await logError(env, "generation", "Created but never sent to RunPod (the Worker stopped in between)", { user_id: r.user_id, request: r.id });
    await save(env, r, { status: "failed", finished_at: t, error: `We couldn't start this ${mediaOf(r)}. Please try again.` });
  }

  // Images uploaded but never used, after a day.
  const { results: old } = await env.DB.prepare("SELECT id, key FROM uploads WHERE used = 0 AND created_at < ? LIMIT 100")
    .bind(t - 86400e3).all();
  if (old.length) {
    await env.BUCKET.delete(old.map((u) => u.key));
    await env.DB.batch(old.map((u) => env.DB.prepare("DELETE FROM uploads WHERE id = ?").bind(u.id)));
  }
  // Finished requests, 24 hours after they finished (keepMs): video or image, uploads and request removed.
  const { results: expired } = await env.DB.prepare(
    `SELECT * FROM requests WHERE status IN ('completed', 'failed', 'cancelled') AND deleted_at IS NULL
     AND finished_at < ? ORDER BY finished_at LIMIT 50`,
  ).bind(t - keepMs(env)).all();
  if (expired.length) await purge(env, expired, t);

  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(t).run();
  // Kept at least a day: they are counted to limit how many emails are sent (email.js).
  await env.DB.prepare("DELETE FROM email_tokens WHERE expires_at < ? AND created_at < ?").bind(t, t - 86400e3).run();
  await archiveRequests(env, t - 2 * 86400e3);
  await pruneErrors(env, t);
  await pruneVisitors(env, t);
  await reconcile(env).catch((e) => logError(env, "payment", `The pending purchases check failed: ${e.message || e}`));
}
