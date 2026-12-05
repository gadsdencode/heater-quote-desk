// Shared, pure per-turn grounding and boundary-validation rules for customer RFQ chat.
// Used by both app/api/public/rfq/copilot/[[...slug]]/route.ts (server tool gating & prompt)
// and components/customer-copilot.tsx (first-message parsing & update_request_draft guards).

import type { CustomerDraftPatch, CustomerSafeDraft } from "./customer-rfq";
import { reviewExtractedQuantity } from "./extract-review";

export type CustomerTurnDraftSnapshot = Pick<
  CustomerSafeDraft,
  | "manufacturer"
  | "partNumber"
  | "partNumberUnknown"
  | "description"
  | "originalMessage"
  | "machine"
  | "quantity"
  | "earlierOrderRef"
  | "voltage"
>;

export type CustomerTurnRouting = {
  allowPublicWatlowCatalog: boolean;
  allowCustomerHistoryLookup: boolean;
  explicitManufacturer: string | null;
  explicitPartNumber: string | null;
  isNonWatlowRequest: boolean;
  mentionsBrowseParts: boolean;
  hasPriorOrderClue: boolean;
  sandboxActive: boolean;
};

const KNOWN_MANUFACTURERS: Array<{ name: string; pattern: RegExp }> = [
  { name: "MPI", pattern: /\bmpi\b/i },
  { name: "Watlow", pattern: /\bwatlow\b|\bfirerod\b/i },
  { name: "Chromalox", pattern: /\bchromalox\b/i },
  { name: "Tempco", pattern: /\btempco\b/i },
  { name: "Omega", pattern: /\bomega\b/i },
  { name: "Dynisco", pattern: /\bdynisco\b/i },
  { name: "Gefran", pattern: /\bgefran\b/i },
  { name: "Honeywell", pattern: /\bhoneywell\b/i },
  { name: "Eurotherm", pattern: /\beurotherm\b/i },
  { name: "Fenwal", pattern: /\bfenwal\b/i },
  { name: "Tutco", pattern: /\btutco\b/i },
  { name: "Durex", pattern: /\bdurex\b/i },
  { name: "Dalton", pattern: /\bdalton\b/i },
  { name: "Backer", pattern: /\bbacker\b/i },
  { name: "Vulcan", pattern: /\bvulcan\b/i },
  { name: "Hotwatt", pattern: /\bhotwatt\b/i },
  { name: "Ogden", pattern: /\bogden\b/i },
  { name: "Pyromation", pattern: /\bpyromation\b/i },
];

const NON_CARTRIDGE_PRODUCT_RE =
  /\b(?:melt\s+pressure|pressure\s+transmitter|pressure\s+transducer|transmitters?|transducers?|sensors?|rtds?|controllers?|band\s+heaters?|strip\s+heaters?|immersion\s+heaters?|tubular\s+heaters?|coil\s+heaters?|radiant\s+heaters?|duct\s+heaters?|circulation\s+heaters?|silicone\s+heaters?|thermocouples?)\b/i;

const WATLOW_OR_CARTRIDGE_RE = /\b(?:watlow|firerod|cartridge)\b/i;

const NON_HISTORY_UI_PHRASE_RE =
  /^(?:browse\s+parts|my\s+draft|current\s+draft|draft|this\s+draft|catalog|demo\s+catalog|quote\s+assistant|enter\s+details\s+directly|review\s*&\s*submit)$/i;

