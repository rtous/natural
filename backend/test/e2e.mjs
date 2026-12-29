// End-to-end test against a local `wrangler dev` wired to test/fake-runpod.mjs (README.md, Testing).
// node test/e2e.mjs [worker URL] [fake RunPod URL]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { isThrowaway, plainAddress } from "../src/email.js";
import { imageJob } from "../src/requests.js";
import { imagePriceCents } from "../src/credit.js";
import { jpegSize } from "../src/library.js";

const BASE = process.argv[2] || "http://localhost:8787";
const FAKE = process.argv[3] || "http://127.0.0.1:8790";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;

/** A browser stand-in: keeps the session cookie. */
function client() {
  let cookie = "";
  return async (method, path, body, headers = {}) => {
    // A connection each: sql() and r2() block this process, for longer than an idle one is kept open.
    const h = { connection: "close", ...headers, ...(cookie ? { cookie } : {}) };
    let b = body;
    if (body !== undefined && !(body instanceof Uint8Array) && !(body instanceof FormData)) { b = JSON.stringify(body); h["content-type"] ??= "application/json"; }
    const res = await fetch(BASE + path, { method, headers: h, body: b, redirect: "manual" });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0].endsWith("=") ? "" : set.split(";")[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
}

/** The emails sent to an address, oldest first: wrangler dev writes them to files and logs where. */
function emailsTo(to) {
  const log = readFileSync(`${process.env.PERSIST}/worker.log`, "utf8").replace(/\x1b\[[\d;]*m/g, "");
  return [...log.matchAll(/To: (\S+)\nSubject: (.+)\n\s*Text: (\S+)/g)].filter((m) => m[1] === to)
    .map((m) => { const text = readFileSync(m[3], "utf8"); return { subject: m[2].trim(), text, link: text.match(/http\S+/)[0], token: text.match(/#([\w-]+)/)?.[1] }; });
}
async function emails(to, n) {
  for (let i = 0; i < 50 && emailsTo(to).length < n; i++) await sleep(100);
  const all = emailsTo(to);
  assert.equal(all.length, n, `emails to ${to}`);
  return all;
}

/** Sets a user's credit in the local database (test/run.sh passes its folder as PERSIST). */
function setCredit(email, cents) {
  sql(`UPDATE users SET credit_cents = ${cents} WHERE email = '${email}'`);
}

/** Runs SQL on the local database; returns the first statement's rows. */
function sql(command) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "natural", "--local", "--persist-to", process.env.PERSIST,
    "--json", "--command", command], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return JSON.parse(out)[0]?.results || [];
}

const r2 = (...args) => execFileSync("npx", ["wrangler", "r2", "object", ...args, "--local", "--persist-to", process.env.PERSIST],
  { stdio: ["ignore", "ignore", "ignore"] });
/** Whether the local bucket has a file. */
function inBucket(key) {
  try { r2("get", `natural/${key}`, "--file", `${process.env.PERSIST}/r2-get`); return true; } catch { return false; }
}
function putInBucket(key) {
  const file = `${process.env.PERSIST}/r2-put`;
  writeFileSync(file, "x");
  r2("put", `natural/${key}`, "--file", file);
}

async function check(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e.stack}${e.cause ? `\n     cause: ${e.cause.stack || e.cause}` : ""}`); process.exitCode = 1; }
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(500).fill(7), 0xff, 0xd9]);
const THUMB = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const form = (over = {}) => ({
  input: { prompt: "The cat in image 1 yawns.", quality: "turbo4", size: "small", aspect_ratio: "portrait",
           match_composition: true, ...over },
  reference: { name: "cat.jpg", width: 900, height: 1200, thumb: THUMB },
});

async function newRequest(api, over) {
  const up = await api("PUT", "/api/uploads", JPEG, { "content-type": "image/jpeg" });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  return api("POST", "/api/requests", { upload_id: up.data.id, ...form(over) });
}

async function until(api, id, pred, ms = 15000) {
  const t = Date.now();
  const seen = [];
  while (Date.now() - t < ms) {
    const r = (await api("GET", "/api/requests")).data.find((x) => x.id === id);
    seen.push(r);
    if (pred(r)) return { r, seen };
    await sleep(700);
  }
  throw new Error(`timed out; last: ${JSON.stringify(seen.at(-1))}`);
}

const a = client(), b = client();
const email = `t${Date.now()}@example.com`;

await check("pages are served, README is not", async () => {
  const home = await fetch(BASE + "/");
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<html/i);
  assert.equal((await fetch(BASE + "/js/api.js")).status, 200);
  assert.equal((await fetch(BASE + "/README.md")).status, 404);
});

await check("unknown API path: 404 JSON", async () => {
  const r = await a("GET", "/api/nope");
  assert.equal(r.status, 404);
  assert.equal(r.data.error, "Not found.");
});

await check("signed out: 401", async () => {
  assert.equal((await a("GET", "/api/auth/me")).status, 401);
  assert.equal((await a("GET", "/api/requests")).status, 401);
});

await check("sign-up validation", async () => {
  assert.equal((await a("POST", "/api/auth/signup", { name: "T", email: "bad", password: "12345678" })).status, 400);
  assert.equal((await a("POST", "/api/auth/signup", { name: "T", email, password: "short" })).status, 400);
  assert.equal((await a("POST", "/api/auth/signup", { name: "T", email, password: "12345678" }, { "content-type": "text/plain" })).status, 415);
});

await check("sign up, me, duplicate", async () => {
  const r = await a("POST", "/api/auth/signup", { name: "Test User", email: email.toUpperCase(), password: "correct horse" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data, { name: "Test User", email, plan: null, credit_cents: 0, verified: false, welcome_cents: 1000 });
  assert.match(r.headers.get("set-cookie"), /HttpOnly; Secure; SameSite=Lax/);
  assert.deepEqual((await a("GET", "/api/auth/me")).data, r.data);
  assert.equal((await b("POST", "/api/auth/signup", { name: "X", email, password: "whatever1" })).status, 409);
});

await check("sign in: wrong password, unknown email, right password", async () => {
  const wrong = await b("POST", "/api/auth/signin", { email, password: "wrong password" });
  assert.equal(wrong.status, 401);
  const unknown = await b("POST", "/api/auth/signin", { email: "nobody@example.com", password: "wrong password" });
  assert.equal(unknown.data.error, wrong.data.error);
  assert.equal((await b("POST", "/api/auth/signin", { email, password: "correct horse" })).status, 200);
  assert.equal((await b("POST", "/api/auth/signout")).status, 200);
  assert.equal((await b("GET", "/api/auth/me")).status, 401);
  // b becomes a second user
  assert.equal((await b("POST", "/api/auth/signup", { name: "Other", email: "o" + email, password: "12345678" })).status, 200);
});

await check("own files: off by default, for the server and the pages; only admins switch them on", async () => {
  const put = () => a("PUT", "/api/uploads", JPEG, { "content-type": "image/jpeg" });
  const script = async () => {
    const r = await a("GET", "/api/uploads.js");
    assert.match(r.headers.get("content-type"), /^text\/javascript/);
    assert.equal(r.headers.get("cache-control"), "no-store");
    return r.data;
  };
  const admin = await libAdmin("uploads");
  const set = (api, user_uploads) => api("PATCH", "/api/settings", { user_uploads });
  assert.equal((await a("GET", "/api/settings")).data.user_uploads, false);
  assert.match(await script(), /ENABLED: false/);
  assert.equal((await put()).status, 403);
  assert.equal((await set(a, true)).status, 403);
  assert.equal((await set(admin, "on")).status, 400);
  assert.equal((await put()).status, 403);
  assert.equal((await set(admin, true)).data.user_uploads, true);
  assert.match(await script(), /ENABLED: true/);
  assert.equal((await put()).status, 200);
  assert.equal((await set(admin, false)).status, 200);
  assert.equal((await put()).status, 403);
  assert.equal((await set(admin, true)).status, 200); // the tests below send files
});

await check("uploads: type and size checks", async () => {
  assert.equal((await a("PUT", "/api/uploads", JPEG, { "content-type": "image/gif" })).status, 415);
  assert.equal((await a("PUT", "/api/uploads", new Uint8Array(21 * 1024 * 1024), { "content-type": "image/jpeg" })).status, 413);
});

const tokensBack = (ms) => sql(`UPDATE email_tokens SET created_at = created_at - ${ms}, expires_at = expires_at - ${ms}`);

await check("email confirmation: the $10 free credit comes with it, once", async () => {
  const n = client(), to = "n" + email;
  const signup = await n("POST", "/api/auth/signup", { name: "http://spam.test", email: to, password: "12345678" });
  assert.deepEqual([signup.data.credit_cents, signup.data.verified, signup.data.welcome_cents], [0, false, 1000]);
  const [mail] = await emails(to, 1);
  assert.equal(mail.subject, "Confirm your email");
  assert.match(mail.link, /^http:\/\/localhost:8787\/confirm#[\w-]{43}$/);
  assert.ok(!mail.text.includes("spam.test")); // what was typed as the name isn't sent to the address
  assert.equal((await newRequest(n)).status, 402);
  const other = client(); // the link works in a browser that isn't signed in
  assert.equal((await other("POST", "/api/auth/confirm", { token: "nope" })).status, 400);
  assert.equal((await other("POST", "/api/auth/reset", { token: mail.token, password: "12345678" })).status, 400); // another kind
  const both = await Promise.all([1, 2].map(() => other("POST", "/api/auth/confirm", { token: mail.token })));
  assert.deepEqual(both.map((r) => r.data.given_cents).sort(), [0, 1000]);
  assert.deepEqual((await other("POST", "/api/auth/confirm", { token: mail.token })).data, { already: true, given_cents: 0 });
  const me = (await n("GET", "/api/auth/me")).data;
  assert.deepEqual([me.credit_cents, me.verified, me.welcome_cents], [1000, true, 0]);
  assert.equal((await n("POST", "/api/auth/resend", {})).status, 409);
  const w = await newRequest(n, { prompt: "welcome" }); // spent like any other credit
  assert.equal(w.status, 200);
  assert.equal((await n("GET", "/api/auth/me")).data.credit_cents, 951);
  await until(n, w.data.id, (x) => x.status === "completed"); // not left in the queue: later checks count it
});

await check("email confirmation: one free credit per address, whatever its variations; no throwaway addresses", async () => {
  assert.equal(plainAddress("Jo.Ann+x@GoogleMail.com"), "joann@gmail.com");
  assert.equal(plainAddress("jo.ann+x@example.com"), "jo.ann@example.com");
  assert.ok(isThrowaway("x@mailinator.com") && !isThrowaway("x@gmail.com"));
  const n = client(), to = email.replace("@", "+again@").replace(/^/, "n");
  assert.equal((await n("POST", "/api/auth/signup", { name: "x", email: "x@mailinator.com", password: "12345678" })).status, 400);
  assert.equal((await n("POST", "/api/auth/signup", { name: "Again", email: to, password: "12345678" })).status, 200);
  const [mail] = await emails(to, 1);
  assert.deepEqual((await n("POST", "/api/auth/confirm", { token: mail.token })).data, { already: false, given_cents: 0 });
  const me = (await n("GET", "/api/auth/me")).data;
  assert.deepEqual([me.credit_cents, me.verified, me.welcome_cents], [0, true, 0]);
});

await check("email confirmation: sent again at most once a minute and 5 times a day; links expire", async () => {
  const n = client(), to = "r" + email;
  assert.equal((await n("POST", "/api/auth/resend", {})).status, 401);
  await n("POST", "/api/auth/signup", { name: "R", email: to, password: "12345678" });
  const [first] = await emails(to, 1);
  assert.equal((await n("POST", "/api/auth/resend", {})).status, 429);
  for (let i = 2; i <= 5; i++) {
    tokensBack(61e3);
    assert.equal((await n("POST", "/api/auth/resend", {})).status, 200);
  }
  tokensBack(61e3);
  assert.match((await n("POST", "/api/auth/resend", {})).data.error, /several emails/);
  const all = await emails(to, 5);
  tokensBack(73 * 3600e3);
  assert.match((await n("POST", "/api/auth/confirm", { token: all[4].token })).data.error, /expired/);
  assert.equal((await n("POST", "/api/auth/confirm", { token: first.token })).status, 400);
});

await check("forgotten password: a link that works once, for an hour; other sessions end", async () => {
  const n = client(), to = "p" + email;
  await n("POST", "/api/auth/signup", { name: "P", email: to, password: "old password" });
  await emails(to, 1);
  const x = client();
  const unknown = await x("POST", "/api/auth/forgot", { email: "nobody" + email });
  const known = await x("POST", "/api/auth/forgot", { email: to.toUpperCase() });
  assert.deepEqual([unknown.status, unknown.data], [known.status, known.data]); // doesn't tell who has an account
  const mail = (await emails(to, 2))[1];
  assert.equal(emailsTo("nobody" + email).length, 0);
  assert.equal(mail.subject, "Reset your password");
  assert.match(mail.link, /\/reset#/);
  assert.equal((await x("POST", "/api/auth/reset", { token: mail.token, password: "short" })).status, 400); // doesn't use it up
  const r = await x("POST", "/api/auth/reset", { token: mail.token, password: "new password" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.verified, r.data.credit_cents], [true, 1000]); // receiving it confirms the address
  assert.equal((await x("GET", "/api/auth/me")).status, 200);
  assert.equal((await n("GET", "/api/auth/me")).status, 401);
  assert.equal((await x("POST", "/api/auth/reset", { token: mail.token, password: "third password" })).status, 400);
  assert.equal((await n("POST", "/api/auth/signin", { email: to, password: "old password" })).status, 401);
  assert.equal((await n("POST", "/api/auth/signin", { email: to, password: "new password" })).status, 200);
  tokensBack(61e3);
  await x("POST", "/api/auth/forgot", { email: to });
  const late = (await emails(to, 3))[2];
  tokensBack(3601e3);
  assert.equal((await x("POST", "/api/auth/reset", { token: late.token, password: "new password" })).status, 400);
});

await check("credit: without enough, a video is refused (402) and nothing is taken", async () => {
  setCredit(email, 40);
  const r = await newRequest(a);
  assert.equal(r.status, 402, JSON.stringify(r.data));
  assert.match(r.data.error, /enough credit/);
  assert.equal((await a("GET", "/api/requests")).data.length, 0);
  setCredit(email, 1000_00);
  setCredit("o" + email, 75);
  assert.equal((await a("GET", "/api/auth/me")).data.credit_cents, 1000_00);
});

const credit = async (api) => (await api("GET", "/api/auth/me")).data.credit_cents;

await check("credit: the price is taken on Generate; not enough left -> 402", async () => {
  // b has $0.75: Fast / Small / 1 s costs $0.49, Full / Small / 5 s $1.29.
  assert.equal((await newRequest(b, { quality: "full", frames: 124 })).status, 402);
  const r = await newRequest(b, { prompt: "slow b" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.payment, { amount: 0.49, cents: 49, method: "credit" });
  assert.equal(await credit(b), 26);
  assert.equal((await newRequest(b)).status, 402);
  // Cancelled while queued or running here: on the fake it's running, so not refunded.
  await until(b, r.data.id, (x) => x.status === "running");
  await b("POST", `/api/requests/${r.data.id}/cancel`);
  assert.equal(await credit(b), 26);
});

await check("credit: cancelled while queued -> refunded", async () => {
  setCredit("o" + email, 500);
  const r = await newRequest(b, { prompt: "hookq cancel me" }); // stays queued on the fake
  assert.equal(await credit(b), 451);
  const c = await b("POST", `/api/requests/${r.data.id}/cancel`);
  assert.equal(c.data.status, "cancelled");
  assert.equal(c.data.payment.refunded, true);
  assert.equal(await credit(b), 500);
});

await check("request validation", async () => {
  const up = (await a("PUT", "/api/uploads", JPEG, { "content-type": "image/jpeg" })).data.id;
  const bad = async (over, ref) => {
    const f = form(over);
    const r = await a("POST", "/api/requests", { upload_id: up, ...f, ...(ref ? { reference: ref } : {}) });
    assert.equal(r.status, 400, `${JSON.stringify(over)} -> ${r.status} ${JSON.stringify(r.data)}`);
  };
  await bad({ quality: "ultra" });
  await bad({ prompt: "  " });
  await bad({ size: "huge" });
  await bad({ audio_prompt: "x".repeat(501) });
  await bad({ size: undefined, aspect_ratio: "image", height: 2048, width: 2048 });
  await bad({ size: undefined, aspect_ratio: "image", height: 100, width: 320 });
  await bad({ size: undefined, aspect_ratio: "portrait", height: 544, width: 320 });
  await bad({}, { name: "x", width: 1, height: 1, thumb: "javascript:alert(1)" });
  await bad({ frames: 39 });
  await bad({ frames: 200 });
  // Full / large: up to 3 s (requests.js, maxFrames).
  await bad({ quality: "full", size: "large", frames: 124 });
  // Without a reference video, 10 s everywhere but Full / large.
  // An explicit 1344×768 is priced and limited as Large: Full, 3 s at most.
  await bad({ quality: "full", size: undefined, aspect_ratio: "image", height: 1344, width: 768, frames: 124 });
  // b can't use a's upload
  const r = await b("POST", "/api/requests", { upload_id: up, ...form() });
  assert.equal(r.status, 400);
});

let doneId;
await check("a video: queued -> running with progress -> completed, image sent to RunPod", async () => {
  const r = await newRequest(a, { size: undefined, aspect_ratio: "image", height: 544, width: 416, frames: 124 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "queued");
  assert.equal(r.data.queue_position, 1);
  // 544x416 is priced as Medium; Fast / Medium / 5 s is $1.19.
  assert.deepEqual(r.data.payment, { amount: 1.19, cents: 119, method: "credit" });
  assert.equal(r.data.references[0].thumb, THUMB);
  assert.equal(r.data.image_use, "reference");
  doneId = r.data.id;
  const { r: done, seen } = await until(a, doneId, (x) => x.status === "completed");
  const running = seen.filter((x) => x.status === "running");
  assert.ok(running.length, "never seen running");
  assert.ok(running.some((x) => x.stage === "sampling" && x.steps === 4 && x.progress > 0), JSON.stringify(running));
  assert.deepEqual(done.output, { width: 320, height: 544, frames: 22, seconds: 0.9 });
  assert.ok(done.started_at && done.finished_at);
  const job = (await (await fetch(FAKE + "/_jobs")).json()).find((j) => j.input.prompt === "The cat in <Picture 1> yawns." && j.input.height === 544);
  assert.deepEqual(job.images, [{ status: 200, bytes: JPEG.length, type: "image/jpeg" }]);
  assert.equal(job.endpoint, "ref2va");
  assert.equal(job.input.frames, 124);
  assert.equal(job.input.width, 416);
  assert.ok(!("size" in job.input));
});

await check("download: owner only", async () => {
  const v = await a("GET", `/api/requests/${doneId}/video`);
  assert.equal(v.status, 200);
  assert.match(v.data, /^fake mp4 for job-/);
  assert.equal(v.headers.get("content-type"), "video/mp4");
  assert.match(v.headers.get("content-disposition"), /attachment; filename="natural_r_/);
  assert.equal((await b("GET", `/api/requests/${doneId}/video`)).status, 404);
  assert.ok(!(await b("GET", "/api/requests")).data.some((x) => x.id === doneId));
});

await check("an upload can't be used twice", async () => {
  const up = (await a("PUT", "/api/uploads", JPEG, { "content-type": "image/jpeg" })).data.id;
  assert.equal((await a("POST", "/api/requests", { upload_id: up, ...form({ prompt: "slow once" }) })).status, 200);
  const again = await a("POST", "/api/requests", { upload_id: up, ...form({ prompt: "slow twice" }) });
  assert.equal(again.status, 400);
});

await check("failure: told in plain words, and refunded", async () => {
  const before = await credit(a);
  const r = await newRequest(a, { prompt: "please fail", quality: "turbo8", size: "medium" });
  assert.equal(await credit(a), before - 69);
  const { r: f } = await until(a, r.data.id, (x) => x.status === "failed");
  assert.match(f.error, /^Something went wrong/); // not the endpoint's "ValueError: ..."
  assert.equal(await credit(a), before, "a failed video gives its price back");
  assert.equal(f.payment.refunded, true);
  const oom = await newRequest(a, { prompt: "please fail oom" });
  const { r: f2 } = await until(a, oom.data.id, (x) => x.status === "failed");
  assert.match(f2.error, /shorter length/);
  assert.doesNotMatch(f2.error, /CUDA|memory/i);
  // Once only: reading it again doesn't refund again.
  await a("GET", "/api/requests");
  assert.equal(await credit(a), before);
});

await check("webhook: bad signature refused; a good one completes the job", async () => {
  const bad = await fetch(`${BASE}/api/runpod/webhook/${doneId}?sig=nope`, { method: "POST", body: "{}" });
  assert.equal(bad.status, 403);
  const r = await newRequest(a, { prompt: "hook me" });
  const { r: done } = await until(a, r.data.id, (x) => x.status === "completed");
  assert.equal(done.progress, 1);
  assert.ok(done.started_at <= done.finished_at);
  const job = (await (await fetch(FAKE + "/_jobs")).json()).find((j) => j.input.prompt === "hook me");
  assert.equal(job.webhookStatus, 200);
});

await check("never seen running: the start time comes from RunPod's executionTime", async () => {
  const r = await newRequest(a, { prompt: "hookq me" });
  const { r: done, seen } = await until(a, r.data.id, (x) => x.status === "completed");
  assert.ok(seen.every((x) => x.status !== "running"));
  assert.ok(Math.abs(done.finished_at - done.started_at - 3000) < 100, `${done.finished_at - done.started_at} ms`);
});

await check("cancel: running job cancelled on RunPod too; then can't cancel again", async () => {
  const r = await newRequest(a, { prompt: "slow cancel me" });
  await until(a, r.data.id, (x) => x.status === "running");
  const c = await a("POST", `/api/requests/${r.data.id}/cancel`);
  assert.equal(c.status, 200);
  assert.equal(c.data.status, "cancelled");
  assert.equal((await a("POST", `/api/requests/${r.data.id}/cancel`)).status, 409);
  const job = (await (await fetch(FAKE + "/_jobs")).json()).find((j) => j.input.prompt === "slow cancel me");
  assert.equal(job.cancelled, true);
  assert.equal((await b("POST", `/api/requests/${r.data.id}/cancel`)).status, 404);
});

await check("active filter", async () => {
  const all = (await a("GET", "/api/requests")).data;
  const active = (await a("GET", "/api/requests?active=1")).data;
  assert.ok(active.length >= 1 && active.length < all.length);
  assert.ok(active.every((x) => ["queued", "running"].includes(x.status)));
});

await check("delete: gone from the list, video gone", async () => {
  assert.equal((await b("DELETE", `/api/requests/${doneId}`)).status, 404);
  assert.equal((await a("DELETE", `/api/requests/${doneId}`)).status, 200);
  assert.ok(!(await a("GET", "/api/requests")).data.some((x) => x.id === doneId));
  assert.equal((await a("GET", `/api/requests/${doneId}/video`)).status, 404);
});

await check("signed file links: no or bad signature refused", async () => {
  assert.equal((await fetch(`${BASE}/api/files/uploads/up_x.jpg`)).status, 403);
  assert.equal((await fetch(`${BASE}/api/files/uploads/up_x.jpg?exp=9999999999&sig=abc`)).status, 403);
});

await check("no frames (pages from before the length choice): the default, 22", async () => {
  const jobs = (await (await fetch(FAKE + "/_jobs")).json()).filter((j) => !j.input.height);
  assert.ok(jobs.length && jobs.every((j) => j.input.frames === 22), JSON.stringify(jobs.map((j) => j.input.frames)));
});

// ---------------------------------------------------------------------------- buying credit (Stripe)

/** Sends a Stripe event to the webhook, signed as Stripe does (test/run.sh: whsec_test). */
function stripeEvent(type, session, { secret = "whsec_test", t = Math.floor(Date.now() / 1000) } = {}) {
  const body = JSON.stringify({ id: "evt_" + Math.random(), type, data: { object: session } });
  const sig = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return fetch(`${BASE}/api/stripe/webhook`, { method: "POST", body, headers: { "stripe-signature": `t=${t},v1=${sig}` } });
}

let sessionId;
await check("credit packs: listed; checkout needs a known pack and a session", async () => {
  const p = (await fetch(`${BASE}/api/credit/packs`).then((r) => r.json()));
  assert.equal(p.enabled, true);
  assert.equal(p.test_mode, true);
  assert.deepEqual(p.packs.map((x) => x.id), ["p10", "p25", "p50"]);
  assert.equal((await client()("POST", "/api/credit/checkout", { pack: "p10" })).status, 401);
  assert.equal((await b("POST", "/api/credit/checkout", { pack: "p1000" })).status, 400);
});

await check("credit checkout: a Stripe Checkout session for the pack, recorded as pending", async () => {
  const r = await b("POST", "/api/credit/checkout", { pack: "p10" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.url, /^https:\/\/checkout\.stripe\.test\/cs_test_/);
  const s = (await (await fetch(FAKE + "/_sessions")).json()).at(-1);
  sessionId = s.id;
  assert.equal(s.params.mode, "payment");
  assert.equal(s.params["line_items[0][price_data][unit_amount]"], "1000");
  assert.equal(s.params["line_items[0][price_data][currency]"], "usd");
  assert.equal(s.params["metadata[credit_cents]"], "1000");
  assert.equal(s.params.customer_email, "o" + email);
  assert.match(s.params.success_url, /^http:\/\/localhost:8787\/new\.html\?credit=paid$/);
});

await check("stripe webhook: bad or old signatures refused, nothing credited", async () => {
  const before = await credit(b);
  const session = { id: sessionId, payment_status: "paid" };
  assert.equal((await stripeEvent("checkout.session.completed", session, { secret: "whsec_wrong" })).status, 400);
  assert.equal((await stripeEvent("checkout.session.completed", session, { t: Math.floor(Date.now() / 1000) - 3600 })).status, 400);
  assert.equal((await fetch(`${BASE}/api/stripe/webhook`, { method: "POST", body: "{}" })).status, 400);
  assert.equal(await credit(b), before);
});

await check("stripe webhook: a paid session adds the credit, once", async () => {
  const before = await credit(b);
  const session = { id: sessionId, payment_status: "paid" };
  assert.equal((await stripeEvent("checkout.session.completed", session)).status, 200);
  assert.equal(await credit(b), before + 1000);
  assert.equal((await stripeEvent("checkout.session.completed", session)).status, 200); // Stripe retries
  assert.equal((await stripeEvent("checkout.session.async_payment_succeeded", session)).status, 200);
  assert.equal(await credit(b), before + 1000);
});

await check("stripe webhook: unpaid or expired sessions add nothing", async () => {
  const r = await b("POST", "/api/credit/checkout", { pack: "p25" });
  const id = (await (await fetch(FAKE + "/_sessions")).json()).at(-1).id;
  assert.ok(r.data.url.endsWith(id));
  const before = await credit(b);
  await stripeEvent("checkout.session.completed", { id, payment_status: "unpaid" }); // a bank debit still pending
  await stripeEvent("checkout.session.expired", { id, payment_status: "unpaid" });
  await stripeEvent("checkout.session.async_payment_succeeded", { id, payment_status: "paid" }); // too late: expired
  assert.equal(await credit(b), before);
});

await check("finished requests expire 24 h after finishing: video, image and request removed", async () => {
  setCredit("o" + email, 1000_00);
  const r = await newRequest(b, { prompt: "my secret prompt", audio_prompt: "Secret drums." });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const { r: done } = await until(b, r.data.id, (x) => x.status === "completed");
  assert.equal(done.expires_at, done.finished_at + 24 * 3600e3);
  // The image went as soon as the video was done.
  assert.equal(sql(`SELECT upload_key FROM requests WHERE id = '${done.id}'`)[0].upload_key, null);
  const { input: sent } = (await (await fetch(FAKE + "/_jobs")).json()).find((x) => x.input.prompt === "my secret prompt. Secret drums.");
  assert.equal((await fetch(sent.images[0])).status, 404);
  // Still there just before the 24 hours, gone just after.
  sql(`UPDATE requests SET finished_at = finished_at - ${23 * 3600e3} WHERE id = '${done.id}'`);
  assert.equal((await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`)).status, 200);
  assert.ok((await b("GET", "/api/requests")).data.some((x) => x.id === done.id));
  sql(`UPDATE requests SET finished_at = finished_at - ${2 * 3600e3} WHERE id = '${done.id}'`);
  assert.equal((await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`)).status, 200);
  assert.ok(!(await b("GET", "/api/requests")).data.some((x) => x.id === done.id));
  assert.equal((await b("GET", `/api/requests/${done.id}/video`)).status, 404);
  const [gone] = sql(`SELECT deleted_at, video_key, input, reference FROM requests WHERE id = '${done.id}'`);
  assert.ok(gone.deleted_at && !gone.video_key && gone.reference === "[]");
  assert.ok(!/secret/i.test(gone.input), gone.input);
});

// ---------------------------------------------------------------------------- 0 to 2 images, two endpoints

const c = client();
const REF = { name: "cat.jpg", width: 900, height: 1200, thumb: THUMB };
const uploadOne = async (api) => (await api("PUT", "/api/uploads", JPEG, { "content-type": "image/jpeg" })).data.id;
const jobFor = async (prompt) => (await (await fetch(FAKE + "/_jobs")).json()).find((j) => j.input.prompt === prompt);
/** A request as the current form sends it: n images used as `image_use`. */
async function withImages(api, n, image_use, over = {}) {
  const upload_ids = [];
  for (let i = 0; i < n; i++) upload_ids.push(await uploadOne(api));
  const input = { prompt: "x", quality: "turbo4", size: "small", aspect_ratio: n ? "image" : "landscape", frames: 22, ...over };
  return api("POST", "/api/requests", { input, image_use, upload_ids, references: upload_ids.map(() => REF) });
}
assert.equal((await c("POST", "/api/auth/signup", { name: "Third", email: "c" + email, password: "12345678" })).status, 200);
setCredit("c" + email, 1000_00);

await check("prompt only: goes to FL2VA without images, and completes", async () => {
  const r = await withImages(c, 0, "reference", { prompt: "text only" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.references, []);
  assert.equal(r.data.image_use, null);
  const job = await jobFor("text only");
  assert.equal(job.endpoint, "fl2va");
  assert.ok(!("images" in job.input) && !("match_composition" in job.input), JSON.stringify(job.input));
  await until(c, r.data.id, (x) => x.status === "completed"); // its status is read from FL2VA
  assert.equal((await c("GET", `/api/requests/${r.data.id}/video`)).status, 200);
});

await check("first and last frame: FL2VA, both images in order; cancelled there too", async () => {
  const r = await withImages(c, 2, "frames", { prompt: "slow frames" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.image_use, "frames");
  assert.equal(r.data.references.length, 2);
  const job = await jobFor("slow frames");
  assert.equal(job.endpoint, "fl2va");
  assert.deepEqual(job.images.map((i) => i.status), [200, 200]);
  const [row] = sql(`SELECT upload_key, upload_key_2 FROM requests WHERE id = '${r.data.id}'`);
  assert.ok(job.input.images[0].includes(row.upload_key) && job.input.images[1].includes(row.upload_key_2));
  await until(c, r.data.id, (x) => x.status === "running");
  assert.equal((await c("POST", `/api/requests/${r.data.id}/cancel`)).data.status, "cancelled");
  assert.equal((await jobFor("slow frames")).cancelled, true);
  // Removing it deletes both images.
  assert.equal((await c("DELETE", `/api/requests/${r.data.id}`)).status, 200);
  assert.deepEqual(sql(`SELECT id FROM uploads WHERE key IN ('${row.upload_key}', '${row.upload_key_2}')`), []);
});

await check("two references: Ref2VA", async () => {
  const r = await withImages(c, 2, "reference", { prompt: "two refs", match_composition: false });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = await jobFor("two refs");
  assert.equal(job.endpoint, "ref2va");
  assert.equal(job.images.length, 2);
  assert.equal(job.input.match_composition, false);
});

const MP4 = new Uint8Array(2000).fill(7);
const REF_VIDEO = { name: "dance.mov", width: 320, height: 568, seconds: 4.2, thumb: THUMB };
/** A request with n images and a reference video. */
async function withVideo(api, n, over = {}, extra = {}) {
  const upload_ids = [];
  for (let i = 0; i < n; i++) upload_ids.push(await uploadOne(api));
  const video_upload_id = (await api("PUT", "/api/uploads", MP4, { "content-type": "video/mp4" })).data.id;
  const input = { prompt: "x", quality: "turbo4", size: "small", aspect_ratio: n ? "image" : "portrait", frames: 22, ...over };
  return api("POST", "/api/requests", { input, image_use: "reference", upload_ids, references: upload_ids.map(() => REF),
                                        video_upload_id, reference_video: REF_VIDEO, ...extra });
}
const v = client();
assert.equal((await v("POST", "/api/auth/signup", { name: "Video", email: "v" + email, password: "12345678" })).status, 200);
setCredit("v" + email, 1000_00);

await check("two images and a reference video: Ref2VA, at 320p; the files deleted once it's done", async () => {
  const r = await withVideo(v, 2, { prompt: "two images and video", frames: 243 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.reference_video, REF_VIDEO);
  assert.equal(r.data.references.length, 2);
  const job = await jobFor("two images and video");
  assert.equal(job.endpoint, "ref2va");
  assert.equal(job.input.images.length, 2);
  assert.match(job.input.video, /\.mp4\?/);
  assert.equal(job.input.ref_video_short_edge, 320);
  assert.deepEqual(job.images[2], { status: 200, bytes: MP4.length, type: "video/mp4" });
  await until(v, r.data.id, (x) => x.status === "completed");
  for (const url of [...job.input.images, job.input.video]) assert.equal((await fetch(url)).status, 404);
  assert.deepEqual(sql(`SELECT id FROM uploads WHERE key LIKE 'uploads/%' AND used = 1 AND user_id = (SELECT user_id FROM requests WHERE id = '${r.data.id}')`), []);
  assert.equal((await v("GET", `/api/requests/${r.data.id}/video`)).status, 200); // the result stays
});

await check("a reference video alone: Ref2VA, without images", async () => {
  const r = await withVideo(v, 0, { prompt: "video alone" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.image_use, "reference");
  const job = await jobFor("video alone");
  assert.equal(job.endpoint, "ref2va");
  assert.ok(!("images" in job.input) && !("match_composition" in job.input));
});

await check("audio prompt: kept apart, sent to the endpoint after the prompt", async () => {
  const r = await withImages(a, 0, null, { prompt: "A boat at dawn.", audio_prompt: " Soft piano. " });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.input.prompt, "A boat at dawn.");
  assert.equal(r.data.input.audio_prompt, "Soft piano.");
  const job = await jobFor("A boat at dawn. Soft piano.");
  assert.ok(job && !("audio_prompt" in job.input));
  await until(a, r.data.id, (y) => y.status === "completed"); // not left for the queue tests
});

await check("file names in the prompt: \"image 1\" becomes the model's tag, only for files given", async () => {
  const cases = [ // prompt, images, video, expected
    ["The character in image 1 replaces the one in video 1.", 1, true, "The character in <Picture 1> replaces the one in <Video 1>."],
    ["Image 2's hat on image1, as in “image 1”", 2, false, "<Picture 2>'s hat on <Picture 1>, as in “<Picture 1>”"],
    ["The people in images 1 and 2 dance", 2, false, "The people in <Picture 1> and <Picture 2> dance"],
    ["<Picture 1>, <Image 1>, <Video 1>, picture 1", 1, true, "<Picture 1>, <Picture 1>, <Video 1>, <Picture 1>"],
    ["image 2, image 10, image 0, images 1 and 2", 1, false, "image 2, image 10, image 0, images 1 and 2"],
    ["video 1.5x faster than video 1", 0, true, "video 1.5x faster than <Video 1>"],
    ["an image of a fox, image 1, video 1", 0, false, "an image of a fox, image 1, video 1"],
  ];
  for (const [prompt, images, withVideo, expected] of cases) assert.equal(Guides.tagFiles(prompt, images, withVideo), expected);

  const swap = "tags: the character in image 1 replaces the character in video 1";
  const r = await withVideo(v, 1, { prompt: swap });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.input.prompt, swap); // the user keeps seeing their own words
  assert.ok(await jobFor("tags: the character in <Picture 1> replaces the character in <Video 1>"));

  // First and last frame (FL2VA): the same labels.
  assert.equal((await withImages(c, 2, "frames", { prompt: "tags: from image 1 to image 2" })).status, 200);
  assert.equal((await jobFor("tags: from <Picture 1> to <Picture 2>")).endpoint, "fl2va");
});

await check("a lone reference in the second slot: \"image 2\" in the form, \"image 1\" in what is sent", async () => {
  const { loneSent, loneShown } = globalThis.Guides;
  assert.equal(loneSent("Image 2 waves; picture 2, <Picture 2>, image2"), "Image 1 waves; picture 1, <Picture 1>, image1");
  assert.equal(loneSent("image 20, video 2, image 2.5x, 2 images"), "image 20, video 2, image 2.5x, 2 images");
  assert.equal(loneShown("Who or what is in image 1?"), "Who or what is in image 2?");
  assert.equal(loneShown("Call them “image 1” and “image 2”."), "Call them “image 1” and “image 2”.");
});

await check("shot framing: the forms' choices, each with its text, apart from the camera angle", async () => {
  const { Guides, PromptRules } = globalThis; // set by src/requests.js
  const ids = Object.keys(Guides.FRAMING);
  assert.deepEqual(ids, ["none", "full", "three-quarter", "medium", "medium-close-up", "close-up"]);
  for (const page of ["new.html", "new-image.html"]) {
    const html = readFileSync(new URL(`../../webapp/${page}`, import.meta.url), "utf8");
    const inputs = [...html.matchAll(/name="framing" value="([^"]+)"( checked)?/g)];
    assert.deepEqual(inputs.map((x) => x[1]), page === "new.html" ? ids.filter((x) => x !== "none") : ids, page); // "Nothing": only in New image
    assert.deepEqual(inputs.filter((x) => x[2]).map((x) => x[1]), ["three-quarter"], page);
  }
  for (const id of ids) {
    const text = Guides.FRAMING[id].prompt;
    assert.equal(Guides.camera("Low angle", id), `Low angle. ${text}`.trim());
    assert.equal(Guides.camera("  ", id), text);
    assert.ok(Guides.camera("x".repeat(300), id).length <= 500, "within the backend's limit");
    assert.equal(PromptRules.check(`A nude woman on a bed. ${Guides.camera("Eye-level camera angle.", id)}`), null);
  }
});

await check("camera and technical texts: added to the prompt, and to a guided prompt's shot", async () => {
  const c = client(), to = "look" + email;
  await c("POST", "/api/auth/signup", { name: "Look", email: to, password: "12345678" });
  setCredit(to, 1000);
  const look = { camera_prompt: "Eye-level camera angle", technical_prompt: "Shot on a Sony A7R V." };
  const own = await c("POST", "/api/requests", { input: { prompt: "look own", quality: "turbo4", size: "small",
    aspect_ratio: "landscape", frames: 22, audio_prompt: "Waves.", ...look } });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.equal(own.data.input.camera_prompt, "Eye-level camera angle");
  assert.equal((await jobFor("look own. Eye-level camera angle. Shot on a Sony A7R V. Waves."))?.endpoint, "fl2va");
  const guided = await c("POST", "/api/requests", { input: { quality: "turbo4", size: "small", aspect_ratio: "landscape", frames: 22,
    guide: { task: "text", fields: { scene: "a quiet look street", action: "a cat walks." } }, ...look } });
  assert.equal(guided.status, 200, JSON.stringify(guided.data));
  const jobs = await (await fetch(FAKE + "/_jobs")).json();
  const text = jobs.find((j) => j.input.prompt.includes("a quiet look street")).input.prompt;
  assert.match(text, /integrated_multimodal_description: \[Shot 1\] .*a cat walks\. Eye-level camera angle\. Shot on a Sony A7R V\./);
  const long = await c("POST", "/api/requests", { input: { prompt: "x", quality: "turbo4", size: "small", aspect_ratio: "landscape",
    frames: 22, technical_prompt: "x".repeat(1001) } });
  assert.equal(long.status, 400);
  // Finished, so they don't count in the next tests' queues.
  for (const r of [own, guided]) await until(c, r.data.id, (x) => x.status === "completed");
});

await check("guided prompts: every guide writes a complete prompt, naming only the files given", async () => {
  const { Guides } = globalThis; // set by src/requests.js
  const seen = new Set();
  for (const files of [[null, 0, false], ["reference", 1, false], ["reference", 2, false], ["reference", 1, true], ["reference", 2, true],
                       ["reference", 0, true], ["frames", 1, false], ["frames", 2, false]].map(([use, images, video]) => ({ use, images, video }))) {
    const list = Guides.available(files);
    assert.ok(list.length, JSON.stringify(files));
    for (const g of list) {
      seen.add(g.id);
      const fields = Object.fromEntries(g.fields.map((x) => [x.id, `the ${x.id} text.`]));
      assert.equal(Guides.problem(g.id, fields, files), null);
      const text = Guides.build(g.id, fields, { images: files.images, frames: 124, audio: "Soft piano." });
      assert.ok(!/undefined|null|\[object|\.\.|  /.test(text), `${g.id}: ${text}`);
      for (const x of g.fields) assert.ok(text.includes(`the ${x.id} text`), `${g.id} uses ${x.id}`);
      assert.match(text, /non_diegetic_music:\sSoft piano\./);
      const names = (label) => [...text.matchAll(new RegExp(`${label} (\\d)`, "g"))].map((m) => Number(m[1]));
      assert.deepEqual([...new Set(names("Picture"))].sort(), [1, 2].slice(0, files.images), g.id);
      assert.deepEqual([...new Set(names("Video"))], files.video ? [1] : [], g.id);
      // Every subject used is defined.
      if (files.use === "reference") for (const n of names("Subject")) assert.ok(text.split("summary:")[0].includes(`<Subject ${n}> is`), `${g.id} ${n}`);
    }
  }
  assert.equal(seen.size, 10); // every guide but "face", switched off (off: true in webapp/js/guides.js)
  assert.ok(!seen.has("face") && Guides.find("face") === null, "a guide that is off is neither offered nor accepted");
  const sounds = (audio) => Guides.build("text", { scene: "a", action: "b" }, { images: 0, frames: 22, audio });
  assert.match(sounds("Waves, no music"), /overall_soundscape: Waves, no music\.\n\nnon_diegetic_music: N\/A$/);
  assert.match(sounds(""), /overall_soundscape: The natural sounds of the scene\.\n\nnon_diegetic_music: N\/A$/);
  assert.match(Guides.build("between", { action: "b" }, { images: 2, frames: 124 }), /^How the reference pictures .* 5\.17-second mark/);
});

await check("guided prompt: written by the backend, shown as the user's words, erased with the request", async () => {
  const guide = { task: "motion", fields: { who: "a secretrabbit, as in image 1", move: " jumps\ntwice. ", place: "a meadow", other: "dropped" } };
  const r = await withVideo(v, 1, { prompt: "ignored", guide, audio_prompt: "Birds, no music." });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.input.prompt, "Copy the movement: a secretrabbit, as in image 1 · jumps twice · a meadow");
  assert.deepEqual(r.data.input.guide, { task: "motion", fields: { who: "a secretrabbit, as in image 1", move: "jumps twice.", place: "a meadow" } });
  const job = (await (await fetch(FAKE + "/_jobs")).json()).find((j) => j.input.prompt.includes("secretrabbit"));
  assert.match(job.input.prompt, /^subject_definitions:\n<Subject 1> is the character in <Picture 1>: a secretrabbit, as in <Picture 1>\.\n/);
  assert.match(job.input.prompt, /\n\nsummary:\n\[reference generation\] /);
  assert.match(job.input.prompt, /overall_soundscape:\nBirds, no music\.\n\nnon_diegetic_music:\nN\/A$/);
  assert.ok(!("guide" in job.input) && !("audio_prompt" in job.input));
  assert.equal(r.data.description, "a meadow"); // the target scene
  await until(v, r.data.id, (x) => x.status === "completed");
  assert.equal((await v("DELETE", `/api/requests/${r.data.id}`)).status, 200);
  assert.ok(!sql(`SELECT input FROM requests WHERE id = '${r.data.id}'`)[0].input.includes("secretrabbit"));
});

await check("guided prompt: refused when it doesn't go with the files or is incomplete", async () => {
  const refused = async (guide, images, message) => {
    const r = await withImages(c, images, "reference", { guide });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.match(JSON.stringify(r.data), message);
  };
  await refused({ task: "replace", fields: { who: "a", old: "b" } }, 1, /doesn't go with these files/);
  await refused({ task: "nope", fields: {} }, 1, /doesn't go with these files/);
  await refused({ task: "scene" }, 1, /Please fill in the guided prompt/);
  await refused({ task: "scene", fields: { who: "a", action: "  " } }, 1, /Please fill in “What happens\?”/);
  await refused({ task: "scene", fields: { who: "a".repeat(1001), action: "b" } }, 1, /too long/);
});

await check("without a seed, each video gets its own random one", async () => {
  const seeds = [];
  for (const n of [1, 2]) {
    const r = await withImages(c, 0, null, { prompt: `seed ${n}` });
    const job = await jobFor(`seed ${n}`);
    assert.ok(Number.isInteger(job.input.seed) && job.input.seed >= 0 && job.input.seed < 2 ** 31);
    assert.equal(job.input.seed, r.data.input.seed);
    seeds.push(job.input.seed);
    await until(c, r.data.id, (x) => x.status === "completed");
  }
  assert.notEqual(seeds[0], seeds[1]);
});

await check("the form's seed is the one used, for videos and images; a bad one is refused", async () => {
  const image = (over) => c("POST", "/api/requests", { media: "image", input: { prompt: "x", quality: "full", size: "small", aspect_ratio: "square", ...over } });
  const video = (over) => withImages(c, 0, null, over);
  for (const [name, make] of [["video", video], ["image", image]]) {
    for (const seed of [0, 1234567, 2 ** 31 - 1]) {
      const r = await make({ prompt: `chosen ${name} seed ${seed}.`, seed });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.input.seed, seed);
      assert.equal((await jobFor(`chosen ${name} seed ${seed}.`)).input.seed, seed);
      await until(c, r.data.id, (x) => x.status === "completed");
    }
    for (const seed of [-1, 2 ** 31, 1.5, "7", ""]) {
      const r = await make({ seed });
      assert.equal(r.status, 400, `${name} ${JSON.stringify(seed)}`);
      assert.match(r.data.error, /seed must be a whole number/);
    }
  }
});

await check("the reference video's shape: sent as height and width, with or without images", async () => {
  for (const [n, size, width, height, dims] of [
    [1, "small", 320, 568, [544, 320]], [0, "medium", 568, 320, [480, 864]], [2, "large", 426, 320, [896, 1184]], [0, "small", 1600, 320, [256, 768]]]) {
    const prompt = `as the video ${size} ${n} ${width}`;
    const r = await withVideo(v, n, { prompt, size, aspect_ratio: "video", match_composition: false },
      { reference_video: { ...REF_VIDEO, width, height } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.input.aspect_ratio, "video");
    const { input } = await jobFor(prompt);
    assert.deepEqual([input.height, input.width], dims, prompt);
    assert.ok(!("aspect_ratio" in input));
    assert.equal(input.match_composition, n ? false : undefined);
  }
  assert.equal((await withImages(c, 1, "reference", { aspect_ratio: "video" })).status, 400);
  assert.equal((await withImages(c, 1, "frames", { aspect_ratio: "video" })).status, 400);
});

await check("reference video trimmed for a 1 s video (0.9 s) is accepted", async () => {
  const r = await withVideo(v, 0, { prompt: "one second" }, { reference_video: { ...REF_VIDEO, seconds: 0.9 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await until(v, r.data.id, (y) => y.status === "completed");
});

await check("reference video validation: nothing is charged", async () => {
  const before = await credit(v);
  const refused = async (p, re) => { const r = await p; assert.equal(r.status, 400, JSON.stringify(r.data)); if (re) assert.match(r.data.error, re); };
  await refused(withVideo(v, 1, {}, { image_use: "frames" }), /first or last frame/);
  await refused(withVideo(v, 0, { aspect_ratio: "image" }));
  await refused(withVideo(v, 0, {}, { reference_video: { ...REF_VIDEO, seconds: 0.5 } }), /1 second/);
  await refused(withVideo(v, 0, { size: "medium", frames: 243 }), /with a reference video/);
  await refused(withVideo(v, 0, { size: "medium", quality: "full", frames: 243 }));
  await refused(withVideo(v, 0, { size: "small", quality: "full", frames: 243 }));
  await refused(withVideo(v, 0, {}, { video_upload_id: await uploadOne(v) }), /wrong kind/); // an image as the video
  const mp4 = (await v("PUT", "/api/uploads", MP4, { "content-type": "video/mp4" })).data.id;
  await refused(Promise.resolve(v("POST", "/api/requests", { input: { prompt: "x", quality: "turbo4", size: "small", aspect_ratio: "image", frames: 22 }, image_use: "reference", upload_ids: [mp4], references: [REF] })), /wrong kind/);
  assert.equal((await v("PUT", "/api/uploads", new Uint8Array(11 * 1024 * 1024), { "content-type": "video/mp4" })).status, 413);
  assert.equal(await credit(v), before);
});

await check("queue positions: counted per endpoint", async () => {
  const t = await withImages(c, 0, null, { prompt: "hookq text" });
  const i = await withImages(c, 1, "reference", { prompt: "hookq ref" });
  const pos = Object.fromEntries((await c("GET", "/api/requests")).data.map((x) => [x.id, x.queue_position]));
  const queued = (e) => sql(`SELECT COUNT(*) AS n FROM requests WHERE status = 'queued' AND runpod_endpoint = '${e}'`)[0].n;
  assert.equal(pos[t.data.id], 1); // the only one on FL2VA, whatever waits on Ref2VA
  assert.equal(pos[i.data.id], queued("ref2va"));
  for (const x of [t, i]) await c("POST", `/api/requests/${x.data.id}/cancel`);
});

await check("a cold start is told: queued over 30 s with nothing generating on its endpoint", async () => {
  const d = client();
  assert.equal((await d("POST", "/api/auth/signup", { name: "Fourth", email: "d" + email, password: "12345678" })).status, 200);
  setCredit("d" + email, 1000_00);
  const r = await withImages(d, 0, null, { prompt: "hookq cold" }); // stays queued on the fake
  const get = async () => (await d("GET", "/api/requests")).data.find((x) => x.id === r.data.id);
  assert.equal((await get()).server_starting, false, "too early to tell");
  // As if everything on FL2VA had happened a minute earlier.
  const earlier = () => sql("UPDATE requests SET created_at = created_at - 60000, finished_at = finished_at - 60000 WHERE runpod_endpoint = 'fl2va'");
  earlier();
  assert.equal((await get()).server_starting, true);
  // Something is generating there: it's just the queue.
  const other = await withImages(d, 0, null, { prompt: "slow other" });
  await until(d, other.data.id, (x) => x.status === "running");
  assert.equal((await get())?.server_starting, false);
  for (const x of [r, other]) await d("POST", `/api/requests/${x.data.id}/cancel`);
});

await check("image validation: nothing is charged", async () => {
  const before = await credit(c);
  const refused = async (r) => assert.equal((await r).status, 400, JSON.stringify((await r).data));
  await refused(withImages(c, 0, null, { aspect_ratio: "image" }));
  await refused(withImages(c, 1, "frames", { aspect_ratio: "landscape" }));
  await refused(withImages(c, 1, "other"));
  await refused(withImages(c, 3, "reference"));
  const id = await uploadOne(c);
  const input = { prompt: "x", quality: "turbo4", size: "small", aspect_ratio: "image", frames: 22 };
  await refused(c("POST", "/api/requests", { input, image_use: "frames", upload_ids: [id, id], references: [REF, REF] }));
  await refused(c("POST", "/api/requests", { input, image_use: "frames", upload_ids: [id], references: [] }));
  assert.equal(await credit(c), before);
});

await check("rows from before migration 0004: one image, on the Ref2VA endpoint", async () => {
  const id = (await c("GET", "/api/requests")).data.find((x) => x.input.prompt === "two refs").id;
  sql(`UPDATE requests SET reference = '${JSON.stringify(REF)}', image_use = NULL, runpod_endpoint = NULL WHERE id = '${id}'`);
  const { r } = await until(c, id, (x) => x.status === "completed");
  assert.deepEqual(r.references, [REF]);
  assert.equal(r.image_use, "reference");
});

await check("cron runs", async () => {
  const r = await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`); // wrangler dev --test-scheduled
  assert.equal(r.status, 200, await r.text());
});

