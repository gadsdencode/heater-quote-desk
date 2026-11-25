import { z } from "zod";
import catalog from "@/data/watlow.json";
import {
  catalogSpecs,
  matchesFor,
  money,
  resolveQuoteAccount,
  sameAccount,
  type Quote,
  type RecordItem,
} from "./domain";

export const SEARCH_SCOPE_VALUES = [
  "history_first",
  "history_only",
  "catalog",
  "all",
] as const;

export type SearchScope = (typeof SEARCH_SCOPE_VALUES)[number];

export const CERTAINTY_VALUES = ["firm", "clue"] as const;
export type SpecCertainty = (typeof CERTAINTY_VALUES)[number];

export const searchQuoteSourcesParamsSchema = z.object({
  query: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe(
      "Natural-language search query or clues from the owner (e.g. 'Watlow cartridge heater molding press 240V').",
    ),
  scope: z
    .enum(SEARCH_SCOPE_VALUES)
    .optional()
    .describe(
      "Search strategy: 'history_first' (default) searches this customer's reviewed history and approved quotes first and falls back to the Watlow catalog only if history has no relevant match; 'catalog' performs an explicit catalog lookup; 'history_only' searches only customer history; 'all' searches both.",
    ),
  partNumber: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Exact or partial part number (e.g. 'G6A92-L12')."),
  manufacturer: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe("Manufacturer name (e.g. 'Watlow')."),
  machine: z
    .string()
    .trim()
    .max(160)
    .optional()
    .describe("Machine or equipment application (e.g. 'Molding press')."),
  description: z
    .string()
    .trim()
    .max(240)
    .optional()
    .describe("Heater type or description (e.g. 'cartridge heater')."),
  voltage: z
    .number()
    .positive()
    .max(10000)
    .optional()
    .describe("Voltage in volts (e.g. 120, 240, 480)."),
  voltageCertainty: z
    .enum(CERTAINTY_VALUES)
    .optional()
    .describe(
      "Whether voltage is a firm requirement ('firm') or an uncertain clue like 'I think it was 240V' ('clue').",
    ),
  watts: z
    .number()
    .positive()
    .max(1000000)
    .optional()
    .describe("Wattage in watts (e.g. 250, 500)."),
  wattsCertainty: z
    .enum(CERTAINTY_VALUES)
    .optional()
    .describe("Whether wattage is a firm requirement ('firm') or a clue ('clue')."),
  lengthIn: z
    .number()
    .positive()
    .max(1000)
    .optional()
    .describe("Length in inches (e.g. 4, 6)."),
  lengthCertainty: z
    .enum(CERTAINTY_VALUES)
    .optional()
    .describe("Whether length is a firm requirement ('firm') or a clue ('clue')."),
  diameterIn: z
    .number()
    .positive()
    .max(100)
    .optional()
    .describe("Diameter in inches (e.g. 0.375, 0.5)."),
  diameterCertainty: z
    .enum(CERTAINTY_VALUES)
    .optional()
    .describe(
      "Whether diameter is a firm requirement ('firm') or a clue ('clue').",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe("Maximum number of sources to return (1-10, default 6)."),
});

export type SearchQuoteSourcesInput = z.infer<
  typeof searchQuoteSourcesParamsSchema
>;

export type SearchSourceType =
  | "historical_order"
  | "approved_quote"
  | "catalog";

export type SearchMatchQuality =
  | "exact_part"
  | "strong"
  | "partial"
  | "incomplete_record"
  | "clue_mismatch"
  | "conflict";

export type KnownSpecs = {
  voltage: number | null;
  watts: number | null;
  lengthIn: number | null;
  diameterIn: number | null;
};

export type SearchEvidenceItem = {
  sourceId: string;
  sourceType: SearchSourceType;
  part: string | null;
  manufacturer: string;
  description: string;
  machine: string | null;
  specs: string;
  knownSpecs: KnownSpecs;
  missingSpecs: string[];
  conflicts: string[];
  matchQuality: SearchMatchQuality;
  explanation: string;
  reference: string | null;
  date: string | null;
  historicalUnitPriceCents: number | null;
  catalogPage: number | null;
  manufacturerUrl: string | null;
  originalUrl: string;
  originalLabel: string;
  inCurrentShortlist: boolean;
  shortlistMatchId: string | null;
};

export type SearchQuoteSourcesSuccess = {
  ok: true;
  status: "matches" | "no_matches";
  quoteId: string;
  customer: string;
  dataset: "sample" | "live";
  scopeRequested: SearchScope;
  searchedSources: Array<"history" | "catalog">;
  fallbackUsed: boolean;
  totalMatches: number;
  truncated: boolean;
  querySummary: string;
  results: SearchEvidenceItem[];
  note: string;
};

export type SearchQuoteSourcesError = {
  ok: false;
  status: "error";
  error: string;
};

export type SearchQuoteSourcesResult =
  | SearchQuoteSourcesSuccess
  | SearchQuoteSourcesError;

type SpecConstraint = {
  value: number;
  certainty: SpecCertainty;
};

type ExtractedCriteria = {
  explicitPartNumber: string | null;
  partNumbers: string[];
  manufacturerTokens: string[];
  machineTokens: string[];
  descriptionTokens: string[];
  specificTokens: string[];
  genericTokens: string[];
  heaterSubtypes: HeaterSubtype[];
  voltage: SpecConstraint | null;
  watts: SpecConstraint | null;
  lengthIn: SpecConstraint | null;
  diameterIn: SpecConstraint | null;
  hasAnyCriteria: boolean;
};

type NormalizedCandidate = {
  sourceId: string;
  sourceType: SearchSourceType;
  part: string | null;
  manufacturer: string;
  description: string;
  machine: string | null;
  specs: string;
  knownSpecs: KnownSpecs;
  missingSpecs: string[];
  reference: string | null;
  date: string | null;
  historicalUnitPriceCents: number | null;
  catalogPage: number | null;
  manufacturerUrl: string | null;
  originalUrl: string;
  originalLabel: string;
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "for",
  "of",
  "on",
  "in",
  "to",
  "with",
  "and",
  "or",
  "we",
  "did",
  "do",
  "does",
  "sell",
  "sold",
  "buy",
  "bought",
  "another",
  "other",
  "more",
  "this",
  "that",
  "these",
  "those",
  "was",
  "were",
  "are",
  "is",
  "be",
  "been",
  "it",
  "its",
  "they",
  "them",
  "their",
  "our",
  "us",
  "you",
  "your",
  "think",
  "thought",
  "maybe",
  "probably",
  "might",
  "could",
  "would",
  "should",
  "quote",
  "quoted",
  "quotes",
  "order",
  "orders",
  "ordered",
  "history",
  "historical",
  "prior",
  "previous",
  "past",
  "record",
  "records",
  "catalog",
  "catalogue",
  "source",
  "sources",
  "volt",
  "volts",
  "voltage",
  "vac",
  "vdc",
  "watt",
  "watts",
  "wattage",
  "inch",
  "inches",
  "long",
  "length",
  "dia",
  "diameter",
  "od",
  "part",
  "parts",
  "number",
  "numbers",
  "replacement",
  "replacements",
  "unit",
  "units",
  "please",
  "check",
  "find",
  "search",
  "look",
  "lookup",
  "show",
  "see",
  "any",
  "have",
  "had",
  "has",
  "last",
  "year",
  "from",
  "customer",
  "about",
  "around",
  "roughly",
  "approx",
  "approximately",
  "not",
  "sure",
  "unsure",
  "believe",
  "guess",
  "must",
  "need",
  "needs",
  "needed",
  "require",
  "required",
  "requires",
  "exact",
  "exactly",
  "only",
  "firm",
  "specifically",
  "same",
  "what",
  "which",
  "ever",
  "before",
]);

