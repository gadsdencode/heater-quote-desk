import { z } from "zod";
import catalog from "@/data/watlow.json";

export type Attachment = { name: string; url: string; mime: string };
export type RecordItem = {
  id: string;
  customer: string;
  manufacturer: string;
  part: string;
  description: string;
  machine: string;
  specs: string;
  reference: string;
  date: string;
  lastCents: number | null;
  original: Attachment;
  sample: boolean;
};
export type Match = {
  id: string;
  part: string;
  manufacturer: string;
  description: string;
  specs: string;
  source: string;
  url: string;
  catalogUrl?: string;
  lastCents: number | null;
};
export type Draft = {
  id: string;
  kind: "clarification" | "quote";
  body: string;
  url: string | null;
  sample: boolean;
};
export type Quote = {
  id: string;
  seq: number;
  rev: number;
  title: string;
  customer: string;
  email: string;
  notes: string;
  evidence?: string;
  quantity: number;
  channel: "Outlook" | "Phone";
  sample: boolean;
  created: string;
  files: Attachment[];
  sourceId?: string;
  conversationId?: string;
  mailbox?: string;
  replies: { id: string; text: string }[];
  confirmed: Match | null;
  costCents: number | null;
  priceCents: number | null;
  markup: number;
  approved: string | null;
  clarification: Draft | null;
  delivery: Draft | null;
};
export const money = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    cents / 100,
  );
export const quoteNo = (q: Quote) => "Q-" + String(q.seq).padStart(4, "0");
export const stateName = (q: Quote) =>
  q.delivery
    ? "Draft prepared"
    : q.approved
      ? "Approved"
      : q.confirmed
        ? q.costCents === null
          ? "Awaiting cost"
          : "Price review"
        : q.clarification && !q.replies.length
          ? "Awaiting reply"
          : "Pending identification";
export const unitSuggestion = (cost: number, markup: number) =>
  Math.round((cost * (100 + markup)) / 100);
export const sampleText =
  "Can you quote me two more of the Watlow cartridge heaters we bought for our molding press last year? I think they were 240V. The part number’s worn off, but I attached a photo.";