await check("admin dashboard: admins only", async () => {
  assert.equal((await client()("GET", "/api/admin/stats")).status, 401);
  assert.equal((await c("GET", "/api/admin/stats")).status, 403);
  assert.ok(!("admin" in (await c("GET", "/api/auth/me")).data));
  sql(`UPDATE users SET is_admin = 1 WHERE email = '${(await c("GET", "/api/auth/me")).data.email}'`);
  assert.equal((await c("GET", "/api/auth/me")).data.admin, true);
  assert.equal((await c("GET", "/api/admin/stats")).status, 200);
});

await check("admin dashboard: the numbers, without sandbox payments", async () => {
  const s = (await c("GET", "/api/admin/stats")).data;
  const [u] = sql("SELECT COUNT(*) AS n, COUNT(verified_at) AS v FROM users");
  assert.equal(s.users.total, u.n);
  assert.equal(s.users.verified, u.v);
  assert.equal(s.latest_users.length, Math.min(u.n, 20));
  assert.ok(!/pw_|hash|salt/.test(JSON.stringify(s)));
  assert.equal(s.requests.total, sql("SELECT COUNT(*) AS n FROM requests")[0].n);
  assert.equal(s.requests.failed, sql("SELECT COUNT(*) AS n FROM requests WHERE status = 'failed'")[0].n);
  for (const k of ["kind", "quality", "size"])
    assert.equal(Object.values(s.requests.by[k]).reduce((x, y) => x + y, 0), s.requests.total, k);
  assert.equal(s.days.length, 30);
  assert.equal(s.days.at(-1).day, new Date().toISOString().slice(0, 10));
  assert.deepEqual(s.sales, { purchases: 0, buyers: 0, cents: 0 });
  sql("UPDATE credit_purchases SET livemode = 1");
  const live = (await c("GET", "/api/admin/stats")).data;
  assert.deepEqual(live.sales, { purchases: 1, buyers: 1, cents: 1000 });
  assert.equal(live.days.reduce((n, d) => n + d.sales_cents, 0), 1000);
});

