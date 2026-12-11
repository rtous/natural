// Creates (or resets) the demo accounts, with their password and credit, in the D1 database.
//
//   DEMO_PASSWORD=... node scripts/demo-users.mjs --local     # wrangler dev's local database
//   DEMO_PASSWORD=... node scripts/demo-users.mjs --remote    # the deployed one
//
// The password is never in this file: the repo is public.
// Passwords are hashed as src/auth.js does (PBKDF2-SHA256, random salt), so they sign in normally.
// Running it again resets the demo accounts' passwords and credit; their requests are kept.

import { execFileSync } from "node:child_process";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEMO_USERS = [
  { email: "demo1@gmail.com", name: "Demo 1", credit_cents: 1000_00 },
  { email: "demo2@gmail.com", name: "Demo 2", credit_cents: 1000_00 },
];
const ITERATIONS = 100_000; // as PBKDF2_ITERATIONS in src/auth.js

const password = process.env.DEMO_PASSWORD;
if (!password || password.length < 8) {
  console.error("Set DEMO_PASSWORD (at least 8 characters) to the demo accounts' password.");
  process.exit(1);
}
const where = process.argv[2];
if (!["--local", "--remote"].includes(where)) {
  console.error("Usage: node scripts/demo-users.mjs --local | --remote");
  process.exit(1);
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const id = () => "u_" + Array.from(randomBytes(16), (b) => (b % 36).toString(36)).join("");
const sql = DEMO_USERS.map((u) => {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256");
  return `INSERT INTO users (id, email, name, pw_hash, pw_salt, pw_iter, plan, created_at, credit_cents)
  VALUES (${q(id())}, ${q(u.email)}, ${q(u.name)}, ${q(hash.toString("base64"))}, ${q(salt.toString("base64"))}, ${ITERATIONS}, NULL, ${Date.now()}, ${u.credit_cents})
  ON CONFLICT(email) DO UPDATE SET pw_hash = excluded.pw_hash, pw_salt = excluded.pw_salt,
    pw_iter = excluded.pw_iter, credit_cents = excluded.credit_cents;`;
}).join("\n");

const file = join(mkdtempSync(join(tmpdir(), "demo-users-")), "demo-users.sql");
writeFileSync(file, sql);
execFileSync("npx", ["wrangler", "d1", "execute", "natural", where, "--file", file, ...process.argv.slice(3)], { stdio: "inherit" });
console.log(`Demo users ready (${where.slice(2)}): ${DEMO_USERS.map((u) => u.email).join(", ")}`);
