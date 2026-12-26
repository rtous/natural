// The NaturalAI backend (README.md). Static pages come from ../webapp; this answers /api/*.

import { deleteAccount } from "./account.js";
import { stats as adminStats } from "./admin.js";
import { confirm, forgot, me, resend, reset, sessionUser, signIn, signOut, signUp } from "./auth.js";
import { describePicture, suggest as librarySuggest } from "./describe.js";
import { browserError, logError } from "./errors.js";
import { add as libraryAdd, image as libraryImage, list as libraryList, remove as libraryRemove, update as libraryUpdate } from "./library.js";
import { cancel, copyUpload, create, cron, file, list, remove, upload, video, webhook } from "./requests.js";
import { get as settingsGet, update as settingsUpdate, uploadsScript } from "./settings.js";
import { combinations as swapCombinations, image as swapImage, list as swapList, put as swapPut, remove as swapRemove } from "./swaps.js";
import { list as videoList, put as videoPut, remove as videoRemove, video as savedVideo } from "./saved-videos.js";
import { checkout as creditCheckout, packs as creditPacks, webhook as stripeWebhook } from "./stripe.js";
import { HttpError, json } from "./util.js";
import { visit } from "./visits.js";

const ID = "([\\w-]+)";
const ROUTES = [
  ["POST", "/api/auth/signup", signUp],
  ["POST", "/api/auth/signin", signIn],
  ["POST", "/api/auth/signout", signOut],
  ["GET", "/api/auth/me", me],
  ["POST", "/api/auth/confirm", confirm],
  ["POST", "/api/auth/resend", resend],
  ["POST", "/api/auth/forgot", forgot],
  ["POST", "/api/auth/reset", reset],
  ["DELETE", "/api/account", deleteAccount],
  ["PUT", "/api/uploads", upload],
  ["POST", "/api/uploads", copyUpload],
  ["GET", "/api/uploads\\.js", uploadsScript],
  ["GET", "/api/requests", list],
  ["POST", "/api/requests", create],
  ["POST", `/api/requests/${ID}/cancel`, cancel],
  ["DELETE", `/api/requests/${ID}`, remove],
  ["GET", `/api/requests/${ID}/video`, video],
  ["GET", `/api/requests/${ID}/image`, video],
  ["GET", "/api/files/(uploads/[\\w-]+\\.(?:jpg|png|webp|mp4))", file],
  ["POST", `/api/runpod/webhook/${ID}`, webhook],
  ["GET", "/api/credit/packs", creditPacks],
  ["POST", "/api/credit/checkout", creditCheckout],
  ["GET", "/api/library", libraryList],
  ["POST", "/api/library", libraryAdd],
  ["PATCH", `/api/library/${ID}`, libraryUpdate],
  ["DELETE", `/api/library/${ID}`, libraryRemove],
  ["POST", `/api/library/${ID}/describe`, librarySuggest],
  ["GET", `/api/library/${ID}/(image|thumb)`, libraryImage],
  ["POST", "/api/describe", describePicture],
  ["POST", "/api/stripe/webhook", stripeWebhook],
  ["GET", "/api/admin/stats", adminStats],
  ["GET", "/api/swaps", swapCombinations],
  ["GET", `/api/swaps/${ID}/(image|thumb)`, swapImage],
  ["GET", "/api/videos", videoList],
  ["GET", `/api/videos/${ID}/video`, savedVideo],
  ["POST", "/api/admin/videos", videoPut],
  ["DELETE", `/api/admin/videos/${ID}`, videoRemove],
  ["GET", "/api/admin/swaps", swapList],
  ["POST", "/api/admin/swaps", swapPut],
  ["DELETE", `/api/admin/swaps/${ID}`, swapRemove],
  ["GET", "/api/settings", settingsGet],
  ["PATCH", "/api/settings", settingsUpdate],
  ["POST", "/api/errors", browserError],
  ["POST", "/api/visit", visit],
].map(([method, path, fn]) => [method, new RegExp(`^${path}$`), fn]);

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    try {
      let pathFound = false;
      for (const [method, re, fn] of ROUTES) {
        const m = pathname.match(re);
        if (!m) continue;
        pathFound = true;
        if (method === request.method) return await fn(request, env, ...m.slice(1), ctx);
      }
      return json({ error: pathFound ? "Method not allowed." : "Not found." }, pathFound ? 405 : 404);
    } catch (e) {
      const known = e instanceof HttpError;
      // Into the admin's error log: crashes, and the 5xx a user was shown (busy, email or payment
      // service down...), unless the code that failed logged it already with more detail.
      if (!known || (e.status >= 500 && !e.logged)) {
        const user = await sessionUser(request, env).catch(() => null);
        const source = /^\/api\/(credit|stripe)\//.test(pathname) ? "payment" : "server";
        await logError(env, source, known ? e.message : String(e.stack || e).slice(0, 1000),
          { user_id: user?.id ?? null, route: `${request.method} ${pathname}`, status: known ? e.status : 500 });
      }
      if (known) return json({ error: e.message }, e.status);
      return json({ error: "Something went wrong on our side. Please try again." }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(cron(env));
  },
};
