// Pure quantity & numeric extraction validator (shared between lib/extract.ts and tests).

export type QuantityReviewStatus = "confirmed" | "ambiguous" | "missing";

export type QuantityReviewResult = {
  value: string;
  status: QuantityReviewStatus;
  reviewNote: string;
};

const MIN_QUANTITY = 1;
const MAX_QUANTITY = 10000;

const ONES: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const WORD_UNIT_PATTERN =
  "(?:(?:a\\s+)?dozen|" +
  "(?:one|two|three|four|five|six|seven|eight|nine|ten)\\s+thousand(?:(?:\\s+and)?\\s+(?:one|two|three|four|five|six|seven|eight|nine)\\s+hundred)?|" +
  "(?:one|two|three|four|five|six|seven|eight|nine)\\s+hundred(?:(?:\\s+and)?\\s+(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|one|two|three|four|five|six|seven|eight|nine))?|" +
  "(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|" +
  "nineteen|eighteen|seventeen|sixteen|fifteen|fourteen|thirteen|twelve|eleven|ten|nine|eight|seven|six|five|four|three|two|one)";

const DIGIT_COUNT_PATTERN = "(?:[1-9]\\d{0,2}(?:,\\d{3})+|[1-9]\\d{0,5})";

const COUNT_TOKEN_PATTERN = `(?:${DIGIT_COUNT_PATTERN}|${WORD_UNIT_PATTERN})`;

const ITEM_NOUN_PATTERN =
  "(?:<PART>|heaters?|cartridges?|firerods?|transmitters?|transducers?|sensors?|thermocouples?|rtds?|controllers?|controls?|elements?|coils?|bands?|strips?|probes?|switches?|relays?|thermowells?|assembl(?:y|ies)|units?|pieces?|pcs?|ea|each|items?|parts?|replacements?|spares?|sets?|kits?|gauges?|gages?|valves?|pumps?|motors?|drives?|modules?|meters?|monitors?|cables?|leads?|connectors?|fittings?|adapters?|plugs?|jacks?|blocks?|tubes?|rods?|plates?|blankets?|jackets?|nozzles?|runners?|manifolds?|tips?)";

// Modifier tokens allowed between a count and the item noun (e.g. "three Watlow <PART> cartridge heaters").
const ITEM_MODIFIER_TOKEN =
  "(?:<PART>|<SPEC>|of|the|more|additional|extra|new|replacement|spare|same|identical|matching|standard|custom|electric|industrial|melt|pressure|temperature|cartridge|band|strip|tubular|immersion|coil|radiant|duct|circulation|silicone|ceramic|mineral|insulated|high|low|watt|density|bayonet|type|watlow|firerod|mpi|chromalox|tempco|omega|dynisco|gefran|honeywell|eurotherm|fenwal|tutco|durex|dalton|backer|vulcan|hotwatt|ogden|pyromation|[a-z]{1,4})";

function normalizeDigits(value: string): string {
  return value.replaceAll(",", "");
}

export function parseCountToken(raw: string): number | null {
  const clean = raw
    .trim()
    .replace(/^\{\s*([^{}]+)\s*\}$/, "$1")
    .trim()
    .toLowerCase();
  if (!clean) return null;

  if (/^(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)$/.test(clean)) {
    const n = Number.parseInt(normalizeDigits(clean), 10);
    return Number.isInteger(n) && n >= MIN_QUANTITY && n <= MAX_QUANTITY
      ? n
      : null;
  }

  if (clean === "dozen" || clean === "a dozen") return 12;

  const words = clean.replace(/-/g, " ").split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;

  let total = 0;
  let current = 0;
  for (const w of words) {
    if (w === "and") continue;
    if (w in ONES) {
      current += ONES[w];
    } else if (w in TENS) {
      current += TENS[w];
    } else if (w === "hundred") {
      if (current === 0) current = 1;
      current *= 100;
    } else if (w === "thousand") {
      if (current === 0) current = 1;
      total += current * 1000;
      current = 0;
    } else {
      return null;
    }
  }
  const result = total + current;
  return Number.isInteger(result) &&
    result >= MIN_QUANTITY &&
    result <= MAX_QUANTITY
    ? result
    : null;
}

function parseRawInteger(raw: string): number | null {
  const clean = raw.trim().toLowerCase();
  if (/^\d[\d,]*$/.test(clean)) {
    const n = Number.parseInt(normalizeDigits(clean), 10);
    return Number.isFinite(n) ? n : null;
  }
  return parseCountToken(clean);
}

