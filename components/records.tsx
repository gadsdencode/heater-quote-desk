"use client";
import { useState } from "react";
import { FileStack, ScanLine, Upload } from "lucide-react";
import { api, uploadFile, fileId } from "@/lib/client";
import { Button } from "./ui/button";
import type { Attachment, RecordItem } from "@/lib/domain";
const blank = {
  customer: "",
  manufacturer: "",
  part: "",
  description: "",
  machine: "",
  specs: "",
  reference: "",
  date: "",
  lastPrice: "",
};
const labels: Record<keyof typeof blank, string> = {
  customer: "Customer",
  manufacturer: "Manufacturer",
  part: "Part number",
  description: "Item description",
  machine: "Machine / application",
  specs: "Specifications",
  reference: "Quote or order number",
  date: "Record date",
  lastPrice: "Last quoted unit price ($)",
};
export function RecordImport({
  ai,
  saved,
}: {
  ai: boolean;
  saved: (r: RecordItem) => void;
}) {
  const [queue, setQueue] = useState<Attachment[]>([]),
    [fields, setFields] = useState(blank),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const f = queue[0];
  async function task(fn: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <label className="upload">
        <Upload size={18} /> Choose photos or scanned PDFs
        <input
          type="file"
          multiple
          accept="application/pdf,image/jpeg,image/png,image/webp"
          disabled={busy}
          onChange={(e) => {
            const list = Array.from(e.target.files || []);
            void task(async () => {
              const files = await Promise.all(list.map(uploadFile));
              setQueue((q) => [...q, ...files]);
            });
            e.target.value = "";
          }}
        />
      </label>
      {f && (
        <div className="original-review">
          <div>
            <p className="eyebrow">Original · {queue.length} to review</p>
            {f.mime === "application/pdf" ? (
              <iframe title="Scanned original" src={f.url} />
            ) : (
              <img alt="Scanned original" src={f.url} />
            )}
            <a href={f.url} target="_blank" rel="noreferrer">
              Open original
            </a>
          </div>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void task(async () => {
                const record = await api<RecordItem>({
                  action: "record",
                  ...fields,
                  lastCents: fields.lastPrice
                    ? Math.round(Number(fields.lastPrice) * 100)
                    : null,
                  file: fileId(f),
                });
                saved(record);
                setQueue((q) => q.slice(1));
                setFields(blank);
                setMessage("Verified record saved.");
              });
            }}
          >
            {ai && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  task(async () => {
                    const v = await api<Record<string, string>>({
                      action: "extract",
                      notes: "",
                      files: [fileId(f)],
                    });
                    setFields({
                      ...blank,
                      ...Object.fromEntries(
                        Object.keys(blank).map((k) => [k, v[k] || ""]),
                      ),
                    });
                  })
                }
              >
                <ScanLine /> Extract fields with AI
              </Button>
            )}
            {Object.entries(labels).map(([k, label]) => (
              <label key={k}>
                {label}
                <input
                  value={fields[k as keyof typeof blank]}
                  required={[
                    "customer",
                    "manufacturer",
                    "description",
                    "reference",
                    "date",
                  ].includes(k)}
                  type={
                    k === "date"
                      ? "date"
                      : k === "lastPrice"
                        ? "number"
                        : "text"
                  }
                  step={k === "lastPrice" ? ".01" : undefined}
                  min={k === "lastPrice" ? 0 : undefined}
                  onChange={(e) =>
                    setFields((v) => ({ ...v, [k]: e.target.value }))
                  }
                />
              </label>
            ))}
            <Button disabled={busy}>
              <FileStack /> Verify and save record
            </Button>
          </form>
        </div>
      )}
      {busy && <p role="status">Working…</p>}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
