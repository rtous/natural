// A fake RunPod serverless API for local tests (node test/fake-runpod.mjs [port]), and a fake
// Stripe API (creating and reading Checkout sessions) at the same address. POST /_sessions/:id/pay marks
// one paid (as if the buyer paid, without a webhook); POST /_stripe_fail makes the next session fail.
// Three endpoints, as the real ones: "ref2va" refuses jobs without an image, "fl2va" takes 0 to 2,
// "image" takes a prompt only and finishes with a base64 "image".
// /run downloads the images (as the real worker does), then the job goes IN_QUEUE (1 s),
// IN_PROGRESS with the handler's progress updates (~3 s), and COMPLETED with a base64 "video".
// Prompts containing: "fail" -> FAILED; "slow" -> stays IN_PROGRESS; "hook" -> /status never
// finishes, only the webhook reports COMPLETED; "hookq": the same, and /status never leaves IN_QUEUE.
import http from "node:http";

const port = Number(process.argv[2] || 8790);
const jobs = new Map();
const sessions = [];
let n = 0;
let stripeFail = false;

function state(job) {
  if (job.cancelled) return { status: "CANCELLED" };
  const t = (Date.now() - job.created) / 1000;
  const p = job.input.prompt;
  if (t < 1 || (/hookq/.test(p) && !job.final)) return { status: "IN_QUEUE" };
  if (/slow/.test(p) || (/hook/.test(p) && !job.final) || t < 4) {
    const step = Math.min(4, Math.floor(t - 1) + 1);
    return { status: "IN_PROGRESS", output: { stage: "sampling", progress: 0.1 + (0.75 * step) / 4, step, steps: 4 } };
  }
  if (/fail oom/.test(p)) return { status: "FAILED", error: "OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB" };
  if (/fail/.test(p)) return { status: "FAILED", error: "ValueError: output 4096x32 is more elongated than 3:1" };
  // A still from the video model (a Max image): answered like the image endpoint.
  if (job.endpoint === "image" || job.input.still_frame != null) {
    return { status: "COMPLETED", executionTime: 3000,
             output: { encoding: "base64", image: Buffer.from("fake png for " + job.id).toString("base64"),
                       meta: { width: 832, height: 480, seconds: 4.1 } } };
  }
  return {
    status: "COMPLETED", executionTime: 3000,
    output: { encoding: "base64", video: Buffer.from("fake mp4 for " + job.id).toString("base64"), preview: null,
              meta: { width: 320, height: 544, frames_used: 22, seconds: 12.3 } },
  };
}

