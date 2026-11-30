#!/usr/bin/env node
/**
 * Temporary same-Wi-Fi launcher for the private MPI sandbox.
 * Binds this computer only. Does not change the firewall, open a tunnel, or deploy.
 *
 * Usage, after `npm run build`:
 *   npm run sandbox:phone
 * Stop with Ctrl+C.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

const port = Number(process.env.SANDBOX_PHONE_PORT || 3210);
const dataDir = join(process.cwd(), ".quote-desk-sandbox");
const ownerEmail = "owner@sandbox.example";
const ownerPassword = "SandboxOwner123!";

function redact(text) {
  return String(text || "").replace(/\b(?:postgres(?:ql)?|mysql|mongodb):\/\/\S+/gi, "[redacted]");
}

function privateAddresses() {
  const found = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      const family = entry.family;
      if (entry.internal || (family !== "IPv4" && family !== 4)) continue;
      if (
        entry.address.startsWith("10.") ||
        entry.address.startsWith("192.168.") ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(entry.address)
      ) {
        found.push(entry.address);
      }
    }
  }
  return found;
}

function isPrivateOrLocalHost(host) {
  const value = String(host || "").trim().toLowerCase();
  if (!value) return false;
  if (value === "localhost" || value === "127.0.0.1" || value === "::1") return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(value)) return true;
  const match = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(value);
  if (!match) return false;
  const second = Number(match[1]);
  return second >= 16 && second <= 31;
}

if ((process.env.VERCEL || "").trim() === "1") {
  console.error("Sandbox phone launcher cannot run in a hosted Vercel environment.");
  process.exit(1);
}

const explicitStripe = (process.env.STRIPE_SECRET_KEY || "").trim();
if (/^(?:sk|rk|pk)_live_/i.test(explicitStripe)) {
  console.error("Refusing to start sandbox with a live Stripe key in the environment.");
  process.exit(1);
}

if (!existsSync(join(process.cwd(), ".next", "BUILD_ID"))) {
  console.error("Build the app first: npm run build");
  process.exit(1);
}

mkdirSync(dataDir, { recursive: true });
const tokenFile = join(dataDir, "access-token");
let token = existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "";
if (!token) {
  token = randomBytes(24).toString("hex");
  writeFileSync(tokenFile, token, { mode: 0o600 });
}

const addresses = privateAddresses();
const chosen = process.env.SANDBOX_PHONE_HOST?.trim() || addresses[0] || "127.0.0.1";
if (!isPrivateOrLocalHost(chosen)) {
  console.error("SANDBOX_PHONE_HOST must be localhost or a private LAN IPv4 address.");
  process.exit(1);
}
const origin = `http://${chosen}:${port}`;

const env = { ...process.env };
for (const key of [
  "DATABASE_URL",
  "POSTGRES_URL",
  "QUOTE_TEST_DATABASE_URL",
  "QUOTE_LIVE_AI_TEST",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASS",
  "SMTP_SECURE",
  "SENDGRID_API_KEY",
  "RESEND_API_KEY",
  "MS_CLIENT_ID",
  "MS_CLIENT_SECRET",
  "MS_TENANT_ID",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "QUICKBOOKS_CLIENT_ID",
  "QUICKBOOKS_CLIENT_SECRET",
  "QUICKBOOKS_ACCESS_TOKEN",
  "QUICKBOOKS_REFRESH_TOKEN",
]) {
  delete env[key];
  env[key] = "";
}
env.QUOTE_SKIP_DOTENV = "1";
env.VERCEL = "";
env.QUOTE_DATA_DIR = dataDir;
env.SANDBOX_MODE = "1";
env.SANDBOX_ACCESS_TOKEN = token;
env.APP_ORIGIN = origin;
env.BETTER_AUTH_URL = origin;
env.BETTER_AUTH_SECRET = "sandbox-phone-better-auth-secret-0123456789abcdef";
env.EMAIL_TEST_MAILBOX_DIR = join(dataDir, "mailbox");
env.STANDARD_MARKUP_PERCENT = "25";
env.NEXT_TELEMETRY_DISABLED = "1";

const provision = spawnSync(
  process.execPath,
  [
    join(process.cwd(), "scripts", "provision-owner.mjs"),
    "--email",
    ownerEmail,
    "--name",
    "Sandbox Owner",
    "--password",
    ownerPassword,
  ],
  { cwd: process.cwd(), env, encoding: "utf8" },
);
const provisionText = `${provision.stdout || ""}\n${provision.stderr || ""}`;
if (
  provision.status !== 0 ||
  !/SQLite/.test(provision.stdout || "") ||
  /Postgres/.test(provisionText)
) {
  console.error("Sandbox owner setup did not stay on SQLite. The server was not started.");
  console.error(redact(provisionText).slice(0, 500));
  process.exit(1);
}

console.log("");
console.log("MPI sandbox — local phone demo");
console.log("Storage: SQLite in .quote-desk-sandbox");
console.log(`Phone entry (lands on HCC home in Demo mode): ${origin}/sandbox/enter?k=${token}`);
console.log(`Owner desk (tap Sign in on the page, then open Demo orders): ${origin}/owner`);
console.log(`Owner email: ${ownerEmail}`);
console.log(`Owner password: ${ownerPassword}`);
console.log("Stop the server with Ctrl+C.");
if (!addresses.length) {
  console.log("");
  console.log("No private Wi-Fi address was found, so this is only on this computer.");
  console.log("Join the phone to the same Wi-Fi, then run this command again.");
  console.log("If Windows Firewall asks, that is an operating-system prompt this script will not answer.");
} else if (addresses.length > 1) {
  console.log(`Other private addresses: ${addresses.join(", ")}`);
  console.log("Set SANDBOX_PHONE_HOST to one of them and run again if the phone cannot open the first.");
}
console.log("");

const child = spawn(
  process.execPath,
  [
    join(process.cwd(), "scripts", "run.mjs"),
    "next",
    "start",
    "--hostname",
    "0.0.0.0",
    "--port",
    String(port),
  ],
  { cwd: process.cwd(), env, stdio: "inherit" },
);
child.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
