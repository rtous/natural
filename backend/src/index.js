// The NaturalAI backend (README.md). Static pages come from ../webapp; this answers /api/*.

import { me, signIn, signOut, signUp } from "./auth.js";
import { cancel, create, cron, file, list, remove, upload, video, webhook } from "./requests.js";
import { checkout as creditCheckout, packs as creditPacks, webhook as stripeWebhook } from "./stripe.js";
import { HttpError, json } from "./util.js";

const ID = "([\\w-]+)";
const ROUTES = [
  ["POST", "/api/auth/signup", signUp],
  ["POST", "/api/auth/signin", signIn],
  ["POST", "/api/auth/signout", signOut],
  ["GET", "/api/auth/me", me],
  ["PUT", "/api/uploads", upload],
  ["GET", "/api/requests", list],
  ["POST", "/api/requests", create],
  ["POST", `/api/requests/${ID}/cancel`, cancel],
  ["DELETE", `/api/requests/${ID}`, remove],
  ["GET", `/api/requests/${ID}/video`, video],
  ["GET", "/api/files/(uploads/[\\w-]+\\.(?:jpg|png|webp))", file],
  ["POST", `/api/runpod/webhook/${ID}`, webhook],
  ["GET", "/api/credit/packs", creditPacks],
  ["POST", "/api/credit/checkout", creditCheckout],
  ["POST", "/api/stripe/webhook", stripeWebhook],
  // Payments come later (Stripe); the webapp hides them meanwhile.
  ["POST", "/api/checkout", () => json({ error: "Payments aren't available yet." }, 501)],
  ["POST", "/api/billing/subscribe", () => json({ error: "Payments aren't available yet." }, 501)],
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
        if (method === request.method) return await fn(request, env, ...m.slice(1));
      }
      return json({ error: pathFound ? "Method not allowed." : "Not found." }, pathFound ? 405 : 404);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(`${request.method} ${pathname}: ${e.stack || e}`);
      return json({ error: "Something went wrong on our side. Please try again." }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(cron(env));
  },
};