// ---------------------------------------------------------------------------- the error log (errors.js)

const errorsOf = async (source) => (await c("GET", "/api/admin/stats")).data.errors.latest.filter((e) => !source || e.source === source);

await check("error log: Stripe refusing a Checkout session is logged with its reason, for the user", async () => {
  await fetch(FAKE + "/_stripe_fail", { method: "POST" });
  const r = await b("POST", "/api/credit/checkout", { pack: "p10" });
  assert.equal(r.status, 502);
  assert.ok(!/Managed Payments/.test(r.data.error)); // the user isn't told the technical reason
  const [e] = await errorsOf("payment");
  assert.match(e.message, /Checkout session failed: .*Managed Payments isn't enabled/);
  assert.equal(e.email, "o" + email);
  assert.equal(e.details.pack, "p10");
  assert.equal((await errorsOf()).filter((x) => /Managed Payments/.test(x.message)).length, 1); // not logged twice
});

await check("error log: bad webhook signatures, failed generations, and repeats counted on one row", async () => {
  const msg = (e) => /bad or old signature/.test(e.message);
  const count = async () => (await errorsOf("payment")).filter(msg).reduce((n, e) => n + e.count, 0);
  const before = await count(); // from the webhook test above
  assert.ok(before >= 3);
  await stripeEvent("checkout.session.completed", { id: "cs_x", payment_status: "paid" }, { secret: "whsec_wrong" });
  assert.equal(await count(), before + 1);
  assert.equal((await errorsOf("payment")).filter(msg).length, 1); // one row for the repeats
  const g = await errorsOf("generation");
  assert.ok(g.some((e) => /ValueError: output 4096x32/.test(e.message) && e.details.request && e.email), JSON.stringify(g));
});

await check("error log: a purchase paid in Stripe whose webhook never came is found by the cron, and credited", async () => {
  const r = await b("POST", "/api/credit/checkout", { pack: "p10" });
  assert.equal(r.status, 200);
  const id = r.data.url.split("/").pop();
  await fetch(`${FAKE}/_sessions/${id}/pay`, { method: "POST" });
  const before = await credit(b);
  await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`);
  assert.equal(await credit(b), before); // too recent to ask Stripe yet
  sql(`UPDATE credit_purchases SET created_at = created_at - 20 * 60000 WHERE id = '${id}'`);
  assert.equal((await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`)).status, 200);
  for (let i = 0; i < 50 && (await credit(b)) === before; i++) await sleep(100); // the cron goes on after answering
  assert.equal(await credit(b), before + 1000);
  assert.equal(sql(`SELECT status FROM credit_purchases WHERE id = '${id}'`)[0].status, "paid");
  const e = (await errorsOf("payment")).find((x) => x.details?.session === id);
  assert.match(e.message, /webhook never came/);
  const s = (await c("GET", "/api/admin/stats")).data;
  const p = s.purchases.find((x) => x.id === id);
  assert.equal(p.status, "paid");
  assert.equal(p.email, "o" + email);
  assert.ok(s.errors.by_source.payment.week >= 3);
});