const server = http.createServer(async (req, res) => {
  const send = (code, data) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
  let body = "";
  for await (const c of req) body += c;
  // The prompt filter's model: "aisays X" in a prompt is its answer, "aifirstdown" fails only the first model, "aidown" both.
  if (req.url.startsWith("/ai/")) {
    const text = JSON.parse(body).messages.at(-1).content;
    // A picture to describe (src/describe.js): its width says what happens. 701: the first model refuses;
    // 702: both do; 703: the first one fails.
    if (Array.isArray(text)) {
      const jpg = Buffer.from(text[1].image_url.url.split(",")[1], "base64"), first = req.url.includes("gemma");
      const width = jpg.readUInt16BE(jpg.indexOf(Buffer.from([0xff, 0xc0])) + 7);
      if (width === 703 && first) return send(500, {});
      if (width === 702 || (width === 701 && first)) return send(200, { response: "I'm sorry, but I can't describe this image." });
      const asked = text[0].text;
      const about = /from the waist up/.test(asked) && !/Never mention/.test(asked) ? "bust" : /main person/.test(asked) ? "person" : "place";
      return send(200, { choices: [{ message: { content: ` A ${about} by ${first ? "gemma" : "mistral"}. ` } }] });
    }
    if (/aidown/.test(text) || (/aifirstdown/.test(text) && req.url.includes("llama"))) return send(500, {});
    return send(200, { response: `Picture: a test\nAnswer: ${text.match(/aisays (\w+)/)?.[1] ?? "safe"}` });
  }
  if (req.url === "/_jobs") return send(200, [...jobs.values()]);
  if (req.url === "/_sessions") return send(200, sessions);
  if (req.url === "/_stripe_fail" && req.method === "POST") { stripeFail = true; return send(200, {}); }
  let s;
  if (req.method === "POST" && (s = req.url.match(/^\/_sessions\/(\w+)\/pay$/))) {
    sessions.find((x) => x.id === s[1]).payment_status = "paid";
    return send(200, {});
  }
  if (req.url.startsWith("/v1/") && req.headers.authorization !== "Bearer sk_test_fake") return send(401, { error: { message: "Invalid API Key" } });
  if (req.method === "GET" && (s = req.url.match(/^\/v1\/checkout\/sessions\/(\w+)$/))) {
    const found = sessions.find((x) => x.id === s[1]);
    if (!found) return send(404, { error: { message: `No such checkout.session: '${s[1]}'` } });
    return send(200, { id: found.id, object: "checkout.session", status: found.payment_status === "paid" ? "complete" : "open",
                       payment_status: found.payment_status || "unpaid", livemode: false });
  }
  if (req.url === "/v1/checkout/sessions" && req.method === "POST") {
    if (stripeFail) {
      stripeFail = false;
      return send(400, { error: { message: "Managed Payments isn't enabled on this account." } });
    }
    const params = Object.fromEntries(new URLSearchParams(body));
    const id = `cs_test_${sessions.length + 1}`;
    sessions.push({ id, params });
    return send(200, { id, object: "checkout.session", url: `https://checkout.stripe.test/${id}`, livemode: false });
  }
  if (req.headers.authorization !== "Bearer test") return send(401, { error: "unauthorized" });
  let m;
  if (req.method === "POST" && (m = req.url.match(/^\/v2\/(\w+)\/run$/))) {
    const { input, webhook } = JSON.parse(body);
    const job = { id: `job-${++n}`, endpoint: m[1], input, webhook, created: Date.now(), cancelled: false };
    if (!["ref2va", "fl2va", "image"].includes(job.endpoint)) return send(404, { error: "endpoint not found" });
    if (job.endpoint === "image" && (input.images || input.video || input.lora || input.frames)) return send(400, { error: "bad image input" });
    const images = input.images || [];
    if (job.endpoint === "ref2va" && !images.length && !input.video) return send(400, { error: "give at least one reference" });
    if (job.endpoint === "fl2va" && (images.length > 2 || input.video || input.match_composition === false)) return send(400, { error: "bad FL2VA input" });
    // Download the images, as the worker does.
    job.images = [];
    for (const url of [...images, ...(input.video ? [input.video] : [])]) {
      const r = await fetch(url);
      job.images.push({ status: r.status, bytes: (await r.arrayBuffer()).byteLength, type: r.headers.get("content-type") });
    }
    jobs.set(job.id, job);
    if (/hook/.test(input.prompt)) {
      setTimeout(async () => {
        job.final = true;
        const w = await fetch(webhook, { method: "POST", headers: { "content-type": "application/json" },
                                         body: JSON.stringify({ id: job.id, ...state(job) }) });
        job.webhookStatus = w.status;
        job.final = false; // /status keeps saying IN_PROGRESS: only the webhook can finish it
      }, 4500);
    }
    return send(200, { id: job.id, status: "IN_QUEUE" });
  }
  if (req.method === "GET" && (m = req.url.match(/^\/v2\/(\w+)\/health$/))) {
    const count = (s) => [...jobs.values()].filter((j) => j.endpoint === m[1] && state(j).status === s).length;
    return send(200, { jobs: { inProgress: count("IN_PROGRESS"), inQueue: count("IN_QUEUE") }, workers: { idle: 1 } });
  }
  if (req.method === "GET" && (m = req.url.match(/^\/v2\/(\w+)\/status\/([\w-]+)$/))) {
    const job = jobs.get(m[2]);
    return job && job.endpoint === m[1] ? send(200, { id: job.id, ...state(job) }) : send(404, { error: "job not found" });
  }
  if (req.method === "POST" && (m = req.url.match(/^\/v2\/(\w+)\/cancel\/([\w-]+)$/))) {
    const job = jobs.get(m[2]);
    if (!job || job.endpoint !== m[1]) return send(404, { error: "job not found" });
    job.cancelled = true;
    return send(200, { id: job.id, status: "CANCELLED" });
  }
  send(404, { error: "not found" });
});
server.listen(port, "127.0.0.1", () => console.log(`fake RunPod on http://127.0.0.1:${port}`));
