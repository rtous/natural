// Buying credit with Stripe Checkout. The user picks a pack; we create a Checkout session and send
// them to Stripe's page; Stripe calls our webhook when the payment is done, and the credit is added
// then (once per session, however many times Stripe sends the event). No card data reaches us.
//
// Secrets (README.md, Payments): STRIPE_SECRET_KEY (sk_test_... in the sandbox), and
// STRIPE_WEBHOOK_SECRET (whsec_..., from the webhook endpoint in Stripe's dashboard).
// STRIPE_API_BASE can point the API calls elsewhere (the tests' fake Stripe).

import { requireUser } from "./auth.js";
import { fail, json, now, origin, readJson } from "./util.js";

/** The packs offered: price and credit in cents. The webapp lists them from GET /api/credit/packs. */
export const PACKS = {
  p10: { amount_cents: 10_00, credit_cents: 10_00 },
  p25: { amount_cents: 25_00, credit_cents: 25_00 },
  p50: { amount_cents: 50_00, credit_cents: 50_00 },
};

const SIGNATURE_TOLERANCE_S = 300;  // as Stripe's libraries: reject webhook events older than 5 min

/** GET /api/credit/packs */
export function packs(request, env) {
  return json({
    enabled: !!env.STRIPE_SECRET_KEY,
    test_mode: /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY || ""),
    packs: Object.entries(PACKS).map(([id, p]) => ({ id, ...p })),
  });
}

/** Form-encodes an object the way Stripe's API wants nested parameters (a[b][0][c]=...). */
function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

// Managed Payments (Stripe as merchant of record: it charges and pays the VAT) needs 2025-03-31.basil or later.
const STRIPE_VERSION = "2025-03-31.basil";
// The product's tax code, required by Managed Payments: AI tools hosted by the provider, personal use.
const TAX_CODE = "txcd_10105001";

async function stripeApi(env, method, path, params) {
  const res = await fetch(`${env.STRIPE_API_BASE || "https://api.stripe.com"}/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "content-type": "application/x-www-form-urlencoded",
               "stripe-version": STRIPE_VERSION },
    body: params && form(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Stripe ${path} answered ${res.status}: ${data.error?.message || JSON.stringify(data).slice(0, 300)}`);
  return data;
}

/** POST /api/credit/checkout {pack, back}: creates a Checkout session; returns {url} to send the user to.
 * back "image": Stripe returns to the New image page, else to New video. */
export async function checkout(request, env) {
  const user = await requireUser(request, env);
  if (!env.STRIPE_SECRET_KEY) fail(501, "Buying credit isn't available yet.");
  const { pack, back } = await readJson(request);
  const p = PACKS[pack];
  if (!p) fail(400, "Unknown credit pack.");

  const base = origin(env, request);
  const page = back === "image" ? "new-image.html" : "new.html";
  let session;
  try {
    session = await stripeApi(env, "POST", "checkout/sessions", {
      mode: "payment",
      line_items: [{
        quantity: 1,
        // tax_behavior inclusive: the pack's price is what the buyer pays, VAT included (as refunds.html says).
        price_data: { currency: "usd", unit_amount: p.amount_cents, tax_behavior: "inclusive",
                      product_data: { name: `Mandy Videos credit: $${p.credit_cents / 100}`, tax_code: TAX_CODE } },
      }],
      managed_payments: { enabled: true },
      customer_email: user.email,
      client_reference_id: user.id,
      metadata: { user_id: user.id, pack, credit_cents: p.credit_cents },
      success_url: `${base}/${page}?credit=paid`,
      cancel_url: `${base}/${page}?credit=cancelled`,
    });
  } catch (e) {
    console.error(e.stack || e);
    fail(502, "Couldn't reach the payment service. Please try again.");
  }
  await env.DB.prepare(
    `INSERT INTO credit_purchases (id, user_id, pack, amount_cents, credit_cents, status, livemode, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
  ).bind(session.id, user.id, pack, p.amount_cents, p.credit_cents, session.livemode ? 1 : 0, now()).run();
  return json({ url: session.url });
}

// ---------------------------------------------------------------------------- webhook

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/** Checks the Stripe-Signature header ("t=...,v1=...") over the raw body, as Stripe documents:
 * HMAC-SHA256 of "<t>.<body>" with the webhook secret, and a recent timestamp. */
async function verifySignature(env, header, body) {
  if (!env.STRIPE_WEBHOOK_SECRET || !header) return false;
  const parts = header.split(",").map((s) => s.split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !sigs.length || Math.abs(now() / 1000 - t) > SIGNATURE_TOLERANCE_S) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  return sigs.some((s) => s.length === expected.length && timingSafe(s, expected));
}

function timingSafe(a, b) {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Marks a purchase paid and adds its credit, once: only the update that moves it from 'pending'
 * adds the credit. */
async function markPaid(env, sessionId) {
  const row = await env.DB.prepare("SELECT * FROM credit_purchases WHERE id = ?").bind(sessionId).first();
  if (!row) {
    console.error(`Stripe webhook: unknown Checkout session ${sessionId}`);
    return;
  }
  const r = await env.DB.prepare("UPDATE credit_purchases SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'pending'")
    .bind(now(), sessionId).run();
  if (!r.meta.changes) return;
  const u = await env.DB.prepare("UPDATE users SET credit_cents = credit_cents + ? WHERE id = ?").bind(row.credit_cents, row.user_id).run();
  if (!u.meta.changes) console.error(`Stripe: ${sessionId} was paid after its account was deleted. Refund it in Stripe's dashboard.`);
}

/** POST /api/stripe/webhook: Stripe's events. Subscribe the endpoint to checkout.session.completed,
 * checkout.session.async_payment_succeeded, checkout.session.async_payment_failed and
 * checkout.session.expired. */
export async function webhook(request, env) {
  const body = await request.text();
  if (!(await verifySignature(env, request.headers.get("stripe-signature"), body))) fail(400, "Bad signature.");
  const event = JSON.parse(body);
  const session = event.data?.object || {};
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      // Cards are "paid" at completion; delayed methods (bank debits) only on async_payment_succeeded.
      if (session.payment_status === "paid") await markPaid(env, session.id);
      break;
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired":
      await env.DB.prepare("UPDATE credit_purchases SET status = ? WHERE id = ? AND status = 'pending'")
        .bind(event.type.endsWith("expired") ? "expired" : "failed", session.id).run();
      break;
  }
  return json({ received: true });
}
