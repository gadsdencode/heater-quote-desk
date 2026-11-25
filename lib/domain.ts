import { z } from "zod";
import catalog from "@/data/watlow.json";
import {
  formatMeasurement,
  measurementToInches,
  parseLegacyEvidenceMeasurement,
  parseMeasurementText,
  toStructuredMeasurement,
  type MeasurementUnit,
  type StructuredMeasurement,
  type TrackedMeasurementLike,
} from "./measurements";

export {
  convertMeasurement,
  formatMeasurement,
  formatNumberClean,
  measurementToInches,
  normalizeTrackedMeasurement,
  parseLegacyEvidenceMeasurement,
  parseMeasurementText,
  toStructuredMeasurement,
  type MeasurementProvenance,
  type MeasurementUnit,
  type StructuredMeasurement,
  type TrackedMeasurementLike,
} from "./measurements";

export type Attachment = { name: string; url: string; mime: string };
export type RecordItem = {
  id: string;
  customer: string;
  accountId?: string;
  company?: string;
  contactName?: string;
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

export type PartEvidenceKind =
  | "customer_choice"
  | "customer_correction"
  | "customer_withdrawal"
  | "customer_confirmed_ocr"
  | "catalog_suggestion_seen"
  | "pending_ocr_suggestion";

export type PartEvidenceResolution = {
  status: "dismissed" | "superseded";
  reason?: string;
  resolvedAt: string;
};

export type PartEvidenceItem = {
  id: string;
  kind: PartEvidenceKind;
  part: string | null;
  field?: string;
  wording: string;
  source: string;
  sourceUrl?: string;
  fileName?: string;
  recordedAt?: string;
  resolution?: PartEvidenceResolution;
};

export type QuoteMeasurements = {
  length?: StructuredMeasurement | null;
  diameter?: StructuredMeasurement | null;
  preferredUnit?: MeasurementUnit;
};

export type Quote = {
  id: string;
  seq: number;
  rev: number;
  title: string;
  customer: string;
  accountId?: string;
  company?: string;
  contactName?: string;
  draftId?: string;
  email: string;
  notes: string;
  evidence?: string;
  measurements?: QuoteMeasurements;
  partEvidence?: PartEvidenceItem[];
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

export type EvidenceConflict = {
  summary: string;
  customerPart: string | null;
  customerWording: string;
  customerSource: string;
  conflictingItems: PartEvidenceItem[];
};

export type ConfirmationDecision = {
  needsClarification: boolean;
  resolvedPart: string | null;
  resolvedOrigin:
    | "customer_selection"
    | "customer_reply"
    | "single_history"
    | null;
  resolvedWording: string | null;
  resolvedSource: string | null;
  eligibleMatchIds: string[];
  reason: string | null;
  conflict: EvidenceConflict | null;
  pendingOcrPartItems: PartEvidenceItem[];
  priorEvidenceItems: PartEvidenceItem[];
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

const normalizePartKey = (s: string) =>
  s.toUpperCase().replace(/[^A-Z0-9]+/g, "");

/**
 * Conservative company/account normalizer: case- and whitespace-insensitive,
 * while PRESERVING parenthetical text distinctly so legal names with
 * parentheses (e.g. "Acme (US) LLC") never collapse into a different entity.
 */
export function normalizeAccountName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9()]+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+/g, " ")
    .trim();
}

export type ResolvedAccount = {
  accountId: string | null;
  company: string | null;
  contactName: string | null;
  missingCompany: boolean;
};

/**
 * Conservatively recovers company + contact from an older Web quote's
 * structured `Contact: <name> · <email> · <company>` evidence line ONLY when
 * the combined display label matches `"<company> (<name>)"` verbatim.
 * Never blindly strips parenthetical suffixes from company names.
 */
export function extractLegacyWebCompanyFromEvidence(
  q: Pick<Quote, "channel" | "customer" | "evidence">,
): { company: string; contactName: string } | null {
  if (q.channel !== "Web" || !q.evidence) return null;
  const contactLine = q.evidence.match(/^Contact:\s*(.+)$/im)?.[1]?.trim();
  if (!contactLine) return null;
  const segments = contactLine
    .split(/\s*·\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length < 3) return null;
  const contactName = segments[0];
  const emailSeg = segments[1];
  if (!emailSeg.includes("@")) return null;
  const company = segments[2];
  if (!company || !contactName) return null;
  if (q.customer.trim() === `${company} (${contactName})`) {
    return { company, contactName };
  }
  return null;
}

/**
 * Single authoritative account identity extractor for a Quote.
 * Shared across `matchesFor`, `searchQuoteSources`, and `approvedRecordFor`.
 */
