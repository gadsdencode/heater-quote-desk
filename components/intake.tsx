"use client";
import { useRef, useState } from "react";
import { Mail, Phone, Paperclip, ScanText, Inbox } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, uploadFile, fileId, type Workspace } from "@/lib/client";
import type { Attachment, Quote } from "@/lib/domain";
type Entry = {
  title: string;
  customer: string;
  email: string;
  notes: string;
  evidence?: string;
  quantity: number;
  files: Attachment[];
  sourceId?: string;
  conversationId?: string;
};
type MailRow = {
  id: string;
  subject: string;
  from: { emailAddress: { name: string; address: string } };
};
export function Intake({
  data,
  done,
}: {
  data: Workspace;
  done: (q: Quote) => void;
}) {
  const [channel, setChannel] = useState<"Phone" | "Outlook">("Phone"),
    [list, setList] = useState<MailRow[]>([]),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [quantityReview, setQuantityReview] = useState("");
  const quantityEditedRef = useRef(false);
  const [entry, set] = useState<Entry>({
    title: "",
    customer: "",
    email: "",
    notes: "",
    quantity: 1,
    files: [],
  });
  function field<K extends keyof Entry>(key: K, value: Entry[K]) {
    set((v) => ({ ...v, [key]: value }));
  }
  async function work(fn: () => Promise<void>) {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function pickMail(id: string) {
    const mail = await api<Omit<Entry, "quantity">>({
      action: "read-mail",
      id,
    });
    quantityEditedRef.current = false;
    setQuantityReview("");
    set({ ...mail, quantity: 1 });
  }
  return (
    <>
      <div className="switcher">
        {(["Phone", "Outlook"] as const).map((v, i) => (
          <button
            key={v}
            aria-pressed={channel === v}
            disabled={busy}
            onClick={() => {
              setChannel(v);
              quantityEditedRef.current = false;
              setQuantityReview("");
              set({
                title: "",
                customer: "",
                email: "",
                notes: "",
                quantity: 1,
                files: [],
              });
              if (v === "Outlook" && data.account)
                void work(async () =>
                  setList(await api<MailRow[]>(undefined, "?view=inbox")),
                );
            }}
          >
            {i ? <Mail /> : <Phone />}
            {v === "Phone" ? "Phone call" : "Outlook inbox"}
          </button>
        ))}
      </div>
      {channel === "Outlook" && !entry.sourceId ? (
        <div className="stack">
          <button
            type="button"
            className="listrow"
            disabled={busy}
            onClick={() =>
              work(async () => done(await api<Quote>({ action: "sample" })))
            }
          >
            <Inbox size={22} />
            <span>
              <b>Import sample email</b>
              <small>Northline Molding · Two Watlow cartridge heaters</small>
            </span>
          </button>
          <h3>
            {data.account
              ? "Choose a customer email"
              : "Connect the owner’s Outlook mailbox"}
          </h3>
          {data.account ? (
            list.map((m) => (
              <button
                disabled={busy}
                className="listrow"
                key={m.id}
                onClick={() => work(() => pickMail(m.id))}
              >
                {m.subject}
                <small>{m.from.emailAddress.name}</small>
              </button>
            ))
          ) : data.outlook ? (
            <a className="primarylink" href="/api/outlook/connect">
              Connect Outlook
            </a>
          ) : (
            <p>
              Set the Microsoft app registration values in .env.local to import
              email and photos. The sample request is available in the quote
              queue.
            </p>
          )}
        </div>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void work(async () =>
              done(
                await api<Quote>({
                  ...entry,
                  action: "create",
                  channel,
                  files: entry.files.map(fileId),
                }),
              ),
            );
          }}
        >
          <div className="two">
            <label>
              Customer
              <input
                required
                value={entry.customer}
                onChange={(e) => field("customer", e.target.value)}
              />
            </label>
            <label>
              Contact email
              <input
                required
                type="email"
                value={entry.email}
                onChange={(e) => field("email", e.target.value)}
              />
            </label>
          </div>
          <label>
            Request notes
            <textarea
              required
              rows={4}
              value={entry.notes}
              onChange={(e) => field("notes", e.target.value)}
            />
          </label>
          <label className="upload">
            <Paperclip size={16} /> Add photos or a PDF
            <input
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,application/pdf"
              disabled={busy}
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                void work(async () => {
                  const added = await Promise.all(files.map(uploadFile));
                  set((v) => ({ ...v, files: [...v.files, ...added] }));
                });
              }}
            />
          </label>
          {entry.files.map((f) => (
            <a key={f.url} href={f.url} target="_blank" rel="noreferrer">
              {f.name}
            </a>
          ))}
          {data.ai && (
            <Button
              type="button"
              variant="outline"
              disabled={busy || (!entry.notes && !entry.files.length)}
              onClick={() =>
                work(async () => {
                  const v = await api<Record<string, string>>({
                    action: "extract",
                    notes: entry.notes,
                    files: entry.files.map(fileId),
                  });
                  const parsedQty = Number.parseInt(v.quantity || "", 10);
                  const validExtractedQty =
                    /^\d+$/.test((v.quantity || "").trim()) &&
                    Number.isInteger(parsedQty) &&
                    parsedQty >= 1 &&
                    parsedQty <= 10000
                      ? parsedQty
                      : null;
                  set((e) => ({
                    ...e,
                    title: v.title || e.title,
                    customer: e.customer || v.customer,
                    quantity:
                      !quantityEditedRef.current && validExtractedQty !== null
                        ? validExtractedQty
                        : e.quantity,
                    notes: e.notes || v.notes,
                    evidence: [
                      ["Manufacturer", v.manufacturer],
                      ["Part number", v.part],
                      ["Description", v.description],
                      ["Machine", v.machine],
                      ["Specifications", v.specs],
                      ["Source notes", v.notes],
                    ]
                      .filter(([, value]) => value)
                      .map(([label, value]) => label + ": " + value)
                      .join("\n")
                      .slice(0, 6000),
                  }));
                  if (!quantityEditedRef.current) {
                    setQuantityReview(
                      validExtractedQty === null
                        ? v.quantityReview ||
                            "Quantity could not be confirmed automatically — review Quantity before creating the quote."
                        : "",
                    );
                  }
                })
              }
            >
              <ScanText /> Read request with AI
            </Button>
          )}
          {entry.evidence !== undefined && (
            <label>
              Extracted product details — review before saving
              <textarea
                rows={5}
                value={entry.evidence}
                onChange={(e) => field("evidence", e.target.value)}
              />
            </label>
          )}
          <div className="two">
            <label>
              Quote title
              <input
                required
                value={entry.title}
                onChange={(e) => field("title", e.target.value)}
              />
            </label>
            <label>
              Quantity
              <input
                required
                type="number"
                min="1"
                max="10000"
                value={entry.quantity}
                onChange={(e) => {
                  quantityEditedRef.current = true;
                  setQuantityReview("");
                  field("quantity", Number(e.target.value));
                }}
              />
            </label>
          </div>
          {quantityReview && (
            <p
              role="status"
              className="review-note"
              data-quantity-review="true"
            >
              {quantityReview}
            </p>
          )}
          <Button disabled={busy}>Create quote</Button>
        </form>
      )}
      {busy && <p role="status">Working…</p>}
      {err && (
        <p role="alert" className="error">
          {err}
        </p>
      )}
    </>
  );
}
