import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { BaseEvent, Message } from "@ag-ui/client";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import catalog from "@/data/watlow.json";
import {
  canonicalCustomerForRecord,
  catalogSpecs,
  hydrateLegacyQuote,
  quoteNo,
  resolveQuoteAccount,
  sampleAttachment,
  sampleText,
  type LegacyLinkedDraftSnapshot,
  type Quote,
  type RecordItem,
  type Attachment,
} from "./domain";
import {
  applyDraftPatch,
  buildOwnerQuoteFromDraft,
  createEmptyCustomerDraft,
  MAX_CUSTOMER_ATTACHMENTS,
  validateDraftForSubmission,
  type CustomerAttachment,
  type CustomerDraft,
  type CustomerDraftPatch,
} from "./customer-rfq";

export class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export const isHosted = () => Boolean(process.env.VERCEL);

export const directory = () => {
  if (isHosted()) {
    throw new Problem(
      "Hosted database storage is unavailable. Configure DATABASE_URL or POSTGRES_URL and retry.",
      503,
    );
  }
  return process.env.QUOTE_DATA_DIR || join(process.cwd(), ".quote-desk");
};

import {
  isHostedSandboxPreview,
  sandboxPreviewDatabaseUrl,
} from "./sandbox/access";

const postgresUrl = () => {
  if (isHostedSandboxPreview()) {
    return sandboxPreviewDatabaseUrl() || "";
  }
  return process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || "";
};

export function usePostgres(): boolean {
  if (isHostedSandboxPreview()) {
    if (!sandboxPreviewDatabaseUrl()) {
      throw new Problem(
        "Hosted preview sandbox database is not configured.",
        503,
      );
    }
    return true;
  }
  if (process.env.SANDBOX_MODE?.trim() === "1") {
    if (postgresUrl() || isHosted()) {
      throw new Problem(
        "Sandbox mode requires isolated local SQLite storage.",
        503,
      );
    }
    return false;
  }
  if (postgresUrl()) return true;
  if (isHosted()) {
    throw new Problem(
      "Hosted database storage is unavailable. Configure DATABASE_URL or POSTGRES_URL and retry.",
      503,
    );
  }
  return false;
}

function asStorageProblem(err: unknown): Problem {
  if (err instanceof Problem) return err;
  console.error(
    "Quote Desk storage error:",
    err instanceof Error ? err.name : "Unexpected error",
  );
  return new Problem(
    "Database storage is unavailable. Check the database connection and retry.",
    503,
  );
}

function configuredMarkup() {
  const configured = Number(process.env.STANDARD_MARKUP_PERCENT ?? 25);
  return Number.isFinite(configured) && configured >= 0 && configured <= 1000
    ? configured
    : 25;
}

type NewQuote = Pick<
  Quote,
  | "title"
  | "customer"
  | "accountId"
  | "company"
  | "contactName"
  | "draftId"
  | "email"
  | "notes"
  | "evidence"
  | "measurements"
  | "partEvidence"
  | "quantity"
  | "channel"
  | "files"
  | "sample"
  | "sourceId"
  | "conversationId"
  | "mailbox"
>;

function seedRecords(): RecordItem[] {
  return catalog.map((p, i) => {
    const ref = i === 0 ? "NLM-1041" : "NLM-1086";
    return {
      id: "history-" + ref,
      customer: "Northline Molding",
      manufacturer: "Watlow",
      part: p.part,
      description: p.description,
      machine: "Molding press",
      specs: catalogSpecs(p),
      reference: ref,
      date: i === 0 ? "2025-11-06" : "2025-11-18",
      lastCents: i === 0 ? 16500 : 18000,
      original: {
        name: ref + ".pdf",
        mime: "application/pdf",
        url: "/samples/" + ref + ".pdf",
      },
      sample: true,
    };
  });
}

function seedSampleQuote(): NewQuote {
  return {
    title: "Molding press heaters",
    customer: "Northline Molding",
    email: "purchasing@northline.example",
    notes: sampleText,
    quantity: 2,
    channel: "Outlook",
    files: [sampleAttachment],
    sample: true,
    sourceId: "sample-request",
  };
}

function buildQuote(v: NewQuote, id: string, seq: number): Quote {
  return {
    ...v,
    id,
    seq,
    rev: 0,
    created: new Date().toISOString(),
    replies: [],
    confirmed: null,
    costCents: null,
    priceCents: null,
    markup: configuredMarkup(),
    approved: null,
    clarification: null,
    delivery: null,
  };
}

function approvedRecordFor(q: Quote): RecordItem | null {
  if (!q.approved || !q.confirmed) return null;
  const acct = canonicalCustomerForRecord(q);
  return {
    id: "approved-" + q.id,
    customer: acct.customer,
    ...(acct.company ? { company: acct.company } : {}),
    ...(acct.contactName ? { contactName: acct.contactName } : {}),
    ...(acct.accountId ? { accountId: acct.accountId } : {}),
    manufacturer: q.confirmed.manufacturer,
    part: q.confirmed.part,
    description: q.confirmed.description,
    machine: q.title,
    specs: q.confirmed.specs,
    reference: quoteNo(q),
    date: q.approved.slice(0, 10),
    lastCents: q.priceCents,
    sample: q.sample,
    original: {
      name: quoteNo(q) + ".pdf",
      mime: "application/pdf",
      url: "/api/quotes/" + q.id + "/pdf",
    },
  };
}

// ---------- Neon Postgres backend (lazy initialization, build-safe) ----------

const pgGlobals = globalThis as typeof globalThis & {
  quotePgSql?: NeonQueryFunction<false, false>;
  quotePgUrl?: string;
  quotePgReady?: Promise<void>;
};

function getPgSql(): NeonQueryFunction<false, false> {
  const url = postgresUrl();
  if (!url) {
    throw new Problem(
      "Hosted database storage is unavailable. Configure DATABASE_URL or POSTGRES_URL and retry.",
      503,
    );
  }
  if (!pgGlobals.quotePgSql || pgGlobals.quotePgUrl !== url) {
    pgGlobals.quotePgSql = neon(url);
    pgGlobals.quotePgUrl = url;
    pgGlobals.quotePgReady = undefined;
  }
  return pgGlobals.quotePgSql;
}

