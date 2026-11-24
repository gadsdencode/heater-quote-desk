import type { Attachment, Quote, RecordItem } from "./domain";
export type Workspace = {
  quotes: Quote[];
  records: RecordItem[];
  ai: boolean;
  modelLabel: string | null;
  outlook: boolean;
  account: boolean;
};
export async function api<T>(
  payload?: Record<string, unknown> | FormData,
  view = "",
): Promise<T> {
  const upload = payload instanceof FormData;
  const res = await fetch("/api/desk" + view, {
    method: payload ? "POST" : "GET",
    cache: "no-store",
    headers:
      payload && !upload ? { "Content-Type": "application/json" } : undefined,
    body: upload ? payload : payload ? JSON.stringify(payload) : undefined,
  });
  const value = await res.json();
  if (!res.ok) throw new Error(value.error || "Request failed.");
  return value;
}
export const uploadFile = (file: File) => {
  const form = new FormData();
  form.append("file", file);
  return api<Attachment>(form);
};
export const fileId = (a: Attachment) => a.url.split("/").pop()!;
export const readableDate = (s: string) =>
  new Date(s.length === 10 ? s + "T12:00:00" : s).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
