#!/usr/bin/env node
/**
 * Runs both Quote Desk application storage migrations and Better Auth schema migrations
 * against either Neon Postgres (DATABASE_URL / POSTGRES_URL) or local SQLite (QUOTE_DATA_DIR).
 *
 * Usage:
 *   npm run db:migrate
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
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
  console.error("Quote Desk migrations require Node.js 22 or newer.");
  process.exit(1);
}

ensureNode22();

// Load .env.local if present and variables aren't already set
function loadDotEnvIfPresent(filename) {
  const full = join(process.cwd(), filename);
  if (!existsSync(full)) return;
  const { readFileSync } = require("node:fs");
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

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
if (!process.env.QUOTE_SKIP_DOTENV) {
  loadDotEnvIfPresent(".env.local");
  loadDotEnvIfPresent(".env");
}

import { Pool } from "pg";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import {
  CompiledQuery,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";

function createCompatSqliteDialect(database) {
  return {
    createAdapter: () => new SqliteAdapter(),
    createIntrospector: (db) => new SqliteIntrospector(db),
    createQueryCompiler: () => new SqliteQueryCompiler(),
    createDriver: () => {
      const conn = {
        async executeQuery(compiledQuery) {
          const { sql, parameters } = compiledQuery;
          const stmt = database.prepare(sql);
          const bound = parameters.map((p) => {
            if (p instanceof Date) return p.toISOString();
            if (typeof p === "boolean") return p ? 1 : 0;
            return p;
          });
          const returnsRows =
            typeof stmt.columns === "function"
              ? stmt.columns().length > 0
              : /^\s*(?:select|pragma|with|explain)\b/i.test(sql) ||
                /\breturning\b/i.test(sql);
          if (returnsRows) {
            return { rows: stmt.all(...bound) };
          }
          const { changes, lastInsertRowid } = stmt.run(...bound);
          return {
            rows: [],
            numAffectedRows: BigInt(changes),
            insertId:
              typeof lastInsertRowid === "bigint"
                ? lastInsertRowid
                : BigInt(lastInsertRowid),
          };
        },
        async *streamQuery() {
          throw new Error("Streaming not supported");
        },
      };
      return {
        async init() {},
        async acquireConnection() {
          return conn;
        },
        async beginTransaction(c) {
          await c.executeQuery(CompiledQuery.raw("BEGIN IMMEDIATE"));
        },
        async commitTransaction(c) {
          await c.executeQuery(CompiledQuery.raw("COMMIT"));
        },
        async rollbackTransaction(c) {
          await c.executeQuery(CompiledQuery.raw("ROLLBACK"));
        },
        async releaseConnection() {},
        async destroy() {},
      };
    },
  };
}

const previewMode =
  process.argv.includes("--preview-sandbox") ||
  process.env.SANDBOX_PREVIEW_MODE?.trim() === "1";

function resolveMigrationPgUrl() {
  if (previewMode) {
    const previewUrl = process.env.SANDBOX_PREVIEW_DATABASE_URL?.trim() || "";
    const prodA = process.env.DATABASE_URL?.trim() || "";
    const prodB = process.env.POSTGRES_URL?.trim() || "";
    if (!previewUrl) {
      throw new Error(
        "SANDBOX_PREVIEW_DATABASE_URL is required when running preview sandbox migrations.",
      );
    }
    if (previewUrl === prodA || previewUrl === prodB) {
      throw new Error(
        "Refusing to run preview sandbox migrations: SANDBOX_PREVIEW_DATABASE_URL matches DATABASE_URL or POSTGRES_URL.",
      );
    }
    return previewUrl;
  }
  return process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || "";
}

function safeDbLabel(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}/${parsed.pathname.replace(/^\/+/, "")}`;
  } catch {
    return "postgres";
  }
}

const pgUrl = resolveMigrationPgUrl();

async function runAppSchemaPostgres(pool) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS quotes (
      seq SERIAL PRIMARY KEY,
      id TEXT UNIQUE NOT NULL,
      rev INTEGER NOT NULL,
      body TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS records (
      seq SERIAL PRIMARY KEY,
      id TEXT UNIQUE NOT NULL,
      body TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes BYTEA NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS drafts (
      key TEXT PRIMARY KEY,
      data TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY
    )`,
    `CREATE TABLE IF NOT EXISTS chat_threads (
      thread_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT 'default',
      messages_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS chat_runs (
      seq SERIAL PRIMARY KEY,
      run_id TEXT NOT NULL,
      thread_id TEXT NOT NULL REFERENCES chat_threads(thread_id) ON DELETE CASCADE,
      parent_run_id TEXT,
      agent_id TEXT NOT NULL DEFAULT 'default',
      status TEXT NOT NULL,
      events_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (thread_id, run_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_chat_runs_thread_seq ON chat_runs (thread_id, seq)`,
    `CREATE TABLE IF NOT EXISTS customer_sessions (
      session_id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      active_draft_id TEXT NOT NULL,
      bound_user_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS bound_user_id TEXT`,
    `CREATE TABLE IF NOT EXISTS customer_drafts (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES customer_sessions(session_id) ON DELETE CASCADE,
      rev INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'draft',
      body TEXT NOT NULL,
      submitted_quote_id TEXT UNIQUE,
      submitted_reference TEXT,
      submitted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_customer_drafts_session ON customer_drafts (session_id)`,
    `CREATE TABLE IF NOT EXISTS customer_files (
      file_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      draft_id TEXT NOT NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_customer_files_session_draft ON customer_files (session_id, draft_id)`,
    `CREATE TABLE IF NOT EXISTS customer_rfq_links (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      quote_id TEXT NOT NULL UNIQUE,
      draft_id TEXT UNIQUE,
      reference TEXT NOT NULL,
      verified_email TEXT NOT NULL,
      claimed_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_customer_rfq_links_user ON customer_rfq_links (user_id, created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS rfq_claim_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      draft_id TEXT NOT NULL,
      quote_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      target_email TEXT NOT NULL,
      purpose TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      consumed_by_user_id TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_rfq_claim_tokens_draft ON rfq_claim_tokens (draft_id, target_email)`,
    `CREATE TABLE IF NOT EXISTS sandbox_quotes (
      quote_id TEXT PRIMARY KEY,
      internal_json TEXT NOT NULL,
      idempotency_key TEXT,
      body_hash TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_sandbox_quotes_idem
      ON sandbox_quotes (idempotency_key) WHERE idempotency_key IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS sandbox_checkouts (
      checkout_id TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      currency TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sandbox_payment_events (
      event_id TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL,
      checkout_id TEXT,
      source TEXT NOT NULL,
      outcome TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sandbox_orders (
      order_id TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL UNIQUE,
      checkout_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sandbox_pos (
      po_number TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE,
      quote_id TEXT NOT NULL UNIQUE,
      body_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sandbox_runtime_holds (
      sku TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    )`,
  ];
  for (const sql of statements) {
    await pool.query(sql);
  }
}

function runAppSchemaSqlite(db) {
  db.exec(
    [
      "PRAGMA journal_mode=WAL;",
      "PRAGMA busy_timeout=5000;",
      "CREATE TABLE IF NOT EXISTS quotes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, rev INTEGER, body TEXT);",
      "CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT);",
      "CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT, mime TEXT, bytes BLOB);",
      "CREATE TABLE IF NOT EXISTS drafts (key TEXT PRIMARY KEY, data TEXT);",
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY);",
      "CREATE TABLE IF NOT EXISTS chat_threads (thread_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, agent_id TEXT NOT NULL DEFAULT 'default', messages_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
      "CREATE TABLE IF NOT EXISTS chat_runs (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, thread_id TEXT NOT NULL, parent_run_id TEXT, agent_id TEXT NOT NULL DEFAULT 'default', status TEXT NOT NULL, events_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (thread_id, run_id));",
      "CREATE INDEX IF NOT EXISTS idx_chat_runs_thread_seq ON chat_runs (thread_id, seq);",
      "CREATE TABLE IF NOT EXISTS customer_sessions (session_id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, active_draft_id TEXT NOT NULL, bound_user_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
      "CREATE TABLE IF NOT EXISTS customer_drafts (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'draft', body TEXT NOT NULL, submitted_quote_id TEXT UNIQUE, submitted_reference TEXT, submitted_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
      "CREATE INDEX IF NOT EXISTS idx_customer_drafts_session ON customer_drafts (session_id);",
      "CREATE TABLE IF NOT EXISTS customer_files (file_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, draft_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size_bytes INTEGER NOT NULL, created_at TEXT NOT NULL);",
      "CREATE INDEX IF NOT EXISTS idx_customer_files_session_draft ON customer_files (session_id, draft_id);",
      "CREATE TABLE IF NOT EXISTS customer_rfq_links (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, quote_id TEXT NOT NULL UNIQUE, draft_id TEXT UNIQUE, reference TEXT NOT NULL, verified_email TEXT NOT NULL, claimed_at TEXT NOT NULL, created_at TEXT NOT NULL);",
      "CREATE INDEX IF NOT EXISTS idx_customer_rfq_links_user ON customer_rfq_links (user_id, created_at DESC);",
      "CREATE TABLE IF NOT EXISTS rfq_claim_tokens (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, draft_id TEXT NOT NULL, quote_id TEXT NOT NULL, session_id TEXT NOT NULL, target_email TEXT NOT NULL, purpose TEXT NOT NULL, expires_at TEXT NOT NULL, consumed_at TEXT, consumed_by_user_id TEXT, created_at TEXT NOT NULL);",
      "CREATE INDEX IF NOT EXISTS idx_rfq_claim_tokens_draft ON rfq_claim_tokens (draft_id, target_email);",
    ].join(" "),
  );
  const cols = db.prepare("PRAGMA table_info(customer_sessions)").all();
  if (!cols.some((c) => c.name === "bound_user_id")) {
    db.exec("ALTER TABLE customer_sessions ADD COLUMN bound_user_id TEXT;");
  }
}

async function main() {
  const secret =
    process.env.BETTER_AUTH_SECRET?.trim() ||
    "migration-placeholder-secret-0123456789abcdef";

  if (pgUrl) {
    const pool = new Pool({ connectionString: pgUrl, max: 3 });
    try {
      await runAppSchemaPostgres(pool);
      const auth = betterAuth({
        database: pool,
        secret,
        emailAndPassword: { enabled: true },
        user: {
          additionalFields: {
            role: {
              type: "string",
              required: false,
              defaultValue: "customer",
              input: false,
            },
          },
        },
      });
      const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(
        auth.options,
      );
      if (toBeCreated.length > 0 || toBeAdded.length > 0) {
        await runMigrations();
      }
      console.log(
        `Postgres migrations complete on ${safeDbLabel(pgUrl)} (Better Auth tables created: ${toBeCreated.length}, altered: ${toBeAdded.length}).`,
      );
    } finally {
      await pool.end();
    }
    return;
  }

  const { DatabaseSync } = await import("node:sqlite");
  const dataDir =
    process.env.QUOTE_DATA_DIR?.trim() || join(process.cwd(), ".quote-desk");
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "quotes.sqlite"));
  try {
    runAppSchemaSqlite(db);
    const auth = betterAuth({
      database: {
        dialect: createCompatSqliteDialect(db),
        type: "sqlite",
      },
      secret,
      emailAndPassword: { enabled: true },
      user: {
        additionalFields: {
          role: {
            type: "string",
            required: false,
            defaultValue: "customer",
            input: false,
          },
        },
      },
    });
    const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(
      auth.options,
    );
    if (toBeCreated.length > 0 || toBeAdded.length > 0) {
      await runMigrations();
    }
    console.log(
      `SQLite migrations complete in ${dataDir} (Better Auth tables created: ${toBeCreated.length}, altered: ${toBeAdded.length}).`,
    );
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
