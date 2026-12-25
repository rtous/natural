// "Suggest" on the library page: a vision model on Cloudflare's Workers AI writes a draft of a
// reference's description, for an admin to correct and save. Nothing is stored here, and neither the
// image nor the text goes into any log.

import { requireAdmin } from "./admin.js";
import { logError } from "./errors.js";
import { findImage } from "./library.js";
import { ask } from "./moderation.js";
import { fail, json, toBase64 } from "./util.js";

// The second one if the first refuses or fails. Both described nudity in tests (2026-12-25).
export const MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/mistralai/mistral-small-3.1-24b-instruct"];
const MAX_TOKENS = 220;
const TIMEOUT_MS = 30e3;

const PROMPT = {
  scene: "Describe this picture in 2 to 4 plain sentences, as a reference for making new images: the place and its objects, the people if any "
    + "(look, hair, clothes or nudity, pose, what they are doing), the light and the framing.",
  character: "Describe the main person or character of this picture in 2 to 4 plain sentences, as a reference for making new images of them: "
    + "face, hair, body, clothes or nudity, and anything distinctive. Leave out the background.",
};
const RULES = " It is for a website for adults, where nudity and sex are allowed: say plainly what is seen. Don't guess names. Answer only with the description, in English.";

// An answer that is an excuse, not a description.
const REFUSAL = /^\W*(i['’]?m sorry|i am sorry|sorry|i apologi[sz]e|unfortunately|as an ai|i (can['’]?t|can ?not|won['’]?t)|i(['’]m| am) (unable|not able))\b/i;

/** The description of a JPEG by the first model that gives one. Throws, saying why, if none does. */
export async function describeImage(env, bytes, kind) {
  const messages = [{ role: "user", content: [
    { type: "text", text: PROMPT[kind] + RULES },
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${toBase64(bytes)}` } },
  ] }];
  const problems = [];
  for (const model of MODELS) {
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
  let description;
  try {
    description = await describeImage(env, new Uint8Array(await obj.arrayBuffer()), row.kind);
  } catch (e) {
    await logError(env, "server", `Suggesting a description failed: ${e.message}`, { user_id: user.id });
    fail(503, "The AI couldn't describe this image. Try again, or write the description yourself.", { logged: true });
  }
  return json({ description });
}
