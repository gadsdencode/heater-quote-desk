import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { BaseEvent, Message } from "@ag-ui/client";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import catalog from "@/data/watlow.json";
import {
  catalogSpecs,
  quoteNo,
  sampleAttachment,
  sampleText,
  type Quote,
  type RecordItem,
  type Attachment,
} from "./domain";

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

const postgresUrl = () =>
  process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || "";

export function usePostgres(): boolean {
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
  | "email"
  | "notes"
  | "evidence"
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
  return {
    id: "approved-" + q.id,
    customer: q.customer,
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
    ].join(" "),
  );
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

export async function quotes(): Promise<Quote[]> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`SELECT body FROM quotes ORDER BY seq DESC`;
      return rows.map((r) => JSON.parse(String(r.body)));
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  return d
    .prepare("SELECT body FROM quotes ORDER BY seq DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)));
}

export async function records(): Promise<RecordItem[]> {
  if (usePostgres()) {
    try {
      const sql = await pgReady();
      const rows = await sql`SELECT body FROM records ORDER BY seq DESC`;
      return rows.map((r) => JSON.parse(String(r.body)));
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  return d
    .prepare("SELECT body FROM records ORDER BY rowid DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)));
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
      return JSON.parse(String(rows[0].body));
    } catch (e) {
      throw asStorageProblem(e);
    }
  }
  const d = await sqliteDb();
  const r = d.prepare("SELECT body FROM quotes WHERE id=?").get(id);
  if (!r) throw new Problem("Quote not found.", 404);
  return JSON.parse(String(r.body));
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