export function resolveQuoteAccount(
  q: Pick<
    Quote,
    "accountId" | "company" | "contactName" | "customer" | "channel" | "evidence"
  >,
): ResolvedAccount {
  const accountId = q.accountId?.trim() || null;

  if (q.company !== undefined) {
    const company = q.company.trim() || null;
    const contactName = q.contactName?.trim() || null;
    return {
      accountId,
      company,
      contactName,
      missingCompany: q.channel === "Web" && !company,
    };
  }

  if (q.channel === "Web") {
    const recovered = extractLegacyWebCompanyFromEvidence(q);
    if (recovered) {
      return {
        accountId,
        company: recovered.company,
        contactName: q.contactName?.trim() || recovered.contactName,
        missingCompany: false,
      };
    }
    const contactLine = q.evidence?.match(/^Contact:\s*(.+)$/im)?.[1]?.trim();
    if (contactLine) {
      const segments = contactLine
        .split(/\s*·\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      // Contact line with only name + email (or name + email + phone) and no company:
      if (
        segments.length >= 2 &&
        segments[1].includes("@") &&
        q.customer.trim() === segments[0]
      ) {
        return {
          accountId,
          company: null,
          contactName: q.contactName?.trim() || segments[0],
          missingCompany: true,
        };
      }
    }
  }

  const fallbackCustomer = q.customer.trim() || null;
  return {
    accountId,
    company: fallbackCustomer,
    contactName: q.contactName?.trim() || null,
    missingCompany: !fallbackCustomer,
  };
}

/**
 * Single authoritative account identity extractor for a historical RecordItem.
 */
export function resolveRecordAccount(
  r: Pick<RecordItem, "accountId" | "company" | "contactName" | "customer">,
): {
  accountId: string | null;
  company: string | null;
  contactName: string | null;
} {
  return {
    accountId: r.accountId?.trim() || null,
    company: r.company?.trim() || r.customer.trim() || null,
    contactName: r.contactName?.trim() || null,
  };
}

/**
 * Authoritative owner-side account match rule:
 * 1. If both carry a stable `accountId`, require exact match on `accountId`.
 * 2. Otherwise require a conservative normalized exact match on company name.
 * 3. Never performs fuzzy company joins or email-domain-only matching.
 * 4. Returns false when company identity is missing.
 */
export function sameAccount(
  q: Pick<
    Quote,
    "accountId" | "company" | "contactName" | "customer" | "channel" | "evidence"
  >,
  r: Pick<RecordItem, "accountId" | "company" | "contactName" | "customer">,
): boolean {
  const qa = resolveQuoteAccount(q);
  const ra = resolveRecordAccount(r);
  if (qa.accountId && ra.accountId) {
    return qa.accountId.toLowerCase() === ra.accountId.toLowerCase();
  }
  if (qa.missingCompany || !qa.company || !ra.company) return false;
  const normQ = normalizeAccountName(qa.company);
  const normR = normalizeAccountName(ra.company);
  return Boolean(normQ && normR && normQ === normR);
}

/**
 * Canonical account fields for writing an approved quote into future history.
 */
export function canonicalCustomerForRecord(q: Quote): {
  customer: string;
  company?: string;
  contactName?: string;
  accountId?: string;
} {
  const acct = resolveQuoteAccount(q);
  const customer = acct.company || q.customer.trim();
  return {
    customer,
    ...(acct.company ? { company: acct.company } : {}),
    ...(acct.contactName ? { contactName: acct.contactName } : {}),
    ...(acct.accountId ? { accountId: acct.accountId } : {}),
  };
}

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

/**
 * Removes unconfirmed OCR suggestion lines from plain-text `q.evidence` so
 * unaccepted OCR readings cannot silently narrow catalog matches.
 */
function stripUnconfirmedEvidenceLines(evidence: string | undefined): string {
  if (!evidence) return "";
  return evidence
    .split(/\r?\n/)
    .filter(
      (line) =>
        !/^\s*OCR\s+suggested\s*\(not\s+confirmed/i.test(line) &&
        !/\(OCR\s+suggested\b/i.test(line),
    )
    .join("\n");
}

export function matchesFor(
  q: Quote,
  history: RecordItem[],
  query = "",
): Match[] {
  const cleanedEvidence = stripUnconfirmedEvidenceLines(q.evidence);
  const intakeSource = normalize(
    query || [q.notes, cleanedEvidence, q.title].filter(Boolean).join(" "),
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
        sameAccount(q, r),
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

  // Parts explicitly chosen, confirmed, or flagged by unresolved pending OCR
  // stay visible in fallback so conflicting sources can always be inspected.
  // Catalog candidates the customer only *viewed* do not pollute history shortlists.
  const evidenceParts = new Set(
    (q.partEvidence ?? [])
      .filter(
        (item) =>
          !item.resolution &&
          item.part &&
          item.kind !== "catalog_suggestion_seen",
      )
      .map((item) => normalizePartKey(item.part!)),
  );

  const fallback = catalog
    .filter(
      (p) =>
        source.includes(normalize(p.part)) ||
        evidenceParts.has(normalizePartKey(p.part)) ||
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
    const extraNamedCatalog = fallback.filter(
      (m) =>
        source.includes(normalize(m.part)) ||
        evidenceParts.has(normalizePartKey(m.part)),
    );
    return [...historyMatches, ...extraNamedCatalog];
  }
  // For structured Web quotes carrying partEvidence, keep all matching catalog
  // candidates visible so confirmationDecision is the single authority on
  // customer choices and OCR discrepancies.
  if (q.partEvidence && q.partEvidence.length > 0) {
    return fallback;
  }
  // Without prior customer orders or structured evidence, an exact part number
  // in non-OCR intake/evidence resolves to that catalog candidate for display.
  const intakeExact = fallback.filter((m) =>
    intakeSource.includes(normalize(m.part)),
  );
  if (intakeExact.length) return intakeExact;
  return fallback;
}

function matchLengthInches(m: Match): number | null {
  const hit = m.specs.match(/(\d+(?:\.\d+)?)\s*in long/i)?.[1];
  if (!hit) return null;
  const num = Number(hit);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function partsMatchingLengthInches(
  lengthIn: number,
  matches: Match[],
): string[] {
  const found: string[] = [];
  for (const m of matches) {
    const candidateLen = matchLengthInches(m);
    if (candidateLen !== null && Math.abs(candidateLen - lengthIn) <= 0.05) {
      found.push(m.part);
    }
  }
  return [...new Set(found)];
}

function partsIdentifiedBy(text: string, matches: Match[]) {
  const lower = text.toLowerCase();
  const named = matches
    .filter((m) => lower.includes(m.part.toLowerCase()))
    .map((m) => m.part);

  const inchMentions = [
    ...lower.matchAll(
      /\b(\d+(?:\.\d+)?)(?:\s*-?\s*(?:inch(?:es)?|in\.?\s+long)|-in\b|\s*(?:"|”|″))/gi,
    ),
  ].flatMap((hit) => {
    const num = Number(hit[1]);
    return Number.isFinite(num) && num > 0
      ? partsMatchingLengthInches(num, matches)
      : [];
  });

  const mmMentions = [
    ...lower.matchAll(/\b(\d+(?:\.\d+)?)\s*-?\s*(?:mm\b|millimet(?:er|re)s?\b)/gi),
  ].flatMap((hit) => {
    const mm = Number(hit[1]);
    if (!Number.isFinite(mm) || mm <= 0) return [];
    return partsMatchingLengthInches(mm / 25.4, matches);
  });

  return [...new Set([...named, ...inchMentions, ...mmMentions])];
}

const UNCERTAINTY_OR_WITHDRAWAL =
  /\b(?:not\s+sure|unsure|uncertain|don['’]t\s+know|do\s+not\s+know|no\s+idea|can['’]t\s+(?:tell|confirm|remember|say)|cannot\s+(?:tell|confirm|remember|say)|need\s+to\s+(?:check|measure|verify|confirm)|let\s+me\s+(?:check|measure|verify|confirm)|have\s+to\s+(?:check|measure|verify)|never\s*mind|disregard|scratch\s+that|hold\s+off|wait\s+until\s+i\s+check)\b/i;

const NEGATED_SINGLE_CHOICE =
  /\b(?:not|wasn['’]t|isn['’]t|aren['’]t|wrong|exclude|skip)\s+(?:the\s+)?(?:\d+(?:\.\d+)?\s*-?\s*(?:inch(?:es)?|in\b|mm\b)|[a-z0-9-]{4,})\b/i;

export function isUncertaintyOrWithdrawal(text: string): boolean {
  return UNCERTAINTY_OR_WITHDRAWAL.test(text);
}

/**
 * Resolves which match part(s), if any, a single structured PartEvidenceItem
 * points to after validating against the current source-backed `matches`.
 */
function validatedPartForEvidenceItem(
  item: PartEvidenceItem,
  matches: Match[],
): string | null {
  if (item.part && item.part.trim()) {
    const key = normalizePartKey(item.part);
    const matched = matches.find((m) => normalizePartKey(m.part) === key);
    if (matched) return matched.part;
  }
  if (item.field === "length") {
    const parsed = parseMeasurementText(
      item.wording.replace(/^Length:\s*/i, ""),
      null,
    );
    if (parsed.explicitUnit && parsed.numericValue !== null) {
      const inches =
        parsed.unit === "mm" ? parsed.numericValue / 25.4 : parsed.numericValue;
      const byLen = partsMatchingLengthInches(inches, matches);
      if (byLen.length === 1) return byLen[0];
    }
  }
  return null;
}

function isLegacySyntheticSuggestionItem(item: PartEvidenceItem): boolean {
  return (
    item.id.startsWith("sel-catalog-") || item.id.startsWith("legacy-sel-")
  );
}

function parseRecordedAtMs(value: string | undefined): number | null {
  if (!value || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Single authoritative domain decision for which candidate, if any, the owner
 * may confirm. Shared by the API, manual review dialog, Copilot approval card,
 * and suggestions so every surface agrees.
 *
 * Rules:
 * - A bare part number appearing in notes, generated prose, a catalog suggestion
 *   the customer only saw, or an unaccepted OCR suggestion NEVER makes that part
 *   eligible for confirmation on its own.
 * - Explicit customer selection (validated against catalog/source records) makes
 *   that part immediately eligible when there is no conflicting evidence.
 * - Conflicting unresolved pending OCR evidence blocks confirmation of BOTH
 *   parts and explains the discrepancy in plain English until explicitly resolved.
 * - Withdrawals ("I'm not sure") and later corrections supersede earlier choices
 *   in true chronological order.
 * - Conflicting intake choices with no reliable chronological order, or an intake
 *   selection that contradicts a firm recorded measurement, reopen for clarification.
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
      resolvedOrigin: null,
      resolvedWording: null,
      resolvedSource: null,
      eligibleMatchIds: [],
      reason: "No source-backed candidate matches this quote.",
      conflict: null,
      pendingOcrPartItems: [],
      priorEvidenceItems: [],
    };
  }

  const evidenceItems = q.partEvidence ?? [];

  // Active unresolved pending OCR readings that point to a candidate part.
  const activePendingOcr: Array<{ item: PartEvidenceItem; part: string }> = [];
  for (const item of evidenceItems) {
    if (item.kind !== "pending_ocr_suggestion" || item.resolution) continue;
    const ocrPart = validatedPartForEvidenceItem(item, matches);
    if (ocrPart) {
      activePendingOcr.push({ item, part: ocrPart });
    }
  }
  const pendingOcrPartItems = activePendingOcr.map((x) => x.item);

  // Retain explicitly superseded prior part evidence so the owner can see why a decision changed.
  const priorEvidenceItems: PartEvidenceItem[] = [];
  const pushPriorEvidence = (item: PartEvidenceItem) => {
    if (!priorEvidenceItems.some((existing) => existing.id === item.id)) {
      priorEvidenceItems.push(item);
    }
  };
  for (const item of evidenceItems) {
    if (
      item.resolution?.status === "superseded" &&
      (item.kind === "customer_confirmed_ocr" ||
        item.kind === "customer_choice" ||
        item.kind === "customer_correction")
    ) {
      pushPriorEvidence(item);
    }
  }

  if (q.clarification && !q.replies.length) {
    return {
      needsClarification: parts.length > 1 || activePendingOcr.length > 0,
      resolvedPart: null,
      resolvedOrigin: null,
      resolvedWording: null,
      resolvedSource: null,
      eligibleMatchIds: [],
      reason: "Record the customer’s reply first.",
      conflict: null,
      pendingOcrPartItems,
      priorEvidenceItems,
    };
  }

  let resolved: string | null = null;
  let resolvedOrigin: ConfirmationDecision["resolvedOrigin"] = null;
  let resolvedWording: string | null = null;
  let resolvedSource: string | null = null;
  let withdrawn = false;
  let resolvedByCorrectionOrReply = false;
  let intakeReopenReason: string | null = null;

  // 1. Evaluate chronological structured intake evidence (explicit choices,
  //    customer-confirmed OCR, corrections, withdrawals).
  //    Never uses `catalog_suggestion_seen`, `pending_ocr_suggestion`, legacy
  //    suggestion fallbacks (`sel-catalog-*`, `legacy-sel-*`), or raw prose.
  type ActiveDecisionEntry = {
    item: PartEvidenceItem;
    index: number;
    part: string | null;
    recordedAtMs: number | null;
  };
  const activeDecisionEntries: ActiveDecisionEntry[] = [];
  evidenceItems.forEach((item, index) => {
    if (
      item.kind === "catalog_suggestion_seen" ||
      item.kind === "pending_ocr_suggestion" ||
      item.resolution?.status === "dismissed" ||
      item.resolution?.status === "superseded" ||
      isLegacySyntheticSuggestionItem(item)
    ) {
      return;
    }
    if (item.kind === "customer_withdrawal") {
      activeDecisionEntries.push({
        item,
        index,
        part: null,
        recordedAtMs: parseRecordedAtMs(item.recordedAt),
      });
      return;
    }
    if (
      item.kind === "customer_choice" ||
      item.kind === "customer_correction" ||
      item.kind === "customer_confirmed_ocr"
    ) {
      const validated = validatedPartForEvidenceItem(item, matches);
      if (validated) {
        activeDecisionEntries.push({
          item,
          index,
          part: validated,
          recordedAtMs: parseRecordedAtMs(item.recordedAt),
        });
      }
    }
  });

  const distinctActiveParts = new Set(
    activeDecisionEntries
      .map((entry) => entry.part)
      .filter((p): p is string => Boolean(p)),
  );
  const hasActiveWithdrawal = activeDecisionEntries.some(
    (entry) => entry.item.kind === "customer_withdrawal",
  );
  const hasConflictingActiveEntries =
    distinctActiveParts.size > 1 ||
    (hasActiveWithdrawal && distinctActiveParts.size > 0);
  const allActiveEntriesHaveOrder = activeDecisionEntries.every(
    (entry) => entry.recordedAtMs !== null,
  );

  if (hasConflictingActiveEntries && !allActiveEntriesHaveOrder) {
    // Legacy or incomplete data has conflicting choices with no reliable chronological order:
    // reopen for clarification instead of letting arbitrary array order win.
    resolved = null;
    resolvedOrigin = null;
    resolvedWording = null;
    resolvedSource = null;
    withdrawn = true;
    resolvedByCorrectionOrReply = false;
    intakeReopenReason =
      "Conflicting part evidence has no reliable chronological order. Clarify which part the customer needs before confirming.";
    for (const entry of activeDecisionEntries) {
      if (entry.part) pushPriorEvidence(entry.item);
    }
  } else {
    const orderedEntries = allActiveEntriesHaveOrder
      ? [...activeDecisionEntries].sort(
          (a, b) =>
            (a.recordedAtMs ?? 0) - (b.recordedAtMs ?? 0) || a.index - b.index,
        )
      : activeDecisionEntries;

    let priorPartItem: PartEvidenceItem | null = null;
    let priorPartValue: string | null = null;

    for (const entry of orderedEntries) {
      const { item, part } = entry;
      if (item.kind === "customer_withdrawal") {
        if (priorPartItem) pushPriorEvidence(priorPartItem);
        resolved = null;
        resolvedOrigin = null;
        resolvedWording = null;
        resolvedSource = null;
        withdrawn = true;
        resolvedByCorrectionOrReply = false;
        priorPartItem = null;
        priorPartValue = null;
        continue;
      }
      if (part) {
        if (priorPartItem && priorPartValue && priorPartValue !== part) {
          pushPriorEvidence(priorPartItem);
          resolvedByCorrectionOrReply = true;
        }
        resolved = part;
        resolvedOrigin = "customer_selection";
        resolvedWording = item.wording;
        resolvedSource = item.source;
        withdrawn = false;
        if (item.kind === "customer_correction") {
          resolvedByCorrectionOrReply = true;
        }
        priorPartItem = item;
        priorPartValue = part;
      }
    }
  }

  // Defense-in-depth: if an intake selection contradicts a firm recorded length
  // (for example, an older quote saved before manual-edit invalidation), reopen it.
  if (resolved && resolvedOrigin === "customer_selection") {
    const recordedLength = q.measurements?.length;
    if (
      recordedLength &&
      (recordedLength.provenance === "customer_provided" ||
        recordedLength.provenance === "customer_confirmed")
    ) {
      const measuredIn = measurementToInches(recordedLength);
      const resolvedMatch = matches.find((m) => m.part === resolved);
      const resolvedLenIn = resolvedMatch
        ? matchLengthInches(resolvedMatch)
        : null;
      if (
        measuredIn !== null &&
        resolvedLenIn !== null &&
        Math.abs(measuredIn - resolvedLenIn) > 0.05
      ) {
        resolved = null;
        resolvedOrigin = null;
        resolvedWording = null;
        resolvedSource = null;
        withdrawn = true;
        resolvedByCorrectionOrReply = false;
        intakeReopenReason =
          "Recorded heater length contradicts the earlier part selection. Confirm the exact part with the customer first.";
      }
    }
  }

  // 2. Single unambiguous prior customer history match (no withdrawal and no
  //    unresolved pending OCR reading) is eligible without an extra round-trip.
  //    Catalog-only single matches without explicit customer selection or reply
  //    remain pending so a bare part number in notes/prose never auto-qualifies.
  const hasHistoryMatch = matches.some((m) => !m.id.startsWith("catalog-"));
  if (
    resolved === null &&
    !withdrawn &&
    parts.length === 1 &&
    hasHistoryMatch &&
    activePendingOcr.length === 0
  ) {
    resolved = parts[0];
    resolvedOrigin = "single_history";
    resolvedWording = null;
    resolvedSource = matches[0]?.source ?? null;
  }

  // 3. Evaluate customer replies chronologically using only authored text:
  //    - Later explicit choices override earlier choices or intake selections.
  //    - Withdrawals / uncertainty ("I'm not sure") or multi-part replies reopen ambiguity.
  //    - Shared specs ("Yes, 240 V") or neutral acknowledgments ("Thanks") keep state.
  for (const reply of q.replies) {
    const authored = authoredReplyText(reply);
    if (!authored) continue;
    const identified = partsIdentifiedBy(authored, matches);
    if (isUncertaintyOrWithdrawal(authored)) {
      resolved = null;
      resolvedOrigin = null;
      resolvedWording = null;
      resolvedSource = null;
      withdrawn = true;
      resolvedByCorrectionOrReply = false;
      continue;
    }
    if (identified.length > 1) {
      resolved = null;
      resolvedOrigin = null;
      resolvedWording = null;
      resolvedSource = null;
      withdrawn = true;
      resolvedByCorrectionOrReply = false;
      continue;
    }
    if (identified.length === 1) {
      if (NEGATED_SINGLE_CHOICE.test(authored)) {
        resolved = null;
        resolvedOrigin = null;
        resolvedWording = null;
        resolvedSource = null;
        withdrawn = true;
        resolvedByCorrectionOrReply = false;
        continue;
      }
      resolved = identified[0];
      resolvedOrigin = "customer_reply";
      resolvedWording = authored;
      resolvedSource = "Customer reply";
      withdrawn = false;
      resolvedByCorrectionOrReply = true;
    }
  }

  // 4. Check for unresolved discrepancy between customer's intake selection and
  //    any unresolved pending OCR reading pointing to a different part.
  if (resolved && !resolvedByCorrectionOrReply) {
    const conflicting = activePendingOcr.filter((x) => x.part !== resolved);
    if (conflicting.length > 0) {
      const conflictingParts = [...new Set(conflicting.map((x) => x.part))];
      const fileNames = [
        ...new Set(
          conflicting
            .map((x) => x.item.fileName || x.item.source)
            .filter(Boolean),
        ),
      ];
      const summary =
        `Discrepancy: customer selected ${resolved}` +
        (resolvedSource ? ` (${resolvedSource})` : "") +
        `, but unconfirmed OCR from ${fileNames.join(", ")} reads ${conflictingParts.join(", ")}. ` +
        `Inspect the original document and dismiss the misread OCR suggestion, or record a customer correction before confirming either part.`;
      return {
        needsClarification: true,
        resolvedPart: null,
        resolvedOrigin: null,
        resolvedWording: null,
        resolvedSource: null,
        eligibleMatchIds: [],
        reason: summary,
        conflict: {
          summary,
          customerPart: resolved,
          customerWording: resolvedWording || `Customer selected ${resolved}`,
          customerSource: resolvedSource || "Customer intake",
          conflictingItems: conflicting.map((x) => x.item),
        },
        pendingOcrPartItems,
        priorEvidenceItems,
      };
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
        resolvedOrigin,
        resolvedWording,
        resolvedSource,
        eligibleMatchIds,
        reason: null,
        conflict: null,
        pendingOcrPartItems,
        priorEvidenceItems,
      };
    }
  }

  const pendingOcrReason =
    intakeReopenReason ??
    (activePendingOcr.length > 0
      ? "Unconfirmed OCR readings cannot be confirmed on their own. Inspect the original or confirm the exact part with the customer first."
      : "Resolve the ambiguous match with the customer first.");

  return {
    needsClarification:
      parts.length > 1 ||
      withdrawn ||
      activePendingOcr.length > 0 ||
      !hasHistoryMatch,
    resolvedPart: null,
    resolvedOrigin: null,
    resolvedWording: null,
    resolvedSource: null,
    eligibleMatchIds: [],
    reason: pendingOcrReason,
    conflict: null,
    pendingOcrPartItems,
    priorEvidenceItems,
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

export type LegacyLinkedDraftSnapshot = {
  id: string;
  company?: string;
  contactName?: string;
  dimensionsUnit?: MeasurementUnit;
  lengthValue?: TrackedMeasurementLike | null;
  diameterValue?: TrackedMeasurementLike | null;
  suggestedCatalogPart?: string | null;
  partNumber?: string;
  partNumberSource?: "manual" | "ocr" | null;
  customerSelection?: {
    kind: "explicit_choice" | "correction" | "withdrawal" | "confirmed_ocr";
    part: string | null;
    field?: string;
    wording: string;
    source: string;
    sourceUrl?: string;
    fileName?: string;
    ocrSuggestionId?: string;
    recordedAt?: string;
  } | null;
  selectionHistory?: Array<{
    kind: "explicit_choice" | "correction" | "withdrawal" | "confirmed_ocr";
    part: string | null;
    field?: string;
    wording: string;
    source: string;
    sourceUrl?: string;
    fileName?: string;
    ocrSuggestionId?: string;
    recordedAt?: string;
  }>;
  ocrSuggestions?: Array<{
    id: string;
    fileId: string;
    fileName: string;
    field: string;
    label: string;
    suggestedValue: string;
    status: "pending" | "accepted" | "dismissed";
    reviewedAt?: string;
  }>;
};

/**
 * Checks whether a legacy draft's `dimensionsUnit` is reliable to apply to a
 * bare numeric length/diameter value (guarding against obvious contradictions
 * such as a 6-inch catalog choice paired with a bare "6" and "mm").
 */
function isLegacyDraftUnitReliable(
  field: TrackedMeasurementLike | null | undefined,
  draftUnit: MeasurementUnit | undefined,
  suggestedCatalogPart: string | null | undefined,
  isLength: boolean,
): boolean {
  if (!field || !draftUnit) return false;
  if (field.unit === null) return false;
  if (field.unit === "in" || field.unit === "mm") return true;
  const parsed = parseMeasurementText(field.value, null);
  if (parsed.explicitUnit) return true;
  if (parsed.numericValue === null) return false;
  if (isLength && draftUnit === "mm" && suggestedCatalogPart) {
    const entry = catalog.find(
      (p) => normalizePartKey(p.part) === normalizePartKey(suggestedCatalogPart),
    );
    if (entry && Math.abs(parsed.numericValue - entry.lengthIn) <= 0.05) {
      // Bare "6" with G6A92-L12 and dimensionsUnit="mm" is contradictory — do not guess mm.
      return false;
    }
  }
  return true;
}

/**
 * Hydrates older saved Web quotes with structured account identity,
 * measurements (recovering units from the linked draft when reliable, or
 * marking legacy bare numbers as unit=null -> "unit unverified"), and
 * structured part evidence if absent. Never guesses units or blindly strips
 * parenthetical text from company names.
 */
export function hydrateLegacyQuote(
  q: Quote,
  linkedDraft?: LegacyLinkedDraftSnapshot | null,
): Quote {
  let changed = false;
  let company = q.company;
  let contactName = q.contactName;
  let draftId = q.draftId;
  let measurements = q.measurements;
  let partEvidence = q.partEvidence;

  if (linkedDraft) {
    if (!draftId && linkedDraft.id) {
      draftId = linkedDraft.id;
      changed = true;
    }
    if (company === undefined && linkedDraft.company !== undefined) {
      company = linkedDraft.company.trim();
      changed = true;
    }
    if (contactName === undefined && linkedDraft.contactName !== undefined) {
      contactName = linkedDraft.contactName.trim();
      changed = true;
    }
  } else if (q.channel === "Web" && company === undefined) {
    const recovered = extractLegacyWebCompanyFromEvidence(q);
    if (recovered) {
      company = recovered.company;
      contactName = contactName ?? recovered.contactName;
      changed = true;
    }
  }

  if (measurements === undefined) {
    let length: StructuredMeasurement | null = null;
    let diameter: StructuredMeasurement | null = null;

    if (linkedDraft) {
      if (linkedDraft.lengthValue) {
        const reliable = isLegacyDraftUnitReliable(
          linkedDraft.lengthValue,
          linkedDraft.dimensionsUnit,
          linkedDraft.suggestedCatalogPart,
          true,
        );
        length = toStructuredMeasurement(
          linkedDraft.lengthValue,
          reliable ? (linkedDraft.dimensionsUnit ?? null) : null,
        );
      }
      if (linkedDraft.diameterValue) {
        const reliable = isLegacyDraftUnitReliable(
          linkedDraft.diameterValue,
          linkedDraft.dimensionsUnit,
          linkedDraft.suggestedCatalogPart,
          false,
        );
        diameter = toStructuredMeasurement(
          linkedDraft.diameterValue,
          reliable ? (linkedDraft.dimensionsUnit ?? null) : null,
        );
      }
    } else if (q.evidence) {
      length = parseLegacyEvidenceMeasurement(q.evidence, "Length");
      diameter = parseLegacyEvidenceMeasurement(q.evidence, "Diameter");
    }

    if (length || diameter) {
      measurements = {
        length,
        diameter,
        ...(linkedDraft?.dimensionsUnit
          ? { preferredUnit: linkedDraft.dimensionsUnit }
          : {}),
      };
      changed = true;
    }
  }

  if (partEvidence === undefined && linkedDraft) {
    const reconstructed: PartEvidenceItem[] = [];
    if (linkedDraft.suggestedCatalogPart) {
      const entry = catalog.find(
        (p) =>
          normalizePartKey(p.part) ===
          normalizePartKey(linkedDraft.suggestedCatalogPart!),
      );
      if (entry) {
        // Legacy suggestedCatalogPart alone only proves a part was suggested, never a customer choice.
        reconstructed.push({
          id: "seen-" + entry.part,
          kind: "catalog_suggestion_seen",
          part: entry.part,
          wording: `Viewed public catalog candidate ${entry.part} (${entry.lengthIn} in)`,
          source: "Watlow catalog · p. " + entry.page,
          sourceUrl: entry.url,
        });
      }
    }

    const rawSelections =
      linkedDraft.selectionHistory && linkedDraft.selectionHistory.length > 0
        ? linkedDraft.selectionHistory
        : linkedDraft.customerSelection
          ? [linkedDraft.customerSelection]
          : [];
    const representedOcrIds = new Set<string>();
    const representedParts = new Set<string>();
    rawSelections.forEach((sel, idx) => {
      if (sel.ocrSuggestionId) representedOcrIds.add(sel.ocrSuggestionId);
      if (sel.part) representedParts.add(normalizePartKey(sel.part));
      reconstructed.push({
        id: sel.ocrSuggestionId ? "ocr-" + sel.ocrSuggestionId : `sel-${idx + 1}`,
        kind:
          sel.kind === "withdrawal"
            ? "customer_withdrawal"
            : sel.kind === "correction"
              ? "customer_correction"
              : sel.kind === "confirmed_ocr"
                ? "customer_confirmed_ocr"
                : "customer_choice",
        part: sel.part,
        ...(sel.field ? { field: sel.field } : {}),
        wording: sel.wording,
        source: sel.source,
        ...(sel.sourceUrl ? { sourceUrl: sel.sourceUrl } : {}),
        ...(sel.fileName ? { fileName: sel.fileName } : {}),
        ...(sel.recordedAt ? { recordedAt: sel.recordedAt } : {}),
      });
    });

    const acceptedOcrParts = new Set(
      (linkedDraft.ocrSuggestions ?? [])
        .filter((s) => s.status === "accepted" && s.field === "partNumber")
        .map((s) => normalizePartKey(s.suggestedValue)),
    );
    if (
      linkedDraft.partNumber?.trim() &&
      linkedDraft.partNumberSource !== "ocr" &&
      rawSelections.length === 0 &&
      !acceptedOcrParts.has(normalizePartKey(linkedDraft.partNumber)) &&
      !representedParts.has(normalizePartKey(linkedDraft.partNumber))
    ) {
      reconstructed.push({
        id: "legacy-part",
        kind: "customer_choice",
        part: linkedDraft.partNumber.trim(),
        field: "partNumber",
        wording: `Entered part number ${linkedDraft.partNumber.trim()}`,
        source: "Customer intake form",
      });
    }
    for (const s of linkedDraft.ocrSuggestions ?? []) {
      if (s.status === "dismissed") continue;
      if (s.status === "accepted" && representedOcrIds.has(s.id)) continue;
      const partVal =
        s.field === "partNumber" ? s.suggestedValue.trim() || null : null;
      reconstructed.push({
        id: "ocr-" + s.id,
        kind:
          s.status === "accepted"
            ? "customer_confirmed_ocr"
            : "pending_ocr_suggestion",
        part: partVal,
        field: s.field,
        wording: `${s.label}: ${s.suggestedValue}`,
        source:
          s.status === "accepted"
            ? `Customer confirmed OCR from ${s.fileName}`
            : `Unconfirmed OCR from ${s.fileName}`,
        sourceUrl: "/api/files/" + s.fileId,
        fileName: s.fileName,
        ...(s.reviewedAt ? { recordedAt: s.reviewedAt } : {}),
      });
    }
    if (reconstructed.length > 0) {
      partEvidence = reconstructed;
      changed = true;
    }
  }

  if (!changed) return q;
  return {
    ...q,
    ...(company !== undefined ? { company } : {}),
    ...(contactName !== undefined ? { contactName } : {}),
    ...(draftId !== undefined ? { draftId } : {}),
    ...(measurements !== undefined ? { measurements } : {}),
    ...(partEvidence !== undefined ? { partEvidence } : {}),
  };
}

/**
 * Formats a quote's structured measurements into display entries (for UI / Copilot).
 */
export function quoteMeasurementLines(
  q: Pick<Quote, "measurements" | "evidence">,
): Array<{ label: "Length" | "Diameter"; formatted: string; provenance: string }> {
  const length =
    q.measurements?.length ??
    parseLegacyEvidenceMeasurement(q.evidence, "Length");
  const diameter =
    q.measurements?.diameter ??
    parseLegacyEvidenceMeasurement(q.evidence, "Diameter");
  const lines: Array<{
    label: "Length" | "Diameter";
    formatted: string;
    provenance: string;
  }> = [];
  if (length) {
    lines.push({
      label: "Length",
      formatted: formatMeasurement(length),
      provenance: length.provenance,
    });
  }
  if (diameter) {
    lines.push({
      label: "Diameter",
      formatted: formatMeasurement(diameter),
      provenance: diameter.provenance,
    });
  }
  return lines;
}
