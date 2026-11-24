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
export type Reply = {
  id: string;
  text: string;
  authoredText?: string;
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
  channel: "Outlook" | "Phone" | "Web";
  sample: boolean;
  created: string;
  files: Attachment[];
  sourceId?: string;
  conversationId?: string;
  mailbox?: string;
  replies: Reply[];
  confirmed: Match | null;
  costCents: number | null;
  priceCents: number | null;
  markup: number;
  approved: string | null;
  clarification: Draft | null;
  delivery: Draft | null;
};
export type ConfirmationDecision = {
  needsClarification: boolean;
  resolvedPart: string | null;
  eligibleMatchIds: string[];
  reason: string | null;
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

const HEADER_FIELD_LINE = /^\s*(?:Sent|Date|To|Cc|Subject):\s+/i;

function isQuoteSeparator(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (/^\s*On\s+.{4,240}\bwrote:\s*$/i.test(line)) return true;
  if (
    /^\s*On\s+.{4,200}$/i.test(line) &&
    index + 1 < lines.length &&
    /\bwrote:\s*$/i.test(lines[index + 1])
  ) {
    return true;
  }
  if (/^\s*-{2,}\s*(?:Original|Forwarded)\s+Message\s*-{2,}\s*$/i.test(line))
    return true;
  if (/^\s*Begin\s+forwarded\s+message:\s*$/i.test(line)) return true;
  if (/^\s*_{5,}\s*$/.test(line)) return true;
  if (/^\s*From:\s+\S/i.test(line)) {
    for (let j = index + 1; j <= Math.min(lines.length - 1, index + 4); j++) {
      if (HEADER_FIELD_LINE.test(lines[j])) return true;
    }
  }
  return false;
}

/**
 * Conservatively strips recognizable email-quoted thread history from a raw
 * message body when Graph `uniqueBody` is unavailable. Unmarked inline text is
 * preserved verbatim so ambiguous replies stay pending rather than guessing.
 */
export function stripQuotedHistory(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (isQuoteSeparator(lines, i)) {
      cut = i;
      break;
    }
  }
  const authored = lines
    .slice(0, cut)
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .trim();
  return authored;
}

/**
 * Returns the customer-authored portion of a reply for evidence evaluation.
 * Prefers Microsoft Graph `uniqueBody` (`authoredText`) when present, and falls
 * back to conservative quoted-history stripping for legacy `{id, text}` or
 * phone replies.
 */
export function authoredReplyText(reply: Reply): string {
  if (typeof reply.authoredText === "string" && reply.authoredText.trim()) {
    return stripQuotedHistory(reply.authoredText);
  }
  return stripQuotedHistory(reply.text);
}