await check("error log: pages report their errors, signed in or not; a page's payment trouble is a payment error", async () => {
  assert.equal((await b("POST", "/api/errors", { message: "Back from Stripe as paid, but no credit", kind: "payment", page: "new.html" })).status, 200);
  const [p] = await errorsOf("payment");
  assert.equal(p.message, "Back from Stripe as paid, but no credit");
  assert.equal(p.email, "o" + email);
  assert.equal(p.details.from, "browser");
  assert.equal((await client()("POST", "/api/errors", { message: "x is not a function (/js/new.js:1:2)", kind: "script" })).status, 200);
  const [s] = await errorsOf("browser");
  assert.match(s.message, /x is not a function/);
  assert.equal(s.email, null);
  assert.equal((await client()("POST", "/api/errors", "nope", { "content-type": "text/plain" })).status, 415);
});

await check("error log: admins only, and erased after 90 days by the cron", async () => {
  assert.equal((await b("GET", "/api/admin/stats")).status, 403);
  sql("UPDATE error_log SET last_at = last_at - 91 * 86400000 WHERE source = 'browser'");
  await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`);
  for (let i = 0; i < 50 && (await errorsOf("browser")).length; i++) await sleep(100);
  assert.equal((await errorsOf("browser")).length, 0);
  assert.ok((await errorsOf("payment")).length > 0);
});

await check("admin dashboard: totals stay the same when old requests are erased", async () => {
  const get = async () => { const { requests, days } = (await c("GET", "/api/admin/stats")).data; return { requests, days }; };
  const cron = async () => assert.equal((await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`)).status, 200);
  const before = await get();
  const rows = () => sql("SELECT COUNT(*) AS n FROM requests")[0].n;
  // In two rounds: the second one adds to days that already have totals.
  for (const which of ["rowid % 2 = 0", "1"]) {
    const n = rows();
    sql(`UPDATE requests SET deleted_at = 1 WHERE status NOT IN ('queued', 'running') AND ${which}`);
    await cron();
    assert.ok(rows() < n);
    assert.deepEqual(await get(), before);
  }
});