/**
 * Replaces non-quantity numeric tokens (dates, phone numbers, prices, specs/dimensions,
 * part numbers, machine/press numbers, time intervals, decimals) with semantic placeholders
 * so natural-language quantity extraction never confuses them for a requested item count.
 */
export function maskNonQuantityNumbers(source: string): string {
  let text = source;

  // 1. ISO dates, slash dates, times
  text = text.replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, " <DATE> ");
  text = text.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " <DATE> ");
  text = text.replace(/\b\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?\b/gi, " <TIME> ");

  // 2. Phone numbers
  text = text.replace(
    /(?<!\w)(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?!\w)/g,
    " <PHONE> ",
  );

  // 3. Currency / prices
  text = text.replace(
    /(?:USD[ \t]*)?\$\s*\d[\d,]*(?:\.\d{1,2})?/gi,
    " <PRICE> ",
  );

  // 4. Fractional dimensions (e.g. "3/8 in", "3/8-inch", '3/8"')
  text = text.replace(
    /(?<![A-Za-z0-9/.-])\d+\s*\/\s*\d+\s*(?:"|''|-?\s*(?:inch(?:es)?|in\.?|mm|cm|ft|feet))(?![A-Za-z0-9/.-])/gi,
    " <SPEC> ",
  );

  // 5. Dimension or electrical spec ranges with units (e.g. "4-6 in", "4-inch or 6-inch", "4-20 mA")
  text = text.replace(
    /(?<![A-Za-z0-9/.-])\d+(?:\.\d+)?\s*(?:-|–|—|to|or)\s*\d+(?:\.\d+)?\s*(?:"|'|°[fc]?|-?\s*(?:inch(?:es)?|in\.?|mm|cm|ft|feet|v(?:ac|dc)?|volts?|w|watts?|kw|amps?|ma|ohms?|psi|bar|hz|deg(?:rees?)?|lbs?|kg|oz|ga(?:uge)?|awg))(?![A-Za-z0-9/.-])/gi,
    " <SPEC> ",
  );

  // 6. Single measurements & electrical specs (e.g. "240 V", "250 W", "4-inch", "6 in", "0.375 in", "152.4 mm")
  text = text.replace(
    /(?<![A-Za-z0-9/.-])\d+(?:\.\d+)?\s*(?:"|'|°[fc]?|-?\s*(?:inch(?:es)?|in\.?|mm|cm|ft|feet|v(?:ac|dc)?|volts?|w|watts?|kw|amps?|ma|ohms?|psi|bar|hz|deg(?:rees?)?|lbs?|kg|oz|ga(?:uge)?|awg))(?![A-Za-z0-9/.-])/gi,
    " <SPEC> ",
  );

  // 7. Hyphenated word-number specs (e.g. "four-inch", "six-inch", "three-phase")
  text = text.replace(
    /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s*-\s*(?:inch(?:es)?|foot|feet|volt|watt|wire|lead|phase|zone|pin)\b/gi,
    " <SPEC> ",
  );

  // 8. Time durations (e.g. "2 weeks", "3 business days", "two years")
  text = text.replace(
    new RegExp(
      `\\b${COUNT_TOKEN_PATTERN}\\s+(?:business\\s+|working\\s+)?(?:days?|weeks?|months?|years?|hours?|hrs?|minutes?|mins?|seconds?|secs?)\\b`,
      "gi",
    ),
    " <TIME> ",
  );

  // 9. Hyphenated/slashed alphanumeric part numbers & IDs (e.g. G4A87-L12, PT4625-5M-6/18-MPI, NLM-1041)
  text = text.replace(
    /(?<![A-Za-z0-9/.-])(?=[A-Za-z0-9/.-]*[A-Za-z])(?=[A-Za-z0-9/.-]*\d)[A-Za-z0-9]+(?:[-/][A-Za-z0-9]+)+(?![A-Za-z0-9/.-])/g,
    " <PART> ",
  );

  // 10. Single-token alphanumeric model/part codes starting with letters (e.g. G4A87, PT4625, L12)
  text = text.replace(
    /(?<![A-Za-z0-9/.-])[A-Za-z]{1,6}\d[A-Za-z0-9]*(?![A-Za-z0-9/.-])/g,
    " <PART> ",
  );

  // 11. Machine, equipment, station, zone, line, or reference numbers (noun BEFORE number)
  text = text.replace(
    /\b(?:press|machine|line|zone|station|extruder|mold|molder|barrel|die|head|tank|oven|furnace|kiln|bath|bay|cell|bench|shop|plant|building|bldg|floor|room|bin|rack|shelf|channel|ch|port|slot|stage|step|phase|circuit|breaker|panel|cabinet|rev|revision|version|ver|no\.?|num(?:ber)?|po|p\.o\.|invoice|inv|ref|reference|ticket|case|job|batch|lot|serial|s\/n|model|type|size|class|series|grade|part|item|sku|cat(?:alog)?|page|pg\.?|fig(?:ure)?|table|col(?:umn)?|row|ext(?:ension)?)\s*(?:#|no\.?|number)?\s*\d+(?:[.-]\d+)*\b/gi,
    " <EQUIP> ",
  );
  text = text.replace(
    /\b(?:order|quote)\s*(?:#|no\.?|number)\s*\d+(?:[.-]\d+)*\b/gi,
    " <EQUIP> ",
  );
  text = text.replace(/(?<!\w)#\d+(?:[.-]\d+)*\b/g, " <EQUIP> ");

  // 12. Decimal numbers (not valid integer item counts)
  text = text.replace(/(?<![\w.])\d+\.\d+(?![\w.])/g, " <DEC> ");

  return text;
}

function collectLabeledAndTableCandidates(
  field: "quantity" | "lastPrice",
  source: string,
): { candidates: Set<string>; sawOutOfRange: boolean } {
  const integer = field === "quantity";
  const number = integer
    ? "(?:[1-9]\\d{0,2}(?:,\\d{3})+|[1-9]\\d*|0)"
    : "(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?";
  const label = integer
    ? "(?:qty\\.?|quantity)"
    : "(?:unit price|price each|quoted unit price)";
  const prefix = integer ? "" : "(?:USD[ \\t]*)?\\$?[ \\t]*";

  const candidates = new Set<string>();
  let sawOutOfRange = false;

  const addCandidate = (rawVal: string) => {
    if (!integer) {
      candidates.add(normalizeDigits(rawVal));
      return;
    }
    const parsed = parseCountToken(rawVal);
    if (parsed !== null) {
      candidates.add(String(parsed));
    } else {
      sawOutOfRange = true;
    }
  };

  // Standalone line labeled quantity / price (preserves original OCR & paper-record rules)
  const standaloneLabeled = new RegExp(
    "^\\s*" +
      label +
      "[ \\t]*[:=]?[ \\t]*(?:\\r?\\n[ \\t]*)?" +
      prefix +
      "(" +
      (integer ? `(?:${number}|${WORD_UNIT_PATTERN})` : number) +
      ")[ \\t]*$",
    "gim",
  );
  for (const m of source.matchAll(standaloneLabeled)) {
    addCandidate(m[1]);
  }

  // Inline labeled quantity in phone/email notes (e.g. "Qty: 3", "(qty 3)", "quantity = three"),
  // guarded against trailing range words like "Qty: 2 or 3".
  if (integer && candidates.size === 0) {
    const inlineLabeled = new RegExp(
      `\\b(?:qty\\.?|quantity)[ \\t]*[:=]?[ \\t]*(${number}|${WORD_UNIT_PATTERN})(?![ \\t]*(?:or|to|-|–|—)[ \\t]*(?:${number}|${WORD_UNIT_PATTERN}))\\b`,
      "gi",
    );
    for (const m of source.matchAll(inlineLabeled)) {
      addCandidate(m[1]);
    }
  }

  // OCR keeps adjacent column headings and values on separate lines.
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const [index, header] of lines.entries()) {
    const headings = /\b(?:qty|quantity|unit price|line total|amount)\b/gi;
    const columns = header.toLowerCase().match(headings) ?? [];
    if (columns.length < 2 || header.replace(headings, "").trim()) continue;
    const column = columns.findIndex((name) =>
      integer ? name === "qty" || name === "quantity" : name === "unit price",
    );
    if (column < 0) continue;
    for (let i = index + 1; i < lines.length; i++) {
      const cells = lines[i].split(/\s+/);
      if (
        cells.length !== columns.length ||
        !cells.every((cell) => /^\$?\d[\d,]*(?:\.\d+)?$/.test(cell))
      ) {
        break;
      }
      const amount = cells[column].match(
        new RegExp("^" + prefix + "(" + number + ")$", "i"),
      );
      if (amount) addCandidate(amount[1]);
    }
  }

  return { candidates, sawOutOfRange };
}

function detectAmbiguousCountPhrase(maskedSource: string): string | null {
  // Ranges / alternatives followed by an item noun or preceded by a request verb:
  // e.g. "two or three heaters", "2 or 3 Watlow <PART> heaters", "2-3 units", "2 to 3 heaters"
  const rangeBeforeItem = new RegExp(
    `\\b(${COUNT_TOKEN_PATTERN})\\s*(?:or|to|-|–|—)\\s*(${COUNT_TOKEN_PATTERN})\\s+(?:${ITEM_MODIFIER_TOKEN}\\s+){0,5}${ITEM_NOUN_PATTERN}\\b`,
    "i",
  );
  const m1 = maskedSource.match(rangeBeforeItem);
  if (m1) return m1[0].replace(/<(?:PART|SPEC)>/g, "").replace(/\s+/g, " ").trim();

  const verbRange = new RegExp(
    `\\b(?:need|needs|want|wants|quote|quoting|order|ordering|looking\\s+for|qty\\.?|quantity)\\s*[:=]?\\s*(?:between\\s+|either\\s+)?(${COUNT_TOKEN_PATTERN})\\s*(?:or|to|-|–|—)\\s*(${COUNT_TOKEN_PATTERN})\\b`,
    "i",
  );
  const m2 = maskedSource.match(verbRange);
  if (m2) return m2[0].trim();

  return null;
}

function extractNaturalLanguageQuantities(maskedSource: string): {
  values: Set<number>;
  sawOutOfRange: boolean;
} {
  const values = new Set<number>();
  let sawOutOfRange = false;

  const record = (raw: string) => {
    const valid = parseCountToken(raw);
    if (valid !== null) {
      values.add(valid);
    } else {
      const rawInt = parseRawInteger(raw);
      if (rawInt !== null && (rawInt < MIN_QUANTITY || rawInt > MAX_QUANTITY)) {
        sawOutOfRange = true;
      }
    }
  };

  // Pattern A: Multiplier notation ("3x Watlow <PART>", "3 x cartridge heaters")
  const multiplierRe = new RegExp(
    `(?<!\\w)(\\d{1,6})\\s*x\\s+(?:${ITEM_MODIFIER_TOKEN}\\s+){0,5}${ITEM_NOUN_PATTERN}`,
    "gi",
  );
  for (const m of maskedSource.matchAll(multiplierRe)) {
    record(m[1]);
  }

  // Pattern B: Count followed by optional modifiers and an item noun / <PART>
  // e.g. "three Watlow <PART> cartridge heaters", "3 Watlow <PART> cartridge heaters", "one heater", "2 MPI melt pressure transmitters"
  const countBeforeItemRe = new RegExp(
    `(?<![A-Za-z0-9-])(${COUNT_TOKEN_PATTERN})\\s+(?:${ITEM_MODIFIER_TOKEN}\\s+){0,5}${ITEM_NOUN_PATTERN}(?![A-Za-z0-9])`,
    "gi",
  );
  for (const m of maskedSource.matchAll(countBeforeItemRe)) {
    // Skip pronoun phrasing like "the 6-inch one" — already excluded because an item noun must follow,
    // and also guard against "another one" / "each one" where "one" is not a count.
    const startIdx = m.index ?? 0;
    const prefixSlice = maskedSource.slice(Math.max(0, startIdx - 16), startIdx);
    if (
      m[1].toLowerCase() === "one" &&
      /\b(?:the|this|that|which|each|every|another|no|any)\s+$/i.test(
        prefixSlice,
      )
    ) {
      continue;
    }
    record(m[1]);
  }

  // Pattern C: Request verb + count + "more" (e.g. "need 2 more", "quote me two more")
  const verbCountMoreRe = new RegExp(
    `\\b(?:need|needs|want|wants|quote(?:\\s+me)?|order|ordering|buy|save)\\s+(${COUNT_TOKEN_PATTERN})\\s+more\\b`,
    "gi",
  );
  for (const m of maskedSource.matchAll(verbCountMoreRe)) {
    record(m[1]);
  }

  return { values, sawOutOfRange };
}

function sourceHasStandaloneCount(maskedSource: string, target: number): boolean {
  const digitTokens =
    maskedSource.match(/(?<![\w.])(?:\d{1,3}(?:,\d{3})+|\d+)(?![\w.])/g) ?? [];
  if (
    digitTokens.some(
      (token) => Number.parseInt(normalizeDigits(token), 10) === target,
    )
  ) {
    return true;
  }
  const wordTokens =
    maskedSource.match(new RegExp(`\\b${WORD_UNIT_PATTERN}\\b`, "gi")) ?? [];
  return wordTokens.some((token) => parseCountToken(token) === target);
}

/**
 * Authoritatively validates and resolves an extracted requested item quantity.
 * - Explicit, unambiguous source counts (labeled, table column, or natural-language digits/words)
 *   override blank or incorrect model proposals.
 * - Ambiguous phrases ("two or three heaters") or conflicting counts return "" with status="ambiguous".
 * - Distractors (part numbers, machine/press numbers, voltage, wattage, dimensions, dates, prices)
 *   never become the requested count.
 * - Enforces integer range 1..10,000.
 */
export function reviewExtractedQuantity(
  proposed: string,
  source: string,
): QuantityReviewResult {
  const trimmedSource = source.trim();

  if (trimmedSource) {
    const masked = maskNonQuantityNumbers(trimmedSource);

    // 1. Explicit ambiguity (e.g. "two or three heaters", "2-3 units") always requires owner review.
    const ambiguousPhrase = detectAmbiguousCountPhrase(masked);
    if (ambiguousPhrase) {
      return {
        value: "",
        status: "ambiguous",
        reviewNote: `Quantity is ambiguous in the request (“${ambiguousPhrase}”) — confirm the count before creating the quote.`,
      };
    }

    // 2. Labeled quantities ("Qty 3") and scanned table columns (authoritative for paper records & labeled notes).
    const labeled = collectLabeledAndTableCandidates("quantity", trimmedSource);
    if (labeled.candidates.size > 1 || labeled.sawOutOfRange) {
      return {
        value: "",
        status: "ambiguous",
        reviewNote:
          "Conflicting or out-of-range quantities were found in the source — confirm Quantity before creating the quote.",
      };
    }
    if (labeled.candidates.size === 1) {
      return {
        value: [...labeled.candidates][0],
        status: "confirmed",
        reviewNote: "",
      };
    }

    // 3. Explicit natural-language count of requested items (authoritative over blank/wrong model proposals).
    const natural = extractNaturalLanguageQuantities(masked);
    if (natural.sawOutOfRange || natural.values.size > 1) {
      return {
        value: "",
        status: "ambiguous",
        reviewNote:
          "Multiple or out-of-range quantities were mentioned in the request — confirm Quantity before creating the quote.",
      };
    }
    if (natural.values.size === 1) {
      return {
        value: String([...natural.values][0]),
        status: "confirmed",
        reviewNote: "",
      };
    }

    // 4. Fallback: only accept a model-proposed count (1..10,000) if that exact count
    // appears as a standalone non-distractor number/word in the masked source.
    const proposedCount = parseCountToken(proposed);
    if (proposedCount !== null && sourceHasStandaloneCount(masked, proposedCount)) {
      return {
        value: String(proposedCount),
        status: "confirmed",
        reviewNote: "",
      };
    }

    return {
      value: "",
      status: "missing",
      reviewNote:
        "No requested quantity was found in the notes — review Quantity before creating the quote.",
    };
  }

  // No text evidence available (e.g. multimodal image without local text transcription):
  // still normalize word/digit proposal and enforce the 1..10,000 integer range.
  const proposedCount = parseCountToken(proposed);
  if (proposedCount !== null) {
    return {
      value: String(proposedCount),
      status: "confirmed",
      reviewNote: "",
    };
  }
  return {
    value: "",
    status: "missing",
    reviewNote:
      "Quantity could not be confirmed automatically — review Quantity before creating the quote.",
  };
}

// A handwritten order can contain quantities, dimensions and several different prices.
// Prefer a uniquely labeled source value and leave conflicting or unsupported numbers blank.
export function reviewedNumber(
  field: "quantity" | "lastPrice",
  proposed: string,
  source: string,
): string {
  if (field === "quantity") {
    return reviewExtractedQuantity(proposed, source).value;
  }

  const number = "(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?";
  const prefix = "(?:USD[ \\t]*)?\\$?[ \\t]*";

  const { candidates } = collectLabeledAndTableCandidates("lastPrice", source);
  if (candidates.size) {
    return candidates.size === 1 ? [...candidates][0] : "";
  }

  const clean = proposed
    .trim()
    .replace(/^\{\s*([^{}]+)\s*\}$/, "$1")
    .trim();
  const value = clean.match(new RegExp("^" + prefix + "(" + number + ")$", "i"));
  if (!value) return "";
  const literal = normalizeDigits(value[1]);
  if (!source) return literal;
  const numericTokens =
    source.match(/(?<![\w.])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\w.])/g) ??
    [];
  return numericTokens.some(
    (token) => Number(normalizeDigits(token)) === Number(literal),
  )
    ? literal
    : "";
}