const GENERIC_PRODUCT_WORDS = new Set([
  "heater",
  "heaters",
  "heating",
  "element",
  "elements",
  "control",
  "controls",
  "thermal",
  "product",
  "products",
  "item",
  "items",
]);

const HEATER_SUBTYPES = [
  "cartridge",
  "firerod",
  "band",
  "strip",
  "immersion",
  "tubular",
  "coil",
  "radiant",
  "duct",
  "circulation",
  "silicone",
  "flexible",
  "thermocouple",
] as const;

type HeaterSubtype = (typeof HEATER_SUBTYPES)[number];

const UNCERTAINTY_CUES =
  /\b(?:i\s+think|think|thought|maybe|probably|might\s+be|believe|guess|roughly|about|approx(?:imately)?|around|not\s+sure(?:\s+if)?|unsure|possibly|could\s+be|if\s+i\s+recall|remember)\b/i;

const FIRM_CUES =
  /\b(?:must\s+be|definitely|confirmed|exact(?:ly)?|strictly|required|requires|needs\s+to\s+be|firm|specifically|only)\b/i;

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizePart(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(" ")
    .filter((token) => token.length > 1);
}

function parseFractionOrDecimal(raw: string): number | null {
  const trimmed = raw.trim();
  const fraction = trimmed.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (fraction) {
    const num = Number(fraction[1]);
    const den = Number(fraction[2]);
    return den > 0 ? Number((num / den).toFixed(4)) : null;
  }
  const mixed = trimmed.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    return den > 0 ? Number((whole + num / den).toFixed(4)) : null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function certaintyNear(
  text: string,
  matchIndex: number,
  explicit?: SpecCertainty,
): SpecCertainty {
  if (explicit) return explicit;
  const windowStart = Math.max(0, matchIndex - 55);
  const windowEnd = Math.min(text.length, matchIndex + 40);
  const snippet = text.slice(windowStart, windowEnd);
  if (FIRM_CUES.test(snippet)) return "firm";
  if (UNCERTAINTY_CUES.test(snippet)) return "clue";
  return "firm";
}

export function extractKnownSpecs(text: string): KnownSpecs {
  let voltage: number | null = null;
  let watts: number | null = null;
  let lengthIn: number | null = null;
  let diameterIn: number | null = null;

  const voltMatch = text.match(/\b(\d{2,4}(?:\.\d+)?)\s*(?:v(?:ac|dc)?|volts?)\b/i);
  if (voltMatch) {
    const v = Number(voltMatch[1]);
    if (Number.isFinite(v) && v > 0) voltage = v;
  }

  const kwMatch = text.match(/\b(\d+(?:\.\d+)?)\s*kw\b/i);
  if (kwMatch) {
    const kw = Number(kwMatch[1]);
    if (Number.isFinite(kw) && kw > 0) watts = Math.round(kw * 1000);
  } else {
    const wattMatch = text.match(/\b(\d{1,6}(?:\.\d+)?)\s*(?:w|watts?)\b/i);
    if (wattMatch) {
      const w = Number(wattMatch[1]);
      if (Number.isFinite(w) && w > 0) watts = w;
    }
  }

  const diaPatterns = [
    /\b(\d+\/\d+|\d+(?:\.\d+)?)\s*(?:"|”|″|in\.?|inch(?:es)?)?\s*(?:dia\.?|diameter|o\.?d\.?)\b/i,
    /\b(?:dia\.?|diameter|o\.?d\.?)\s*[:=]?\s*(\d+\/\d+|\d+(?:\.\d+)?)\s*(?:"|”|″|in\.?|inch(?:es)?)?\b/i,
  ];
  for (const pattern of diaPatterns) {
    const m = text.match(pattern);
    if (m) {
      diameterIn = parseFractionOrDecimal(m[1]);
      if (diameterIn !== null) break;
    }
  }

  // Handle shorthand like "3/8 x 6 in" or '0.375" x 4"'
  const crossMatch = text.match(
    /\b(\d+\/\d+|\d+(?:\.\d+)?)\s*(?:"|”|″|in\.?)?\s*[x×]\s*(\d+\/\d+|\d+(?:\.\d+)?)\s*(?:"|”|″|in\.?|inch(?:es)?)?\b/i,
  );
  if (crossMatch) {
    const first = parseFractionOrDecimal(crossMatch[1]);
    const second = parseFractionOrDecimal(crossMatch[2]);
    if (first !== null && second !== null) {
      if (diameterIn === null && first < second && first <= 2) {
        diameterIn = first;
      }
      if (lengthIn === null) {
        lengthIn = Math.max(first, second);
      }
    }
  }

  if (lengthIn === null) {
    const lengthPatterns = [
      /\b(\d+\/\d+|\d+(?:\.\d+)?)\s*(?:"|”|″|\s*-?\s*(?:inch(?:es)?|in\.?))\s*(?:long|length)\b/i,
      /\b(?:length|long)\s*[:=]?\s*(\d+\/\d+|\d+(?:\.\d+)?)\s*(?:"|”|″|in\.?|inch(?:es)?)?\b/i,
      /\b(\d+(?:\.\d+)?)\s*(?:-inch|-in\b|inch(?:es)?|(?:"|”|″))\b/i,
    ];
    for (const pattern of lengthPatterns) {
      const m = text.match(pattern);
      if (m) {
        const candidateVal = parseFractionOrDecimal(m[1]);
        if (
          candidateVal !== null &&
          (diameterIn === null || Math.abs(candidateVal - diameterIn) > 0.005)
        ) {
          lengthIn = candidateVal;
          break;
        }
      }
    }
  }

  return { voltage, watts, lengthIn, diameterIn };
}

function extractPartNumberTokens(text: string): string[] {
  const hits: string[] = [];
  const regex = /\b([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+|[A-Za-z]{1,4}\d[A-Za-z0-9]{2,})\b/g;
  for (const match of text.matchAll(regex)) {
    const token = match[1];
    // Exclude plain spec tokens like 240V, 250W, 6in, 4-inch, 6-in
    if (/^\d+(?:v|vac|vdc|w|kw|in|inch|inches)$/i.test(token)) continue;
    if (/^(?:\d+-?(?:in|inch|inches)|in-long)$/i.test(token)) continue;
    if (!/\d/.test(token)) continue;
    hits.push(token);
  }
  return [...new Set(hits)];
}

function extractCriteria(
  input: SearchQuoteSourcesInput,
  customerName: string,
): ExtractedCriteria {
  const query = input.query ?? "";
  const combinedText = [
    query,
    input.description,
    input.machine,
    input.manufacturer,
  ]
    .filter(Boolean)
    .join(" ");

  const customerTokens = new Set(tokenize(customerName));

  const explicitPartNumber = input.partNumber?.trim() || null;
  const partNumbers: string[] = [];
  if (explicitPartNumber) {
    partNumbers.push(explicitPartNumber);
  }
  for (const token of extractPartNumberTokens(query)) {
    if (!partNumbers.some((p) => normalizePart(p) === normalizePart(token))) {
      partNumbers.push(token);
    }
  }

  const parsedFromQuery = extractKnownSpecs(query);

  let voltage: SpecConstraint | null = null;
  if (input.voltage !== undefined) {
    const voltIdx = query.search(
      new RegExp("\\b" + String(input.voltage) + "\\s*(?:v|volt)", "i"),
    );
    voltage = {
      value: input.voltage,
      certainty: certaintyNear(
        query,
        voltIdx >= 0 ? voltIdx : 0,
        input.voltageCertainty,
      ),
    };
  } else if (parsedFromQuery.voltage !== null) {
    const voltIdx = query.search(/\b\d{2,4}(?:\.\d+)?\s*(?:v(?:ac|dc)?|volts?)\b/i);
    voltage = {
      value: parsedFromQuery.voltage,
      certainty: certaintyNear(
        query,
        voltIdx >= 0 ? voltIdx : 0,
        input.voltageCertainty,
      ),
    };
  }

  let watts: SpecConstraint | null = null;
  if (input.watts !== undefined) {
    const wattIdx = query.search(
      new RegExp("\\b" + String(input.watts) + "\\s*(?:w|watt)", "i"),
    );
    watts = {
      value: input.watts,
      certainty: certaintyNear(
        query,
        wattIdx >= 0 ? wattIdx : 0,
        input.wattsCertainty,
      ),
    };
  } else if (parsedFromQuery.watts !== null) {
    const wattIdx = query.search(/\b\d+(?:\.\d+)?\s*(?:kw|w|watts?)\b/i);
    watts = {
      value: parsedFromQuery.watts,
      certainty: certaintyNear(
        query,
        wattIdx >= 0 ? wattIdx : 0,
        input.wattsCertainty,
      ),
    };
  }

  let lengthIn: SpecConstraint | null = null;
  if (input.lengthIn !== undefined) {
    const lenIdx = query.search(
      new RegExp("\\b" + String(input.lengthIn) + "\\b", "i"),
    );
    lengthIn = {
      value: input.lengthIn,
      certainty: certaintyNear(
        query,
        lenIdx >= 0 ? lenIdx : 0,
        input.lengthCertainty,
      ),
    };
  } else if (parsedFromQuery.lengthIn !== null) {
    const lenIdx = query.search(
      /\b\d+(?:\.\d+)?\s*(?:-inch|-in\b|inch(?:es)?|in\.?\s*long|["”″])/i,
    );
    lengthIn = {
      value: parsedFromQuery.lengthIn,
      certainty: certaintyNear(
        query,
        lenIdx >= 0 ? lenIdx : 0,
        input.lengthCertainty,
      ),
    };
  }

  let diameterIn: SpecConstraint | null = null;
  if (input.diameterIn !== undefined) {
    const diaIdx = query.search(/dia|diameter|o\.?d\.?/i);
    diameterIn = {
      value: input.diameterIn,
      certainty: certaintyNear(
        query,
        diaIdx >= 0 ? diaIdx : 0,
        input.diameterCertainty,
      ),
    };
  } else if (parsedFromQuery.diameterIn !== null) {
    const diaIdx = query.search(/dia|diameter|o\.?d\.?|[x×]/i);
    diameterIn = {
      value: parsedFromQuery.diameterIn,
      certainty: certaintyNear(
        query,
        diaIdx >= 0 ? diaIdx : 0,
        input.diameterCertainty,
      ),
    };
  }

  const manufacturerTokens = tokenize(input.manufacturer ?? "").filter(
    (t) => !STOP_WORDS.has(t),
  );
  const machineTokens = tokenize(input.machine ?? "").filter(
    (t) => !STOP_WORDS.has(t) && !GENERIC_PRODUCT_WORDS.has(t),
  );
  const descriptionTokens = tokenize(input.description ?? "").filter(
    (t) => !STOP_WORDS.has(t) && !GENERIC_PRODUCT_WORDS.has(t),
  );

  const partTokenSet = new Set(
    partNumbers.flatMap((p) => tokenize(p)),
  );

  const specificTokens: string[] = [];
  const genericTokens: string[] = [];
  for (const token of tokenize(combinedText)) {
    if (STOP_WORDS.has(token)) continue;
    if (customerTokens.has(token)) continue;
    if (/^\d+(?:v|vac|vdc|w|kw|in)?$/i.test(token)) continue;
    if (partTokenSet.has(token)) continue;
    if (GENERIC_PRODUCT_WORDS.has(token)) {
      if (!genericTokens.includes(token)) genericTokens.push(token);
      continue;
    }
    if (!specificTokens.includes(token)) specificTokens.push(token);
  }

  const normalizedCombined = normalizeText(combinedText);
  const heaterSubtypes = HEATER_SUBTYPES.filter((subtype) =>
    normalizedCombined.includes(subtype),
  );

  const hasAnyCriteria = Boolean(
    partNumbers.length ||
      manufacturerTokens.length ||
      machineTokens.length ||
      descriptionTokens.length ||
      specificTokens.length ||
      genericTokens.length ||
      voltage ||
      watts ||
      lengthIn ||
      diameterIn,
  );

  return {
    explicitPartNumber,
    partNumbers,
    manufacturerTokens,
    machineTokens,
    descriptionTokens,
    specificTokens,
    genericTokens,
    heaterSubtypes,
    voltage,
    watts,
    lengthIn,
    diameterIn,
    hasAnyCriteria,
  };
}

function missingSpecsOf(part: string | null, specs: KnownSpecs): string[] {
  const missing: string[] = [];
  if (!part || !part.trim()) missing.push("part number");
  if (specs.voltage === null) missing.push("voltage");
  if (specs.watts === null) missing.push("wattage");
  if (specs.lengthIn === null) missing.push("length");
  if (specs.diameterIn === null) missing.push("diameter");
  return missing;
}

function toHistoryCandidate(record: RecordItem): NormalizedCandidate {
  const part = record.part.trim() ? record.part.trim() : null;
  const knownSpecs = extractKnownSpecs(
    [record.specs, record.description].filter(Boolean).join(" "),
  );
  const sourceType: SearchSourceType = record.id.startsWith("approved-")
    ? "approved_quote"
    : "historical_order";
  const catalogEntry = part
    ? catalog.find((p) => normalizePart(p.part) === normalizePart(part))
    : undefined;

  return {
    sourceId: record.id,
    sourceType,
    part,
    manufacturer: record.manufacturer.trim(),
    description: record.description.trim(),
    machine: record.machine.trim() ? record.machine.trim() : null,
    specs: record.specs.trim(),
    knownSpecs,
    missingSpecs: missingSpecsOf(part, knownSpecs),
    reference: record.reference.trim(),
    date: record.date.trim() || null,
    historicalUnitPriceCents: record.lastCents,
    catalogPage: catalogEntry?.page ?? null,
    manufacturerUrl: catalogEntry?.url ?? null,
    originalUrl: record.original.url,
    originalLabel: record.reference.trim(),
  };
}

function toCatalogCandidate(
  entry: (typeof catalog)[number],
): NormalizedCandidate {
  const knownSpecs: KnownSpecs = {
    voltage: entry.voltage,
    watts: entry.watts,
    lengthIn: entry.lengthIn,
    diameterIn: entry.diameterIn,
  };
  return {
    sourceId: "catalog-" + entry.part,
    sourceType: "catalog",
    part: entry.part,
    manufacturer: "Watlow",
    description: entry.description,
    machine: null,
    specs: catalogSpecs(entry),
    knownSpecs,
    missingSpecs: missingSpecsOf(entry.part, knownSpecs),
    reference: null,
    date: null,
    historicalUnitPriceCents: null,
    catalogPage: entry.page,
    manufacturerUrl: entry.url,
    originalUrl: entry.url,
    originalLabel: "Watlow catalog · p. " + entry.page,
  };
}

function numbersMatch(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

type EvaluatedCandidate = {
  candidate: NormalizedCandidate;
  score: number;
  qualifies: boolean;
  exactPartMatch: boolean;
  hasFirmConflict: boolean;
  hasClueConflict: boolean;
  conflicts: string[];
  matchQuality: SearchMatchQuality;
  explanation: string;
};

function evaluateCandidate(
  candidate: NormalizedCandidate,
  criteria: ExtractedCriteria,
): EvaluatedCandidate {
  const candPartNorm = candidate.part ? normalizePart(candidate.part) : "";
  const candRefNorm = candidate.reference
    ? normalizePart(candidate.reference)
    : "";
  const candMfgTokens = new Set(tokenize(candidate.manufacturer));
  const candMachineTokens = new Set(tokenize(candidate.machine ?? ""));
  const candDescSpecText = normalizeText(
    [
      candidate.manufacturer,
      candidate.description,
      candidate.machine ?? "",
      candidate.specs,
    ].join(" "),
  );
  const candAllTokens = new Set(tokenize(candDescSpecText));

  let score = 0;
  let exactPartMatch = false;
  let partialPartMatch = false;
  let referenceMatch = false;
  let specificMatchCount = 0;
  let specMatchCount = 0;
  let hasFirmConflict = false;
  let hasClueConflict = false;
  const reasons: string[] = [];
  const conflicts: string[] = [];

  // 1. Part number & reference matching
  for (const requestedPart of criteria.partNumbers) {
    const reqNorm = normalizePart(requestedPart);
    if (!reqNorm) continue;
    if (candPartNorm && candPartNorm === reqNorm) {
      exactPartMatch = true;
      specificMatchCount += 3;
      score += 1000;
      reasons.push(`Exact part match (${candidate.part})`);
      break;
    }
    if (candRefNorm && candRefNorm === reqNorm) {
      referenceMatch = true;
      specificMatchCount += 3;
      score += 700;
      reasons.push(`Matches reference ${candidate.reference}`);
      break;
    }
    if (
      candPartNorm &&
      reqNorm.length >= 4 &&
      (candPartNorm.includes(reqNorm) || reqNorm.includes(candPartNorm))
    ) {
      partialPartMatch = true;
      specificMatchCount += 2;
      score += 320;
      reasons.push(`Partial part match (${candidate.part})`);
    }
  }

  // 2. Heater subtype conflict check (e.g. "immersion" vs "cartridge")
  const candSubtypes = HEATER_SUBTYPES.filter((subtype) =>
    candDescSpecText.includes(subtype),
  );
  let subtypeConflict = false;
  if (criteria.heaterSubtypes.length > 0 && candSubtypes.length > 0) {
    const overlap = criteria.heaterSubtypes.some((s) =>
      candSubtypes.includes(s),
    );
    if (!overlap) {
      subtypeConflict = true;
      hasFirmConflict = true;
      score -= 450;
      conflicts.push(
        `Heater type conflict: requested ${criteria.heaterSubtypes.join("/")}, source lists ${candSubtypes.join("/")}`,
      );
    }
  }

  // 3. Manufacturer, machine, description, and specific tokens
  const matchedSpecific = new Set<string>();

  if (criteria.manufacturerTokens.length > 0) {
    const mfgMatched = criteria.manufacturerTokens.some((t) =>
      candMfgTokens.has(t),
    );
    if (mfgMatched) {
      score += 120;
      specificMatchCount += 1;
      for (const t of criteria.manufacturerTokens) matchedSpecific.add(t);
      reasons.push(`Manufacturer ${candidate.manufacturer}`);
    } else if (candidate.manufacturer) {
      hasFirmConflict = true;
      score -= 220;
      conflicts.push(
        `Manufacturer differs: requested ${criteria.manufacturerTokens.join(" ")}, source lists ${candidate.manufacturer}`,
      );
    }
  }

  if (criteria.machineTokens.length > 0) {
    const machineHits = criteria.machineTokens.filter(
      (t) => candMachineTokens.has(t) || candAllTokens.has(t),
    );
    if (machineHits.length > 0) {
      score += 90 + Math.min(machineHits.length, 3) * 40;
      specificMatchCount += machineHits.length;
      for (const t of machineHits) matchedSpecific.add(t);
      reasons.push(`Machine/application (${candidate.machine ?? machineHits.join(" ")})`);
    }
  }

  if (criteria.descriptionTokens.length > 0) {
    const descHits = criteria.descriptionTokens.filter((t) =>
      candAllTokens.has(t),
    );
    if (descHits.length > 0) {
      score += Math.min(descHits.length, 3) * 80;
      specificMatchCount += descHits.length;
      for (const t of descHits) matchedSpecific.add(t);
      reasons.push(`Matches ${descHits.join(", ")}`);
    }
  }

  const extraSpecificHits = criteria.specificTokens.filter(
    (t) => !matchedSpecific.has(t) && candAllTokens.has(t),
  );
  if (extraSpecificHits.length > 0) {
    score += Math.min(extraSpecificHits.length, 4) * 70;
    specificMatchCount += extraSpecificHits.length;
    reasons.push(`Matches ${extraSpecificHits.slice(0, 3).join(", ")}`);
  }

  // 4. Structured specs with firm vs clue distinction
  const specChecks: Array<{
    label: string;
    unit: string;
    requested: SpecConstraint | null;
    actual: number | null;
    tolerance: number;
    firmBonus: number;
    clueBonus: number;
  }> = [
    {
      label: "Voltage",
      unit: "V",
      requested: criteria.voltage,
      actual: candidate.knownSpecs.voltage,
      tolerance: 2,
      firmBonus: 110,
      clueBonus: 55,
    },
    {
      label: "Wattage",
      unit: "W",
      requested: criteria.watts,
      actual: candidate.knownSpecs.watts,
      tolerance: 5,
      firmBonus: 95,
      clueBonus: 45,
    },
    {
      label: "Length",
      unit: "in",
      requested: criteria.lengthIn,
      actual: candidate.knownSpecs.lengthIn,
      tolerance: 0.05,
      firmBonus: 110,
      clueBonus: 55,
    },
    {
      label: "Diameter",
      unit: "in",
      requested: criteria.diameterIn,
      actual: candidate.knownSpecs.diameterIn,
      tolerance: 0.02,
      firmBonus: 100,
      clueBonus: 50,
    },
  ];

  const missingRequestedLabels: string[] = [];

  for (const check of specChecks) {
    if (!check.requested) continue;
    const { value, certainty } = check.requested;
    if (check.actual === null) {
      missingRequestedLabels.push(check.label.toLowerCase());
      score -= certainty === "firm" ? 15 : 5;
      continue;
    }
    if (numbersMatch(value, check.actual, check.tolerance)) {
      specMatchCount += 1;
      specificMatchCount += 1;
      score += certainty === "firm" ? check.firmBonus : check.clueBonus;
      reasons.push(
        certainty === "clue"
          ? `${check.actual} ${check.unit} matches clue`
          : `${check.actual} ${check.unit} matches`,
      );
    } else if (certainty === "firm") {
      hasFirmConflict = true;
      score -= 400;
      conflicts.push(
        `${check.label} conflict: requested ${value} ${check.unit} (firm), source lists ${check.actual} ${check.unit}`,
      );
    } else {
      hasClueConflict = true;
      score -= 35;
      conflicts.push(
        `${check.label} differs from uncertain clue: clue was ${value} ${check.unit}, source lists ${check.actual} ${check.unit}`,
      );
    }
  }

  // Generic words ("heater") ONLY add a tiny tie-breaker when non-generic evidence exists.
  const genericHits = criteria.genericTokens.filter((t) =>
    candAllTokens.has(t),
  );
  if (genericHits.length > 0 && specificMatchCount > 0) {
    score += 5;
  }

  // 5. Qualification logic
  let qualifies = false;
  if (!criteria.hasAnyCriteria) {
    // Open-ended customer history listing
    qualifies = true;
    reasons.push(
      candidate.sourceType === "catalog"
        ? "Available catalog entry"
        : "Customer historical record",
    );
  } else if (exactPartMatch || referenceMatch) {
    qualifies = true;
  } else if (
    criteria.explicitPartNumber &&
    candidate.part &&
    !partialPartMatch
  ) {
    // An explicit part number that differs from this candidate's known part number
    // should not match purely on manufacturer or generic words.
    qualifies = false;
  } else if (subtypeConflict) {
    // A completely different heater subtype (e.g. immersion vs cartridge) should not match.
    qualifies = false;
  } else if (
    criteria.partNumbers.length > 0 &&
    specificMatchCount === 0 &&
    specMatchCount === 0
  ) {
    // An explicit part number that matched nothing else should return zero results.
    qualifies = false;
  } else if (hasFirmConflict) {
    // Surface an explicit spec conflict ONLY when there is strong non-generic evidence
    // connecting the query to this record (e.g. manufacturer + subtype or machine),
    // NEVER from a generic word like "heater" alone.
    const nonSpecSpecificEvidence = specificMatchCount - specMatchCount;
    qualifies = nonSpecSpecificEvidence >= 2;
  } else if (specificMatchCount > 0) {
    qualifies = true;
  } else if (
    genericHits.length > 0 &&
    criteria.specificTokens.length === 0 &&
    criteria.partNumbers.length === 0 &&
    !criteria.voltage &&
    !criteria.watts &&
    !criteria.lengthIn &&
    !criteria.diameterIn
  ) {
    // Purely broad query like "any heaters?" with zero conflicting or specific constraints
    qualifies = true;
    reasons.push("Broad match in customer records");
  }

  // 6. Match quality classification
  let matchQuality: SearchMatchQuality;
  if (hasFirmConflict) {
    matchQuality = "conflict";
  } else if (exactPartMatch) {
    matchQuality = "exact_part";
  } else if (hasClueConflict) {
    matchQuality = "clue_mismatch";
  } else if (!candidate.part) {
    matchQuality = "incomplete_record";
  } else if (
    specificMatchCount >= 2 &&
    missingRequestedLabels.length === 0
  ) {
    matchQuality = "strong";
  } else {
    matchQuality = "partial";
  }

  // 7. Short match explanation
  let explanation: string;
  if (hasFirmConflict) {
    explanation =
      "Not a direct replacement — " +
      conflicts[0] +
      (reasons.length ? ` (matched ${reasons.slice(0, 2).join(", ")})` : "") +
      ".";
  } else if (!candidate.part) {
    explanation =
      (reasons.length ? reasons.slice(0, 3).join(" · ") + ". " : "") +
      "Part number is not recorded on this reviewed source; check the original.";
  } else if (hasClueConflict) {
    explanation =
      (reasons.length ? reasons.slice(0, 2).join(" · ") + ". " : "") +
      conflicts[0] +
      ".";
  } else if (reasons.length > 0) {
    explanation = reasons.slice(0, 3).join(" · ") + ".";
  } else {
    explanation = "Related source in customer scope.";
  }

  return {
    candidate,
    score,
    qualifies,
    exactPartMatch,
    hasFirmConflict,
    hasClueConflict,
    conflicts,
    matchQuality,
    explanation,
  };
}

function compareEvaluated(a: EvaluatedCandidate, b: EvaluatedCandidate): number {
  // 1. Non-conflicting results strictly before firm conflicts
  if (a.hasFirmConflict !== b.hasFirmConflict) {
    return a.hasFirmConflict ? 1 : -1;
  }
  // 2. Exact part matches first
  if (a.exactPartMatch !== b.exactPartMatch) {
    return a.exactPartMatch ? -1 : 1;
  }
  // 3. History & approved quotes ahead of catalog when equally non-conflicting
  const tierA = a.candidate.sourceType === "catalog" ? 1 : 0;
  const tierB = b.candidate.sourceType === "catalog" ? 1 : 0;
  if (tierA !== tierB) return tierA - tierB;
  // 4. Higher score first
  if (a.score !== b.score) return b.score - a.score;
  // 5. Newer date first
  const dateA = a.candidate.date ?? "";
  const dateB = b.candidate.date ?? "";
  if (dateA !== dateB) return dateB.localeCompare(dateA);
  // 6. Stable tie-breakers (independent of SQLite rowid vs Postgres seq)
  const refA = a.candidate.reference ?? "";
  const refB = b.candidate.reference ?? "";
  if (refA !== refB) return refA.localeCompare(refB);
  return a.candidate.sourceId.localeCompare(b.candidate.sourceId);
}

function buildQuerySummary(input: SearchQuoteSourcesInput): string {
  const parts: string[] = [];
  if (input.partNumber) parts.push(`part ${input.partNumber}`);
  if (input.manufacturer) parts.push(input.manufacturer);
  if (input.description) parts.push(input.description);
  if (input.machine) parts.push(input.machine);
  if (input.voltage !== undefined) {
    parts.push(
      `${input.voltage} V${input.voltageCertainty === "clue" ? " (clue)" : ""}`,
    );
  }
  if (input.watts !== undefined) {
    parts.push(
      `${input.watts} W${input.wattsCertainty === "clue" ? " (clue)" : ""}`,
    );
  }
  if (input.lengthIn !== undefined) {
    parts.push(
      `${input.lengthIn} in long${input.lengthCertainty === "clue" ? " (clue)" : ""}`,
    );
  }
  if (input.diameterIn !== undefined) {
    parts.push(
      `${input.diameterIn} in dia.${input.diameterCertainty === "clue" ? " (clue)" : ""}`,
    );
  }
  if (parts.length > 0) return parts.join(" · ");
  if (input.query) return input.query;
  return "Customer history";
}

export function searchQuoteSources(
  quote: Quote,
  allRecords: RecordItem[],
  rawInput: SearchQuoteSourcesInput = {},
): SearchQuoteSourcesResult {
  const input = searchQuoteSourcesParamsSchema.parse(rawInput);
  const scope: SearchScope = input.scope ?? "history_first";
  const limit = Math.min(10, Math.max(1, input.limit ?? 6));
  const quoteAccount = resolveQuoteAccount(quote);
  const accountLabel = quoteAccount.company || quote.customer;
  const criteria = extractCriteria(
    input,
    [quoteAccount.company, quoteAccount.contactName, quote.customer]
      .filter(Boolean)
      .join(" "),
  );

  // Strictly scoped to active quote's account (company/accountId) and sample/live dataset.
  // Includes BOTH reviewed historical records and approved quote history,
  // and retains every distinct order reference and incomplete record.
  const scopedHistoryRecords = allRecords.filter(
    (record) => record.sample === quote.sample && sameAccount(quote, record),
  );

  const shortlist = matchesFor(quote, allRecords);
  const shortlistById = new Map(shortlist.map((m) => [m.id, m]));
  const shortlistByPart = new Map<string, string>();
  for (const m of shortlist) {
    const key = normalizePart(m.part);
    if (key && !shortlistByPart.has(key)) {
      shortlistByPart.set(key, m.id);
    }
  }

  const historyCandidates = scopedHistoryRecords.map(toHistoryCandidate);
  const catalogCandidates = catalog.map(toCatalogCandidate);

  const evaluatePool = (pool: NormalizedCandidate[]) =>
    pool
      .map((candidate) => evaluateCandidate(candidate, criteria))
      .filter((item) => item.qualifies)
      .sort(compareEvaluated);

  let chosen: EvaluatedCandidate[] = [];
  const searchedSources: Array<"history" | "catalog"> = [];
  let fallbackUsed = false;

  if (scope === "catalog") {
    searchedSources.push("catalog");
    chosen = evaluatePool(catalogCandidates);
  } else if (scope === "history_only") {
    searchedSources.push("history");
    chosen = evaluatePool(historyCandidates);
  } else if (scope === "all") {
    searchedSources.push("history", "catalog");
    chosen = [...evaluatePool(historyCandidates), ...evaluatePool(catalogCandidates)].sort(
      compareEvaluated,
    );
  } else {
    // history_first: check active customer's reviewed history & approved quotes first;
    // fall back to Watlow catalog only when history has no non-conflicting match.
    searchedSources.push("history");
    const historyHits = evaluatePool(historyCandidates);
    const nonConflictHistory = historyHits.filter((h) => !h.hasFirmConflict);

    if (nonConflictHistory.length > 0) {
      chosen = historyHits;
    } else {
      searchedSources.push("catalog");
      const catalogHits = evaluatePool(catalogCandidates);
      const nonConflictCatalog = catalogHits.filter((h) => !h.hasFirmConflict);

      if (nonConflictCatalog.length > 0) {
        fallbackUsed = true;
        // Include catalog fallback results (and keep any explicit history conflicts after them if present)
        chosen = [...nonConflictCatalog, ...historyHits].sort(compareEvaluated);
      } else if (historyHits.length > 0) {
        chosen = historyHits;
      } else if (catalogHits.length > 0) {
        fallbackUsed = true;
        chosen = catalogHits;
      } else {
        chosen = [];
      }
    }
  }

  const totalMatches = chosen.length;
  const bounded = chosen.slice(0, limit);
  const truncated = totalMatches > bounded.length;

  const results: SearchEvidenceItem[] = bounded.map((item) => {
    const c = item.candidate;
    const directMatch = shortlistById.get(c.sourceId);
    const partMatchId =
      directMatch?.id ??
      (c.part ? shortlistByPart.get(normalizePart(c.part)) ?? null : null);

    return {
      sourceId: c.sourceId,
      sourceType: c.sourceType,
      part: c.part,
      manufacturer: c.manufacturer,
      description: c.description,
      machine: c.machine,
      specs: c.specs,
      knownSpecs: c.knownSpecs,
      missingSpecs: c.missingSpecs,
      conflicts: item.conflicts,
      matchQuality: item.matchQuality,
      explanation: item.explanation,
      reference: c.reference,
      date: c.date,
      historicalUnitPriceCents: c.historicalUnitPriceCents,
      catalogPage: c.catalogPage,
      manufacturerUrl: c.manufacturerUrl,
      originalUrl: c.originalUrl,
      originalLabel: c.originalLabel,
      inCurrentShortlist: Boolean(partMatchId),
      shortlistMatchId: partMatchId,
    };
  });

  const dataset = quote.sample ? "sample" : "live";
  const querySummary = buildQuerySummary(input);

  let note: string;
  if (results.length === 0) {
    note =
      scope === "catalog"
        ? "No matching entries found in the Watlow catalog excerpt."
        : scope === "history_only"
          ? `No matching reviewed orders or approved quotes found for ${accountLabel} in ${dataset} records.`
          : `No matching ${dataset} records for ${accountLabel} or Watlow catalog entries were found.`;
  } else if (fallbackUsed) {
    note = `No non-conflicting ${dataset} history matched ${accountLabel}; showing Watlow catalog fallback. Verify specifications before confirming.`;
  } else if (scope === "catalog") {
    note =
      "Watlow catalog excerpt results. Verify specifications and current supplier cost before quoting.";
  } else {
    const anyHistoricalPrice = results.some(
      (r) => r.historicalUnitPriceCents !== null,
    );
    note = anyHistoricalPrice
      ? "Read-only evidence from customer history. Historical prices are reference only and do not set the current quote price."
      : "Read-only evidence from customer history. Verify missing details against the original document.";
  }

  return {
    ok: true,
    status: results.length > 0 ? "matches" : "no_matches",
    quoteId: quote.id,
    customer: accountLabel,
    dataset,
    scopeRequested: scope,
    searchedSources,
    fallbackUsed,
    totalMatches,
    truncated,
    querySummary,
    results,
    note,
  };
}

export function formatSearchEvidenceText(item: SearchEvidenceItem): string {
  const parts: string[] = [
    item.originalLabel,
    item.part ?? "Part number unlisted",
  ];
  if (item.historicalUnitPriceCents !== null) {
    parts.push(`historical price ${money(item.historicalUnitPriceCents)} (ref)`);
  }
  if (item.conflicts.length > 0) {
    parts.push(item.conflicts[0]);
  }
  return parts.join(" — ");
}

export function parseSearchResult(
  raw: string | undefined,
): SearchQuoteSourcesResult | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("Error:")) {
    return {
      ok: false,
      status: "error",
      error: trimmed.replace(/^Error:\s*/i, "") || "Source search failed.",
    };
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return {
        ok: false,
        status: "error",
        error: "Source search returned an unreadable response.",
      };
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.ok === false || obj.status === "error") {
      return {
        ok: false,
        status: "error",
        error:
          typeof obj.error === "string" && obj.error.trim()
            ? obj.error
            : "Source search could not be completed.",
      };
    }
    if (
      obj.ok === true &&
      (obj.status === "matches" || obj.status === "no_matches") &&
      Array.isArray(obj.results)
    ) {
      return parsed as SearchQuoteSourcesSuccess;
    }
    return {
      ok: false,
      status: "error",
      error: "Source search returned an unexpected format.",
    };
  } catch {
    return {
      ok: false,
      status: "error",
      error: "Source search returned an unreadable response.",
    };
  }
}
