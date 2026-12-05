#!/usr/bin/env node
/**
 * Server-side owner provisioning script.
 * Creates or promotes a verified owner account directly in the configured database
 * (Neon Postgres via DATABASE_URL/POSTGRES_URL or local SQLite via QUOTE_DATA_DIR).
 *
 * Public signup, email domains, role pickers, and browser payloads can NEVER grant owner access.
 *
 * Usage:
 *   npm run auth:provision-owner -- --email owner@example.com --name "Owner Name" --password "..."
 *   npm run auth:provision-owner -- --email owner@example.com --promote-existing
 *
 * Or via environment variables:
 *   OWNER_EMAIL=... OWNER_NAME=... OWNER_PASSWORD=... npm run auth:provision-owner
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function ensureNode22() {
  const major = Number(process.version.replace(/^v/, "").split(".")[0]);
  if (Number.isFinite(major) && major >= 22) return;
  const candidates = [
    process.env.npm_node_execpath,
    join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"),
    join(process.env.NVM_HOME || "", "v22.14.0", "node.exe"),
    join(process.env.APPDATA || "", "nvm", "v22.14.0", "node.exe"),
  ].filter(Boolean);
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    const check = spawnSync(cand, ["-p", "process.version"], { encoding: "utf8" });
    const ver = (check.stdout || "").trim();
    const m = Number(ver.replace(/^v/, "").split(".")[0]);
    if (check.status === 0 && Number.isFinite(m) && m >= 22) {
      const res = spawnSync(cand, process.argv.slice(1), {
        stdio: "inherit",
        env: process.env,
      });
      process.exit(res.status ?? 0);
    }
  }
  console.error("Owner provisioning requires Node.js 22 or newer.");
  process.exit(1);
}

ensureNode22();

function loadDotEnvIfPresent(filename) {
  const full = join(process.cwd(), filename);
  if (!existsSync(full)) return;
  const lines = readFileSync(full, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

if (!process.env.QUOTE_SKIP_DOTENV) {
  loadDotEnvIfPresent(".env.local");
  loadDotEnvIfPresent(".env");
}

import { Pool } from "pg";
import { hashPassword } from "better-auth/crypto";

function parseArgs(argv) {
  const out = {
    email: process.env.OWNER_EMAIL || "",
    name: process.env.OWNER_NAME || "Quote Desk Owner",
    password: process.env.OWNER_PASSWORD || "",
    promoteExisting: false,
    previewSandbox: process.env.SANDBOX_PREVIEW_MODE?.trim() === "1",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--email" && argv[i + 1]) out.email = argv[++i];
    else if (arg === "--name" && argv[i + 1]) out.name = argv[++i];
    else if (arg === "--password" && argv[i + 1]) out.password = argv[++i];
    else if (arg === "--promote-existing") out.promoteExisting = true;
    else if (arg === "--preview-sandbox") out.previewSandbox = true;
  }
  out.email = out.email.trim().toLowerCase();
  out.name = out.name.trim() || "Quote Desk Owner";
  return out;
}

function safeDbLabel(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}/${parsed.pathname.replace(/^\/+/, "")}`;
  } catch {
    return "postgres";
  }
}

function randomId() {
  return randomBytes(16).toString("hex");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.email || !args.email.includes("@")) {
    console.error(
      "Usage: npm run auth:provision-owner -- --email owner@example.com --name 'Owner Name' --password 'StrongPassword123!'",
    );
    process.exit(1);
  }

  // Ensure schema migrations are applied first.
  const migrateArgs = [join(process.cwd(), "scripts", "db-migrate.mjs")];
  if (args.previewSandbox) migrateArgs.push("--preview-sandbox");
  const migrateRes = spawnSync(process.execPath, migrateArgs, {
    stdio: "inherit",
    env: process.env,
  });
  if (migrateRes.status !== 0) {
    process.exit(migrateRes.status ?? 1);
  }

  const now = new Date().toISOString();
  let pgUrl = "";
  if (args.previewSandbox) {
    pgUrl = process.env.SANDBOX_PREVIEW_DATABASE_URL?.trim() || "";
    const prodA = process.env.DATABASE_URL?.trim() || "";
    const prodB = process.env.POSTGRES_URL?.trim() || "";
    if (!pgUrl) {
      console.error("SANDBOX_PREVIEW_DATABASE_URL is required with --preview-sandbox.");
      process.exit(1);
    }
    if (pgUrl === prodA || pgUrl === prodB) {
      console.error("Refusing to provision preview owner: SANDBOX_PREVIEW_DATABASE_URL matches production DB.");
      process.exit(1);
    }
  } else {
    pgUrl = process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || "";
  }

  if (pgUrl) {
    const pool = new Pool({ connectionString: pgUrl, max: 3 });
    try {
      const existing = await pool.query(
        'SELECT id, email, "emailVerified", role FROM "user" WHERE lower(email) = $1 LIMIT 1',
        [args.email],
      );
      if (existing.rows.length > 0) {
        const user = existing.rows[0];
        if (args.promoteExisting && !user.emailVerified) {
          console.error(
            `Cannot promote ${args.email}: account email is not verified yet. Verify the email first or pass --password to provision directly.`,
          );
          process.exit(1);
        }
        await pool.query(
          'UPDATE "user" SET role = $1, "emailVerified" = true, name = COALESCE(NULLIF($2, \'\'), name), "updatedAt" = $3 WHERE id = $4',
          ["owner", args.name, now, user.id],
        );
        if (args.password) {
          if (args.password.length < 8) {
            throw new Error("Owner password must be at least 8 characters.");
          }
          const hashed = await hashPassword(args.password);
          const acct = await pool.query(
            'SELECT id FROM "account" WHERE "userId" = $1 AND "providerId" = $2 LIMIT 1',
            [user.id, "credential"],
          );
          if (acct.rows.length > 0) {
            await pool.query(
              'UPDATE "account" SET password = $1, "updatedAt" = $2 WHERE id = $3',
              [hashed, now, acct.rows[0].id],
            );
          } else {
            await pool.query(
              'INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7)',
              [randomId(), user.id, "credential", user.id, hashed, now, now],
            );
          }
        }
        console.log(`Owner account ready (Postgres ${safeDbLabel(pgUrl)}): ${args.email} (id=${user.id})`);
        return;
      }

      if (args.promoteExisting) {
        console.error(`No existing user found for ${args.email}.`);
        process.exit(1);
      }
      if (!args.password || args.password.length < 8) {
        console.error(
          "Provide --password (or OWNER_PASSWORD) with at least 8 characters to create a new owner account.",
        );
        process.exit(1);
      }

      const userId = randomId();
      const hashed = await hashPassword(args.password);
      await pool.query(
        'INSERT INTO "user" (id, name, email, "emailVerified", role, "createdAt", "updatedAt") VALUES ($1,$2,$3,true,$4,$5,$6)',
        [userId, args.name, args.email, "owner", now, now],
      );
      await pool.query(
        'INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [randomId(), userId, "credential", userId, hashed, now, now],
      );
      console.log(`Provisioned verified owner (Postgres ${safeDbLabel(pgUrl)}): ${args.email} (id=${userId})`);
    } finally {
      await pool.end();
    }
    return;
  }

  // Local SQLite backend
  const { DatabaseSync } = await import("node:sqlite");
  const dataDir =
    process.env.QUOTE_DATA_DIR?.trim() || join(process.cwd(), ".quote-desk");
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "quotes.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  try {
    const existing = db
      .prepare(
        'SELECT id, email, emailVerified, role FROM "user" WHERE lower(email) = ? LIMIT 1',
      )
      .get(args.email);

    if (existing) {
      if (args.promoteExisting && !existing.emailVerified) {
        console.error(
          `Cannot promote ${args.email}: account email is not verified yet.`,
        );
        process.exit(1);
      }
      db.prepare(
        'UPDATE "user" SET role = ?, emailVerified = 1, name = ?, updatedAt = ? WHERE id = ?',
      ).run("owner", args.name, now, existing.id);

      if (args.password) {
        if (args.password.length < 8) {
          throw new Error("Owner password must be at least 8 characters.");
        }
        const hashed = await hashPassword(args.password);
        const acct = db
          .prepare(
            'SELECT id FROM "account" WHERE userId = ? AND providerId = ? LIMIT 1',
          )
          .get(existing.id, "credential");
        if (acct) {
          db.prepare(
            'UPDATE "account" SET password = ?, updatedAt = ? WHERE id = ?',
          ).run(hashed, now, acct.id);
        } else {
          db.prepare(
            'INSERT INTO "account" (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?)',
          ).run(randomId(), existing.id, "credential", existing.id, hashed, now, now);
        }
      }
      console.log(`Owner account ready (SQLite): ${args.email} (id=${existing.id})`);
      return;
    }

    if (args.promoteExisting) {
      console.error(`No existing user found for ${args.email}.`);
      process.exit(1);
    }
    if (!args.password || args.password.length < 8) {
      console.error(
        "Provide --password (or OWNER_PASSWORD) with at least 8 characters to create a new owner account.",
      );
      process.exit(1);
    }

    const userId = randomId();
    const hashed = await hashPassword(args.password);
    db.prepare(
      'INSERT INTO "user" (id, name, email, emailVerified, role, createdAt, updatedAt) VALUES (?,?,?,1,?,?,?)',
    ).run(userId, args.name, args.email, "owner", now, now);
    db.prepare(
      'INSERT INTO "account" (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?)',
    ).run(randomId(), userId, "credential", userId, hashed, now, now);
    console.log(`Provisioned verified owner (SQLite): ${args.email} (id=${userId})`);
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error("Owner provisioning failed:", err);
  process.exit(1);
});