function normalizeKey(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

/**
 * Extracts an explicit manufacturer named in the customer's message (or via SKU suffix/prefix like -MPI / MPI-).
 */
export function extractExplicitManufacturer(text: string): string | null {
  if (!text.trim()) return null;
  for (const entry of KNOWN_MANUFACTURERS) {
    if (entry.pattern.test(text)) {
      return entry.name;
    }
  }
  if (/(?:^|[\s,(])(?:MPI-[A-Z0-9./-]+|[A-Z0-9./-]+-MPI)\b/i.test(text)) {
    return "MPI";
  }
  return null;
}

/**
 * Extracts an explicit part number / SKU from customer text, preserving exact slash and hyphens
 * (for example PT4625-5M-6/18-MPI or G4A87-L12). Never treats quote refs (Q-0001) as part numbers.
 */
export function extractExplicitPartNumber(text: string): string | null {
  if (!text.trim()) return null;

  // 1. Explicitly labeled part number ("part PT4625-5M-6/18-MPI", "part number: G4A87-L12", "SKU ...")
  const labeled = text.match(
    /\b(?:part(?:\s+(?:number|no\.?|#))?|p\/n|sku|model(?:\s+(?:number|no\.?|#))?)\s*[:#=-]?\s*([A-Z0-9][A-Z0-9./-]{3,})(?=$|[\s,.;:!?)'"])/i,
  );
  if (labeled?.[1]) {
    const candidate = labeled[1].replace(/[.,;!?]+$/, "");
    if (
      /[A-Z]/i.test(candidate) &&
      /\d/.test(candidate) &&
      !/^Q-\d{3,}$/i.test(candidate)
    ) {
      return candidate;
    }
  }

  // 2. Standalone structured SKU containing letters, digits, and hyphen/slash (e.g. PT4625-5M-6/18-MPI, G4A87-L12)
  const structuredMatches = text.match(
    /(?<![A-Za-z0-9/.-])(?=[A-Za-z0-9/.-]*[A-Za-z])(?=[A-Za-z0-9/.-]*\d)[A-Za-z0-9]+(?:[-/][A-Za-z0-9]+)+(?![A-Za-z0-9/.-])/g,
  );
  if (structuredMatches) {
    for (const raw of structuredMatches) {
      const candidate = raw.replace(/[.,;!?]+$/, "");
      if (/^Q-\d{3,}$/i.test(candidate)) continue;
      if (/^\d+(?:[-/]\d+)+$/i.test(candidate)) continue;
      if (/^\d+(?:\.\d+)?-(?:inch(?:es)?|in|mm|cm|ft|volt|v|watt|w)$/i.test(candidate)) {
        continue;
      }
      if (candidate.length >= 5) return candidate;
    }
  }

  return null;
}

/**
 * Finds the exact punctuation-preserved SKU token in `sourceText` matching `proposedPart`
 * so slashes and hyphens (e.g. PT4625-5M-6/18-MPI) are never lost or mangled.
 */
export function matchExactPartNumberInText(
  sourceText: string,
  proposedPart: string,
): string | null {
  const normTarget = normalizeKey(proposedPart);
  // Real industrial SKUs / part numbers contain at least one digit (never plain English words like "number").
  if (normTarget.length < 3 || !/\d/.test(normTarget)) return null;

  const tokens =
    sourceText.match(
      /(?<![A-Za-z0-9/.-])[A-Za-z0-9]+(?:[-/.][A-Za-z0-9]+)*(?![A-Za-z0-9/.-])/g,
    ) ?? [];
  for (const raw of tokens) {
    const cleaned = raw.replace(/[.,;!?]+$/, "");
    if (normalizeKey(cleaned) === normTarget) {
      return cleaned;
    }
  }
  const normSource = normalizeKey(sourceText);
  if (normSource.includes(normTarget)) {
    return proposedPart.trim();
  }
  return null;
}

/**
 * True ONLY when the customer's message explicitly volunteers a prior-order or prior-request clue.
 * Phrases like "my draft", "order two", and "Browse Parts" return false.
 */
export function hasExplicitPriorOrderClue(text: string): boolean {
  if (!text.trim()) return false;
  return (
    /\b(?:last\s+year|last\s+time|bought\s+(?:it|them|these|those|this|one|some|more|from\s+you)?\s*(?:before|previously|earlier|last)|ordered\s+(?:it|them|these|those|this|one|some|more|from\s+you)?\s*(?:before|previously|earlier|last)|previously\s+(?:ordered|bought|requested|quoted)|previous\s+(?:order|quote|request|purchase)|earlier\s+(?:order|quote|request|purchase)|prior\s+(?:order|quote|request|purchase)|past\s+(?:order|quote|request|requests|orders|quotes)|old\s+(?:order|quote|request)|last\s+(?:order|quote|request)|saved\s+(?:quote|quotes|request|requests)|order\s+history|quote\s+history|purchase\s+history|same\s+(?:as|ones?\s+as)\s+(?:before|last\s+time|last\s+year|earlier)|like\s+(?:last\s+time|last\s+year|before|my\s+(?:previous|earlier|last|saved))|re-?order(?:ing)?|order\s+again)\b/i.test(
      text,
    ) ||
    /\b(?:from|on|about|check|pull\s+up|find|look\s*up|see|view|show)\s+my\s+(?:[\w-]+\s+){0,3}(?:request|requests|quote|quotes|order|orders)\b/i.test(
      text,
    ) ||
    /\b(?:Q-\d{3,}|NLM-\d{3,}|(?:order|quote|po|p\.o\.|invoice)\s*(?:#|no\.?|number)\s*[A-Z0-9-]+)\b/i.test(
      text,
    )
  );
}

/**
 * True ONLY when a verified customer explicitly asks to look up, check, or reuse their own
 * previously saved quote requests (including MPI or Watlow requests).
 * Never triggered by "my draft", "order two", or "Browse Parts".
 */
export function wantsCustomerHistoryLookup(text: string): boolean {
  if (!text.trim()) return false;
  return (
    hasExplicitPriorOrderClue(text) ||
    /\b(?:what\s+did\s+i\s+(?:request|ask\s+for|quote|order)|did\s+i\s+(?:request|submit|ask\s+for)|my\s+(?:previous|earlier|last|saved|past)\b)/i.test(
      text,
    )
  );
}

function isNonWatlowSku(part: string): boolean {
  const clean = part.trim().toUpperCase();
  if (!clean) return false;
  if (clean.includes("MPI") || /^PT\d{3,}/.test(clean)) return true;
  return false;
}

/**
 * Computes per-turn tool registration and prompt grounding from the customer's current words
 * and saved draft. Evaluated fresh on every turn so customers can correct themselves or switch topics.
 */
export function analyzeCustomerTurn(input: {
  latestUserText: string;
  draft: CustomerTurnDraftSnapshot | null;
  isVerifiedCustomer: boolean;
  sandboxActive: boolean;
}): CustomerTurnRouting {
  const text = (input.latestUserText ?? "").trim();
  const draft = input.draft;

  const explicitManufacturer = extractExplicitManufacturer(text);
  const explicitPartNumber = extractExplicitPartNumber(text);
  const mentionsBrowseParts = /\bbrowse\s+parts\b/i.test(text);
  const hasPriorOrderClue = hasExplicitPriorOrderClue(text);

  const textMentionsWatlow = WATLOW_OR_CARTRIDGE_RE.test(text);
  const textMentionsNonCartridge = NON_CARTRIDGE_PRODUCT_RE.test(text);

  const draftMfg = (draft?.manufacturer ?? "").trim();
  const draftPart = (draft?.partNumber ?? "").trim();
  const draftDesc = (draft?.description ?? "").trim();

  // Effective manufacturer for THIS turn: explicit turn wording overrides earlier draft (supports topic changes).
  const effectiveMfg = explicitManufacturer ?? (draftMfg || null);
  const effectivePart = explicitPartNumber ?? (draftPart || null);

  const isExplicitNonWatlowMfg = Boolean(
    effectiveMfg && !effectiveMfg.toLowerCase().includes("watlow"),
  );
  const isExplicitNonWatlowPart = Boolean(
    effectivePart && isNonWatlowSku(effectivePart),
  );
  const isDraftNonCartridgeOnly =
    !textMentionsWatlow &&
    NON_CARTRIDGE_PRODUCT_RE.test(draftDesc) &&
    !WATLOW_OR_CARTRIDGE_RE.test(draftDesc);

  const isNonWatlowRequest =
    !textMentionsWatlow &&
    (isExplicitNonWatlowMfg ||
      isExplicitNonWatlowPart ||
      textMentionsNonCartridge ||
      isDraftNonCartridgeOnly);

  // Public catalog tool only covers pilot Watlow cartridge heaters.
  // Register it ONLY when the turn is Watlow-compatible (not an explicit non-Watlow / transmitter / non-cartridge turn).
  const allowPublicWatlowCatalog = !isNonWatlowRequest;

  // History lookup tool is ONLY registered when the customer is verified AND explicitly
  // asks about a prior/saved request in this turn.
  const allowCustomerHistoryLookup =
    input.isVerifiedCustomer && wantsCustomerHistoryLookup(text);

  return {
    allowPublicWatlowCatalog,
    allowCustomerHistoryLookup,
    explicitManufacturer,
    explicitPartNumber,
    isNonWatlowRequest,
    mentionsBrowseParts,
    hasPriorOrderClue,
    sandboxActive: input.sandboxActive,
  };
}

/**
 * Guard at the tool / draft-write boundary:
 * A model-proposed manufacturer is accepted ONLY if the customer explicitly named it in
 * this turn's message (or via SKU like PT4625-5M-6/18-MPI) OR it came from a real
 * lookup_customer_requests result in this turn (and doesn't contradict an explicit turn manufacturer).
 */
export function isManufacturerSupportedByTurn(input: {
  proposedManufacturer: string;
  latestUserText: string;
  historyManufacturers?: string[];
}): boolean {
  const proposed = input.proposedManufacturer.trim();
  if (!proposed) return false;
  const proposedLower = proposed.toLowerCase();

  const textExplicitMfg = extractExplicitManufacturer(input.latestUserText);
  if (textExplicitMfg) {
    return textExplicitMfg.toLowerCase() === proposedLower;
  }

  // Check for an explicit word match of the proposed manufacturer directly in the customer's turn.
  const escaped = proposed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escaped}\\b`, "i").test(input.latestUserText)) {
    return true;
  }

  // Allow manufacturer carried from an actual verified-customer history lookup in this turn.
  const historyMfgs = (input.historyManufacturers ?? []).map((m) =>
    m.trim().toLowerCase(),
  );
  if (historyMfgs.includes(proposedLower)) {
    return true;
  }

  return false;
}

/**
 * Guard at the tool / draft-write boundary:
 * A model-proposed earlierOrderRef is accepted ONLY if the customer explicitly volunteered a
 * prior-order clue in this turn OR it cites a real quote reference returned by
 * lookup_customer_requests in this turn. UI labels like "Browse Parts" and "my draft" are rejected.
 */
export function isEarlierOrderRefSupportedByTurn(input: {
  proposedRef: string;
  latestUserText: string;
  historyReferences?: string[];
}): boolean {
  const proposed = input.proposedRef.trim();
  if (!proposed) return false;
  if (NON_HISTORY_UI_PHRASE_RE.test(proposed)) return false;

  // Reject if the proposed value is merely repeating the item SKU or "Browse Parts" / "my draft"
  const explicitSku = extractExplicitPartNumber(input.latestUserText);
  if (explicitSku && normalizeKey(proposed) === normalizeKey(explicitSku)) {
    return false;
  }
  if (/\bbrowse\s+parts\b/i.test(proposed) && !hasExplicitPriorOrderClue(input.latestUserText)) {
    return false;
  }

  const historyRefs = (input.historyReferences ?? []).filter(Boolean);
  if (
    historyRefs.length > 0 &&
    historyRefs.some((ref) => proposed.toUpperCase().includes(ref.toUpperCase()))
  ) {
    return true;
  }

  return hasExplicitPriorOrderClue(input.latestUserText);
}

/**
 * Guard at the tool / draft-write boundary:
 * Prevent Watlow catalog suggestions from being written onto non-Watlow (e.g. MPI) requests.
 */
export function isWatlowCatalogSuggestionAllowed(input: {
  latestUserText: string;
  currentDraft: Pick<CustomerSafeDraft, "manufacturer" | "partNumber" | "description">;
  historyParts?: string[];
  proposedPart: string | null;
}): boolean {
  if (input.proposedPart === null) return true;
  const routing = analyzeCustomerTurn({
    latestUserText: input.latestUserText,
    draft: {
      manufacturer: input.currentDraft.manufacturer,
      partNumber: input.currentDraft.partNumber,
      partNumberUnknown: false,
      description: input.currentDraft.description,
      originalMessage: "",
      machine: "",
      quantity: 1,
      earlierOrderRef: "",
      voltage: null,
    },
    isVerifiedCustomer: false,
    sandboxActive: false,
  });
  if (routing.allowPublicWatlowCatalog) return true;
  const norm = normalizeKey(input.proposedPart);
  return (input.historyParts ?? []).some((p) => normalizeKey(p) === norm);
}

/**
 * Guard at the tool / draft-write boundary:
 * Prevent hallucinated heater lengths (such as "6 in" from "6/18" inside PT4625-5M-6/18-MPI)
 * from being written onto non-Watlow requests when the customer never stated a length.
 */
export function isLengthUpdateSupportedByTurn(input: {
  latestUserText: string;
  currentDraft: Pick<CustomerSafeDraft, "manufacturer" | "partNumber" | "description">;
  hasHistoryLength?: boolean;
}): boolean {
  const routing = analyzeCustomerTurn({
    latestUserText: input.latestUserText,
    draft: {
      manufacturer: input.currentDraft.manufacturer,
      partNumber: input.currentDraft.partNumber,
      partNumberUnknown: false,
      description: input.currentDraft.description,
      originalMessage: "",
      machine: "",
      quantity: 1,
      earlierOrderRef: "",
      voltage: null,
    },
    isVerifiedCustomer: false,
    sandboxActive: false,
  });
  if (routing.allowPublicWatlowCatalog) return true;
  if (input.hasHistoryLength) return true;

  // Strip part numbers (so 6/18 in PT4625-5M-6/18-MPI never looks like a length).
  const withoutSkus = input.latestUserText.replace(
    /(?<![A-Za-z0-9/.-])(?=[A-Za-z0-9/.-]*[A-Za-z])(?=[A-Za-z0-9/.-]*\d)[A-Za-z0-9]+(?:[-/][A-Za-z0-9]+)+(?![A-Za-z0-9/.-])/g,
    " ",
  );
  return /\b(?:\d+(?:\.\d+)?\s*(?:"|-?\s*(?:inch(?:es)?|in\.?|mm|cm|ft|feet))|length|long)\b/i.test(
    withoutSkus,
  );
}

/**
 * Captures baseline clues on the very first customer message so the draft stays grounded
 * immediately (and never overwrites subsequent manual form edits).
 */
export function extractFirstMessageClues(
  text: string,
  current: CustomerSafeDraft,
): CustomerDraftPatch {
  if (current.originalMessage.trim()) return {};
  const patch: CustomerDraftPatch = {
    originalMessage: text,
  };
  if (!current.description.trim()) {
    patch.description = text;
  }

  if (current.quantity === 1) {
    const qtyReview = reviewExtractedQuantity("", text);
    if (qtyReview.value) {
      const parsed = Number.parseInt(qtyReview.value, 10);
      if (parsed >= 1 && parsed <= 10000) {
        patch.quantity = parsed;
      }
    }
  }

  const explicitMfg = extractExplicitManufacturer(text);
  if (!current.manufacturer.trim() && explicitMfg) {
    patch.manufacturer = explicitMfg;
  }

  const wornOff =
    /\bworn\s+off|unreadable|can['’]?t\s+read\s+(?:the\s+)?part\b/i.test(text);
  if (wornOff && !current.partNumber.trim()) {
    patch.partNumberUnknown = true;
  } else if (!current.partNumber.trim()) {
    const explicitPart = extractExplicitPartNumber(text);
    if (explicitPart) {
      patch.partNumber = explicitPart;
    }
  }

  if (!current.machine.trim() && /\bmolding\s+press\b/i.test(text)) {
    patch.machine = "Molding press";
  }

  if (!current.earlierOrderRef.trim() && hasExplicitPriorOrderClue(text)) {
    patch.earlierOrderRef = "Previous order referenced by customer";
  }

  const voltMatch = text.match(/\b(\d{2,4})\s*v(?:ac|dc|olts?)?\b/i);
  if (voltMatch && !current.voltage) {
    const uncertain =
      /\b(?:i\s+think|think|thought|probably|maybe|not\s+sure|believe|guess)\b/i.test(
        text,
      );
    patch.voltage = {
      value: `${voltMatch[1]} V`,
      provenance: uncertain ? "customer_uncertain" : "customer_provided",
      ...(uncertain
        ? { note: `Customer indicated ${voltMatch[1]} V (uncertain)` }
        : {}),
    };
  }

  return patch;
}