async function pgReady(): Promise<NeonQueryFunction<false, false>> {
  const sql = getPgSql();
  if (!pgGlobals.quotePgReady) {
    pgGlobals.quotePgReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS quotes (
          seq SERIAL PRIMARY KEY,
          id TEXT UNIQUE NOT NULL,
          rev INTEGER NOT NULL,
          body TEXT NOT NULL
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS records (
          seq SERIAL PRIMARY KEY,
          id TEXT UNIQUE NOT NULL,
          body TEXT NOT NULL
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS files (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          mime TEXT NOT NULL,
          bytes BYTEA NOT NULL
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS drafts (
          key TEXT PRIMARY KEY,
          data TEXT NOT NULL
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS chat_threads (
          thread_id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          agent_id TEXT NOT NULL DEFAULT 'default',
          messages_json TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS chat_runs (
          seq SERIAL PRIMARY KEY,
          run_id TEXT NOT NULL,
          thread_id TEXT NOT NULL REFERENCES chat_threads(thread_id) ON DELETE CASCADE,
          parent_run_id TEXT,
          agent_id TEXT NOT NULL DEFAULT 'default',
          status TEXT NOT NULL,
          events_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (thread_id, run_id)
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_chat_runs_thread_seq
        ON chat_runs (thread_id, seq)
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS customer_sessions (
          session_id TEXT PRIMARY KEY,
          token_hash TEXT UNIQUE NOT NULL,
          active_draft_id TEXT NOT NULL,
          bound_user_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
      await sql`
        ALTER TABLE customer_sessions
        ADD COLUMN IF NOT EXISTS bound_user_id TEXT
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS customer_drafts (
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
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_customer_drafts_session
        ON customer_drafts (session_id)
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS customer_files (
          file_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          draft_id TEXT NOT NULL,
          name TEXT NOT NULL,
          mime TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          created_at TEXT NOT NULL
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_customer_files_session_draft
        ON customer_files (session_id, draft_id)
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS customer_rfq_links (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          quote_id TEXT NOT NULL UNIQUE,
          draft_id TEXT UNIQUE,
          reference TEXT NOT NULL,
          verified_email TEXT NOT NULL,
          claimed_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_customer_rfq_links_user
        ON customer_rfq_links (user_id, created_at DESC)
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS rfq_claim_tokens (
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
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_rfq_claim_tokens_draft
        ON rfq_claim_tokens (draft_id, target_email)
      `;
      const inserted = await sql`
        INSERT INTO meta (key) VALUES ('seed')
        ON CONFLICT (key) DO NOTHING
        RETURNING key
      `;
      if (inserted.length > 0) {
        for (const r of seedRecords()) {
          await sql`
            INSERT INTO records (id, body)
            VALUES (${r.id}, ${JSON.stringify(r)})
            ON CONFLICT (id) DO NOTHING
          `;
        }
        const id = randomUUID();
        const rows = await sql`
          INSERT INTO quotes (id, rev, body)
          VALUES (${id}, 0, '{}')
          RETURNING seq
        `;
        const q = buildQuote(seedSampleQuote(), id, Number(rows[0].seq));
        await sql`
          UPDATE quotes SET body = ${JSON.stringify(q)} WHERE id = ${id}
        `;
      }
    })().catch((err) => {
      pgGlobals.quotePgReady = undefined;
      throw asStorageProblem(err);
    });
  }
  await pgGlobals.quotePgReady;
  return sql;
}

// ---------- Local SQLite backend (offline dev & Playwright fixtures) ----------

let sqliteConnection: DatabaseSync | undefined;
let sqliteFilePath: string | undefined;

async function sqliteDb(): Promise<DatabaseSync> {
  const targetDir = directory();
  const targetFile = join(targetDir, "quotes.sqlite");
  if (sqliteConnection && sqliteFilePath === targetFile) {
    return sqliteConnection;
  }
  if (sqliteConnection) {
    try {
      sqliteConnection.close();
    } catch {}
    sqliteConnection = undefined;
    sqliteFilePath = undefined;
  }
  const { DatabaseSync: SqliteDatabase } = await import("node:sqlite");
  mkdirSync(targetDir, { recursive: true });
  const d = new SqliteDatabase(targetFile);
  d.exec(
    [
      "PRAGMA journal_mode=WAL;",
      "PRAGMA busy_timeout=4000;",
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
  // Safe additive migration for pre-existing local SQLite databases without bound_user_id.
  try {
    const cols = d
      .prepare("PRAGMA table_info(customer_sessions)")
      .all() as Array<{ name?: string }>;
    if (!cols.some((c) => c.name === "bound_user_id")) {
      d.exec("ALTER TABLE customer_sessions ADD COLUMN bound_user_id TEXT;");
    }
  } catch {}
  sqliteConnection = d;
  sqliteFilePath = targetFile;
  d.exec("BEGIN IMMEDIATE");
  try {
    if (!d.prepare("SELECT key FROM meta WHERE key='seed'").get()) {
      for (const r of seedRecords()) {
        d.prepare("INSERT INTO records VALUES (?,?)").run(
          r.id,
          JSON.stringify(r),
        );
      }
      const id = randomUUID();
      const row = d
        .prepare("INSERT INTO quotes(id,rev,body) VALUES (?,0,'{}')")
        .run(id);
      const q = buildQuote(seedSampleQuote(), id, Number(row.lastInsertRowid));
      d.prepare("UPDATE quotes SET body=? WHERE id=?").run(
        JSON.stringify(q),
        id,
      );
      d.prepare("INSERT INTO meta VALUES ('seed')").run();
    }
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    sqliteConnection = undefined;
    sqliteFilePath = undefined;
    d.close();
    throw asStorageProblem(e);
  }
  return d;
}

// ---------- Public async store API ----------

function needsLegacyQuoteHydration(q: Quote): boolean {
  return (
    q.channel === "Web" &&
    (q.company === undefined ||
      q.measurements === undefined ||
      q.partEvidence === undefined)
  );
}

function parseDraftSnapshot(raw: unknown): LegacyLinkedDraftSnapshot | null {
  try {
    const parsed = JSON.parse(String(raw)) as LegacyLinkedDraftSnapshot;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function needsLegacyRecordHydration(r: RecordItem): boolean {
  return (
    r.id.startsWith("approved-") &&
    r.company === undefined &&
    /\([^)]+\)$/.test(r.customer)
  );
}

function hydrateApprovedRecord(
  r: RecordItem,
  linkedDraft: LegacyLinkedDraftSnapshot | null,
  linkedQuote: Quote | null,
): RecordItem {
  if (linkedDraft?.company?.trim()) {
    const company = linkedDraft.company.trim();
    const contactName = linkedDraft.contactName?.trim();
    return {
      ...r,
      company,
      ...(contactName ? { contactName } : {}),
    };
  }
  if (linkedQuote) {
    const hydrated = hydrateLegacyQuote(linkedQuote, linkedDraft);
    const acct = resolveQuoteAccount(hydrated);
    if (acct.company) {
      return {
        ...r,
        company: acct.company,
        ...(acct.contactName ? { contactName: acct.contactName } : {}),
        ...(acct.accountId ? { accountId: acct.accountId } : {}),
      };
    }
  }
  return r;
}

export async function quotes(): Promise<Quote[]> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`SELECT body FROM quotes ORDER BY seq DESC`;
      const list = rows.map((r) => JSON.parse(String(r.body)) as Quote);
      if (!list.some(needsLegacyQuoteHydration)) return list;
      const draftRows = await sql`
        SELECT submitted_quote_id, body
        FROM customer_drafts
        WHERE submitted_quote_id IS NOT NULL
      `;
      const draftsByQuoteId = new Map<string, LegacyLinkedDraftSnapshot>();
      for (const row of draftRows) {
        const snap = parseDraftSnapshot(row.body);
        if (snap && row.submitted_quote_id) {
          draftsByQuoteId.set(String(row.submitted_quote_id), snap);
        }
      }
      return list.map((q) =>
        needsLegacyQuoteHydration(q)
          ? hydrateLegacyQuote(q, draftsByQuoteId.get(q.id) ?? null)
          : q,
      );
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  const list = d
    .prepare("SELECT body FROM quotes ORDER BY seq DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)) as Quote);
  if (!list.some(needsLegacyQuoteHydration)) return list;
  const draftRows = d
    .prepare(
      "SELECT submitted_quote_id, body FROM customer_drafts WHERE submitted_quote_id IS NOT NULL",
    )
    .all();
  const draftsByQuoteId = new Map<string, LegacyLinkedDraftSnapshot>();
  for (const row of draftRows) {
    const snap = parseDraftSnapshot(row.body);
    if (snap && row.submitted_quote_id) {
      draftsByQuoteId.set(String(row.submitted_quote_id), snap);
    }
  }
  return list.map((q) =>
    needsLegacyQuoteHydration(q)
      ? hydrateLegacyQuote(q, draftsByQuoteId.get(q.id) ?? null)
      : q,
  );
}

export async function records(): Promise<RecordItem[]> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`SELECT body FROM records ORDER BY seq DESC`;
      const list = rows.map((r) => JSON.parse(String(r.body)) as RecordItem);
      if (!list.some(needsLegacyRecordHydration)) return list;
      const [draftRows, quoteRows] = await Promise.all([
        sql`SELECT submitted_quote_id, body FROM customer_drafts WHERE submitted_quote_id IS NOT NULL`,
        sql`SELECT id, body FROM quotes`,
      ]);
      const draftsByQuoteId = new Map<string, LegacyLinkedDraftSnapshot>();
      for (const row of draftRows) {
        const snap = parseDraftSnapshot(row.body);
        if (snap && row.submitted_quote_id) {
          draftsByQuoteId.set(String(row.submitted_quote_id), snap);
        }
      }
      const quotesById = new Map<string, Quote>();
      for (const row of quoteRows) {
        try {
          quotesById.set(String(row.id), JSON.parse(String(row.body)) as Quote);
        } catch {}
      }
      return list.map((r) => {
        if (!needsLegacyRecordHydration(r)) return r;
        const quoteId = r.id.slice("approved-".length);
        return hydrateApprovedRecord(
          r,
          draftsByQuoteId.get(quoteId) ?? null,
          quotesById.get(quoteId) ?? null,
        );
      });
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  const list = d
    .prepare("SELECT body FROM records ORDER BY rowid DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)) as RecordItem);
  if (!list.some(needsLegacyRecordHydration)) return list;
  const draftRows = d
    .prepare(
      "SELECT submitted_quote_id, body FROM customer_drafts WHERE submitted_quote_id IS NOT NULL",
    )
    .all();
  const draftsByQuoteId = new Map<string, LegacyLinkedDraftSnapshot>();
  for (const row of draftRows) {
    const snap = parseDraftSnapshot(row.body);
    if (snap && row.submitted_quote_id) {
      draftsByQuoteId.set(String(row.submitted_quote_id), snap);
    }
  }
  return list.map((r) => {
    if (!needsLegacyRecordHydration(r)) return r;
    const quoteId = r.id.slice("approved-".length);
    const quoteRow = d
      .prepare("SELECT body FROM quotes WHERE id = ? LIMIT 1")
      .get(quoteId);
    const linkedQuote = quoteRow
      ? (JSON.parse(String(quoteRow.body)) as Quote)
      : null;
    return hydrateApprovedRecord(
      r,
      draftsByQuoteId.get(quoteId) ?? null,
      linkedQuote,
    );
  });
}

export async function addRecord(r: RecordItem): Promise<RecordItem> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      await sql`
        INSERT INTO records (id, body)
        VALUES (${r.id}, ${JSON.stringify(r)})
        ON CONFLICT (id) DO NOTHING
      `;
      return r;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  d.prepare("INSERT OR IGNORE INTO records VALUES (?,?)").run(
    r.id,
    JSON.stringify(r),
  );
  return r;
}

export async function getQuote(id: string): Promise<Quote> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`SELECT body FROM quotes WHERE id = ${id}`;
      if (!rows.length) throw new Problem("Quote not found.", 404);
      const q = JSON.parse(String(rows[0].body)) as Quote;
      if (!needsLegacyQuoteHydration(q)) return q;
      const draftRows = await sql`
        SELECT body FROM customer_drafts
        WHERE submitted_quote_id = ${id}
        LIMIT 1
      `;
      const linkedDraft = draftRows.length
        ? parseDraftSnapshot(draftRows[0].body)
        : null;
      return hydrateLegacyQuote(q, linkedDraft);
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  const r = d.prepare("SELECT body FROM quotes WHERE id=?").get(id);
  if (!r) throw new Problem("Quote not found.", 404);
  const q = JSON.parse(String(r.body)) as Quote;
  if (!needsLegacyQuoteHydration(q)) return q;
  const draftRow = d
    .prepare(
      "SELECT body FROM customer_drafts WHERE submitted_quote_id = ? LIMIT 1",
    )
    .get(id);
  const linkedDraft = draftRow ? parseDraftSnapshot(draftRow.body) : null;
  return hydrateLegacyQuote(q, linkedDraft);
}

export async function quoteExists(id: string): Promise<boolean> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`SELECT 1 AS ok FROM quotes WHERE id = ${id} LIMIT 1`;
      return rows.length > 0;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  return Boolean(d.prepare("SELECT 1 FROM quotes WHERE id=? LIMIT 1").get(id));
}

export async function addQuote(v: NewQuote): Promise<Quote> {
  const id = randomUUID();
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        INSERT INTO quotes (id, rev, body)
        VALUES (${id}, 0, '{}')
        RETURNING seq
      `;
      const q = buildQuote(v, id, Number(rows[0].seq));
      await sql`
        UPDATE quotes SET body = ${JSON.stringify(q)} WHERE id = ${id}
      `;
      return q;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  d.exec("SAVEPOINT new_quote");
  try {
    const row = d
      .prepare("INSERT INTO quotes(id,rev,body) VALUES (?,0,'{}')")
      .run(id);
    const q = buildQuote(v, id, Number(row.lastInsertRowid));
    d.prepare("UPDATE quotes SET body=? WHERE id=?").run(JSON.stringify(q), id);
    d.exec("RELEASE new_quote");
    return q;
  } catch (e) {
    d.exec("ROLLBACK TO new_quote; RELEASE new_quote");
    throw e;
  }
}

export async function save(q: Quote, rev: number): Promise<Quote> {
  const next = { ...q, rev: rev + 1 };
  const approvedRec = approvedRecordFor(q);
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const updated = await sql`
        UPDATE quotes
        SET body = ${JSON.stringify(next)}, rev = ${next.rev}
        WHERE id = ${q.id} AND rev = ${rev}
        RETURNING id
      `;
      if (updated.length !== 1) {
        throw new Problem(
          "This quote changed. Reopen it and review the latest version.",
          409,
        );
      }
      if (approvedRec) {
        await sql`
          INSERT INTO records (id, body)
          VALUES (${approvedRec.id}, ${JSON.stringify(approvedRec)})
          ON CONFLICT (id) DO NOTHING
        `;
      }
      return next;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  d.exec("BEGIN IMMEDIATE");
  try {
    if (
      d
        .prepare("UPDATE quotes SET body=?,rev=? WHERE id=? AND rev=?")
        .run(JSON.stringify(next), next.rev, q.id, rev).changes !== 1
    )
      throw new Problem(
        "This quote changed. Reopen it and review the latest version.",
        409,
      );
    if (approvedRec) {
      if (!d.prepare("SELECT id FROM records WHERE id=?").get(approvedRec.id)) {
        d.prepare("INSERT INTO records VALUES (?,?)").run(
          approvedRec.id,
          JSON.stringify(approvedRec),
        );
      }
    }
    d.exec("COMMIT");
    return next;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

export async function saveFile(
  name: string,
  mime: string,
  bytes: Uint8Array,
): Promise<Attachment> {
  const id = randomUUID();
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const b64 = Buffer.from(bytes).toString("base64");
      await sql`
        INSERT INTO files (id, name, mime, bytes)
        VALUES (${id}, ${name}, ${mime}, decode(${b64}, 'base64'))
      `;
      return { name, mime, url: "/api/files/" + id };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  d.prepare("INSERT INTO files VALUES(?,?,?,?)").run(id, name, mime, bytes);
  return { name, mime, url: "/api/files/" + id };
}

export async function file(id: string) {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT name, mime, encode(bytes, 'base64') AS b64
        FROM files
        WHERE id = ${id}
      `;
      if (!rows.length) throw new Problem("Source file not found.", 404);
      return {
        name: String(rows[0].name),
        mime: String(rows[0].mime),
        bytes: Buffer.from(String(rows[0].b64), "base64"),
      };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  const f = d.prepare("SELECT name,mime,bytes FROM files WHERE id=?").get(id);
  if (!f) throw new Problem("Source file not found.", 404);
  return {
    name: String(f.name),
    mime: String(f.mime),
    bytes: Buffer.from(f.bytes as Uint8Array),
  };
}

export async function getDraft(key: string): Promise<string | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`SELECT data FROM drafts WHERE key = ${key}`;
      return rows.length ? String(rows[0].data) : null;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  const row = d.prepare("SELECT data FROM drafts WHERE key=?").get(key);
  return row ? String(row.data) : null;
}

export async function setDraft(key: string, data: string): Promise<void> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      await sql`
        INSERT INTO drafts (key, data)
        VALUES (${key}, ${data})
        ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data
      `;
      return;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  d.prepare("INSERT OR REPLACE INTO drafts VALUES(?,?)").run(key, data);
}

// ---------- Durable per-quote chat persistence ----------

export type ChatRunStatus = "completed" | "interrupted" | "error";

export type StoredChatThread = {
  threadId: string;
  ownerId: string;
  agentId: string;
  messages: Message[];
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type StoredChatRun = {
  runId: string;
  threadId: string;
  parentRunId: string | null;
  agentId: string;
  status: ChatRunStatus;
  events: BaseEvent[];
  createdAt: string;
};

export type CommitChatRunInput = {
  threadId: string;
  ownerId: string;
  agentId: string;
  runId: string;
  parentRunId: string | null;
  status: ChatRunStatus;
  events: BaseEvent[];
  deltaMessages: Message[];
  emittedMessageIds?: Set<string>;
};

export type CommitChatRunResult = {
  messages: Message[];
  version: number;
  deduplicated: boolean;
};

function isPlaceholderToolResult(message: Message): boolean {
  if (message.role !== "tool") return false;
  const content = typeof message.content === "string" ? message.content : "";
  return (
    content === "Forwarded to client" ||
    content === '"Forwarded to client"' ||
    content.includes("__copilotkit_forwarded_to_client__")
  );
}

function findAssistantToolCallIndex(
  messages: Message[],
  toolCallId: string,
): number {
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (
      msg.role === "assistant" &&
      Array.isArray(msg.toolCalls) &&
      msg.toolCalls.some((tc) => tc.id === toolCallId)
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Deterministic, duplicate-free message merge that preserves every already-committed
 * turn (including turns from other tabs) while inserting tool results immediately
 * after their corresponding assistant tool call.
 */
export function mergeChatMessages(
  stored: Message[],
  incoming: Message[],
  emittedIds?: Set<string>,
): Message[] {
  const result: Message[] = stored.map((m) => structuredClone(m));

  const findIndexById = (id: string) => result.findIndex((m) => m.id === id);

  for (const raw of incoming) {
    if (!raw || typeof raw.id !== "string" || !raw.id) continue;
    const msg = structuredClone(raw);

    if (msg.role === "tool" && typeof msg.toolCallId === "string") {
      const existingToolIdx = result.findIndex(
        (m) => m.role === "tool" && m.toolCallId === msg.toolCallId,
      );
      if (existingToolIdx !== -1) {
        if (
          isPlaceholderToolResult(result[existingToolIdx]) &&
          !isPlaceholderToolResult(msg)
        ) {
          result[existingToolIdx] = msg;
        }
        continue;
      }
      const existingById = findIndexById(msg.id);
      if (existingById !== -1) {
        if (emittedIds?.has(msg.id)) {
          result[existingById] = msg;
        }
        continue;
      }
      const assistantIdx = findAssistantToolCallIndex(result, msg.toolCallId);
      if (assistantIdx !== -1) {
        let insertAt = assistantIdx + 1;
        while (insertAt < result.length && result[insertAt].role === "tool") {
          insertAt += 1;
        }
        result.splice(insertAt, 0, msg);
      } else {
        result.push(msg);
      }
      continue;
    }

    const existingIdx = findIndexById(msg.id);
    if (existingIdx !== -1) {
      if (emittedIds?.has(msg.id)) {
        result[existingIdx] = msg;
      }
      continue;
    }
    result.push(msg);
  }

  return result;
}

function parseJsonArray<T>(raw: unknown): T[] {
  try {
    const parsed = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export async function verifyChatStorageReady(): Promise<void> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      await sql`SELECT 1 AS ok`;
    } catch (e) {
      throw asStorageProblem(e);
    }
    return;
  }
  try {
    await sqliteDb();
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function getChatThread(
  threadId: string,
): Promise<StoredChatThread | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT thread_id, owner_id, agent_id, messages_json, version, created_at, updated_at
        FROM chat_threads
        WHERE thread_id = ${threadId}
        LIMIT 1
      `;
      if (!rows.length) return null;
      const row = rows[0];
      return {
        threadId: String(row.thread_id),
        ownerId: String(row.owner_id),
        agentId: String(row.agent_id || "default"),
        messages: parseJsonArray<Message>(row.messages_json),
        version: Number(row.version ?? 0),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    const row = d
      .prepare(
        "SELECT thread_id, owner_id, agent_id, messages_json, version, created_at, updated_at FROM chat_threads WHERE thread_id=? LIMIT 1",
      )
      .get(threadId);
    if (!row) return null;
    return {
      threadId: String(row.thread_id),
      ownerId: String(row.owner_id),
      agentId: String(row.agent_id || "default"),
      messages: parseJsonArray<Message>(row.messages_json),
      version: Number(row.version ?? 0),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function chatThreadHasMessages(threadId: string): Promise<boolean> {
  const thread = await getChatThread(threadId);
  return Boolean(thread && thread.messages.length > 0);
}

export async function getChatRun(
  threadId: string,
  runId: string,
): Promise<StoredChatRun | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT run_id, thread_id, parent_run_id, agent_id, status, events_json, created_at
        FROM chat_runs
        WHERE thread_id = ${threadId} AND run_id = ${runId}
        LIMIT 1
      `;
      if (!rows.length) return null;
      const row = rows[0];
      return {
        runId: String(row.run_id),
        threadId: String(row.thread_id),
        parentRunId: row.parent_run_id ? String(row.parent_run_id) : null,
        agentId: String(row.agent_id || "default"),
        status: String(row.status) as ChatRunStatus,
        events: parseJsonArray<BaseEvent>(row.events_json),
        createdAt: String(row.created_at),
      };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    const row = d
      .prepare(
        "SELECT run_id, thread_id, parent_run_id, agent_id, status, events_json, created_at FROM chat_runs WHERE thread_id=? AND run_id=? LIMIT 1",
      )
      .get(threadId, runId);
    if (!row) return null;
    return {
      runId: String(row.run_id),
      threadId: String(row.thread_id),
      parentRunId: row.parent_run_id ? String(row.parent_run_id) : null,
      agentId: String(row.agent_id || "default"),
      status: String(row.status) as ChatRunStatus,
      events: parseJsonArray<BaseEvent>(row.events_json),
      createdAt: String(row.created_at),
    };
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function getLatestChatRunId(
  threadId: string,
): Promise<string | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT run_id FROM chat_runs
        WHERE thread_id = ${threadId}
        ORDER BY seq DESC
        LIMIT 1
      `;
      return rows.length ? String(rows[0].run_id) : null;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    const row = d
      .prepare(
        "SELECT run_id FROM chat_runs WHERE thread_id=? ORDER BY seq DESC LIMIT 1",
      )
      .get(threadId);
    return row ? String(row.run_id) : null;
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function commitChatRun(
  input: CommitChatRunInput,
): Promise<CommitChatRunResult> {
  const now = new Date().toISOString();
  const eventsJson = JSON.stringify(input.events);

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const maxAttempts = 6;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const existingRun = await sql`
          SELECT run_id FROM chat_runs
          WHERE thread_id = ${input.threadId} AND run_id = ${input.runId}
          LIMIT 1
        `;
        const threadRows = await sql`
          SELECT owner_id, messages_json, version
          FROM chat_threads
          WHERE thread_id = ${input.threadId}
          LIMIT 1
        `;
        if (threadRows.length > 0) {
          const row = threadRows[0];
          const ownerId = String(row.owner_id);
          if (ownerId !== input.ownerId) {
            throw new Problem("Thread access denied.", 403);
          }
          const storedMessages = parseJsonArray<Message>(row.messages_json);
          const prevVersion = Number(row.version ?? 0);
          if (existingRun.length > 0) {
            return {
              messages: storedMessages,
              version: prevVersion,
              deduplicated: true,
            };
          }
          const merged = mergeChatMessages(
            storedMessages,
            input.deltaMessages,
            input.emittedMessageIds,
          );
          const updated = await sql`
            UPDATE chat_threads
            SET agent_id = ${input.agentId},
                messages_json = ${JSON.stringify(merged)},
                version = version + 1,
                updated_at = ${now}
            WHERE thread_id = ${input.threadId} AND version = ${prevVersion}
            RETURNING version
          `;
          if (updated.length !== 1) continue;
          await sql`
            INSERT INTO chat_runs (run_id, thread_id, parent_run_id, agent_id, status, events_json, created_at)
            VALUES (${input.runId}, ${input.threadId}, ${input.parentRunId}, ${input.agentId}, ${input.status}, ${eventsJson}, ${now})
            ON CONFLICT (thread_id, run_id) DO NOTHING
          `;
          return {
            messages: merged,
            version: Number(updated[0].version),
            deduplicated: false,
          };
        }

        const merged = mergeChatMessages(
          [],
          input.deltaMessages,
          input.emittedMessageIds,
        );
        const inserted = await sql`
          INSERT INTO chat_threads (thread_id, owner_id, agent_id, messages_json, version, created_at, updated_at)
          VALUES (${input.threadId}, ${input.ownerId}, ${input.agentId}, ${JSON.stringify(merged)}, 1, ${now}, ${now})
          ON CONFLICT (thread_id) DO NOTHING
          RETURNING version
        `;
        if (inserted.length !== 1) continue;
        await sql`
          INSERT INTO chat_runs (run_id, thread_id, parent_run_id, agent_id, status, events_json, created_at)
          VALUES (${input.runId}, ${input.threadId}, ${input.parentRunId}, ${input.agentId}, ${input.status}, ${eventsJson}, ${now})
          ON CONFLICT (thread_id, run_id) DO NOTHING
        `;
        return {
          messages: merged,
          version: Number(inserted[0].version),
          deduplicated: false,
        };
      }
      throw new Problem(
        "Could not save conversation after concurrent updates. Please retry.",
        409,
      );
    } catch (e) {
      throw asStorageProblem(e);
    }
  }

  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      const existingRun = d
        .prepare(
          "SELECT run_id FROM chat_runs WHERE thread_id=? AND run_id=? LIMIT 1",
        )
        .get(input.threadId, input.runId);
      const row = d
        .prepare(
          "SELECT owner_id, messages_json, version FROM chat_threads WHERE thread_id=? LIMIT 1",
        )
        .get(input.threadId);
      if (row) {
        if (String(row.owner_id) !== input.ownerId) {
          throw new Problem("Thread access denied.", 403);
        }
        const storedMessages = parseJsonArray<Message>(row.messages_json);
        const prevVersion = Number(row.version ?? 0);
        if (existingRun) {
          d.exec("COMMIT");
          return {
            messages: storedMessages,
            version: prevVersion,
            deduplicated: true,
          };
        }
        const merged = mergeChatMessages(
          storedMessages,
          input.deltaMessages,
          input.emittedMessageIds,
        );
        const nextVersion = prevVersion + 1;
        d.prepare(
          "UPDATE chat_threads SET agent_id=?, messages_json=?, version=?, updated_at=? WHERE thread_id=?",
        ).run(
          input.agentId,
          JSON.stringify(merged),
          nextVersion,
          now,
          input.threadId,
        );
        d.prepare(
          "INSERT OR IGNORE INTO chat_runs (run_id, thread_id, parent_run_id, agent_id, status, events_json, created_at) VALUES (?,?,?,?,?,?,?)",
        ).run(
          input.runId,
          input.threadId,
          input.parentRunId,
          input.agentId,
          input.status,
          eventsJson,
          now,
        );
        d.exec("COMMIT");
        return { messages: merged, version: nextVersion, deduplicated: false };
      }

      const merged = mergeChatMessages(
        [],
        input.deltaMessages,
        input.emittedMessageIds,
      );
      d.prepare(
        "INSERT INTO chat_threads (thread_id, owner_id, agent_id, messages_json, version, created_at, updated_at) VALUES (?,?,?,?,1,?,?)",
      ).run(
        input.threadId,
        input.ownerId,
        input.agentId,
        JSON.stringify(merged),
        now,
        now,
      );
      d.prepare(
        "INSERT OR IGNORE INTO chat_runs (run_id, thread_id, parent_run_id, agent_id, status, events_json, created_at) VALUES (?,?,?,?,?,?,?)",
      ).run(
        input.runId,
        input.threadId,
        input.parentRunId,
        input.agentId,
        input.status,
        eventsJson,
        now,
      );
      d.exec("COMMIT");
      return { messages: merged, version: 1, deduplicated: false };
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
  } catch (e) {
    throw asStorageProblem(e);
  }
}

// ---------- Customer RFQ sessions, drafts, files & idempotent submission ----------

export type StoredCustomerSession = {
  sessionId: string;
  activeDraftId: string;
  boundUserId: string | null;
  createdAt: string;
  updatedAt: string;
};

const submitLockGlobals = globalThis as typeof globalThis & {
  customerDraftSubmitLocks?: Map<string, Promise<SubmitCustomerDraftResult>>;
};
const activeSubmitPromises = (submitLockGlobals.customerDraftSubmitLocks ??=
  new Map());

export async function getCustomerSessionByTokenHash(
  tokenHash: string,
): Promise<StoredCustomerSession | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT session_id, active_draft_id, bound_user_id, created_at, updated_at
        FROM customer_sessions
        WHERE token_hash = ${tokenHash}
        LIMIT 1
      `;
      if (!rows.length) return null;
      return {
        sessionId: String(rows[0].session_id),
        activeDraftId: String(rows[0].active_draft_id),
        boundUserId: rows[0].bound_user_id ? String(rows[0].bound_user_id) : null,
        createdAt: String(rows[0].created_at),
        updatedAt: String(rows[0].updated_at),
      };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    const row = d
      .prepare(
        "SELECT session_id, active_draft_id, bound_user_id, created_at, updated_at FROM customer_sessions WHERE token_hash=? LIMIT 1",
      )
      .get(tokenHash);
    if (!row) return null;
    return {
      sessionId: String(row.session_id),
      activeDraftId: String(row.active_draft_id),
      boundUserId: row.bound_user_id ? String(row.bound_user_id) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function createCustomerSession(
  tokenHash: string,
  boundUserId: string | null = null,
): Promise<{
  session: StoredCustomerSession;
  draft: CustomerDraft;
}> {
  const sessionId = randomUUID();
  const draftId = randomUUID();
  const draft = createEmptyCustomerDraft(draftId);
  const now = draft.createdAt;

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      await sql`
        INSERT INTO customer_sessions (session_id, token_hash, active_draft_id, bound_user_id, created_at, updated_at)
        VALUES (${sessionId}, ${tokenHash}, ${draftId}, ${boundUserId}, ${now}, ${now})
      `;
      await sql`
        INSERT INTO customer_drafts (id, session_id, rev, status, body, created_at, updated_at)
        VALUES (${draftId}, ${sessionId}, 0, 'draft', ${JSON.stringify(draft)}, ${now}, ${now})
      `;
      return {
        session: {
          sessionId,
          activeDraftId: draftId,
          boundUserId,
          createdAt: now,
          updatedAt: now,
        },
        draft,
      };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      d.prepare(
        "INSERT INTO customer_sessions (session_id, token_hash, active_draft_id, bound_user_id, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      ).run(sessionId, tokenHash, draftId, boundUserId, now, now);
      d.prepare(
        "INSERT INTO customer_drafts (id, session_id, rev, status, body, created_at, updated_at) VALUES (?,?,0,'draft',?,?,?)",
      ).run(draftId, sessionId, JSON.stringify(draft), now, now);
      d.exec("COMMIT");
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
    return {
      session: {
        sessionId,
        activeDraftId: draftId,
        boundUserId,
        createdAt: now,
        updatedAt: now,
      },
      draft,
    };
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function bindCustomerSessionToUser(
  sessionId: string,
  userId: string,
): Promise<boolean> {
  const now = new Date().toISOString();
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        UPDATE customer_sessions
        SET bound_user_id = ${userId}, updated_at = ${now}
        WHERE session_id = ${sessionId} AND (bound_user_id IS NULL OR bound_user_id = ${userId})
        RETURNING session_id
      `;
      return rows.length === 1;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    const res = d
      .prepare(
        "UPDATE customer_sessions SET bound_user_id=?, updated_at=? WHERE session_id=? AND (bound_user_id IS NULL OR bound_user_id=?)",
      )
      .run(userId, now, sessionId, userId);
    return res.changes === 1;
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function startNewCustomerDraft(
  sessionId: string,
  initialPatch?: CustomerDraftPatch,
): Promise<CustomerDraft> {
  const draftId = randomUUID();
  const base = createEmptyCustomerDraft(draftId);
  const draft = initialPatch ? applyDraftPatch(base, initialPatch) : base;
  const now = draft.updatedAt;

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      await sql`
        INSERT INTO customer_drafts (id, session_id, rev, status, body, created_at, updated_at)
        VALUES (${draftId}, ${sessionId}, 0, 'draft', ${JSON.stringify(draft)}, ${now}, ${now})
      `;
      await sql`
        UPDATE customer_sessions
        SET active_draft_id = ${draftId}, updated_at = ${now}
        WHERE session_id = ${sessionId}
      `;
      return draft;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      d.prepare(
        "INSERT INTO customer_drafts (id, session_id, rev, status, body, created_at, updated_at) VALUES (?,?,0,'draft',?,?,?)",
      ).run(draftId, sessionId, JSON.stringify(draft), now, now);
      d.prepare(
        "UPDATE customer_sessions SET active_draft_id=?, updated_at=? WHERE session_id=?",
      ).run(draftId, now, sessionId);
      d.exec("COMMIT");
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
    return draft;
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function getCustomerDraft(
  draftId: string,
  sessionId: string,
): Promise<CustomerDraft | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT body FROM customer_drafts
        WHERE id = ${draftId} AND session_id = ${sessionId}
        LIMIT 1
      `;
      if (!rows.length) return null;
      return JSON.parse(String(rows[0].body)) as CustomerDraft;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    const row = d
      .prepare(
        "SELECT body FROM customer_drafts WHERE id=? AND session_id=? LIMIT 1",
      )
      .get(draftId, sessionId);
    if (!row) return null;
    return JSON.parse(String(row.body)) as CustomerDraft;
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function customerDraftExists(draftId: string): Promise<boolean> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT 1 AS ok FROM customer_drafts WHERE id = ${draftId} LIMIT 1
      `;
      return rows.length > 0;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  return Boolean(
    d.prepare("SELECT 1 FROM customer_drafts WHERE id=? LIMIT 1").get(draftId),
  );
}

export async function customerOwnsDraft(
  draftId: string,
  sessionId: string,
): Promise<boolean> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT 1 AS ok FROM customer_drafts
        WHERE id = ${draftId} AND session_id = ${sessionId}
        LIMIT 1
      `;
      return rows.length > 0;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  return Boolean(
    d
      .prepare(
        "SELECT 1 FROM customer_drafts WHERE id=? AND session_id=? LIMIT 1",
      )
      .get(draftId, sessionId),
  );
}

export async function patchCustomerDraft(
  draftId: string,
  sessionId: string,
  patch: CustomerDraftPatch,
): Promise<CustomerDraft> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      for (let attempt = 0; attempt < 6; attempt++) {
        const rows = await sql`
          SELECT body, rev, status FROM customer_drafts
          WHERE id = ${draftId} AND session_id = ${sessionId}
          LIMIT 1
        `;
        if (!rows.length) throw new Problem("Request draft not found.", 404);
        if (String(rows[0].status) !== "draft") {
          throw new Problem(
            "This quote request has already been submitted.",
            409,
          );
        }
        const current = JSON.parse(String(rows[0].body)) as CustomerDraft;
        const prevRev = Number(rows[0].rev ?? current.rev ?? 0);
        const merged = applyDraftPatch(current, patch);
        const next: CustomerDraft = { ...merged, rev: prevRev + 1 };
        const updated = await sql`
          UPDATE customer_drafts
          SET body = ${JSON.stringify(next)}, rev = ${next.rev}, updated_at = ${next.updatedAt}
          WHERE id = ${draftId} AND session_id = ${sessionId} AND rev = ${prevRev} AND status = 'draft'
          RETURNING id
        `;
        if (updated.length === 1) return next;
      }
      throw new Problem(
        "Your draft was updated at the same time in another window. Please retry.",
        409,
      );
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      const row = d
        .prepare(
          "SELECT body, rev, status FROM customer_drafts WHERE id=? AND session_id=? LIMIT 1",
        )
        .get(draftId, sessionId);
      if (!row) throw new Problem("Request draft not found.", 404);
      if (String(row.status) !== "draft") {
        throw new Problem(
          "This quote request has already been submitted.",
          409,
        );
      }
      const current = JSON.parse(String(row.body)) as CustomerDraft;
      const prevRev = Number(row.rev ?? current.rev ?? 0);
      const merged = applyDraftPatch(current, patch);
      const next: CustomerDraft = { ...merged, rev: prevRev + 1 };
      d.prepare(
        "UPDATE customer_drafts SET body=?, rev=?, updated_at=? WHERE id=? AND session_id=?",
      ).run(JSON.stringify(next), next.rev, next.updatedAt, draftId, sessionId);
      d.exec("COMMIT");
      return next;
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function addCustomerDraftFile(input: {
  sessionId: string;
  draftId: string;
  name: string;
  mime: string;
  bytes: Uint8Array;
}): Promise<{ attachment: CustomerAttachment; draft: CustomerDraft }> {
  const draft = await getCustomerDraft(input.draftId, input.sessionId);
  if (!draft) throw new Problem("Request draft not found.", 404);
  if (draft.status !== "draft") {
    throw new Problem(
      "This quote request has already been submitted and cannot accept new files.",
      409,
    );
  }
  if (draft.attachments.length >= MAX_CUSTOMER_ATTACHMENTS) {
    throw new Problem(
      `You can attach up to ${MAX_CUSTOMER_ATTACHMENTS} files per request.`,
      400,
    );
  }

  const fileId = randomUUID();
  const now = new Date().toISOString();
  const attachment: CustomerAttachment = {
    id: fileId,
    name: input.name,
    mime: input.mime,
    url: "/api/public/rfq/files/" + fileId,
    sizeBytes: input.bytes.byteLength,
    ocrStatus: "none",
  };

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const b64 = Buffer.from(input.bytes).toString("base64");
      await sql`
        INSERT INTO files (id, name, mime, bytes)
        VALUES (${fileId}, ${input.name}, ${input.mime}, decode(${b64}, 'base64'))
      `;
      await sql`
        INSERT INTO customer_files (file_id, session_id, draft_id, name, mime, size_bytes, created_at)
        VALUES (${fileId}, ${input.sessionId}, ${input.draftId}, ${input.name}, ${input.mime}, ${input.bytes.byteLength}, ${now})
      `;
      for (let attempt = 0; attempt < 6; attempt++) {
        const rows = await sql`
          SELECT body, rev, status FROM customer_drafts
          WHERE id = ${input.draftId} AND session_id = ${input.sessionId}
          LIMIT 1
        `;
        if (!rows.length) throw new Problem("Request draft not found.", 404);
        if (String(rows[0].status) !== "draft") {
          throw new Problem("This quote request has already been submitted.", 409);
        }
        const current = JSON.parse(String(rows[0].body)) as CustomerDraft;
        if (current.attachments.length >= MAX_CUSTOMER_ATTACHMENTS) {
          throw new Problem(
            `You can attach up to ${MAX_CUSTOMER_ATTACHMENTS} files per request.`,
            400,
          );
        }
        const prevRev = Number(rows[0].rev ?? current.rev ?? 0);
        const withFile: CustomerDraft = {
          ...current,
          attachments: [...current.attachments, attachment],
          updatedAt: now,
        };
        const synced = applyDraftPatch(withFile, {});
        const next: CustomerDraft = { ...synced, rev: prevRev + 1 };
        const updated = await sql`
          UPDATE customer_drafts
          SET body = ${JSON.stringify(next)}, rev = ${next.rev}, updated_at = ${now}
          WHERE id = ${input.draftId} AND session_id = ${input.sessionId} AND rev = ${prevRev} AND status = 'draft'
          RETURNING id
        `;
        if (updated.length === 1) return { attachment, draft: next };
      }
      throw new Problem("Could not attach the file right now. Please retry.", 409);
    } catch (e) {
      throw asStorageProblem(e);
    }
  }

  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      const row = d
        .prepare(
          "SELECT body, rev, status FROM customer_drafts WHERE id=? AND session_id=? LIMIT 1",
        )
        .get(input.draftId, input.sessionId);
      if (!row) throw new Problem("Request draft not found.", 404);
      if (String(row.status) !== "draft") {
        throw new Problem("This quote request has already been submitted.", 409);
      }
      const current = JSON.parse(String(row.body)) as CustomerDraft;
      if (current.attachments.length >= MAX_CUSTOMER_ATTACHMENTS) {
        throw new Problem(
          `You can attach up to ${MAX_CUSTOMER_ATTACHMENTS} files per request.`,
          400,
        );
      }
      d.prepare("INSERT INTO files VALUES(?,?,?,?)").run(
        fileId,
        input.name,
        input.mime,
        input.bytes,
      );
      d.prepare(
        "INSERT INTO customer_files (file_id, session_id, draft_id, name, mime, size_bytes, created_at) VALUES (?,?,?,?,?,?,?)",
      ).run(
        fileId,
        input.sessionId,
        input.draftId,
        input.name,
        input.mime,
        input.bytes.byteLength,
        now,
      );
      const prevRev = Number(row.rev ?? current.rev ?? 0);
      const withFile: CustomerDraft = {
        ...current,
        attachments: [...current.attachments, attachment],
        updatedAt: now,
      };
      const synced = applyDraftPatch(withFile, {});
      const next: CustomerDraft = { ...synced, rev: prevRev + 1 };
      d.prepare(
        "UPDATE customer_drafts SET body=?, rev=?, updated_at=? WHERE id=? AND session_id=?",
      ).run(JSON.stringify(next), next.rev, now, input.draftId, input.sessionId);
      d.exec("COMMIT");
      return { attachment, draft: next };
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function removeCustomerDraftFile(
  fileId: string,
  draftId: string,
  sessionId: string,
): Promise<CustomerDraft> {
  const now = new Date().toISOString();
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      for (let attempt = 0; attempt < 6; attempt++) {
        const rows = await sql`
          SELECT body, rev, status FROM customer_drafts
          WHERE id = ${draftId} AND session_id = ${sessionId}
          LIMIT 1
        `;
        if (!rows.length) throw new Problem("Request draft not found.", 404);
        if (String(rows[0].status) !== "draft") {
          throw new Problem("This quote request has already been submitted.", 409);
        }
        const current = JSON.parse(String(rows[0].body)) as CustomerDraft;
        const prevRev = Number(rows[0].rev ?? current.rev ?? 0);
        const next: CustomerDraft = {
          ...current,
          attachments: current.attachments.filter((a) => a.id !== fileId),
          ocrSuggestions: current.ocrSuggestions.filter((s) => s.fileId !== fileId),
          rev: prevRev + 1,
          updatedAt: now,
        };
        const updated = await sql`
          UPDATE customer_drafts
          SET body = ${JSON.stringify(next)}, rev = ${next.rev}, updated_at = ${now}
          WHERE id = ${draftId} AND session_id = ${sessionId} AND rev = ${prevRev} AND status = 'draft'
          RETURNING id
        `;
        if (updated.length === 1) {
          const deleted = await sql`
            DELETE FROM customer_files
            WHERE file_id = ${fileId} AND draft_id = ${draftId} AND session_id = ${sessionId}
            RETURNING file_id
          `;
          if (deleted.length === 1) {
            await sql`DELETE FROM files WHERE id = ${fileId}`;
          }
          return next;
        }
      }
      throw new Problem("Could not update attachments right now. Please retry.", 409);
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      const row = d
        .prepare(
          "SELECT body, rev, status FROM customer_drafts WHERE id=? AND session_id=? LIMIT 1",
        )
        .get(draftId, sessionId);
      if (!row) throw new Problem("Request draft not found.", 404);
      if (String(row.status) !== "draft") {
        throw new Problem("This quote request has already been submitted.", 409);
      }
      const current = JSON.parse(String(row.body)) as CustomerDraft;
      const prevRev = Number(row.rev ?? current.rev ?? 0);
      const next: CustomerDraft = {
        ...current,
        attachments: current.attachments.filter((a) => a.id !== fileId),
        ocrSuggestions: current.ocrSuggestions.filter((s) => s.fileId !== fileId),
        rev: prevRev + 1,
        updatedAt: now,
      };
      d.prepare(
        "UPDATE customer_drafts SET body=?, rev=?, updated_at=? WHERE id=? AND session_id=?",
      ).run(JSON.stringify(next), next.rev, now, draftId, sessionId);
      const delRes = d
        .prepare(
          "DELETE FROM customer_files WHERE file_id=? AND draft_id=? AND session_id=?",
        )
        .run(fileId, draftId, sessionId);
      if (delRes.changes > 0) {
        d.prepare("DELETE FROM files WHERE id=?").run(fileId);
      }
      d.exec("COMMIT");
      return next;
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function getCustomerOwnedFile(
  fileId: string,
  sessionId: string,
): Promise<{
  id: string;
  draftId: string;
  name: string;
  mime: string;
  bytes: Buffer;
}> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT cf.file_id, cf.draft_id, f.name, f.mime, encode(f.bytes, 'base64') AS b64
        FROM customer_files cf
        JOIN files f ON f.id = cf.file_id
        WHERE cf.file_id = ${fileId} AND cf.session_id = ${sessionId}
        LIMIT 1
      `;
      if (!rows.length) throw new Problem("Attachment not found.", 404);
      return {
        id: String(rows[0].file_id),
        draftId: String(rows[0].draft_id),
        name: String(rows[0].name),
        mime: String(rows[0].mime),
        bytes: Buffer.from(String(rows[0].b64), "base64"),
      };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    const row = d
      .prepare(
        `SELECT cf.file_id, cf.draft_id, f.name, f.mime, f.bytes
         FROM customer_files cf
         JOIN files f ON f.id = cf.file_id
         WHERE cf.file_id = ? AND cf.session_id = ?
         LIMIT 1`,
      )
      .get(fileId, sessionId);
    if (!row) throw new Problem("Attachment not found.", 404);
    return {
      id: String(row.file_id),
      draftId: String(row.draft_id),
      name: String(row.name),
      mime: String(row.mime),
      bytes: Buffer.from(row.bytes as Uint8Array),
    };
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function listCustomerDraftFileIds(
  draftId: string,
  sessionId: string,
): Promise<string[]> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT file_id FROM customer_files
        WHERE draft_id = ${draftId} AND session_id = ${sessionId}
        ORDER BY created_at ASC
      `;
      return rows.map((r) => String(r.file_id));
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  return d
    .prepare(
      "SELECT file_id FROM customer_files WHERE draft_id=? AND session_id=? ORDER BY created_at ASC",
    )
    .all(draftId, sessionId)
    .map((r) => String(r.file_id));
}

export async function updateCustomerAttachmentStatus(
  draftId: string,
  sessionId: string,
  updates: Array<{
    fileId: string;
    ocrStatus: CustomerAttachment["ocrStatus"];
    ocrNote?: string;
  }>,
  newSuggestions?: CustomerDraft["ocrSuggestions"],
): Promise<CustomerDraft> {
  const current = await getCustomerDraft(draftId, sessionId);
  if (!current) throw new Problem("Request draft not found.", 404);
  if (current.status !== "draft") return current;
  const updateMap = new Map(updates.map((u) => [u.fileId, u]));
  const updatedAttachments = current.attachments.map((att) => {
    const u = updateMap.get(att.id);
    if (!u) return att;
    return {
      ...att,
      ocrStatus: u.ocrStatus,
      ocrNote: u.ocrNote,
    };
  });
  const now = new Date().toISOString();

  // Preserve already-reviewed suggestions and replace pending ones for updated files.
  const touchedFileIds = new Set(updates.map((u) => u.fileId));
  const mergedSuggestions = newSuggestions
    ? [
        ...current.ocrSuggestions.filter(
          (s) => !touchedFileIds.has(s.fileId) || s.status !== "pending",
        ),
        ...newSuggestions.filter(
          (incoming) =>
            !current.ocrSuggestions.some(
              (existing) =>
                existing.fileId === incoming.fileId &&
                existing.field === incoming.field &&
                existing.suggestedValue === incoming.suggestedValue &&
                existing.status !== "pending",
            ),
        ),
      ]
    : current.ocrSuggestions;

  const next: CustomerDraft = {
    ...current,
    attachments: updatedAttachments,
    ocrSuggestions: mergedSuggestions,
    rev: current.rev + 1,
    updatedAt: now,
  };

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      await sql`
        UPDATE customer_drafts
        SET body = ${JSON.stringify(next)}, rev = ${next.rev}, updated_at = ${now}
        WHERE id = ${draftId} AND session_id = ${sessionId} AND status = 'draft'
      `;
      return next;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  try {
    const d = await sqliteDb();
    d.prepare(
      "UPDATE customer_drafts SET body=?, rev=?, updated_at=? WHERE id=? AND session_id=? AND status='draft'",
    ).run(JSON.stringify(next), next.rev, now, draftId, sessionId);
    return next;
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export type SubmitCustomerDraftResult = {
  draft: CustomerDraft;
  reference: string;
  alreadySubmitted: boolean;
  linkedRequestId: string | null;
};

export type VerifiedCustomerIdentity = {
  userId: string;
  email: string;
};

async function performSubmitCustomerDraft(
  draftId: string,
  sessionId: string,
  verifiedCustomer?: VerifiedCustomerIdentity | null,
): Promise<SubmitCustomerDraftResult> {
  const existing = await getCustomerDraft(draftId, sessionId);
  if (!existing) throw new Problem("Request draft not found.", 404);
  if (
    existing.status === "submitted" &&
    existing.submittedReference &&
    existing.submittedQuoteId
  ) {
    const existingLink = await getCustomerLinkForQuote(existing.submittedQuoteId);
    return {
      draft: existing,
      reference: existing.submittedReference,
      alreadySubmitted: true,
      linkedRequestId:
        existingLink && verifiedCustomer && existingLink.userId === verifiedCustomer.userId
          ? existingLink.quoteId
          : null,
    };
  }

  const validationErrors = validateDraftForSubmission(existing);
  if (validationErrors.length > 0) {
    throw new Problem(validationErrors[0], 400);
  }

  // Only include files verified as owned by this (sessionId, draftId).
  const ownedIds = new Set(await listCustomerDraftFileIds(draftId, sessionId));
  const ownerFiles: Attachment[] = existing.attachments
    .filter((a) => ownedIds.has(a.id))
    .map((a) => ({
      name: a.name,
      mime: a.mime,
      url: "/api/files/" + a.id,
    }));

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const now = new Date().toISOString();
      const claimed = await sql`
        UPDATE customer_drafts
        SET status = 'submitting', updated_at = ${now}
        WHERE id = ${draftId} AND session_id = ${sessionId} AND status = 'draft'
        RETURNING body, rev
      `;
      if (claimed.length !== 1) {
        // Already submitted or currently submitting in another instance — poll briefly for completion.
        for (let i = 0; i < 12; i++) {
          const check = await sql`
            SELECT status, body, submitted_reference, submitted_quote_id FROM customer_drafts
            WHERE id = ${draftId} AND session_id = ${sessionId}
            LIMIT 1
          `;
          if (check.length && String(check[0].status) === "submitted") {
            const committed = JSON.parse(String(check[0].body)) as CustomerDraft;
            const qId = String(
              check[0].submitted_quote_id || committed.submittedQuoteId || "",
            );
            const link = qId ? await getCustomerLinkForQuote(qId) : null;
            return {
              draft: committed,
              reference: String(
                check[0].submitted_reference || committed.submittedReference || "",
              ),
              alreadySubmitted: true,
              linkedRequestId:
                link && verifiedCustomer && link.userId === verifiedCustomer.userId
                  ? link.quoteId
                  : null,
            };
          }
          await new Promise((r) => setTimeout(r, 150));
        }
        throw new Problem(
          "Your request is still being saved. Please retry in a moment.",
          409,
        );
      }

      const fresh = JSON.parse(String(claimed[0].body)) as CustomerDraft;
      const prevRev = Number(claimed[0].rev ?? fresh.rev ?? 0);
      try {
        const createdQuote = await addQuote(
          buildOwnerQuoteFromDraft(fresh, ownerFiles),
        );
        const reference = quoteNo(createdQuote);
        const submittedAt = new Date().toISOString();
        const finalized: CustomerDraft = {
          ...fresh,
          status: "submitted",
          rev: prevRev + 1,
          updatedAt: submittedAt,
          submittedQuoteId: createdQuote.id,
          submittedReference: reference,
          submittedAt,
        };
        await sql`
          UPDATE customer_drafts
          SET status = 'submitted',
              rev = ${finalized.rev},
              body = ${JSON.stringify(finalized)},
              submitted_quote_id = ${createdQuote.id},
              submitted_reference = ${reference},
              submitted_at = ${submittedAt},
              updated_at = ${submittedAt}
          WHERE id = ${draftId} AND session_id = ${sessionId}
        `;
        let linkedRequestId: string | null = null;
        if (verifiedCustomer) {
          await linkQuoteToCustomerUser({
            userId: verifiedCustomer.userId,
            quoteId: createdQuote.id,
            draftId,
            reference,
            verifiedEmail: verifiedCustomer.email,
          });
          await bindCustomerSessionToUser(sessionId, verifiedCustomer.userId);
          linkedRequestId = createdQuote.id;
        }
        return {
          draft: finalized,
          reference,
          alreadySubmitted: false,
          linkedRequestId,
        };
      } catch (err) {
        await sql`
          UPDATE customer_drafts
          SET status = 'draft', updated_at = ${new Date().toISOString()}
          WHERE id = ${draftId} AND session_id = ${sessionId} AND status = 'submitting'
        `.catch(() => {});
        throw err;
      }
    } catch (e) {
      throw asStorageProblem(e);
    }
  }

  // SQLite atomic transaction (BEGIN IMMEDIATE prevents duplicate creation under concurrent requests)
  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      const row = d
        .prepare(
          "SELECT status, body, rev, submitted_quote_id, submitted_reference FROM customer_drafts WHERE id=? AND session_id=? LIMIT 1",
        )
        .get(draftId, sessionId);
      if (!row) throw new Problem("Request draft not found.", 404);
      if (String(row.status) === "submitted" && row.submitted_reference) {
        const committed = JSON.parse(String(row.body)) as CustomerDraft;
        const qId = String(row.submitted_quote_id || committed.submittedQuoteId || "");
        const linkRow = qId
          ? d
              .prepare(
                "SELECT user_id, quote_id FROM customer_rfq_links WHERE quote_id=? LIMIT 1",
              )
              .get(qId)
          : null;
        d.exec("COMMIT");
        return {
          draft: committed,
          reference: String(row.submitted_reference),
          alreadySubmitted: true,
          linkedRequestId:
            linkRow &&
            verifiedCustomer &&
            String(linkRow.user_id) === verifiedCustomer.userId
              ? String(linkRow.quote_id)
              : null,
        };
      }
      const fresh = JSON.parse(String(row.body)) as CustomerDraft;
      const freshErrors = validateDraftForSubmission(fresh);
      if (freshErrors.length > 0) {
        throw new Problem(freshErrors[0], 400);
      }
      const quotePayload = buildOwnerQuoteFromDraft(fresh, ownerFiles);
      const quoteId = randomUUID();
      const inserted = d
        .prepare("INSERT INTO quotes(id,rev,body) VALUES (?,0,'{}')")
        .run(quoteId);
      const createdQuote = buildQuote(
        quotePayload,
        quoteId,
        Number(inserted.lastInsertRowid),
      );
      d.prepare("UPDATE quotes SET body=? WHERE id=?").run(
        JSON.stringify(createdQuote),
        quoteId,
      );

      const reference = quoteNo(createdQuote);
      const submittedAt = new Date().toISOString();
      const prevRev = Number(row.rev ?? fresh.rev ?? 0);
      const finalized: CustomerDraft = {
        ...fresh,
        status: "submitted",
        rev: prevRev + 1,
        updatedAt: submittedAt,
        submittedQuoteId: createdQuote.id,
        submittedReference: reference,
        submittedAt,
      };
      d.prepare(
        `UPDATE customer_drafts
         SET status='submitted', rev=?, body=?, submitted_quote_id=?, submitted_reference=?, submitted_at=?, updated_at=?
         WHERE id=? AND session_id=?`,
      ).run(
        finalized.rev,
        JSON.stringify(finalized),
        createdQuote.id,
        reference,
        submittedAt,
        submittedAt,
        draftId,
        sessionId,
      );

      let linkedRequestId: string | null = null;
      if (verifiedCustomer) {
        d.prepare(
          `INSERT INTO customer_rfq_links (id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at)
           VALUES (?,?,?,?,?,?,?,?)`,
        ).run(
          randomUUID(),
          verifiedCustomer.userId,
          createdQuote.id,
          draftId,
          reference,
          verifiedCustomer.email.trim().toLowerCase(),
          submittedAt,
          submittedAt,
        );
        d.prepare(
          "UPDATE customer_sessions SET bound_user_id=?, updated_at=? WHERE session_id=? AND (bound_user_id IS NULL OR bound_user_id=?)",
        ).run(verifiedCustomer.userId, submittedAt, sessionId, verifiedCustomer.userId);
        linkedRequestId = createdQuote.id;
      }

      d.exec("COMMIT");
      return {
        draft: finalized,
        reference,
        alreadySubmitted: false,
        linkedRequestId,
      };
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function submitCustomerDraft(
  draftId: string,
  sessionId: string,
  verifiedCustomer?: VerifiedCustomerIdentity | null,
): Promise<SubmitCustomerDraftResult> {
  const lockKey = `${sessionId}:${draftId}`;
  const inFlight = activeSubmitPromises.get(lockKey);
  if (inFlight) return inFlight;
  const promise = performSubmitCustomerDraft(
    draftId,
    sessionId,
    verifiedCustomer,
  ).finally(() => {
    if (activeSubmitPromises.get(lockKey) === promise) {
      activeSubmitPromises.delete(lockKey);
    }
  });
  activeSubmitPromises.set(lockKey, promise);
  return promise;
}

// ---------- Durable verified-customer RFQ links & single-use claim tokens ----------

export type CustomerRfqLink = {
  id: string;
  userId: string;
  quoteId: string;
  draftId: string | null;
  reference: string;
  verifiedEmail: string;
  claimedAt: string;
  createdAt: string;
};

export type LinkedRawCustomerRequest = {
  link: CustomerRfqLink;
  quote: Quote;
  draft: CustomerDraft | null;
};

function hashClaimToken(rawToken: string): string {
  return createHash("sha256")
    .update("rfq-claim-v1:" + rawToken.trim(), "utf8")
    .digest("hex");
}

function mapLinkRow(row: Record<string, unknown>): CustomerRfqLink {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    quoteId: String(row.quote_id),
    draftId: row.draft_id ? String(row.draft_id) : null,
    reference: String(row.reference),
    verifiedEmail: String(row.verified_email),
    claimedAt: String(row.claimed_at),
    createdAt: String(row.created_at),
  };
}

export async function ensureStoreReady(): Promise<void> {
  if (usePostgres()) {
    await pgReady();
    return;
  }
  await sqliteDb();
}

export async function getCustomerLinkForQuote(
  quoteId: string,
): Promise<CustomerRfqLink | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at
        FROM customer_rfq_links
        WHERE quote_id = ${quoteId}
        LIMIT 1
      `;
      return rows.length ? mapLinkRow(rows[0] as Record<string, unknown>) : null;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  const row = d
    .prepare(
      "SELECT id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at FROM customer_rfq_links WHERE quote_id=? LIMIT 1",
    )
    .get(quoteId) as Record<string, unknown> | undefined;
  return row ? mapLinkRow(row) : null;
}

export async function getCustomerLinkForDraft(
  draftId: string,
): Promise<CustomerRfqLink | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at
        FROM customer_rfq_links
        WHERE draft_id = ${draftId}
        LIMIT 1
      `;
      return rows.length ? mapLinkRow(rows[0] as Record<string, unknown>) : null;
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  const row = d
    .prepare(
      "SELECT id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at FROM customer_rfq_links WHERE draft_id=? LIMIT 1",
    )
    .get(draftId) as Record<string, unknown> | undefined;
  return row ? mapLinkRow(row) : null;
}

/**
 * Atomically creates a single durable ownership link between a verified customer user
 * and a submitted quote. Safe to retry / double-click for the same user; rejects if
 * another account already owns this quote.
 */
export async function linkQuoteToCustomerUser(input: {
  userId: string;
  quoteId: string;
  draftId?: string | null;
  reference: string;
  verifiedEmail: string;
}): Promise<{ link: CustomerRfqLink; alreadyLinked: boolean }> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const normalizedEmail = input.verifiedEmail.trim().toLowerCase();
  const draftId = input.draftId ?? null;

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const inserted = await sql`
        INSERT INTO customer_rfq_links (id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at)
        VALUES (${id}, ${input.userId}, ${input.quoteId}, ${draftId}, ${input.reference}, ${normalizedEmail}, ${now}, ${now})
        ON CONFLICT (quote_id) DO NOTHING
        RETURNING id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at
      `;
      if (inserted.length === 1) {
        return {
          link: mapLinkRow(inserted[0] as Record<string, unknown>),
          alreadyLinked: false,
        };
      }
      const existing = await getCustomerLinkForQuote(input.quoteId);
      if (!existing) {
        throw new Problem("Could not save quote request link. Please retry.", 409);
      }
      if (existing.userId !== input.userId) {
        throw new Problem(
          "This quote request is already saved to another account.",
          409,
        );
      }
      return { link: existing, alreadyLinked: true };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }

  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      const existingRow = d
        .prepare(
          "SELECT id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at FROM customer_rfq_links WHERE quote_id=? LIMIT 1",
        )
        .get(input.quoteId) as Record<string, unknown> | undefined;
      if (existingRow) {
        const existing = mapLinkRow(existingRow);
        d.exec("COMMIT");
        if (existing.userId !== input.userId) {
          throw new Problem(
            "This quote request is already saved to another account.",
            409,
          );
        }
        return { link: existing, alreadyLinked: true };
      }
      d.prepare(
        `INSERT INTO customer_rfq_links (id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        input.userId,
        input.quoteId,
        draftId,
        input.reference,
        normalizedEmail,
        now,
        now,
      );
      d.exec("COMMIT");
      return {
        link: {
          id,
          userId: input.userId,
          quoteId: input.quoteId,
          draftId,
          reference: input.reference,
          verifiedEmail: normalizedEmail,
          claimedAt: now,
          createdAt: now,
        },
        alreadyLinked: false,
      };
    } catch (e) {
      try {
        d.exec("ROLLBACK");
      } catch {}
      throw e;
    }
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function createRfqClaimToken(input: {
  draftId: string;
  quoteId: string;
  sessionId: string;
  targetEmail: string;
  purpose: "signup_verify" | "signin_claim" | "cross_device_claim";
  ttlMinutes?: number;
}): Promise<{ rawToken: string; expiresAt: string }> {
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = hashClaimToken(rawToken);
  const id = randomUUID();
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + (input.ttlMinutes ?? 60) * 60 * 1000,
  ).toISOString();
  const createdAt = now.toISOString();
  const targetEmail = input.targetEmail.trim().toLowerCase();

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      await sql`
        INSERT INTO rfq_claim_tokens (id, token_hash, draft_id, quote_id, session_id, target_email, purpose, expires_at, created_at)
        VALUES (${id}, ${tokenHash}, ${input.draftId}, ${input.quoteId}, ${input.sessionId}, ${targetEmail}, ${input.purpose}, ${expiresAt}, ${createdAt})
      `;
      return { rawToken, expiresAt };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }

  try {
    const d = await sqliteDb();
    d.prepare(
      `INSERT INTO rfq_claim_tokens (id, token_hash, draft_id, quote_id, session_id, target_email, purpose, expires_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      tokenHash,
      input.draftId,
      input.quoteId,
      input.sessionId,
      targetEmail,
      input.purpose,
      expiresAt,
      createdAt,
    );
    return { rawToken, expiresAt };
  } catch (e) {
    throw asStorageProblem(e);
  }
}

/**
 * Atomically consumes a short-lived, single-use claim token tied to a specific guest submission
 * and links the quote to the verified customer user.
 * - Reopening the link as the SAME user returns alreadyClaimed=true without duplicating.
 * - A different email/user or expired token is rejected cleanly.
 */
export async function consumeRfqClaimToken(input: {
  rawToken: string;
  userId: string;
  verifiedEmail: string;
}): Promise<{ link: CustomerRfqLink; alreadyClaimed: boolean }> {
  const tokenHash = hashClaimToken(input.rawToken);
  const normalizedEmail = input.verifiedEmail.trim().toLowerCase();
  const nowIso = new Date().toISOString();

  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT id, draft_id, quote_id, session_id, target_email, expires_at, consumed_at, consumed_by_user_id
        FROM rfq_claim_tokens
        WHERE token_hash = ${tokenHash}
        LIMIT 1
      `;
      if (!rows.length) {
        throw new Problem("This claim link is invalid or no longer available.", 404);
      }
      const row = rows[0];
      const targetEmail = String(row.target_email).trim().toLowerCase();
      if (targetEmail !== normalizedEmail) {
        throw new Problem(
          "This quote request was submitted with a different email address and cannot be saved to this account.",
          403,
        );
      }
      const quoteId = String(row.quote_id);
      const draftId = String(row.draft_id);

      if (row.consumed_at) {
        if (String(row.consumed_by_user_id || "") === input.userId) {
          const existing = await getCustomerLinkForQuote(quoteId);
          if (existing && existing.userId === input.userId) {
            return { link: existing, alreadyClaimed: true };
          }
        }
        throw new Problem("This claim link has already been used.", 409);
      }

      if (new Date(String(row.expires_at)).getTime() < Date.now()) {
        throw new Problem(
          "This claim link has expired. Sign in from your receipt to save the request.",
          410,
        );
      }

      const quote = await getQuote(quoteId);
      const reference = quoteNo(quote);

      // Atomic single-use transition
      const updated = await sql`
        UPDATE rfq_claim_tokens
        SET consumed_at = ${nowIso}, consumed_by_user_id = ${input.userId}
        WHERE id = ${String(row.id)} AND consumed_at IS NULL
        RETURNING id
      `;
      if (updated.length !== 1) {
        const existing = await getCustomerLinkForQuote(quoteId);
        if (existing && existing.userId === input.userId) {
          return { link: existing, alreadyClaimed: true };
        }
        throw new Problem("This claim link has already been used.", 409);
      }

      const linked = await linkQuoteToCustomerUser({
        userId: input.userId,
        quoteId,
        draftId,
        reference,
        verifiedEmail: normalizedEmail,
      });
      await bindCustomerSessionToUser(String(row.session_id), input.userId).catch(
        () => {},
      );
      return { link: linked.link, alreadyClaimed: linked.alreadyLinked };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }

  try {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    try {
      const row = d
        .prepare(
          `SELECT id, draft_id, quote_id, session_id, target_email, expires_at, consumed_at, consumed_by_user_id
           FROM rfq_claim_tokens WHERE token_hash=? LIMIT 1`,
        )
        .get(tokenHash) as Record<string, unknown> | undefined;
      if (!row) {
        throw new Problem("This claim link is invalid or no longer available.", 404);
      }
      const targetEmail = String(row.target_email).trim().toLowerCase();
      if (targetEmail !== normalizedEmail) {
        throw new Problem(
          "This quote request was submitted with a different email address and cannot be saved to this account.",
          403,
        );
      }
      const quoteId = String(row.quote_id);
      const draftId = String(row.draft_id);

      if (row.consumed_at) {
        if (String(row.consumed_by_user_id || "") === input.userId) {
          const existingRow = d
            .prepare(
              "SELECT id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at FROM customer_rfq_links WHERE quote_id=? LIMIT 1",
            )
            .get(quoteId) as Record<string, unknown> | undefined;
          if (existingRow && String(existingRow.user_id) === input.userId) {
            d.exec("COMMIT");
            return { link: mapLinkRow(existingRow), alreadyClaimed: true };
          }
        }
        throw new Problem("This claim link has already been used.", 409);
      }

      if (new Date(String(row.expires_at)).getTime() < Date.now()) {
        throw new Problem(
          "This claim link has expired. Sign in from your receipt to save the request.",
          410,
        );
      }

      const quoteRow = d
        .prepare("SELECT body FROM quotes WHERE id=? LIMIT 1")
        .get(quoteId) as Record<string, unknown> | undefined;
      if (!quoteRow) {
        throw new Problem("Quote request not found.", 404);
      }
      const quote = JSON.parse(String(quoteRow.body)) as Quote;
      const reference = quoteNo(quote);

      d.prepare(
        "UPDATE rfq_claim_tokens SET consumed_at=?, consumed_by_user_id=? WHERE id=? AND consumed_at IS NULL",
      ).run(nowIso, input.userId, String(row.id));

      const existingLinkRow = d
        .prepare(
          "SELECT id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at FROM customer_rfq_links WHERE quote_id=? LIMIT 1",
        )
        .get(quoteId) as Record<string, unknown> | undefined;

      if (existingLinkRow) {
        const existing = mapLinkRow(existingLinkRow);
        if (existing.userId !== input.userId) {
          throw new Problem(
            "This quote request is already saved to another account.",
            409,
          );
        }
        d.exec("COMMIT");
        return { link: existing, alreadyClaimed: true };
      }

      const linkId = randomUUID();
      d.prepare(
        `INSERT INTO customer_rfq_links (id, user_id, quote_id, draft_id, reference, verified_email, claimed_at, created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).run(
        linkId,
        input.userId,
        quoteId,
        draftId,
        reference,
        normalizedEmail,
        nowIso,
        nowIso,
      );
      d.prepare(
        "UPDATE customer_sessions SET bound_user_id=?, updated_at=? WHERE session_id=? AND (bound_user_id IS NULL OR bound_user_id=?)",
      ).run(input.userId, nowIso, String(row.session_id), input.userId);
      d.exec("COMMIT");
      return {
        link: {
          id: linkId,
          userId: input.userId,
          quoteId,
          draftId,
          reference,
          verifiedEmail: normalizedEmail,
          claimedAt: nowIso,
          createdAt: nowIso,
        },
        alreadyClaimed: false,
      };
    } catch (e) {
      try {
        d.exec("ROLLBACK");
      } catch {}
      throw e;
    }
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function listCustomerLinkedRawRequests(
  userId: string,
): Promise<LinkedRawCustomerRequest[]> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT
          l.id, l.user_id, l.quote_id, l.draft_id, l.reference, l.verified_email, l.claimed_at, l.created_at,
          q.body AS quote_body,
          cd.body AS draft_body
        FROM customer_rfq_links l
        JOIN quotes q ON q.id = l.quote_id
        LEFT JOIN customer_drafts cd ON cd.id = l.draft_id
        WHERE l.user_id = ${userId}
        ORDER BY l.created_at DESC
      `;
      return rows.map((row) => ({
        link: mapLinkRow(row as Record<string, unknown>),
        quote: JSON.parse(String(row.quote_body)) as Quote,
        draft: row.draft_body
          ? (JSON.parse(String(row.draft_body)) as CustomerDraft)
          : null,
      }));
    } catch (e) {
      throw asStorageProblem(e);
    }
  }

  try {
    const d = await sqliteDb();
    const rows = d
      .prepare(
        `SELECT
           l.id, l.user_id, l.quote_id, l.draft_id, l.reference, l.verified_email, l.claimed_at, l.created_at,
           q.body AS quote_body,
           cd.body AS draft_body
         FROM customer_rfq_links l
         JOIN quotes q ON q.id = l.quote_id
         LEFT JOIN customer_drafts cd ON cd.id = l.draft_id
         WHERE l.user_id = ?
         ORDER BY l.created_at DESC`,
      )
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      link: mapLinkRow(row),
      quote: JSON.parse(String(row.quote_body)) as Quote,
      draft: row.draft_body
        ? (JSON.parse(String(row.draft_body)) as CustomerDraft)
        : null,
    }));
  } catch (e) {
    throw asStorageProblem(e);
  }
}

export async function getCustomerLinkedRawRequest(
  userId: string,
  quoteId: string,
): Promise<LinkedRawCustomerRequest | null> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`
        SELECT
          l.id, l.user_id, l.quote_id, l.draft_id, l.reference, l.verified_email, l.claimed_at, l.created_at,
          q.body AS quote_body,
          cd.body AS draft_body
        FROM customer_rfq_links l
        JOIN quotes q ON q.id = l.quote_id
        LEFT JOIN customer_drafts cd ON cd.id = l.draft_id
        WHERE l.user_id = ${userId} AND l.quote_id = ${quoteId}
        LIMIT 1
      `;
      if (!rows.length) return null;
      const row = rows[0];
      return {
        link: mapLinkRow(row as Record<string, unknown>),
        quote: JSON.parse(String(row.quote_body)) as Quote,
        draft: row.draft_body
          ? (JSON.parse(String(row.draft_body)) as CustomerDraft)
          : null,
      };
    } catch (e) {
      throw asStorageProblem(e);
    }
  }

  try {
    const d = await sqliteDb();
    const row = d
      .prepare(
        `SELECT
           l.id, l.user_id, l.quote_id, l.draft_id, l.reference, l.verified_email, l.claimed_at, l.created_at,
           q.body AS quote_body,
           cd.body AS draft_body
         FROM customer_rfq_links l
         JOIN quotes q ON q.id = l.quote_id
         LEFT JOIN customer_drafts cd ON cd.id = l.draft_id
         WHERE l.user_id = ? AND l.quote_id = ?
         LIMIT 1`,
      )
      .get(userId, quoteId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      link: mapLinkRow(row),
      quote: JSON.parse(String(row.quote_body)) as Quote,
      draft: row.draft_body
        ? (JSON.parse(String(row.draft_body)) as CustomerDraft)
        : null,
    };
  } catch (e) {
    throw asStorageProblem(e);
  }
}