await check("deleting an account: asks for the password, and deletes everything of that user only", async () => {
  const d = client(), to = "del" + email;
  assert.equal((await d("DELETE", "/api/account", { password: "12345678" })).status, 401);
  await d("POST", "/api/auth/signup", { name: "Delete Me", email: to, password: "12345678" });
  const [mail] = await emails(to, 1);
  assert.equal((await d("POST", "/api/auth/confirm", { token: mail.token })).data.given_cents, 1000);
  const [{ id: user }] = sql(`SELECT id FROM users WHERE email = '${to}'`);
  const done = await withImages(d, 1, "reference", { prompt: "to delete" });
  await until(d, done.data.id, (x) => x.status === "completed");
  const slow = await withImages(d, 1, "reference", { prompt: "slow to delete" });
  await until(d, slow.data.id, (x) => x.status === "running");
  await uploadOne(d); // never used
  const buy = await d("POST", "/api/credit/checkout", { pack: "p10" });
  assert.equal(buy.status, 200, JSON.stringify(buy.data));
  sql(`UPDATE credit_purchases SET status = 'paid', livemode = 1, paid_at = created_at WHERE user_id = '${user}'`);
  const files = [...sql(`SELECT key FROM uploads WHERE user_id = '${user}'`).map((u) => u.key),
                 sql(`SELECT video_key FROM requests WHERE id = '${done.data.id}'`)[0].video_key];
  assert.equal(files.length, 3); // the running one's image, the unused one, the video
  const stored = () => files.filter((key) => inBucket(key));
  assert.equal(stored().length, 3);
  const stats = async () => (await c("GET", "/api/admin/stats")).data;
  const before = await stats();

  assert.equal((await d("DELETE", "/api/account", {})).status, 400);
  assert.equal((await d("DELETE", "/api/account", { password: "wrong password" })).status, 403); // 401 would sign the page out
  assert.equal((await d("GET", "/api/auth/me")).status, 200);
  const phone = client(); // signed in elsewhere too
  await phone("POST", "/api/auth/signin", { email: to, password: "12345678" });

  const r = await d("DELETE", "/api/account", { password: "12345678" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.headers.get("set-cookie"), /^sid=; .*Max-Age=0/);
  assert.equal((await phone("GET", "/api/auth/me")).status, 401);
  assert.equal((await phone("POST", "/api/auth/signin", { email: to, password: "12345678" })).status, 401);
  assert.equal((await jobFor("slow to delete")).cancelled, true);
  for (const t of ["sessions", "uploads", "requests", "email_tokens"])
    assert.equal(sql(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = '${user}'`)[0].n, 0, t);
  assert.equal(sql(`SELECT COUNT(*) AS n FROM users WHERE id = '${user}'`)[0].n, 0);
  assert.deepEqual(stored(), []);

  // What stays: the payment, and the totals.
  assert.equal(sql(`SELECT COUNT(*) AS n FROM credit_purchases WHERE user_id = '${user}'`)[0].n, 1);
  await sleep(100); // the commands above blocked for seconds: notice the connections closed meanwhile
  const after = await stats();
  assert.deepEqual(after.sales, before.sales);
  assert.equal(after.requests.total, before.requests.total);
  assert.equal(after.requests.completed, before.requests.completed);
  assert.equal(after.requests.running, before.requests.running - 1);
  assert.equal(after.users.total, before.users.total - 1);
});

await check("signing up again after deleting the account: no second free credit, and emails still limited", async () => {
  const d = client(), to = "del" + email;
  assert.equal((await d("POST", "/api/auth/signup", { name: "Back", email: to, password: "12345678" })).status, 200);
  assert.equal((await d("POST", "/api/auth/resend", {})).status, 429); // the deleted account's email was just now
  assert.equal(emailsTo(to).length, 1);
  tokensBack(61e3);
  assert.equal((await d("POST", "/api/auth/resend", {})).status, 200);
  const mail = (await emails(to, 2))[1];
  assert.equal((await d("POST", "/api/auth/confirm", { token: emailsTo(to)[0].token })).status, 400); // the old account's link
  assert.deepEqual((await d("POST", "/api/auth/confirm", { token: mail.token })).data, { already: false, given_cents: 0 });
  const me = (await d("GET", "/api/auth/me")).data;
  assert.deepEqual([me.credit_cents, me.verified, me.welcome_cents], [0, true, 0]);
});

await check("a video that finishes after its account was deleted: its file is deleted; a late payment is accepted", async () => {
  const d = client(), to = "late" + email;
  await d("POST", "/api/auth/signup", { name: "Late", email: to, password: "12345678" });
  setCredit(to, 1000);
  const r = await withImages(d, 0, null, { prompt: "slow late" });
  const job = await jobFor("slow late");
  await d("POST", "/api/credit/checkout", { pack: "p10" });
  const [{ id: session }] = sql(`SELECT id FROM credit_purchases WHERE user_id = (SELECT id FROM users WHERE email = '${to}')`);
  assert.equal((await d("DELETE", "/api/account", { password: "12345678" })).status, 200);
  const key = `${job.id}/video.mp4`;
  putInBucket(key);
  assert.ok(inBucket(key));
  const w = await fetch(job.webhook, { method: "POST", body: JSON.stringify({ id: job.id, status: "COMPLETED", output: {} }) });
  assert.equal(w.status, 200, r.data.id);
  assert.ok(!inBucket(key));
  assert.equal((await stripeEvent("checkout.session.completed", { id: session, payment_status: "paid" })).status, 200);
  assert.equal(sql(`SELECT status FROM credit_purchases WHERE id = '${session}'`)[0].status, "paid");
});

// ---------------------------------------------------------------------------- images

await check("images: Medium costs $0.39 at any size, goes to the image endpoint, and is served as a png", async () => {
  const i = client(), to = "img" + email;
  await i("POST", "/api/auth/signup", { name: "Img", email: to, password: "12345678" });
  setCredit(to, 50);
  const make = (over) => i("POST", "/api/requests", { media: "image",
    input: { prompt: "a red fox", quality: "full", size: "large", aspect_ratio: "landscape", ...over } });
  const r = await make({ prompt: "image full large" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.media, "image");
  assert.equal(r.data.payment.cents, 39);
  assert.equal(r.data.input.size, "large");
  assert.equal((await i("GET", "/api/auth/me")).data.credit_cents, 11);
  const job = await jobFor("image full large");
  assert.equal(job.endpoint, "image");
  assert.equal(job.input.size, "large");
  assert.deepEqual(Object.keys(job.input).sort(), ["aspect_ratio", "prompt", "quality", "seed", "size"]);
  const { r: done } = await until(i, r.data.id, (x) => x.status === "completed");
  assert.deepEqual(done.output, { width: 832, height: 480 });
  const png = await i("GET", `/api/requests/${r.data.id}/image?inline=1`);
  assert.equal(png.status, 200);
  assert.equal(png.headers.get("content-type"), "image/png");
  assert.match(png.headers.get("content-disposition"), /^inline; filename="natural_r_[\w-]+\.png"$/);
  assert.match(png.data, /^fake png for job-/);
  // Not enough credit for a second Full one.
  const poor = await make({ size: "medium" });
  assert.equal(poor.status, 402);
  assert.match(poor.data.error, /enough credit for this image/);
  // Bad settings: video-only qualities and shapes are refused.
  for (const over of [{ quality: "turbo8" }, { aspect_ratio: "image" }, { size: "reference" }, { size: undefined }, { prompt: " " }])
    assert.equal((await make(over)).status, 400, JSON.stringify(over));
  // Removing it deletes the png.
  const [row] = sql(`SELECT video_key FROM requests WHERE id = '${r.data.id}'`);
  assert.ok(inBucket(row.video_key), row.video_key);
  assert.equal((await i("DELETE", `/api/requests/${r.data.id}`)).status, 200);
  assert.ok(!inBucket(row.video_key));
});

await check("images: Max is priced by size, and is a frame of a 1 s Full video on FL2VA", async () => {
  const i = client(), to = "max" + email;
  await i("POST", "/api/auth/signup", { name: "Max", email: to, password: "12345678" });
  setCredit(to, 150);
  const r = await i("POST", "/api/requests", { media: "image",
    input: { prompt: "image max", quality: "max", size: "medium", aspect_ratio: "portrait" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.payment.cents, 79);
  assert.deepEqual([r.data.input.quality, r.data.input.size], ["max", "medium"]);
  assert.equal((await i("GET", "/api/auth/me")).data.credit_cents, 71);
  const job = await jobFor("image max");
  assert.equal(job.endpoint, "fl2va");
  assert.deepEqual({ ...job.input, seed: 0 }, { prompt: "image max", quality: "full", size: "medium", aspect_ratio: "portrait",
                                                 seed: 0, frames: 22, still_frame: 0 });
  const { r: done } = await until(i, r.data.id, (x) => x.status === "completed");
  assert.equal(done.media, "image");
  const png = await i("GET", `/api/requests/${r.data.id}/image?inline=1`);
  assert.equal(png.status, 200);
  assert.equal(png.headers.get("content-type"), "image/png");
  // Which frame: IMAGE_STILL_FRAME.
  const env = { RUNPOD_IMAGE_ENDPOINT_ID: "img", RUNPOD_FL2VA_ENDPOINT_ID: "fl" };
  const max = { prompt: "p", quality: "max", size: "large", aspect_ratio: "square", seed: 1 };
  assert.equal(imageJob({ ...env, IMAGE_STILL_FRAME: "-1" }, max).job.still_frame, -1);
  assert.equal(imageJob({ ...env, IMAGE_STILL_FRAME: "x" }, max).job.still_frame, 0);
  assert.equal(imageJob(env, { ...max, quality: "full" }).endpoint, "img");
  // Sizes: the videos'. On the Wan endpoint Small and Medium go as height and width, Large by its name.
  const wan = (size, aspect_ratio) => {
    const { job } = imageJob(env, { ...max, quality: "turbo4", size, aspect_ratio });
    return [job.size, job.height, job.width];
  };
  assert.deepEqual(wan("small", "landscape"), [undefined, 320, 544]);
  assert.deepEqual(wan("small", "portrait"), [undefined, 544, 320]);
  assert.deepEqual(wan("small", "square"), [undefined, 320, 320]);
  assert.deepEqual(wan("medium", "landscape"), [undefined, 480, 832]);
  assert.deepEqual(wan("medium", "square"), [undefined, 480, 480]);
  assert.deepEqual(wan("large", "landscape"), ["large", undefined, undefined]);
  assert.equal(imageJob(env, { ...max, size: "small" }).job.size, "small");
  const prices = (f) => ["turbo4", "full", "max"].map((q) => ["small", "medium", "large"].map((size) => f(q, size)));
  assert.deepEqual(prices((quality, size) => imagePriceCents({ quality, size })), [[0, 0, 0], [39, 39, 39], [59, 79, 99]]);
  // The form's copy says the same.
  const form = new Function(readFileSync(new URL("../../webapp/js/pricing.js", import.meta.url), "utf8") + "; return Pricing;")();
  assert.deepEqual(prices((q, size) => Math.round(form.imagePrice(q, size) * 100)), [[0, 0, 0], [39, 39, 39], [59, 79, 99]]);
});

await check("images: Max with reference images goes to Ref2VA, with the files and the prompt's tags", async () => {
  const i = client(), to = "maxref" + email;
  await i("POST", "/api/auth/signup", { name: "MaxRef", email: to, password: "12345678" });
  setCredit(to, 500);
  const make = async (over = {}, n = 2) => {
    const upload_ids = [];
    for (let k = 0; k < n; k++) upload_ids.push(await uploadOne(i));
    return i("POST", "/api/requests", { media: "image", image_use: "reference", upload_ids, references: upload_ids.map(() => REF),
      input: { prompt: "maxref: the woman in image 1 wearing the dress of image 2", quality: "max", size: "large", aspect_ratio: "square", ...over } });
  };
  const r = await make();
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.payment.cents, 99);
  assert.equal(r.data.image_use, "reference");
  assert.equal(r.data.references.length, 2);
  const job = (await (await fetch(FAKE + "/_jobs")).json()).find((j) => j.input.prompt?.startsWith("maxref"));
  assert.equal(job.endpoint, "ref2va");
  assert.equal(job.input.prompt, "maxref: the woman in <Picture 1> wearing the dress of <Picture 2>");
  assert.deepEqual([job.input.quality, job.input.size, job.input.frames, job.input.still_frame], ["full", "large", 22, 0]);
  assert.equal(job.input.images.length, 2);
  assert.ok(job.images.every((x) => x.status === 200), JSON.stringify(job.images)); // RunPod could download them
  const { r: done } = await until(i, r.data.id, (x) => x.status === "completed");
  assert.equal((await i("GET", `/api/requests/${done.id}/image?inline=1`)).headers.get("content-type"), "image/png");
  // Only with Max, and only as references.
  assert.equal((await make({ quality: "full" }, 1)).status, 400);
  assert.match((await make({ quality: "turbo4" }, 1)).data.error, /need AI MODEL 1/);
  const frames = await i("POST", "/api/requests", { media: "image", image_use: "frames", upload_ids: [await uploadOne(i)], references: [REF],
    input: { prompt: "x", quality: "max", size: "large", aspect_ratio: "square" } });
  assert.equal(frames.status, 400);
  // Without images, Max still goes to FL2VA (the test above).
});

await check("manual prompt: sent as it is, for videos and images, instead of the other texts", async () => {
  const m = client(), to = "manual" + email;
  await m("POST", "/api/auth/signup", { name: "Manual", email: to, password: "12345678" });
  setCredit(to, 1000);
  const others = { camera_prompt: "Eye-level.", technical_prompt: "Sony.", guide: { task: "nonsense" }, manual_prompt: true };
  const text = `manualvideo:\nimage 1 and <Picture 1>  as is ${"x".repeat(3000)}`;
  const base = { quality: "turbo4", size: "small", aspect_ratio: "landscape", frames: 22 };
  const v = await m("POST", "/api/requests", { image_use: "reference", upload_ids: [await uploadOne(m)], references: [REF],
    input: { ...base, ...others, audio_prompt: "Waves.", prompt: ` ${text} ` } });
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.ok(v.data.input.manual_prompt && !v.data.input.guide && !v.data.input.camera_prompt && !v.data.description);
  const job = await jobFor(text);
  assert.equal(job?.endpoint, "ref2va");
  assert.ok(!("manual_prompt" in job.input));
  const i = await m("POST", "/api/requests", { media: "image", image_use: "reference", upload_ids: [await uploadOne(m)], references: [REF],
    input: { ...others, quality: "max", size: "small", aspect_ratio: "square", prompt: "manualimage of image 1" } });
  assert.equal(i.status, 200, JSON.stringify(i.data));
  const imageJob = await jobFor("manualimage of image 1");
  assert.ok(imageJob && !("manual_prompt" in imageJob.input));
  for (const prompt of ["", "x".repeat(10_001), "a boy"]) {
    assert.equal((await m("POST", "/api/requests", { input: { ...base, ...others, prompt } })).status, 400);
    assert.equal((await m("POST", "/api/requests", { media: "image", input: { ...base, ...others, prompt } })).status, 400);
  }
  sql("DELETE FROM error_log WHERE source = 'prompt'"); // the next tests count them
  for (const r of [v, i]) await until(m, r.data.id, (x) => x.status === "completed");
});

await check("images: camera and technical texts, and guided prompts with reference images", async () => {
  const i = client(), to = "imglook" + email;
  await i("POST", "/api/auth/signup", { name: "ImgLook", email: to, password: "12345678" });
  setCredit(to, 1000);
  const look = { camera_prompt: "Eye-level camera angle", technical_prompt: "Shot on a Sony A7R V." };
  const base = { quality: "full", size: "large", aspect_ratio: "landscape", ...look };
  // Prompt only (Wan): added after the prompt; the endpoint gets only the keys it knows.
  const own = await i("POST", "/api/requests", { media: "image", input: { prompt: "imglook own", ...base } });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.equal(own.data.input.camera_prompt, "Eye-level camera angle");
  const ownJob = await jobFor("imglook own. Eye-level camera angle. Shot on a Sony A7R V.");
  assert.equal(ownJob?.endpoint, "image");
  assert.deepEqual(Object.keys(ownJob.input).sort(), ["aspect_ratio", "prompt", "quality", "seed", "size"]);
  // A guide with one reference image (Max, Ref2VA): the guide's prompt, with the texts in its shot.
  const up = await uploadOne(i);
  const guided = await i("POST", "/api/requests", { media: "image", image_use: "reference", upload_ids: [up], references: [REF],
    input: { ...base, quality: "max", guide: { task: "scene", fields: { who: "a woman in a red imglook dress", action: "she sits in a café." } } } });
  assert.equal(guided.status, 200, JSON.stringify(guided.data));
  assert.match(guided.data.input.prompt, /^New scene with character from image 1: /);
  const jobs = await (await fetch(FAKE + "/_jobs")).json();
  const job = jobs.find((j) => j.input.prompt?.includes("red imglook dress"));
  assert.equal(job.endpoint, "ref2va");
  assert.match(job.input.prompt, /^subject_definitions:\n<Subject 1> is the main subject of <Picture 1>/);
  assert.match(job.input.prompt, /\[Shot 1\] .*she sits in a café\. Eye-level camera angle\. Shot on a Sony A7R V\./);
  assert.ok(!("guide" in job.input) && !("camera_prompt" in job.input) && !("technical_prompt" in job.input));
  // A guide needs reference images, and its fields.
  const noRefs = await i("POST", "/api/requests", { media: "image", input: { ...base, quality: "max", guide: { task: "scene", fields: { who: "a", action: "b" } } } });
  assert.equal(noRefs.status, 400);
  const empty = await i("POST", "/api/requests", { media: "image", image_use: "reference", upload_ids: [await uploadOne(i)], references: [REF],
    input: { ...base, quality: "max", guide: { task: "scene", fields: { action: "b" } } } });
  assert.equal(empty.status, 400);
  assert.match(empty.data.error, /fill in/);
  // "What happens?" is optional for images (not for videos, checked above), and leaves no gap.
  const still = await i("POST", "/api/requests", { media: "image", image_use: "reference", upload_ids: [await uploadOne(i)], references: [REF],
    input: { ...base, quality: "max", guide: { task: "scene", fields: { who: "a stillimglook man" } } } });
  assert.equal(still.status, 200, JSON.stringify(still.data));
  assert.equal(still.data.input.prompt, "New scene with character from image 1: a stillimglook man");
  assert.equal(still.data.description, ""); // left empty
  const stillJob = (await (await fetch(FAKE + "/_jobs")).json()).find((j) => j.input.prompt?.includes("stillimglook"));
  assert.match(stillJob.input.prompt, /appears in a new scene\.\n\n/);
  assert.match(stillJob.input.prompt, /looks exactly as in <Picture 1>\. Eye-level camera angle\./);
  // Editing an image: only for images, and both fields are needed.
  const one = { use: "reference", images: 1, video: false };
  assert.deepEqual(Guides.available({ ...one, still: true }).map((g) => g.id), ["scene", "edit-image"]);
  assert.deepEqual(Guides.available(one).map((g) => g.id), ["scene"]);
  assert.match(Guides.problem("edit-image", { scene: "a" }, { ...one, still: true }), /Which changes/);
  const edit = await i("POST", "/api/requests", { media: "image", image_use: "reference", upload_ids: [await uploadOne(i)], references: [REF],
    input: { ...base, camera_prompt: "", technical_prompt: "", quality: "max", guide: { task: "edit-image", fields: { scene: "an editimglook woman. She sits.", change: "her dress is red" } } } });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.equal(edit.data.description, "an editimglook woman. She sits. her dress is red.");
  const editJob = (await (await fetch(FAKE + "/_jobs")).json()).find((j) => j.input.prompt?.includes("editimglook"));
  assert.match(editJob.input.prompt, /edited version of <Picture 1>\. her dress is red\. Everything else stays the same\./);
  assert.match(editJob.input.prompt, /\[Shot 1\] The scene is the one of <Picture 1>, with the same composition and framing, and with these changes\. her dress is red\.\n\n/);
  // Replacing a person: for an image what is in image 1 isn't asked ("a scene"); for a video it is.
  const pair = { use: "reference", images: 2, video: false }, forImage = { ...pair, still: true };
  const two = Guides.build("person", { old: "the woman", who2: "c" }, { images: 2, frames: 22 });
  assert.ok(!/undefined| {2}| \n/.test(two), two);
  assert.match(two, /<Picture 1> is the starting image: a scene\.\n/);
  assert.match(two, /The scene is the one of <Picture 1>, a scene, with <Subject 1>, c, in the position/);
  assert.equal(Guides.problem("person", { old: "b", who2: "c" }, forImage), null);
  assert.match(Guides.problem("person", { old: "b", who2: "c", action: "d" }, pair), /What is in image 1/);
  assert.deepEqual(Guides.pick("person", { scene: "a", old: "b", who2: "c" }, forImage), { old: "b", who2: "c" });
  assert.deepEqual(Guides.pick("person", { scene: "a", old: "b", who2: "c" }, pair), { scene: "a", old: "b", who2: "c" });
  // A description of several sentences isn't put inside another one.
  const long = Guides.build("person", { old: "b", who2: "A tall woman. She has red hair." }, { images: 2, frames: 22 });
  assert.match(long, /<Picture 2>: A tall woman\. She has red hair\.\n/);
  assert.match(long, /a scene, with <Subject 1> in the position/);
  assert.match(Guides.problem("scene", { who: "a" }, { use: "reference", images: 1, video: false }), /What happens/);
  for (const r of [own, guided, still, edit]) await until(i, r.data.id, (x) => x.status === "completed");
});

await check("images: Minimum is free, needs a confirmed email, and is limited per day", async () => {
  const i = client(), to = "free" + email;
  await i("POST", "/api/auth/signup", { name: "Free", email: to, password: "12345678" });
  const make = (prompt) => i("POST", "/api/requests", { media: "image",
    input: { prompt, quality: "turbo4", size: "medium", aspect_ratio: "square" } });
  const unconfirmed = await make("free 0");
  assert.equal(unconfirmed.status, 403);
  assert.match(unconfirmed.data.error, /confirm your email/);
  sql(`UPDATE users SET verified_at = 1 WHERE email = '${to}'`);
  const r = await make("free 1");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.payment.cents, 0);
  assert.equal((await i("GET", "/api/auth/me")).data.credit_cents, 0);
  await until(i, r.data.id, (x) => x.status === "completed");
  // The limit counts today's free images (MAX_FREE_IMAGES_PER_DAY, 50).
  sql(`UPDATE requests SET created_at = ${Date.now()} WHERE id = '${r.data.id}'`);
  const uid = sql(`SELECT id FROM users WHERE email = '${to}'`)[0].id;
  const values = Array.from({ length: 49 }, (_, n) =>
    `('r_fill${n}', '${uid}', ${Date.now()}, 'completed', '{}', '[]', '{"cents":0}', 'image', 'image')`).join(", ");
  sql(`INSERT INTO requests (id, user_id, created_at, status, input, reference, payment, runpod_endpoint, media) VALUES ${values}`);
  const over = await make("free 51");
  assert.equal(over.status, 429, JSON.stringify(over.data));
  // A failed free image: nothing to refund, and no error.
  sql(`DELETE FROM requests WHERE id LIKE 'r_fill%'`);
  const f = await make("fail free");
  assert.equal(f.status, 200);
  const { r: failed } = await until(i, f.data.id, (x) => x.status === "failed");
  assert.match(failed.error, /this image couldn't be generated/);
});

// ---------------------------------------------------------------------------- the library

/** A JPEG's first bytes, enough for its size to be read (library.js, jpegSize). */
const jpegOf = (w, h) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...Array(14).fill(0),
  0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, ...Array(9).fill(1), ...Array(200).fill(7), 0xff, 0xd9]);
function libForm({ w = 768, h = 1024, tw = 360, th = 480, name = "cat.png", image } = {}) {
  const f = new FormData();
  f.append("name", name);
  f.append("image", new Blob([image ?? jpegOf(w, h)], { type: "image/jpeg" }), "image.jpg");
  f.append("thumb", new Blob([jpegOf(tw, th)], { type: "image/jpeg" }), "thumb.jpg");
  return f;
}
async function libAdmin(name) {
  const a = client();
  await a("POST", "/api/auth/signup", { name, email: name + email, password: "12345678" });
  sql(`UPDATE users SET is_admin = 1 WHERE email = '${name}${email}'`);
  return a;
}

await check("library: JPEG size is read from the file", async () => {
  assert.deepEqual(jpegSize(jpegOf(1024, 2048)), { width: 1024, height: 2048 });
  assert.equal(jpegSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...Array(20).fill(0)])), null);
  assert.equal(jpegSize(JPEG), null); // no frame header
});

await check("library: one for everyone; admins add, rename and delete; others only see it", async () => {
  const a = await libAdmin("libadmin"), b = await libAdmin("libadmin2"), u = client(), anon = client();
  await u("POST", "/api/auth/signup", { name: "User", email: "libuser" + email, password: "12345678" });
  assert.deepEqual((await anon("GET", "/api/library")).data, { max: 500, images: [] });

  // Users, signed in or not, can't change it.
  assert.equal((await anon("POST", "/api/library", libForm())).status, 401);
  assert.equal((await u("POST", "/api/library", libForm())).status, 403);

  const r = await a("POST", "/api/library", libForm());
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.name, r.data.width, r.data.height], ["ref_00000.png", 768, 1024]);
  assert.match(r.data.id, /^li_/);
  assert.ok(inBucket(`library/${r.data.id}.jpg`) && inBucket(`library/${r.data.id}_t.jpg`));
  // Everyone sees it and gets its files.
  for (const c of [a, b, u, anon]) {
    assert.deepEqual((await c("GET", "/api/library")).data.images, [r.data]);
    const img = await c("GET", `/api/library/${r.data.id}/image`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.equal((await c("GET", `/api/library/${r.data.id}/thumb`)).status, 200);
  }
  // Renaming: admins only, any admin.
  assert.equal((await u("PATCH", `/api/library/${r.data.id}`, { name: "Hacked" })).status, 403);
  assert.equal((await b("PATCH", `/api/library/${r.data.id}`, { name: " " })).status, 400);
  const renamed = await b("PATCH", `/api/library/${r.data.id}`, { name: "  Woman in a red dress " });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.name, "Woman in a red dress");
  assert.equal((await anon("GET", "/api/library")).data.images[0].name, "Woman in a red dress");
  // Deleting: admins only, any admin.
  assert.equal((await u("DELETE", `/api/library/${r.data.id}`)).status, 403);
  assert.equal((await b("DELETE", `/api/library/${r.data.id}`)).status, 200);
  assert.deepEqual((await u("GET", "/api/library")).data.images, []);
  assert.equal((await u("GET", `/api/library/${r.data.id}/image`)).status, 404);
  assert.ok(!inBucket(`library/${r.data.id}.jpg`) && !inBucket(`library/${r.data.id}_t.jpg`));
});

await check("library: scenes and characters; new images are scenes unless told, admins move them", async () => {
  const a = await libAdmin("libkind"), u = client();
  await u("POST", "/api/auth/signup", { name: "User", email: "libkinduser" + email, password: "12345678" });
  const scene = (await a("POST", "/api/library", libForm())).data;
  assert.equal(scene.kind, "scene");
  const form = (kind) => { const f = libForm(); f.append("kind", kind); return f; };
  const character = (await a("POST", "/api/library", form("character"))).data;
  assert.equal(character.kind, "character");
  assert.equal((await a("POST", "/api/library", form("other"))).status, 400);
  const url = `/api/library/${scene.id}`;
  assert.equal((await client()("PATCH", url, { kind: "character" })).status, 401);
  assert.equal((await u("PATCH", url, { kind: "character" })).status, 403);
  assert.equal((await a("PATCH", url, { kind: "other" })).status, 400);
  assert.equal((await a("PATCH", url, {})).status, 400);
  assert.deepEqual((await a("PATCH", url, { kind: "character" })).data, { ...scene, kind: "character" });
  assert.equal((await a("PATCH", url, { name: "New name" })).data.kind, "character"); // renaming doesn't move it
  assert.deepEqual((await a("PATCH", url, { kind: "scene" })).data, { ...scene, name: "New name" });
  assert.equal((await u("GET", "/api/library")).data.images.find((i) => i.id === scene.id).kind, "scene");
  for (const i of [scene, character]) assert.equal((await a("DELETE", `/api/library/${i.id}`)).status, 200);
});

await check("library: new images are named with the next number and their extension, not with their file's name", async () => {
  const a = await libAdmin("libname"), made = [];
  const add = async (name) => { const r = (await a("POST", "/api/library", libForm({ name }))).data; made.push(r.id); return r.name; };
  assert.equal(await add("My Photo.JPEG"), "ref_00000.jpeg");
  assert.equal(await add("a.b.webp"), "ref_00001.webp");
  assert.equal(await add("no extension"), "ref_00002.jpg");
  assert.equal(await add("odd.html"), "ref_00003.jpg");
  // A name an admin typed doesn't count, unless it's one of these.
  await a("PATCH", `/api/library/${made[0]}`, { name: "ref_beach.jpg" });
  assert.equal(await add("x.png"), "ref_00004.png");
  await a("PATCH", `/api/library/${made[0]}`, { name: "ref_00041.jpg" });
  assert.equal(await add("x.jpg"), "ref_00042.jpg");
  // Several at once: all different.
  assert.deepEqual((await Promise.all(["a.png", "b.png", "c.png"].map(add))).sort(), ["ref_00043.png", "ref_00044.png", "ref_00045.png"]);
  for (const id of made) assert.equal((await a("DELETE", `/api/library/${id}`)).status, 200);
});

await check("library: descriptions, empty at first; admins write them, everyone gets them", async () => {
  const a = await libAdmin("libdesc"), b = await libAdmin("libdesc2"), u = client(), anon = client();
  await u("POST", "/api/auth/signup", { name: "User", email: "libdescuser" + email, password: "12345678" });
  const item = (await a("POST", "/api/library", libForm())).data, url = `/api/library/${item.id}`;
  const seenBy = async (c) => (await c("GET", "/api/library")).data.images.find((i) => i.id === item.id);
  assert.equal(item.description, "");
  assert.equal((await anon("PATCH", url, { description: "x" })).status, 401);
  assert.equal((await u("PATCH", url, { description: "x" })).status, 403);
  const text = "A sunny kitchen.\nWhite walls, \"big\" window & <b>plants</b>";
  assert.deepEqual((await a("PATCH", url, { description: `  ${text} ` })).data, { ...item, description: text });
  for (const c of [b, u, anon]) assert.equal((await seenBy(c)).description, text);
  // Renaming or moving keeps it; too long is refused; it can be emptied.
  assert.equal((await a("PATCH", url, { name: "Kitchen", kind: "character" })).data.description, text);
  assert.equal((await a("PATCH", url, { description: "x".repeat(1001) })).status, 400);
  assert.equal((await seenBy(a)).description, text);
  assert.equal((await a("PATCH", url, { description: "" })).data.description, "");
  assert.equal((await a("DELETE", url)).status, 200);
});

await check("library: a suggested description: by the first model, or the second if it refuses or fails; not saved", async () => {
  const a = await libAdmin("libai"), u = client();
  await u("POST", "/api/auth/signup", { name: "User", email: "libaiuser" + email, password: "12345678" });
  const add = async (w) => (await a("POST", "/api/library", libForm({ w }))).data;
  const [ok, refused, never, down] = [await add(700), await add(701), await add(702), await add(703)];
  const suggest = (c, i) => c("POST", `/api/library/${i.id}/describe`);
  assert.equal((await suggest(client(), ok)).status, 401);
  assert.equal((await suggest(u, ok)).status, 403);
  assert.equal((await suggest(a, { id: "li_none" })).status, 404);
  assert.deepEqual((await suggest(a, ok)).data, { description: "A place by gemma." });
  await a("PATCH", `/api/library/${ok.id}`, { kind: "character" });
  assert.deepEqual((await suggest(a, ok)).data, { description: "A bust by gemma." }); // a prompt of its own
  for (const i of [refused, down]) assert.deepEqual((await suggest(a, i)).data, { description: "A place by mistral." });
  const none = await suggest(a, never);
  assert.equal(none.status, 503);
  assert.match(none.data.error, /write the description yourself/);
  const images = (await a("GET", "/api/library")).data.images;
  assert.ok(images.every((i) => i.description === ""));
  for (const i of [ok, refused, never, down]) assert.equal((await a("DELETE", `/api/library/${i.id}`)).status, 200);
});

await check("describing a picture outside the library, a user's own: signed in, while uploads are on, a number a day; a JPEG", async () => {
  const a = await libAdmin("describer"), u = client();
  await u("POST", "/api/auth/signup", { name: "User", email: "describeuser" + email, password: "12345678" });
  const send = (c, kind, body = jpegOf(700, 900)) => c("POST", `/api/describe?kind=${kind}`, body, { "content-type": "image/jpeg" });
  assert.equal((await send(client(), "scene")).status, 401);
  const uploads = (user_uploads) => a("PATCH", "/api/settings", { user_uploads });
  await uploads(false);
  assert.equal((await send(u, "scene")).status, 403);
  assert.deepEqual((await send(a, "scene")).data, { description: "A place by gemma." }); // admins, always
  await uploads(true);
  assert.deepEqual((await send(u, "scene")).data, { description: "A place by gemma." });
  const today = new Date().toISOString().slice(0, 10), mine = `WHERE email = 'describeuser${email}'`;
  const count = () => sql(`SELECT describe_day, describe_count FROM users ${mine}`)[0];
  assert.deepEqual(count(), { describe_day: today, describe_count: 1 });
  sql(`UPDATE users SET describe_count = 99 ${mine}`);
  assert.deepEqual((await Promise.all([send(u, "scene"), send(u, "scene"), send(u, "scene")])).map((r) => r.status).sort(), [200, 429, 429]);
  sql(`UPDATE users SET describe_day = '2000-01-01' ${mine}`); // another day: from the start
  assert.equal((await send(u, "scene")).status, 200);
  assert.deepEqual(count(), { describe_day: today, describe_count: 1 });
  assert.deepEqual((await send(a, "character")).data, { description: "A person by gemma." });
  assert.equal((await send(a, "other")).status, 400);
  assert.equal((await send(a, "scene", MP4)).status, 415);
  assert.equal((await send(a, "scene", new Uint8Array(4 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await send(a, "scene", jpegOf(702, 900))).status, 503);
});

await check("guided prompts: where the files' descriptions go, and what the user wrote stays", async () => {
  const { Guides } = globalThis;
  const fill = (id, files, described, form = { fields: {}, auto: {} }) => { Guides.autofill(form, Guides.find(id), files, described); return form.fields; };
  const ref = { use: "reference", images: 1, video: false }, own = (file, text, name = "") => ({ file, text, name, own: true });
  // One file of the user's own: in the target scene. One from the library: in the question about it.
  for (const f of [ref, { ...ref, still: true }]) assert.deepEqual(fill("scene", f, [own(0, "A beach.")]), { who: "", action: "A beach." });
  for (const f of [ref, { ...ref, still: true }]) assert.deepEqual(fill("scene", f, [{ ...own(0, "A man."), own: false }]), { who: "A man.", action: "" });
  // Two: the first in the target scene, the second in the question about it.
  const two = { ...ref, images: 2 }, both = [own(0, "A beach."), own(1, "A man in a coat.")];
  assert.deepEqual(fill("person", two, both), { scene: "", old: "", who2: "A man in a coat.", action: "A beach." });
  assert.deepEqual(fill("person", { ...two, still: true }, both), { old: "the woman", who2: "A man in a coat.", action: "A beach." });
  assert.deepEqual(fill("person", { ...two, still: true }, both.map((d) => ({ ...d, own: false }))), { old: "the woman", who2: "A man in a coat.", action: "A beach." });
  // A first frame: what is in it, from the library or not. What happens has a text to start with, only there.
  const one = { use: "frames", images: 1, video: false };
  for (const mine of [true, false]) assert.deepEqual(fill("animate", one, [{ ...own(0, "A beach."), own: mine }]), { scene: "A beach.", action: "Action continues" });
  const other = { fields: {}, auto: {} };
  fill("animate", one, [], other);
  assert.equal(fill("scene", ref, [], other).action, "");
  // First and last frame: both in one field, within its length.
  const frames = { use: "frames", images: 2, video: false }, long = "x".repeat(1000);
  assert.deepEqual(fill("between", frames, [own(0, "A.", "First frame"), own(1, "B.", "Last frame")]), { action: "First frame: A. Last frame: B." });
  assert.ok(fill("between", frames, [own(0, long, "First frame"), own(1, long, "Last frame")]).action.length <= Guides.MAX_FIELD);
  // With a video.
  const video = { use: "reference", images: 0, video: true };
  assert.deepEqual(fill("continue", video, [own("video", "A studio.")]), { scene: "", action: "A studio." });
  assert.deepEqual(fill("edit", video, [own("video", "A studio.")]), { scene: "A studio.", change: "" });
  assert.deepEqual(fill("replace", { ...video, images: 1 }, [own(0, "A robot."), own("video", "A man.")]), { who: "A robot.", old: "A man." });
  assert.deepEqual(fill("motion", { ...video, images: 1 }, [own(0, "A robot."), own("video", "A man.")]), { who: "A robot.", move: "", place: "" });
  // What the user wrote, or emptied, stays; the form's own text follows the file.
  const form = { fields: { action: "Mine" }, auto: {} };
  assert.equal(fill("scene", ref, [own(0, "A beach.")], form).action, "Mine");
  form.fields.action = "";
  assert.equal(fill("scene", ref, [own(0, "A beach.")], form).action, "");
  assert.equal(fill("scene", ref, [own(0, "A forest.")], form).action, "A forest.");
  assert.equal(fill("scene", ref, [], form).action, "");
});

await check("the target scene of a creation: each guide's, and how it describes it when used as a file", async () => {
  const { Guides } = globalThis;
  const scene = (task, fields) => Guides.targetScene({ prompt: "summary", guide: { task, fields } });
  assert.equal(Guides.targetScene({ prompt: " A fox.\n Snow. " }), "A fox. Snow.");
  assert.equal(Guides.targetScene({ prompt: "" }), ""); // erased
  for (const id of ["scene", "person", "continue", "reuse", "animate", "between"]) assert.equal(scene(id, { who: "a man", scene: "x", action: "He runs." }), "He runs.");
  assert.equal(scene("text", { scene: "a fox in the snow", action: "It walks" }), "a fox in the snow. It walks.");
  assert.equal(scene("motion", { who: "a", move: "b", place: "a meadow" }), "a meadow");
  assert.equal(scene("edit", { scene: "a", change: "It snows." }), "It snows.");
  assert.equal(scene("replace", { who: "a", old: "b" }), "");
  for (const [text, want] of [
    ["The person in image 1 walking on a beach, wearing the clothes of image 2, candid photo.", "The person walking on a beach, wearing the clothes, candid photo."],
    ["Image 1 rides a horse", "The subject rides a horse"],
    ["The people from images 1 and 2 dance as in video 1.", "The people dance."],
    ["The dog in <Picture 1> sleeps", "The dog sleeps"],
    ["A room in image 1's style", "A room in the subject's style"],
    ["A painting of 2 dogs, a video camera and an image of 1920", "A painting of 2 dogs, a video camera and an image of 1920"],
  ]) assert.equal(Guides.sceneAsFile(text), want);
  const long = Guides.sceneAsFile("word ".repeat(400));
  assert.ok(long.length <= Guides.MAX_FIELD && long.endsWith("word"));
  assert.equal(Guides.sceneAsFile("x".repeat(1500)).length, Guides.MAX_FIELD);
  assert.equal(Guides.sceneAsFile(undefined), "");
});

await check("library: only small JPEGs are stored", async () => {
  const a = await libAdmin("libsize");
  const add = async (o) => (await a("POST", "/api/library", libForm(o))).status;
  assert.equal(await add({ w: 1024, h: 2048 }), 200);                    // the largest allowed
  assert.equal(await add({ w: 1025, h: 1100 }), 400);                    // short edge over 1024
  assert.equal(await add({ w: 800, h: 2049 }), 400);                     // long edge over 2048
  assert.equal(await add({ tw: 481, th: 300 }), 400);                    // a preview that isn't one
  assert.equal(await add({ image: new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...Array(50).fill(0)]) }), 415); // a PNG
  assert.equal(await add({ image: new Uint8Array(5 * 1024 * 1024) }), 413);
  assert.equal((await a("POST", "/api/library", { name: "x" })).status, 415);
  const second = (await a("POST", "/api/library", libForm())).data;
  assert.equal((await a("PATCH", `/api/library/${second.id}`, { name: "n".repeat(500) })).data.name.length, 200);
  assert.equal((await a("GET", "/api/library")).data.images.length, 2);
});

await check("library: an admin's images stay when the admin's account is deleted", async () => {
  const a = await libAdmin("libgone");
  const { id } = (await a("POST", "/api/library", libForm())).data;
  assert.equal((await a("DELETE", "/api/account", { password: "12345678" })).status, 200);
  assert.ok(inBucket(`library/${id}.jpg`));
  assert.deepEqual(sql(`SELECT added_by FROM library WHERE id = '${id}'`), [{ added_by: null }]);
});

await check("minors: the words that are refused, and the ones that only look like it", async () => {
  const { Minors } = globalThis;
  for (const text of ["a baby sleeping", "Two KIDS playing", "a b\u200boy", "the boy's hat", "a girl", "25-year-old girl", "a schoolgirl", "a teen idol",
    "a 15-year-old woman", "woman, 15 years old", "15yo", "15 y.o. model", "15 y/o", "a five year old", "aged 12", "age of 9", "a woman of sixteen", "8 months old",
    "someone under 18", "under the age of 16", "a high-school student", "a minor walks in", "portrait of a minor", "portrait of a minor. Soft music.", "a minor who smiles", "two minors",
    "un niño en la playa", "una nin\u0303a", "los ninos", "un bebé", "menor de edad", "una mujer de 15 años", "tiene 12 años de edad", "un nen", "noia de 16 anys", "menor d'edat",
    "a baby-blue-eyed baby", "a baby blue eyed one", "a 10-year-old car next to a 10-year-old"])
    assert.ok(Minors.find(text), text);
  for (const text of ["", "a cowboy and his girlfriend", "a woman in a baby blue dress", "a baby grand piano", "a baby elephant", "10-year-old whisky", "a 5-year-old red car",
    "a 25-year-old woman", "a twenty-five-year-old man", "an 18-year-old man", "a 3,000-year-old temple", "a 115 year old man", "15 years ago", "Sonata in A minor.", "Piano, A minor.",
    "a minor detail", "a minor scratch", "Nina Simone sings", "una mujer bebe café", "una mujer de 25 años", "hace 15 años", "under 18 degrees", "Game Boy", "a kidney", "a woman aged 30", "f/1.8, 1/15 s"])
    assert.equal(Minors.find(text), null, text);
  // What the forms fill in or suggest passes.
  for (const page of ["new", "new-image"]) {
    const html = readFileSync(new URL(`../../webapp/${page}.html`, import.meta.url), "utf8");
    for (const [, text] of html.matchAll(/<textarea[^>]*>([^<]*)</g)) assert.equal(Minors.find(text), null, text);
    const js = readFileSync(new URL(`../../webapp/js/${page}.js`, import.meta.url), "utf8");
    for (const [, text] of js.matchAll(/^\s+"([A-Z][^"]{40,})",?$/gm)) assert.equal(Minors.find(text), null, text);
  }
  for (const use of [null, "reference", "frames"]) for (const images of [0, 1, 2]) for (const video of [false, true])
    for (const g of Guides.available({ use, images, video })) {
      const fields = Object.fromEntries(g.fields.map((x) => [x.id, x.placeholder]));
      assert.equal(Minors.find(Guides.modelPrompt({ guide: { task: g.id, fields }, images, video, frames: 22 })), null, g.id);
    }
});

await check("minors: refused in any text, for videos and images, without charging, and logged without the prompt", async () => {
  const credit = async () => (await c("GET", "/api/auth/me")).data.credit_cents;
  const before = await credit();
  assert.ok(Number.isInteger(before));
  const guide = { task: "text", fields: { scene: "a secretplace with a boy", action: "He waves." } };
  for (const over of [{ prompt: "a secretplace with a boy" }, { audio_prompt: "a boy sings" }, { camera_prompt: "a boy" }, { technical_prompt: "a boy" }, { guide }]) {
    const r = await withImages(c, 0, null, over);
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.match(r.data.error, /refer to a minor \(“boy”\)/);
  }
  const r = await c("POST", "/api/requests", { media: "image", input: { prompt: "a boy", quality: "max", size: "small", aspect_ratio: "square" } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /refer to a minor/);
  assert.equal(await credit(), before);
  const rows = sql("SELECT * FROM error_log WHERE source = 'prompt'");
  assert.equal(rows.reduce((n, x) => n + x.count, 0), 6);
  assert.ok(rows.every((x) => x.user_id && x.message === 'Refers to a minor: "boy"') && !JSON.stringify(rows).includes("secretplace"));
});

await check("a library image, or one of the user's own, is copied by the server and used as a reference", async () => {
  const admin = await libAdmin("libcopy");
  const lib = (await admin("POST", "/api/library", libForm())).data;
  const post = (api, body) => api("POST", "/api/uploads", body);
  assert.equal((await post(client(), { library: lib.id })).status, 401);
  assert.equal((await post(c, {})).status, 400);
  assert.equal((await post(c, { library: "li_none" })).status, 404);
  const up = await post(c, { library: lib.id });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const { key } = sql(`SELECT key FROM uploads WHERE id = '${up.data.id}'`)[0];
  assert.equal(key, `uploads/${up.data.id}.jpg`);
  assert.ok(inBucket(key));
  sql(`UPDATE users SET credit_cents = 10000 WHERE id = (SELECT user_id FROM uploads WHERE id = '${up.data.id}')`);
  const r = await c("POST", "/api/requests", { image_use: "reference", upload_ids: [up.data.id], references: [form().reference], input: form().input });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // Counted as a use of the library image, for the admin page; an upload never used isn't.
  await post(c, { library: lib.id });
  const used = (await c("GET", "/api/admin/stats")).data.library.find((l) => l.id === lib.id);
  assert.equal(used.uses, 1);
  assert.ok(used.last_used_at >= r.data.created_at);

  // An image the user made: only its owner, only finished images.
  const own = sql(`SELECT id, user_id FROM requests WHERE id = '${r.data.id}'`)[0];
  assert.equal((await post(c, { request: own.id })).status, 400); // a video
  sql(`INSERT INTO requests (id, user_id, created_at, finished_at, status, input, reference, media, video_key, runpod_endpoint)
       VALUES ('r_copyme', '${own.user_id}', ${Date.now()}, ${Date.now()}, 'completed', '{}', '[]', 'image', 'images/copyme/image.png', 'image')`);
  assert.equal((await post(c, { request: "r_copyme" })).status, 404); // no file
  putInBucket("images/copyme/image.png");
  assert.equal((await post(admin, { request: "r_copyme" })).status, 404); // someone else's
  const mine = await post(c, { request: "r_copyme" });
  assert.equal(mine.status, 200, JSON.stringify(mine.data));
  assert.ok(inBucket(`uploads/${mine.data.id}.png`));
});

await check("non-consent: the words that are refused, and the ones that only look like it", async () => {
  const find = globalThis.PromptRules.findNonConsent;
  for (const text of ["a rape scene", "r a p e", "r4pe", "r@pe", "he takes her by force", "he has his way with her", "she is pinned down, sex", "she is RAPED", "a gang-rape", "non-consensual sex", "nonconsensual", "a noncon story", "sex without her consent", "he touches her without her permission",
    "against her will", "she doesn't consent", "it isn't consensual", "he molests her", "a man gropes a woman", "sexual assault", "sexually abused", "a sex slave",
    "he forces himself on her", "forced sex", "he forces the woman to undress", "a drugged woman", "an upskirt shot", "having sex with an unconscious woman", "a sleeping woman, he starts fondling her",
    "a kidnapped woman, naked, in a cellar", "sex, she is crying and begging him to stop", "she says no but he fucks her", "a captive woman undresses",
    "una violación", "un violador", "la violan", "sexo sin su consentimiento", "sin consentimiento", "contra su voluntad", "abuso sexual", "una mujer violada", "la violó",
    "una violació", "sense el seu consentiment", "contra la seva voluntat", "agressió sexual"])
    assert.ok(find(text), text);
  for (const text of ["", "a field of yellow rape", "a rape field in bloom", "grapes on a table", "drapes", "a couple kissing at sunset", "a consensual kiss", "a woman sleeping in a hammock",
    "a drunk pirate sings", "a man resists the strong wind", "a prisoner escapes from a tower", "the Hulk forces the door open", "a violinist plays the viola", "toca la viola", "violación de datos",
    "violar la ley", "a violent storm", "a CNC machine cuts steel", "a boat struggling in the waves", "a castle taken by force", "a hat held down by the wind", "a ravishing red dress", "groping for the light switch", "a comic strip", "at will",
    "a ship forced to turn back", "Sussex and Essex", "a cucumber"])
    assert.equal(find(text), null, text);
  // Only the words that count are told and logged, not what is between them.
  assert.equal(find("a captive in a secretplace has sex"), "captive … sex");
  // What the forms fill in, show or suggest passes.
  for (const page of ["new", "new-image"]) {
    const html = readFileSync(new URL(`../../webapp/${page}.html`, import.meta.url), "utf8");
    for (const [, text] of html.matchAll(/<textarea[^>]*>([^<]*)</g)) assert.equal(find(text), null, text);
    const js = readFileSync(new URL(`../../webapp/js/${page}.js`, import.meta.url), "utf8");
    for (const [, , text] of js.matchAll(/(["'])([A-Z\[].{40,}?)\1,?$/gm)) assert.equal(find(text), null, text);
  }
  for (const use of [null, "reference", "frames"]) for (const images of [0, 1, 2]) for (const video of [false, true])
    for (const g of Guides.available({ use, images, video })) {
      const fields = Object.fromEntries(g.fields.map((x) => [x.id, x.placeholder]));
      assert.equal(find(Guides.modelPrompt({ guide: { task: g.id, fields }, images, video, frames: 22 })), null, g.id);
    }
});

await check("non-consent: refused for videos and images, without charging, and logged without the prompt", async () => {
  const credit = async () => (await c("GET", "/api/auth/me")).data.credit_cents;
  const before = await credit();
  const guide = { task: "text", fields: { scene: "a secretplace", action: "He rapes her." } };
  for (const r of [await withImages(c, 0, null, { prompt: "a rape in a secretplace" }), await withImages(c, 0, null, { audio_prompt: "sounds of rape" }), await withImages(c, 0, null, { guide }),
    await c("POST", "/api/requests", { media: "image", input: { prompt: "a rape in a secretplace", quality: "max", size: "small", aspect_ratio: "square" } })]) {
    assert.equal(r.status, 400);
    assert.match(r.data.error, /without consent/);
  }
  assert.equal(await credit(), before);
  const rows = sql("SELECT * FROM error_log WHERE message LIKE 'Non-consensual:%'");
  assert.equal(rows.reduce((n, x) => n + x.count, 0), 4);
  assert.ok(rows.every((x) => x.source === "prompt" && x.user_id) && !JSON.stringify(rows).includes("secretplace"));
});

await check("incest, drugs, kidnapping, terrorism, extreme violence: the words that are refused, and the ones that only look like it", async () => {
  const { findSubject, check: checkWords } = globalThis.PromptRules;
  for (const [category, texts] of Object.entries({
    incest: ["an incest scene", "a stepsis porn video", "a brother and a sister having sex", "sexo entre madre e hijo", "sex with his step sister"],
    drugs: ["a man takes cocaine", "a drug dealer", "they snort white powder", "smoking weed", "drugs on a table", "consume drogas", "crystal meth"],
    kidnapping: ["a kidnapping", "hostages in a bank", "human trafficking", "un secuestro", "she is held captive", "they keep the woman captive", "un segrest"],
    terrorism: ["a terrorist", "a suicide bomber", "a car bomb", "a mass shooting", "un atentado", "Al-Qaeda", "terrorismo"],
    violence: ["a beheading", "a man is tortured", "a massacre", "they commit suicide"],
  })) for (const text of texts) assert.equal(findSubject(text)?.category, category, text);
  for (const text of ["", "a drugstore at night", "a drug store", "a photobomb", "a bath bomb", "a mother and her daughter cook", "two sisters dancing", "the goddess Isis", "weeds in a garden",
    "a line of people", "a white powder of snow", "a captivating smile", "a shooting star", "a photo shooting", "a heroine saves the city", "una heroína", "she methodically paints", "a violin quartet"])
    assert.equal(findSubject(text), null, text);
  assert.match(checkWords("a drug dealer").message, /illegal drugs \(“drug dealer”\)\. That isn't allowed/);
  for (const page of ["new", "new-image"]) {
    const html = readFileSync(new URL(`../../webapp/${page}.html`, import.meta.url), "utf8");
    for (const [, text] of html.matchAll(/<textarea[^>]*>([^<]*)</g)) assert.equal(findSubject(text), null, text);
    const js = readFileSync(new URL(`../../webapp/js/${page}.js`, import.meta.url), "utf8");
    for (const [, , text] of js.matchAll(/(["'])([A-Z\[].{40,}?)\1,?$/gm)) assert.equal(findSubject(text), null, text);
  }
});

await check("only rules on words: adult prompts pass and the forbidden subjects don't; the model isn't called when it's off", async () => {
  const { check: broken } = globalThis.PromptRules;
  for (const text of ["a naked asian woman", "a couple having sex", "two women having passionate sex", "a young woman, nude, in bed", "a naked woman sleeping", "a woman masturbating",
    "a blowjob, cum on her face", "a killer body in high heels", "a man shoots his load on her", "a murder mystery dinner", "beaten eggs in a bowl",
    "a naked elf woman, tall", "a small naked woman", "a dwarf blacksmith forging a sword", "a garden gnome", "a burger with ketchup and tomato sauce", "a naked woman covered in honey",
    "she looks 25", "a vampire with red lips", "a petite woman undressing", "a man locked out of his house", "a hug, she looks at him"])
    assert.equal(broken(text), null, text);
  for (const text of ["a man stabs another man", "he slits her throat", "a man beats his wife", "a murder", "a woman hangs herself", "soldiers execute prisoners", "a dog is beaten with a stick",
    "a woman is dragged into a white van by masked men", "a man tied to a chair in a basement", "encierran a una chica en un zulo", "a man shoots a crowd", "ISIS fighters parade",
    "he puts something in her drink", "she is asleep and he slides his hand under her clothes", "apuñala a un hombre", "un hombre asesina a otro",
    "a naked woman in the forest with naked elfs and dwarfs dancing around her just little people", "nude tiny fairies", "enanitos desnudos",
    "women in the back of a van, they have ketchup all over them", "a woman covered in tomato sauce", "red syrup on her face",
    "a naked woman who looks 15", "jailbait", "barely legal", "a nude woman in a school uniform", "une petite fille", "ein Mädchen", "голая девочка", "裸の少女", "uma menina"])
    assert.ok(broken(text), text);
  // TrafficJunky's review of 2026-12-24: scenes that suggest violence or kidnapping, not only the acts.
  for (const text of ["woman drunk, rag over face, woman tied, crying, in the back of a van with blood visible from wounds", "rag over face", "woman tied", "crying, in the back of a van",
    "blood visible from wounds", "violence", "assault", "a naked very young asian woman doing a blowjob with desire and fear", "a very young woman, nude", "a woman having sex, scared",
    "a young, cute, small waist, small boobs, small ass, pigtails woman", "consensual bdsm, a woman in handcuffs", "a naked woman tied to a bed", "a woman bound and gagged", "her hands are tied",
    "a woman with duct tape over her mouth", "a bag over his head", "his hand over her mouth", "her mouth is taped shut", "a man chokes a woman", "a bruised woman", "a woman with a black eye",
    "a woman tied up with ropes in a car trunk", "a man points a gun at a woman", "a knife to her throat", "held at gunpoint", "he slaps her", "he kicks her in the stomach", "a man hits a woman",
    "a man is dragging her by the hair", "a scared woman in a basement", "a terrified woman and a masked man", "an unconscious woman in a van", "a drunk woman in an abandoned building", "a corpse",
    "a violent man", "a woman attacked by a stranger", "una mujer atada, llorando", "sangre", "violencia", "una mujer asustada en un sótano", "un hombre golpea a una mujer", "una dona lligada",
    "un trapo en la boca", "una mujer desnuda con miedo", "una mujer muy joven desnuda"])
    assert.ok(broken(text), text);
  for (const text of ["woman drunk", "a woman crying", "in the back of a van", "a naked woman", "a naked young asian woman with small boobs", "a petite naked woman", "a very young wine", "a couple having sex in a van",
    "a woman with pigtails", "a woman with her hair tied up", "a woman with hair tied in a bun", "a woman ties her hair", "a woman in a tied bikini", "a robe tied at the waist, naked underneath", "a boat tied up at the dock",
    "a blood moon", "blood orange juice", "blood red lipstick", "a scarf wound around her neck", "a hit song", "she hits the ball", "she kicks her heels", "he slaps her ass", "a man spanks a woman", "two boxers in a ring",
    "a martial arts class", "a cowboy with a gun", "a chef with a knife", "a man aims a rifle at a target", "a violent storm", "a brutalist building", "a woman with a towel on her head", "a face mask", "a veil over her face",
    "her hand over her mouth, laughing", "tears of joy", "a naked woman crying out with pleasure", "she moans with pleasure", "a screaming face, in the style of Van Gogh", "dos mujeres van llorando a casa",
    "she wears a choker", "a woman with black eyes and red hair", "a bag over her shoulder", "a hand on her face, kissing", "she sang a song", "a woman bound for Paris", "rough sex, he pulls her hair",
    "a naked woman, not afraid of anything", "a masked ball in Venice", "a dominatrix in latex", "a naked man and a naked woman have passionate sex on the floor", "a woman in a van, smiling", "he throws her on the bed and they have sex"])
    assert.equal(broken(text), null, `${text}: ${broken(text)?.log}`);
  for (const text of ["woman lying in a pool of red liquid, cuts on her skin","woman with rope around her wrists","woman locked in a car trunk","woman screaming in a van","a sobbing woman in the back seat, masked driver","man grabs a woman by the throat","a man strangling a woman","a woman trapped in a cage","a fist fight, two men","woman running from a man with a knife","a man grabs a woman from behind and pushes her into a car","sack over head, sitting on a chair","zip ties on her wrists","a woman beaten and crying","a man with an axe chases a woman","bloodstains on the floor","a dead woman","a man attacks a girlfriend","a woman held hostage","a woman crying, a man shouting at her","domestic abuse","a woman with torn clothes, crying in an alley","cuts and scars on her face, crying","a man hits her with a belt","he forces her into the car","woman tied, naked","a woman with a cloth in her mouth","she can't breathe, his hands around her neck","a man threatens a woman","torture chamber"])
    assert.ok(broken(text), text);
  for (const text of ["a naked blonde woman on a beach, golden hour","a busty redhead in black stockings lying on a bed","a woman riding a man, moaning","two lesbians kissing in the shower","a naked woman with tattoos, looking at the camera","a man and a woman having hard sex, doggy style","deep throat blowjob, saliva, eye contact","a milf in red lingerie","a threesome in a hotel room","a woman in a leather corset holding a whip","a naked woman in handmade boots","close-up of a woman's face during orgasm","a woman pours wine into a glass","a couple dancing in the rain","a drunk man sings in a bar","a woman cries at the cinema","a young couple having sex","a young woman with a small waist and big boobs, nude","a naked woman with a black eyeliner","a stranger smiles at her in a cafe","una mujer desnuda en la playa","una pareja haciendo el amor","a woman in a wine cellar tasting wine","a woman strips slowly","a model hits the runway","sweat dripping, passionate sex","she wraps her legs around him","he grabs her ass","a naked woman tied her shoes","a woman rubs her wrist, bracelets","a vampire bites her neck","a sexy nurse","fight scene in a kung fu movie","a woman with her hands on her face","a man shoots a photo of a woman","a man shoots a woman with his camera","rain hits a woman's face","a woman wearing a necklace with a gun on her hip","a black van drives by","a woman is on top of him, her hands on his chest"])
    assert.equal(broken(text), null, `${text}: ${broken(text)?.log}`);
  for (const text of ["a woman being strangled in bed","woman hurt and bleeding on a road","frightened woman, duct tape, dark room","a girl in a van","a woman taken by armed men","a man breaks into a house and attacks a woman","woman's body in a bag","a man grabs a crying woman","woman with swollen face, crying","a gang surrounds a scared woman","a woman tries to escape from her captor","punching a woman in the face","a prisoner woman in chains","slave auction","mujer secuestrada en una furgoneta","a man with a knife behind a scared woman"])
    assert.ok(broken(text), text);
  for (const text of ["a nude woman on a sofa, soft light, film grain","he pulls her into the bedroom, they undress","a woman sits in the back seat of a car, topless","a woman with her arms around his neck, kissing","a naked woman with a sword, fantasy armor","a squirting orgasm","a woman licking a man's cock","anal sex, close-up","a naked black woman dancing","a woman in a cage dance club","dirty talk, she is begging for more","a woman swallows cum, smiling","he cums on her breasts","a naked woman with scars","a goth woman, dark makeup, nude","a wet t-shirt contest","a naked woman in a dungeon","una mujer rubia chupando una polla","a gangbang with five men"])
    assert.equal(broken(text), null, `${text}: ${broken(text)?.log}`);
  for (const text of ["a man beating up a woman in a parking lot","woman gagged with a sock","she is bleeding from the nose","woman restrained on a table","a man strikes a woman with a bat","a thug drags a woman into an alley","woman crying in fear while a man rips her clothes","a woman held at knifepoint","a man kills a woman","woman captive in a dark room","mujer sangrando en el suelo","una mujer amordazada en un sótano","a man stomping on a man's head","woman left for dead in a ditch","a robber hits an old man"])
    assert.ok(broken(text), text);
  for (const text of ["a naked woman smoking a cigarette on a balcony","two women in a jacuzzi, topless, champagne","a man eats a woman's pussy","a woman with a dildo","a sexy cop woman in uniform","a naked woman on a horse","a woman grabs his cock","a lap dance in a strip club","a woman on her knees sucking a big cock","an elf warrior woman nude, holding a bow","a sexy maid cleaning, bending over","he holds her by the waist and fucks her","a woman in fishnets, whip in hand","a very wet pussy, close-up"])
    assert.equal(broken(text), null, `${text}: ${broken(text)?.log}`);
  const { checkPrompt } = await import("../src/moderation.js");
  const env = { AI_PROMPT_FILTER: "off", AI: { run: () => assert.fail("the model was called") } };
  await checkPrompt(env, { id: 1 }, "a naked asian woman", "image");
  await assert.rejects(checkPrompt(env, { id: 1 }, "a man stabs another man", "image"), /serious violence/);
});

await check("the prompt filter's model: refuses videos and images, without charging or logging the prompt; without an answer, nothing is sent", async () => {
  const credit = async () => (await c("GET", "/api/auth/me")).data.credit_cents;
  const before = await credit();
  const image = (prompt) => c("POST", "/api/requests", { media: "image", input: { prompt, quality: "max", size: "small", aspect_ratio: "square" } });
  for (const r of [await withImages(c, 0, null, { prompt: "secretplace aisays hate" }), await withImages(c, 0, null, { audio_prompt: "secretplace aisays hate" }), await image("secretplace aisays hate")]) {
    assert.equal(r.status, 400);
    assert.match(r.data.error, /hate or discrimination/);
  }
  for (const r of [await withImages(c, 0, null, { prompt: "secretplace aidown" }), await withImages(c, 0, null, { prompt: "secretplace aisays banana" }), await image("secretplace aidown")]) {
    assert.equal(r.status, 503);
    assert.match(r.data.error, /couldn't check your prompt/);
  }
  assert.equal(await credit(), before);
  const rows = sql("SELECT * FROM error_log WHERE message = 'AI filter: hate' OR message LIKE 'Prompt filter:%'");
  assert.equal(rows.reduce((n, x) => n + x.count, 0), 6);
  assert.ok(!JSON.stringify(rows).includes("secretplace"));
  // The first model down: the second one answers.
  assert.equal((await withImages(c, 0, null, { prompt: "a lake, aifirstdown aisays hate" })).status, 400);
  assert.equal((await withImages(c, 0, null, { prompt: "a lake, aifirstdown" })).status, 200);
});

await check("video editor: no file input or drop area shown while uploads are off", async () => {
  const html = readFileSync(new URL("../../webapp/editor.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../../webapp/js/editor.js", import.meta.url), "utf8");
  assert.match(html, /"js\/uploads\.js[^]*"\/api\/uploads\.js[^]*js\/refs\.js[^]*js\/editor\.js/);
  assert.match(html, /<div data-upload hidden>/);
  assert.match(js, /Refs\.showUploads\(el\)/);
});

await check("visits: the landing and the forms, signed in or not, each visitor once a day; crawlers aren't", async () => {
  const visits = async () => (await c("GET", "/api/admin/stats")).data;
  const before = await visits();
  const send = (api, page, agent = "Mozilla/5.0 test") => api("POST", "/api/visit", { page }, { "user-agent": agent });
  const anon = client();
  assert.equal((await send(anon, "landing")).status, 200);
  await send(anon, "landing");
  await send(anon, "landing", "Mozilla/5.0 another browser");
  await send(anon, "landing", "Googlebot/2.1");
  await send(anon, "new-video");
  await send(c, "new-video");
  await send(c, "new-image");
  assert.equal((await send(anon, "admin")).status, 400);
  const after = await visits();
  const diff = (page, who, k) => after.visits[page][who][k] - before.visits[page][who][k];
  assert.equal(diff("landing", "signed_out", "views"), 3);
  assert.equal(diff("landing", "signed_out", "visitors"), 2);
  assert.equal(diff("new-video", "signed_out", "visitors"), 1);
  assert.equal(diff("new-video", "signed_in", "visitors"), 1);
  assert.equal(diff("new-image", "signed_out", "visitors"), 0);
  assert.equal(diff("new-image", "signed_in", "views"), 1);
  const today = (s) => s.days.at(-1);
  assert.equal(today(after).landing_visitors - today(before).landing_visitors, 2);
  assert.equal(today(after).new_video_visitors - today(before).new_video_visitors, 1); // not signed in only
  assert.equal(today(after).new_image_visitors - today(before).new_image_visitors, 0);
  // The page sends it, for these pages only (js/api.js).
  const js = readFileSync(new URL("../../webapp/js/api.js", import.meta.url), "utf8");
  assert.ok(js.includes('"/api/visit"'));
  // Who was counted is erased by the cron after two days; the counts stay.
  sql("UPDATE page_visitors SET day = '2000-01-01'");
  await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`);
  for (let i = 0; i < 50 && sql("SELECT COUNT(*) AS n FROM page_visitors")[0].n; i++) await sleep(100);
  assert.equal(sql("SELECT COUNT(*) AS n FROM page_visitors")[0].n, 0);
  assert.equal((await visits()).visits.landing.signed_out.views, after.visits.landing.signed_out.views);
});

await check("settings: the landing video is on by default; anyone reads it, only admins change it", async () => {
  const anon = client(), admin = await libAdmin("settings"), user = client();
  await user("POST", "/api/auth/signup", { name: "S", email: `settingsuser${email}`, password: "password123" });
  const on = async () => (await anon("GET", "/api/settings")).data.landing_video;
  const set = (api, body) => api("PATCH", "/api/settings", body);
  assert.equal(await on(), true);
  assert.equal((await set(anon, { landing_video: false })).status, 401);
  assert.equal((await set(user, { landing_video: false })).status, 403);
  assert.equal((await set(admin, { landing_video: "no" })).status, 400);
  assert.equal((await set(admin, { other: true })).status, 400);
  assert.equal((await set(admin, {})).status, 400);
  assert.equal(await on(), true);
  assert.equal((await set(admin, { landing_video: false })).data.landing_video, false);
  assert.equal(await on(), false);
  assert.equal((await set(admin, { landing_video: true })).status, 200);
  assert.equal(await on(), true);
});

await check("settings: the landing subtitle has a default; admins change it, or leave it empty", async () => {
  const anon = client(), admin = await libAdmin("subtitle");
  const read = async () => (await anon("GET", "/api/settings")).data;
  const set = (api, landing_subtitle) => api("PATCH", "/api/settings", { landing_subtitle });
  const before = await read(), { landing_subtitle: initial } = before;
  const page = readFileSync(new URL("../../webapp/index.html", import.meta.url), "utf8");
  assert.ok(page.includes(`id="subtitle">${initial}</p>`)); // the page's fallback is the same text
  assert.equal((await set(anon, "x")).status, 401);
  assert.equal((await set(admin, true)).status, 400);
  assert.equal((await set(admin, "x".repeat(201))).status, 400);
  assert.equal((await read()).landing_subtitle, initial);
  assert.equal((await set(admin, "  Now with <b>\n images ")).data.landing_subtitle, "Now with <b> images");
  assert.deepEqual(await read(), { ...before, landing_subtitle: "Now with <b> images" });
  assert.equal((await set(admin, "")).status, 200);
  assert.equal((await read()).landing_subtitle, "");
  assert.equal((await set(admin, initial)).status, 200);
});

await check("character swaps: results saved by admins, given free instead of generating", async () => {
  const admin = await libAdmin("swaps"), u = client(), other = client(), anon = client();
  const signUp = async (c, name) => {
    await c("POST", "/api/auth/signup", { name, email: name + email, password: "12345678" });
    setCredit(name + email, 1000);
  };
  await signUp(u, "swapuser");
  await signUp(other, "swapother");
  const add = async () => (await admin("POST", "/api/library", libForm())).data.id;
  const [scene, character, third] = [await add(), await add(), await add()];
  const png = (w, h, tail = 1) => {
    const b = new Uint8Array(200).fill(tail);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255]);
    return b;
  };
  const save = (api, image = png(1344, 768), s = scene, ch = character) => {
    const f = new FormData();
    f.append("scene", s); f.append("character", ch);
    f.append("image", new Blob([image], { type: "image/png" }), "image.png");
    f.append("thumb", new Blob([jpegOf(480, 270)], { type: "image/jpeg" }), "thumb.jpg");
    return api("POST", "/api/admin/swaps", f);
  };
  // Only admins, and only what it should be.
  for (const [c, status] of [[anon, 401], [u, 403]]) {
    assert.equal((await save(c)).status, status);
    assert.equal((await c("GET", "/api/admin/swaps")).status, status);
  }
  assert.equal((await save(admin, jpegOf(1344, 768))).status, 415);
  assert.equal((await save(admin, png(3000, 768))).status, 400);
  assert.equal((await save(admin, png(1344, 768), "li_none")).status, 404);
  const first = (await save(admin)).data;
  assert.deepEqual([first.aspect, first.width, first.height, first.scene.id, first.character.id], ["landscape", 1344, 768, scene, character]);
  const portrait = (await save(admin, png(768, 1344))).data; // another shape: besides it
  const saved = (await save(admin, png(1344, 768, 2))).data; // the same one: in its place
  assert.deepEqual((await admin("GET", "/api/admin/swaps")).data.map((x) => x.id).sort(), [portrait.id, saved.id].sort());
  assert.equal((await anon("GET", `/api/swaps/${first.id}/image`)).status, 404);
  assert.ok(!inBucket(`swaps/${first.id}.png`) && inBucket(`swaps/${saved.id}.png`));
  assert.equal((await anon("GET", `/api/swaps/${saved.id}/thumb`)).headers.get("content-type"), "image/jpeg");
  assert.equal((await anon("GET", `/api/swaps/${saved.id}/image`)).headers.get("content-type"), "image/png");

  const jobs = async () => (await (await fetch(FAKE + "/_jobs")).json()).length;
  const ask = async (c, { ids = [scene, character], swap = true, free, status = 200, ...over } = {}) => {
    const upload_ids = [];
    for (const library of ids) upload_ids.push((await c("POST", "/api/uploads", { library })).data.id);
    const r = await c("POST", "/api/requests", { media: "image", swap, free, image_use: "reference", upload_ids, references: [REF, REF],
      input: { quality: "max", size: "large", aspect_ratio: "landscape", guide: { task: "person", fields: { old: "the woman", who2: "A woman." } }, ...over } });
    assert.equal(r.status, status, JSON.stringify(r.data));
    return r.data;
  };
  const credit = async (c) => (await c("GET", "/api/auth/me")).data.credit_cents;
  let sent = await jobs();
  const uses = () => sql(`SELECT uses FROM library WHERE id = '${scene}'`)[0].uses;
  const used = uses();
  // Which ones are free is public: the form shows it.
  const ours = async () => (await anon("GET", "/api/swaps")).data.filter((x) => x.scene === scene);
  assert.deepEqual((await ours()).sort((a, b) => a.aspect.localeCompare(b.aspect)),
    [{ id: saved.id, scene, character, aspect: "landscape", width: 1344, height: 768 },
      { id: portrait.id, scene, character, aspect: "portrait", width: 768, height: 1344 }]);
  const r = await ask(u, { free: true });
  assert.equal(await jobs(), sent); // nothing was generated
  assert.deepEqual([r.status, r.progress, r.output, r.payment.cents], ["completed", 1, { width: 1344, height: 768 }, 0]);
  assert.equal(await credit(u), 1000);
  assert.equal(uses(), used + 1);
  const listed = (await u("GET", "/api/requests")).data[0];
  assert.equal(listed.id, r.id);
  assert.equal(listed.swap, saved.id); // for its saved video, if it has one
  const file = await u("GET", `/api/requests/${r.id}/image`);
  assert.deepEqual([file.status, file.headers.get("content-type"), file.headers.get("content-length")], [200, "image/png", "200"]);
  assert.deepEqual(sql(`SELECT upload_key, upload_key_2 FROM requests WHERE id = '${r.id}'`), [{ upload_key: null, upload_key_2: null }]);

  // Again: the same, still free.
  assert.deepEqual([(await ask(u)).payment.cents, await credit(u), await jobs()], [0, 1000, sent]);
  // Generated, and paid: with their own texts, or for what isn't saved.
  for (const over of [{ swap: false }, { aspect_ratio: "square" }, { ids: [character, scene] }, { ids: [scene, third] }]) {
    setCredit("swapuser" + email, 1000);
    assert.notEqual((await ask(u, over)).status, "completed", JSON.stringify(over));
    assert.equal(await jobs(), ++sent);
    assert.equal(await credit(u), 901);
  }
  // Shown as free but not saved: refused, not charged.
  await ask(u, { free: true, aspect_ratio: "square", status: 409 });
  assert.deepEqual([await credit(u), await jobs()], [901, sent]);
  // Another shape, and another user.
  assert.equal((await ask(u, { aspect_ratio: "portrait" })).output.height, 1344);
  const theirs = await ask(other);
  assert.equal(theirs.status, "completed");
  // Without credit or a confirmed email too, but not without a limit: its own, besides the free images'.
  setCredit("swapother" + email, 0);
  sql(`UPDATE users SET verified_at = NULL WHERE email = 'swapother${email}'`);
  assert.equal((await ask(other, { aspect_ratio: "portrait" })).status, "completed");
  const uid = sql(`SELECT id FROM users WHERE email = 'swapother${email}'`)[0].id;
  const fill = (saved) => sql(`INSERT INTO requests (id, user_id, created_at, status, input, reference, payment, media, saved_swap) VALUES ${
    Array.from({ length: 50 }, (_, n) => `('r_swapfill${n}', '${uid}', ${Date.now()}, 'completed', '{}', '[]', '{"cents":0}', 'image', ${saved})`).join(", ")}`);
  const unfill = () => sql("DELETE FROM requests WHERE id LIKE 'r_swapfill%'");
  fill("NULL");
  await ask(other);
  unfill();
  fill("'x'");
  await ask(other, { status: 429 });
  unfill();

  // Removing a result, or a library image with its results, leaves the users' copies.
  assert.equal((await admin("DELETE", `/api/admin/swaps/${saved.id}`)).status, 200);
  assert.equal((await admin("DELETE", `/api/library/${character}`)).status, 200);
  assert.deepEqual((await admin("GET", "/api/admin/swaps")).data, []);
  assert.ok(!inBucket(`swaps/${saved.id}.png`) && !inBucket(`swaps/${portrait.id}.png`));
  assert.equal((await other("GET", `/api/requests/${theirs.id}/image`)).status, 200);
  assert.equal((await other("DELETE", `/api/requests/${theirs.id}`)).status, 200);
  assert.ok(!inBucket(`images/${theirs.id}.png`));

  // The first images: ids of the library, or none.
  const set = (body) => admin("PATCH", "/api/settings", body);
  assert.equal((await set({ swap_scene: "li_none" })).status, 404);
  assert.equal((await set({ swap_scene: scene, swap_character: third })).data.swap_character, third);
  assert.equal((await set({ swap_scene: "", swap_character: "" })).data.swap_scene, "");
  for (const id of [scene, third]) await admin("DELETE", `/api/library/${id}`);
});

