// Account settings (webapp/account.html): for now, deleting the account.

import { archiveUserRequests } from "./admin.js";
import { passwordMatches, requireUser, SIGNED_OUT } from "./auth.js";
import { addressHash } from "./email.js";
import { libraryFiles } from "./library.js";
import { filesOf } from "./requests.js";
import { ACTIVE, cancelJob, save } from "./runpod.js";
import { fail, json, now, readJson } from "./util.js";

const R2_DELETE_MAX = 1000; // keys per call

/** DELETE /api/account {password}: deletes the user with everything of theirs, at once and for good.
 * What stays, without their name or address, is in migrations/0008_delete_account.sql. */
export async function deleteAccount(request, env) {
  const user = await requireUser(request, env);
  const password = String((await readJson(request)).password || "");
  if (!password) fail(400, "Please enter your password.");
  // 403, not 401: the pages take a 401 as being signed out.
  if (!(await passwordMatches(user, password))) fail(403, "Wrong password.");

  const { results: rows } = await env.DB.prepare("SELECT * FROM requests WHERE user_id = ?").bind(user.id).all();
  for (const row of rows.filter((r) => ACTIVE.has(r.status))) {
    // If RunPod can't be reached the account is deleted all the same: a video that still gets made
    // is deleted when its webhook comes (requests.js, webhook).
    if (row.runpod_job_id) await cancelJob(env, row).catch((e) => console.error(`Deleting ${user.id}: ${e}`));
    await save(env, row, { status: "cancelled", finished_at: now(), stage: null });
  }

  // The files go first: if the bucket fails, the account is still there to try again.
  const { results: uploads } = await env.DB.prepare("SELECT key FROM uploads WHERE user_id = ?").bind(user.id).all();
  const keys = [...new Set([...rows.flatMap(filesOf), ...uploads.map((u) => u.key), ...(await libraryFiles(env, user.id))])];
  for (let i = 0; i < keys.length; i += R2_DELETE_MAX) await env.BUCKET.delete(keys.slice(i, i + R2_DELETE_MAX));

  const address = await addressHash(env, user.email);
  await env.DB.batch([
    archiveUserRequests(env, user.id),
    env.DB.prepare("UPDATE email_tokens SET address_hash = ? WHERE user_id = ?").bind(address, user.id),
    env.DB.prepare(`INSERT OR IGNORE INTO welcome_claims (address_hash, created_at)
                    SELECT ?, ? FROM users WHERE id = ? AND welcome_key IS NOT NULL`).bind(address, now(), user.id),
    // Never paid. The pending ones stay: they can still be paid (stripe.js, markPaid).
    env.DB.prepare("DELETE FROM credit_purchases WHERE user_id = ? AND status IN ('expired', 'failed')").bind(user.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id), // and its sessions, uploads, requests and library
  ]);
  return json({ ok: true }, 200, SIGNED_OUT);
}
