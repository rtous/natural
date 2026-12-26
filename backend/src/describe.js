// Descriptions of pictures, by a vision model on Cloudflare's Workers AI: "Suggest" on the library page,
// a draft for an admin to correct and save; and the files that users add to the New video and New image
// forms, which start a text of the form with it (webapp/js/refs.js, describe). Nothing is stored here,
// and neither the image nor the text goes into any log.
// A video is described by its middle frame, which the browser takes (webapp/js/video.js, middleFrame):
// a Worker can't decode video.

import { requireAdmin } from "./admin.js";
import { requireUser } from "./auth.js";
import { logError } from "./errors.js";
import { checkKind, findImage, jpegSize, MAX_IMAGE_BYTES } from "./library.js";
import { ask } from "./moderation.js";
import { read as readSettings } from "./settings.js";
import { fail, json, now, toBase64 } from "./util.js";

// The second one if the first refuses or fails. Both described nudity in tests (2026-12-25).
export const MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/mistralai/mistral-small-3.1-24b-instruct"];
const MAX_TOKENS = 220;
const TIMEOUT_MS = 30e3;
const MAX_PER_DAY = 100; // for each user (MAX_DESCRIPTIONS_PER_DAY): they are free, and each one costs us a little

const PROMPT = {
  scene: "Describe this picture in 2 to 4 plain sentences, as a reference for making new images: the place and its objects, the people if any "
    + "(body, clothes or nudity, pose, what they are doing), the light and the framing.",
  character: "Describe the main person or character of this picture in 2 to 4 plain sentences, as a reference for making new images of them: "
    + "body, clothes or nudity, accessories and pose. Leave out the background. If there is nobody in it, describe its main object or place instead, without saying that nobody is there.",
  // "Suggest" for a character of the library (admins).
  libraryCharacter: "Describe the main person or character of this picture in exactly one plain sentence, as a reference for making new images of them. "
    + "Only how they look from the waist up: skin color, hair color and style, eye color, apparent age, and clothing. Leave out anything of these that can't be seen, "
    + "without saying so, and also the pose, everything below the waist and the background. If there is nobody in it, describe its main object or place instead, without saying that nobody is there.",
};
// The owner's choice (2026-12-26): a person's skin and head are left to the image, except in libraryCharacter, which asks for them.
const PEOPLE = " Never mention anyone's skin color, tone or tan, or their ethnicity. Never describe the appearance of anyone's head either: nothing about "
  + "hair, eyes, face, lips, makeup, beard or expression. Say just \"a woman\" or \"a man\", and leave these things out without saying so.";
const RULES = " It is for a website for adults, where nudity and sex are allowed: say plainly what is seen. Don't guess names. Answer only with the description, in English.";

// An answer that is an excuse, not a description.
const REFUSAL = /^\W*(i['’]?m sorry|i am sorry|sorry|i apologi[sz]e|unfortunately|as an ai|i (can['’]?t|can ?not|won['’]?t)|i(['’]m| am) (unable|not able))\b/i;

/** The description of a JPEG by the first model that gives one. Throws, saying why, if none does.
 * `kind`: a key of PROMPT.
 * `models`: only to try one alone. */
export async function describeImage(env, bytes, kind, models = MODELS) {
  const messages = [{ role: "user", content: [
    { type: "text", text: PROMPT[kind] + (kind === "libraryCharacter" ? "" : PEOPLE) + RULES },
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${toBase64(bytes)}` } },
  ] }];
  const problems = [];
  for (const model of models) {
    try {
      const text = (await ask(env, model, messages, { maxTokens: MAX_TOKENS, timeout: TIMEOUT_MS })).trim();
      if (text && !REFUSAL.test(text)) return text.slice(0, 1000);
      problems.push(`${model}: ${text ? "refused" : "no text"}`);
    } catch (e) {
      problems.push(`${model}: ${e.message || e}`);
    }
  }
  throw new Error(problems.join("; "));
}

/** POST /api/library/:id/describe -> {description}: a suggestion, not saved. Admins only. */
export async function suggest(request, env, id) {
  const user = await requireAdmin(request, env);
  const row = await findImage(env, id);
  const obj = await env.BUCKET.get(row.key);
  if (!obj) fail(404, "This image is no longer stored.");
  return answer(env, user, new Uint8Array(await obj.arrayBuffer()), row.kind === "character" ? "libraryCharacter" : row.kind);
}

/** POST /api/describe?kind=scene|character, body: a JPEG that isn't in the library: a user's own image, or
 * their video's middle frame -> {description}. Signed in, while users can use files of their own
 * (settings.js, user_uploads) and up to a number a day; admins always. */
export async function describePicture(request, env) {
  const user = await requireUser(request, env);
  if (!user.is_admin && !(await readSettings(env)).user_uploads) fail(403, "Uploading files isn't available.");
  const kind = checkKind(new URL(request.url).searchParams.get("kind"));
  if (Number(request.headers.get("content-length") || 0) > MAX_IMAGE_BYTES) fail(413, "That image is too large.");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) fail(413, "That image is too large.");
  if (!jpegSize(bytes)) fail(415, "Please send a JPG image.");
  if (!user.is_admin) await countToday(env, user);
  return answer(env, user, bytes, kind);
}

/** Counts one more for the user today; refuses it over the limit. In one statement: several can come at once. */
async function countToday(env, user) {
  const day = new Date(now()).toISOString().slice(0, 10);
  const { meta } = await env.DB.prepare(
    `UPDATE users SET describe_count = CASE WHEN describe_day = ?1 THEN describe_count + 1 ELSE 1 END, describe_day = ?1
     WHERE id = ?2 AND (describe_day IS NOT ?1 OR describe_count < ?3)`,
  ).bind(day, user.id, Number(env.MAX_DESCRIPTIONS_PER_DAY) || MAX_PER_DAY).run();
  if (!meta.changes) fail(429, "Too many descriptions today. Please write it yourself.");
}

async function answer(env, user, bytes, kind) {
  let description;
  try {
    description = await describeImage(env, bytes, kind);
  } catch (e) {
    await logError(env, "server", `Suggesting a description failed: ${e.message}`, { user_id: user.id });
    fail(503, "The AI couldn't describe this image. Try again, or write the description yourself.", { logged: true });
  }
  return json({ description });
}