export const sampleAttachment = {
  name: "heater-photo.png",
  url: "/samples/cartridge-heater.png",
  mime: "image/png",
};
export const inputFields = z.object({
  title: z.string().trim().min(1).max(160),
  customer: z.string().trim().min(1).max(160),
  email: z.string().email().max(254),
  notes: z.string().trim().min(1).max(24000),
  evidence: z.string().trim().max(6000).optional(),
  quantity: z.number().int().min(1).max(10000),
});
export const recordFields = z.object({
  customer: z.string().trim().min(1).max(160),
  manufacturer: z.string().trim().min(1).max(100),
  part: z.string().trim().max(120),
  description: z.string().trim().min(1).max(240),
  machine: z.string().max(160),
  specs: z.string().max(320),
  reference: z.string().trim().min(1).max(120),
  date: z.string().date(),
  lastCents: z.number().int().min(0).max(100000000).nullable(),
});
export function catalogSpecs(p: (typeof catalog)[number]) {
  return (
    p.lengthIn +
    " in long · " +
    p.voltage +
    " V · " +
    p.watts +
    " W · " +
    p.diameterIn +
    " in dia."
  );
}
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export function matchesFor(
  q: Quote,
  history: RecordItem[],
  query = "",
): Match[] {
  const source = normalize(
    query ||
      [q.notes, q.evidence, q.title, ...q.replies.map((r) => r.text)].join(" "),
  );
  const terms = source.split(" ").filter((w) => w.length > 2);
  const records = history
    .filter(
      (r) =>
        r.sample === q.sample &&
        (!q.sample || r.id.startsWith("history-")) &&
        normalize(r.customer) === normalize(q.customer),
    )
    .map((r) => ({
      r,
      score: terms.filter((w) =>
        normalize(
          [r.part, r.manufacturer, r.machine, r.description, r.specs].join(" "),
        )
          .split(" ")
          .includes(w),
      ).length,
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.r.date.localeCompare(a.r.date));
  const known = records
    .filter(({ r }) => r.part.trim().length > 0)
    .map(({ r }) => ({
      id: r.id,
      part: r.part,
      manufacturer: r.manufacturer,
      description: r.description,
      specs: r.specs,
      source: r.reference,
      url: r.original.url,
      catalogUrl: catalog.find((p) => p.part === r.part)?.url,
      lastCents: r.lastCents,
    }));
  const fallback = catalog
    .filter(
      (p) =>
        source.includes(normalize(p.part)) ||
        (/(cartridge|firerod)/.test(source) &&
          (!/\b\d+\s*v(?:olt)?s?\b/.test(source) ||
            new RegExp("\\b" + p.voltage + "\\s*v").test(source))),
    )
    .filter((p) => !known.some((r) => r.part === p.part))
    .map((p) => ({
      id: "catalog-" + p.part,
      part: p.part,
      manufacturer: "Watlow",
      description: p.description,
      specs: catalogSpecs(p),
      source: "Watlow catalog · p. " + p.page,
      url: p.url,
      catalogUrl: p.url,
      lastCents: null,
    }));
  const historyMatches = known.filter(
    (r, i) => known.findIndex((m) => m.part === r.part) === i,
  );
  const exact = [...historyMatches, ...fallback].filter((m) =>
    source.includes(normalize(m.part)),
  );
  if (exact.length) return exact;
  return historyMatches.length ? historyMatches : fallback;
}
function partsIdentifiedBy(text: string, matches: Match[]) {
  const lower = text.toLowerCase();
  const named = matches
    .filter((m) => lower.includes(m.part.toLowerCase()))
    .map((m) => m.part);
  const byLength = new Map<string, string[]>();
  for (const m of matches) {
    const length = m.specs.match(/(\d+(?:\.\d+)?) in long/i)?.[1];
    if (!length) continue;
    byLength.set(length, [...(byLength.get(length) ?? []), m.part]);
  }
  const mentioned = [
    ...lower.matchAll(/\b(\d+(?:\.\d+)?)\s*-?\s*(?:inch(?:es)?|in\s+long)\b/gi),
  ].flatMap((hit) => byLength.get(hit[1]) ?? []);
  return [...new Set([...named, ...mentioned])];
}
export function resolvedPartFor(q: Quote, matches: Match[]) {
  const parts = [...new Set(matches.map((m) => m.part))];
  if (parts.length === 1) return parts[0];
  if (parts.length < 2) return null;
  const intake = [q.notes, q.evidence].join(" ").toLowerCase();
  const intakeNamed = parts.filter((part) =>
    intake.includes(part.toLowerCase()),
  );
  if (intakeNamed.length === 1) return intakeNamed[0];
  if (!q.replies.length) return null;
  const identified = partsIdentifiedBy(
    q.replies.map((reply) => reply.text).join("\n"),
    matches,
  );
  return identified.length === 1 ? identified[0] : null;
}
export function needsClarification(q: Quote, matches: Match[]) {
  const parts = [...new Set(matches.map((m) => m.part))];
  if (parts.length < 2) return false;
  const intake = [q.notes, q.evidence].join(" ").toLowerCase();
  if (parts.some((part) => intake.includes(part.toLowerCase()))) return false;
  // A reply counts only when it names one part or one candidate length.
  // "Yes, 240 V" matches both heaters, so the quote stays pending.
  if (!q.replies.length) return true;
  return (
    partsIdentifiedBy(
      q.replies.map((reply) => reply.text).join("\n"),
      matches,
    ).length !== 1
  );
}
export function clarificationText(q: Quote, matches: Match[]) {
  const lengths = [
    ...new Set(
      matches
        .map((m) => m.specs.match(/(\d+(?:\.\d+)?) in long/i)?.[1])
        .filter(Boolean),
    ),
  ].sort((a, b) => Number(a) - Number(b));
  const ask =
    lengths.length === 2
      ? "Was it the " +
        lengths[0] +
        "-inch or the " +
        lengths[1] +
        "-inch heater?"
      : "Could you confirm the part number or share a clearer nameplate photo, the heater dimensions, voltage and wattage?";
  return (
    "Hello,\n\nThank you for your request. " +
    ask +
    " This will help us identify the correct replacement before quoting.\n\nHeaters & Controls Company"
  );
}
export function summaryText(q: Quote) {
  if (!q.confirmed || q.priceCents === null || !q.approved)
    throw new Error("Approve the quote first.");
  return (
    "Hello,\n\nAttached is quote " +
    quoteNo(q) +
    " for " +
    q.quantity +
    " × " +
    q.confirmed.description +
    " (" +
    q.confirmed.part +
    "), at " +
    money(q.priceCents) +
    " each. The quoted total is " +
    money(q.priceCents * q.quantity) +
    ".\n\nPlease let us know if you have any questions.\n\nHeaters & Controls Company"
  );
}