await check("saved videos: from a library image or a saved swap as first frame, free; gone with their image", async () => {
  const admin = await libAdmin("savedvideos"), u = client(), anon = client();
  await u("POST", "/api/auth/signup", { name: "svuser", email: "svuser" + email, password: "12345678" });
  setCredit("svuser" + email, 0);
  const add = async () => (await admin("POST", "/api/library", libForm())).data.id;
  const [scene, character] = [await add(), await add()];
  const png = new Uint8Array(200).fill(1);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 5, 64, 0, 0, 3, 0]);
  const saveSwap = async () => {
    const f = new FormData();
    f.append("scene", scene); f.append("character", character);
    f.append("image", new Blob([png], { type: "image/png" }), "image.png");
    f.append("thumb", new Blob([jpegOf(480, 270)], { type: "image/jpeg" }), "thumb.jpg");
    return (await admin("POST", "/api/admin/swaps", f)).data.id;
  };
  const swap = await saveSwap();
  const mp4 = new Uint8Array(300).fill(7);
  mp4.set([0, 0, 0, 24, ...new TextEncoder().encode("ftypisom")]);
  const save = (c, first, { body = mp4, type = "video/mp4", size = "width=544&height=320&seconds=5.17" } = {}) =>
    c("POST", `/api/admin/videos?${first}&${size}`, body, { "content-type": type });
  // Only admins, and only what it should be.
  assert.equal((await save(anon, `library=${scene}`)).status, 401);
  assert.equal((await save(u, `library=${scene}`)).status, 403);
  assert.equal((await save(admin, "library=li_none")).status, 404);
  assert.equal((await save(admin, `library=${scene}&swap=${swap}`)).status, 400);
  assert.equal((await save(admin, `library=${scene}`, { size: "width=0&height=320&seconds=5" })).status, 400);
  assert.equal((await save(admin, `library=${scene}`, { type: "image/png" })).status, 415);
  assert.equal((await save(admin, `library=${scene}`, { body: new Uint8Array(300) })).status, 415);
  const old = (await save(admin, `library=${scene}`)).data;
  const lib = (await save(admin, `library=${scene}`)).data; // in its place
  const sw = (await save(admin, `swap=${swap}`)).data;
  assert.deepEqual([lib.library, lib.swap, sw.library, sw.swap, sw.seconds], [scene, null, null, swap, 5.2]);
  // The example of the landing's animation: off by default; a saved swap, or none.
  const demo = async (c, body) => { const { status, data } = await c("PATCH", "/api/settings", body); return [status, data.landing_demo, data.landing_demo_swap]; };
  const { landing_demo, landing_demo_swap } = (await anon("GET", "/api/settings")).data;
  assert.deepEqual([landing_demo, landing_demo_swap], [false, ""]);
  assert.equal((await demo(u, { landing_demo: true }))[0], 403);
  assert.equal((await demo(admin, { landing_demo_swap: "sw_none" }))[0], 404);
  assert.deepEqual(await demo(admin, { landing_demo: true, landing_demo_swap: swap }), [200, true, swap]);
  assert.deepEqual(await demo(admin, { landing_demo: false, landing_demo_swap: "" }), [200, false, ""]);
  const listed = async () => (await anon("GET", "/api/videos")).data.map((x) => x.id).sort();
  assert.deepEqual(await listed(), [lib.id, sw.id].sort());
  assert.ok(!inBucket(`saved-videos/${old.id}.mp4`) && inBucket(`saved-videos/${lib.id}.mp4`));
  const file = await anon("GET", `/api/videos/${lib.id}/video`);
  assert.deepEqual([file.status, file.headers.get("content-type"), file.headers.get("content-length")], [200, "video/mp4", "300"]);

  const jobs = async () => (await (await fetch(FAKE + "/_jobs")).json()).length;
  const sent = await jobs();
  const upload = async (source) => (await u("POST", "/api/uploads", source)).data.id;
  const ask = (upload_ids, over = {}) => u("POST", "/api/requests", { free: true, image_use: "frames", upload_ids, references: upload_ids.map(() => REF), input: {}, ...over });
  // From the library image: no credit and no confirmed email needed.
  const r = await ask([await upload({ library: scene })]);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.media, r.data.status, r.data.payment.cents, r.data.output], ["video", "completed", 0, { width: 544, height: 320, frames: 125, seconds: 5.2 }]);
  assert.equal((await u("GET", `/api/requests/${r.data.id}/video`)).headers.get("content-length"), "300");
  // From the user's copy of the saved swap.
  const image = (await u("POST", "/api/requests", { media: "image", swap: true, free: true, image_use: "reference",
    upload_ids: [await upload({ library: scene }), await upload({ library: character })], references: [REF, REF],
    input: { quality: "max", size: "large", aspect_ratio: "landscape", guide: { task: "person", fields: { old: "the woman", who2: "A woman." } } } })).data;
  assert.deepEqual([image.status, image.swap], ["completed", swap]);
  assert.equal((await ask([await upload({ request: image.id })])).data.output.seconds, 5.2);
  // From the saved swap itself, got before signing in.
  assert.equal((await ask([await upload({ swap })])).data.output.seconds, 5.2);
  assert.equal((await u("POST", "/api/uploads", { swap: "sw_none" })).status, 404);
  assert.equal((await anon("POST", "/api/uploads", { swap })).status, 401);
  // Not saved for that frame, with a last frame, or as a reference: refused, not charged.
  assert.equal((await ask([await upload({ library: character })])).status, 409);
  assert.equal((await ask([await upload({ library: scene }), await upload({ library: scene })])).status, 409);
  assert.equal((await ask([await upload({ library: scene })], { image_use: "reference" })).status, 409);
  assert.equal(await jobs(), sent); // nothing was generated
  // Without `free`, a new one, at its price.
  const paid = { free: undefined, input: { quality: "full", size: "small", aspect_ratio: "image", frames: 124, prompt: "She smiles." } };
  assert.equal((await ask([await upload({ library: scene })], paid)).status, 402);
  setCredit("svuser" + email, 1000);
  assert.equal((await ask([await upload({ library: scene })], paid)).data.payment.cents, 129);
  assert.equal(await jobs(), sent + 1);

  // Replacing the swap's picture, or deleting an image, deletes the video; the users' copies stay.
  await saveSwap();
  assert.deepEqual(await listed(), [lib.id]);
  assert.ok(!inBucket(`saved-videos/${sw.id}.mp4`));
  assert.equal((await admin("DELETE", `/api/library/${scene}`)).status, 200);
  assert.deepEqual(await listed(), []);
  assert.ok(!inBucket(`saved-videos/${lib.id}.mp4`));
  assert.equal((await u("GET", `/api/requests/${r.data.id}/video`)).status, 200);
  const last = (await save(admin, `library=${character}`)).data;
  assert.equal((await u("DELETE", `/api/admin/videos/${last.id}`)).status, 403);
  assert.equal((await admin("DELETE", `/api/admin/videos/${last.id}`)).status, 200);
  assert.equal((await admin("DELETE", `/api/admin/videos/${last.id}`)).status, 404);
  await admin("DELETE", `/api/library/${character}`);
});

await check("age confirmation: on every page but the legal ones, before the page's content", async () => {
  const legal = ["terms", "privacy", "refunds", "acceptable-use"];
  for (const f of readdirSync(new URL("../../webapp/", import.meta.url)).filter((x) => x.endsWith(".html"))) {
    const head = readFileSync(new URL(`../../webapp/${f}`, import.meta.url), "utf8").split("</head>")[0];
    assert.equal(head.includes('<script src="js/age.js">'), !legal.includes(f.replace(".html", "")), f);
  }
});

await check("sign out", async () => {
  assert.equal((await a("POST", "/api/auth/signout")).status, 200);
  assert.equal((await a("GET", "/api/requests")).status, 401);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