export function matchesFor(
  q: Quote,
  history: RecordItem[],
  query = "",
): Match[] {
  const intakeSource = normalize(
    query || [q.notes, q.evidence, q.title].filter(Boolean).join(" "),
  );
  const authoredRepliesSource = query
    ? ""
    : normalize(
        q.replies
          .map(authoredReplyText)
          .filter(Boolean)
          .join(" "),
      );
  const source = [intakeSource, authoredRepliesSource]
    .filter(Boolean)
    .join(" ");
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
  // Explicit search query narrows to exact part matches directly.
  if (query) {
    const queryExact = [...historyMatches, ...fallback].filter((m) =>
      intakeSource.includes(normalize(m.part)),
    );
    if (queryExact.length) return queryExact;
    return historyMatches.length ? historyMatches : fallback;
  }
  // Keep all matching prior customer orders visible so the owner can inspect
  // every original order, even after a reply names a specific part number.
  if (historyMatches.length) {
    const extraNamedCatalog = fallback.filter((m) =>
      source.includes(normalize(m.part)),
    );
    return [...historyMatches, ...extraNamedCatalog];
  }
  // Without prior customer orders, an exact part number in intake/evidence
  // resolves directly to that catalog candidate (never narrowed by quoted text).
  const intakeExact = fallback.filter((m) =>
    intakeSource.includes(normalize(m.part)),
  );
  if (intakeExact.length) return intakeExact;
  return fallback;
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
    ...lower.matchAll(
      /\b(\d+(?:\.\d+)?)(?:\s*-?\s*(?:inch(?:es)?|in\.?\s+long)|-in\b|\s*(?:"|”|″))/gi,
    ),
  ].flatMap((hit) => byLength.get(hit[1]) ?? []);
  return [...new Set([...named, ...mentioned])];
}

const UNCERTAINTY_OR_WITHDRAWAL =
  /\b(?:not\s+sure|unsure|uncertain|don['’]t\s+know|do\s+not\s+know|no\s+idea|can['’]t\s+(?:tell|confirm|remember|say)|cannot\s+(?:tell|confirm|remember|say)|need\s+to\s+(?:check|measure|verify|confirm)|let\s+me\s+(?:check|measure|verify|confirm)|have\s+to\s+(?:check|measure|verify)|never\s*mind|disregard|scratch\s+that|hold\s+off|wait\s+until\s+i\s+check)\b/i;

const NEGATED_SINGLE_CHOICE =
  /\b(?:not|wasn['’]t|isn['’]t|aren['’]t|wrong|exclude|skip)\s+(?:the\s+)?(?:\d+(?:\.\d+)?\s*-?\s*(?:inch(?:es)?|in\b)|[a-z0-9-]{4,})\b/i;

function isUncertaintyOrWithdrawal(text: string): boolean {
  return UNCERTAINTY_OR_WITHDRAWAL.test(text);
}

/**
 * Single authoritative domain decision for which candidate, if any, the owner
 * may confirm. Shared by the API, manual review dialog, Copilot approval card,
 * and suggestions so every surface agrees.
 */
export function confirmationDecision(
  q: Quote,
  matches: Match[],
): ConfirmationDecision {
  const parts = [...new Set(matches.map((m) => m.part))];
  if (parts.length === 0) {
    return {
      needsClarification: false,
      resolvedPart: null,
      eligibleMatchIds: [],
      reason: "No source-backed candidate matches this quote.",
    };
  }
  if (q.clarification && !q.replies.length) {
    return {
      needsClarification: parts.length > 1,
      resolvedPart: null,
      eligibleMatchIds: [],
      reason: "Record the customer’s reply first.",
    };
  }

  let resolved: string | null = null;
  let withdrawn = false;

  if (parts.length === 1) {
    resolved = parts[0];
  } else {
    const intake = [q.notes, q.evidence].filter(Boolean).join("\n");
    const intakeLower = intake.toLowerCase();
    const intakeNamed = parts.filter((part) =>
      intakeLower.includes(part.toLowerCase()),
    );
    if (intakeNamed.length === 1) {
      resolved = intakeNamed[0];
    }
  }

  // Evaluate replies chronologically using only the customer's authored text:
  // - Later explicit choices override earlier choices or tentative intake notes.
  // - Ambiguous replies mentioning multiple parts or withdrawals reopen ambiguity.
  // - Neutral acknowledgments ("Thanks") or shared specs ("Yes, 240 V") keep state.
  for (const reply of q.replies) {
    const authored = authoredReplyText(reply);
    if (!authored) continue;
    const identified = partsIdentifiedBy(authored, matches);
    if (isUncertaintyOrWithdrawal(authored)) {
      resolved = null;
      withdrawn = true;
      continue;
    }
    if (identified.length > 1) {
      resolved = null;
      withdrawn = true;
      continue;
    }
    if (identified.length === 1) {
      if (NEGATED_SINGLE_CHOICE.test(authored)) {
        resolved = null;
        withdrawn = true;
        continue;
      }
      resolved = identified[0];
      withdrawn = false;
    }
  }

  if (resolved) {
    const eligibleMatchIds = matches
      .filter((m) => m.part === resolved)
      .map((m) => m.id);
    if (eligibleMatchIds.length > 0) {
      return {
        needsClarification: false,
        resolvedPart: resolved,
        eligibleMatchIds,
        reason: null,
      };
    }
  }

  return {
    needsClarification: parts.length > 1 || withdrawn,
    resolvedPart: null,
    eligibleMatchIds: [],
    reason: "Resolve the ambiguous match with the customer first.",
  };
}

export function canConfirmMatch(
  q: Quote,
  matches: Match[],
  matchId: string,
): boolean {
  return confirmationDecision(q, matches).eligibleMatchIds.includes(matchId);
}

export function resolvedPartFor(q: Quote, matches: Match[]) {
  return confirmationDecision(q, matches).resolvedPart;
}

export function needsClarification(q: Quote, matches: Match[]) {
  return confirmationDecision(q, matches).needsClarification;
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
