import "server-only";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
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
export const directory = () =>
  process.env.QUOTE_DATA_DIR || join(process.cwd(), ".quote-desk");
let connection: DatabaseSync | undefined;
export function db() {
  if (connection) return connection;
  mkdirSync(directory(), { recursive: true });
  const d = new DatabaseSync(join(directory(), "quotes.sqlite"));
  d.exec(
    "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS quotes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, rev INTEGER, body TEXT); CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT); CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY,name TEXT,mime TEXT,bytes BLOB); CREATE TABLE IF NOT EXISTS drafts (key TEXT PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY);",
  );
  connection = d;
  d.exec("BEGIN IMMEDIATE");
  try {
    if (!d.prepare("SELECT key FROM meta WHERE key='seed'").get()) {
      catalog.forEach((p, i) => {
        const ref = i === 0 ? "NLM-1041" : "NLM-1086";
        addRecord({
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
        });
      });
      addQuote({
        title: "Molding press heaters",
        customer: "Northline Molding",
        email: "purchasing@northline.example",
        notes: sampleText,
        quantity: 2,
        channel: "Outlook",
        files: [sampleAttachment],
        sample: true,
        sourceId: "sample-request",
      });
      d.prepare("INSERT INTO meta VALUES ('seed')").run();
    }
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    connection = undefined;
    d.close();
    throw e;
  }
  return d;
}
export class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export function quotes(): Quote[] {
  return db()
    .prepare("SELECT body FROM quotes ORDER BY seq DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)));
}
export function records(): RecordItem[] {
  return db()
    .prepare("SELECT body FROM records ORDER BY rowid DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)));
}
export function addRecord(r: RecordItem) {
  db().prepare("INSERT INTO records VALUES (?,?)").run(r.id, JSON.stringify(r));
  return r;
}
export function getQuote(id: string): Quote {
  const r = db().prepare("SELECT body FROM quotes WHERE id=?").get(id);
  if (!r) throw new Problem("Quote not found.", 404);
  return JSON.parse(String(r.body));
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
export function addQuote(v: NewQuote) {
  const id = randomUUID(),
    d = db();
  d.exec("SAVEPOINT new_quote");
  try {
    const row = d
      .prepare("INSERT INTO quotes(id,rev,body) VALUES (?,0,'{}')")
      .run(id);
    const configured = Number(process.env.STANDARD_MARKUP_PERCENT ?? 25);
    const q: Quote = {
      ...v,
      id,
      seq: Number(row.lastInsertRowid),
      rev: 0,
      created: new Date().toISOString(),
      replies: [],
      confirmed: null,
      costCents: null,
      priceCents: null,
      markup:
        Number.isFinite(configured) && configured >= 0 && configured <= 1000
          ? configured
          : 25,
      approved: null,
      clarification: null,
      delivery: null,
    };
    d.prepare("UPDATE quotes SET body=? WHERE id=?").run(JSON.stringify(q), id);
    d.exec("RELEASE new_quote");
    return q;
  } catch (e) {
    d.exec("ROLLBACK TO new_quote; RELEASE new_quote");
    throw e;
  }
}
export function save(q: Quote, rev: number) {
  const next = { ...q, rev: rev + 1 };
  const d = db();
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
    if (q.approved && q.confirmed) {
      const id = "approved-" + q.id;
      if (!d.prepare("SELECT id FROM records WHERE id=?").get(id))
        addRecord({
          id,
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
        });
    }
    d.exec("COMMIT");
    return next;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}
export function saveFile(
  name: string,
  mime: string,
  bytes: Uint8Array,
): Attachment {
  const id = randomUUID();
  db().prepare("INSERT INTO files VALUES(?,?,?,?)").run(id, name, mime, bytes);
  return { name, mime, url: "/api/files/" + id };
}
export function file(id: string) {
  const f = db()
    .prepare("SELECT name,mime,bytes FROM files WHERE id=?")
    .get(id);
  if (!f) throw new Problem("Source file not found.", 404);
  return {
    name: String(f.name),
    mime: String(f.mime),
    bytes: Buffer.from(f.bytes as Uint8Array),
  };
}
