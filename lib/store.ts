import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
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

export const directory = () =>
  process.env.QUOTE_DATA_DIR ||
  (process.env.VERCEL
    ? join(tmpdir(), "quote-desk")
    : join(process.cwd(), ".quote-desk"));

const postgresUrl = () =>
  process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || "";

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
  if (!url) throw new Problem("DATABASE_URL is not configured.", 500);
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
      throw err;
    });
  }
  await pgGlobals.quotePgReady;
  return sql;
}

// ---------- Local SQLite backend (offline dev & Playwright fixtures) ----------

let sqliteConnection: DatabaseSync | undefined;

async function sqliteDb(): Promise<DatabaseSync> {
  if (sqliteConnection) return sqliteConnection;
  const { DatabaseSync: SqliteDatabase } = await import("node:sqlite");
  mkdirSync(directory(), { recursive: true });
  const d = new SqliteDatabase(join(directory(), "quotes.sqlite"));
  d.exec(
    "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS quotes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, rev INTEGER, body TEXT); CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT); CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY,name TEXT,mime TEXT,bytes BLOB); CREATE TABLE IF NOT EXISTS drafts (key TEXT PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY);",
  );
  sqliteConnection = d;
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
    d.close();
    throw e;
  }
  return d;
}

// ---------- Public async store API ----------

export async function quotes(): Promise<Quote[]> {
  if (postgresUrl()) {
    const sql = await pgReady();
    const rows = await sql`SELECT body FROM quotes ORDER BY seq DESC`;
    return rows.map((r) => JSON.parse(String(r.body)));
  }
  const d = await sqliteDb();
  return d
    .prepare("SELECT body FROM quotes ORDER BY seq DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)));
}

export async function records(): Promise<RecordItem[]> {
  if (postgresUrl()) {
    const sql = await pgReady();
    const rows = await sql`SELECT body FROM records ORDER BY seq DESC`;
    return rows.map((r) => JSON.parse(String(r.body)));
  }
  const d = await sqliteDb();
  return d
    .prepare("SELECT body FROM records ORDER BY rowid DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)));
}

export async function addRecord(r: RecordItem): Promise<RecordItem> {
  if (postgresUrl()) {
    const sql = await pgReady();
    await sql`
      INSERT INTO records (id, body)
      VALUES (${r.id}, ${JSON.stringify(r)})
      ON CONFLICT (id) DO NOTHING
    `;
    return r;
  }
  const d = await sqliteDb();
  d.prepare("INSERT OR IGNORE INTO records VALUES (?,?)").run(
    r.id,
    JSON.stringify(r),
  );
  return r;
}

export async function getQuote(id: string): Promise<Quote> {
  if (postgresUrl()) {
    const sql = await pgReady();
    const rows = await sql`SELECT body FROM quotes WHERE id = ${id}`;
    if (!rows.length) throw new Problem("Quote not found.", 404);
    return JSON.parse(String(rows[0].body));
  }
  const d = await sqliteDb();
  const r = d.prepare("SELECT body FROM quotes WHERE id=?").get(id);
  if (!r) throw new Problem("Quote not found.", 404);
  return JSON.parse(String(r.body));
}

export async function addQuote(v: NewQuote): Promise<Quote> {
  const id = randomUUID();
  if (postgresUrl()) {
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
  if (postgresUrl()) {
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
  if (postgresUrl()) {
    const sql = await pgReady();
    const b64 = Buffer.from(bytes).toString("base64");
    await sql`
      INSERT INTO files (id, name, mime, bytes)
      VALUES (${id}, ${name}, ${mime}, decode(${b64}, 'base64'))
    `;
    return { name, mime, url: "/api/files/" + id };
  }
  const d = await sqliteDb();
  d.prepare("INSERT INTO files VALUES(?,?,?,?)").run(id, name, mime, bytes);
  return { name, mime, url: "/api/files/" + id };
}

export async function file(id: string) {
  if (postgresUrl()) {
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
  if (postgresUrl()) {
    const sql = await pgReady();
    const rows = await sql`SELECT data FROM drafts WHERE key = ${key}`;
    return rows.length ? String(rows[0].data) : null;
  }
  const d = await sqliteDb();
  const row = d.prepare("SELECT data FROM drafts WHERE key=?").get(key);
  return row ? String(row.data) : null;
}

export async function setDraft(key: string, data: string): Promise<void> {
  if (postgresUrl()) {
    const sql = await pgReady();
    await sql`
      INSERT INTO drafts (key, data)
      VALUES (${key}, ${data})
      ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data
    `;
    return;
  }
  const d = await sqliteDb();
  d.prepare("INSERT OR REPLACE INTO drafts VALUES(?,?)").run(key, data);
}
