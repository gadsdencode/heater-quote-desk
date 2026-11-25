export type MeasurementUnit = "in" | "mm";

export type MeasurementProvenance =
  | "customer_provided"
  | "customer_confirmed"
  | "customer_uncertain"
  | "ocr_suggested"
  | "unknown";

export type StructuredMeasurement = {
  /** Parsed numeric value in `unit`, or null when unknown or non-numeric. */
  numericValue: number | null;
  /** Explicit unit ("in" | "mm"), or null for unknown / legacy unverified values. */
  unit: MeasurementUnit | null;
  /** Original raw text when non-numeric or preserved verbatim. */
  raw?: string;
  provenance: MeasurementProvenance;
  note?: string;
};

export type TrackedMeasurementLike = {
  value: string;
  provenance: MeasurementProvenance;
  note?: string;
  unit?: MeasurementUnit | null;
  numericValue?: number | null;
};

export function parseFractionOrDecimal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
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

export function formatNumberClean(value: number): string {
  if (!Number.isFinite(value)) return "";
  const rounded = Number(value.toFixed(4));
  return String(rounded);
}

const UNKNOWN_TEXT =
  /^(?:unknown|not\s+sure|i['’]?m\s+not\s+sure|unsure|n\/a|none)$/i;

const NUMBER_TOKEN = String.raw`(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:\.\d+)?)`;

const INCH_PATTERN = new RegExp(
  `^${NUMBER_TOKEN}\\s*(?:(?:"|”|″|-?inch(?:es)?|-?in\\.?)(?:\\s+(?:in\\.?|inch(?:es)?|long|dia\\.?|diameter|o\\.?d\\.?))*)$`,
  "i",
);

const MM_PATTERN = new RegExp(
  `^${NUMBER_TOKEN}\\s*(?:(?:-?millimet(?:er|re)s?|-?mm\\.?)(?:\\s+(?:mm\\.?|millimet(?:er|re)s?|long|dia\\.?|diameter|o\\.?d\\.?))*)$`,
  "i",
);

const BARE_NUMBER_PATTERN = new RegExp(`^${NUMBER_TOKEN}$`);

export type ParsedMeasurementText = {
  numericValue: number | null;
  unit: MeasurementUnit | null;
  explicitUnit: boolean;
  isUnknown: boolean;
  raw: string;
};

/**
 * Parses a measurement string into numeric value and unit.
 * Explicit units in the text ("6 in", "152.4 mm", '3/8"') always win over
 * `fallbackUnit` and collapse accidental duplicated units ("6 in in" -> 6 in).
 * Bare numbers adopt `fallbackUnit` if provided, or remain unit=null otherwise.
 */
export function parseMeasurementText(
  rawInput: string,
  fallbackUnit: MeasurementUnit | null = null,
): ParsedMeasurementText {
  const trimmed = rawInput.trim();
  if (!trimmed || UNKNOWN_TEXT.test(trimmed)) {
    return {
      numericValue: null,
      unit: null,
      explicitUnit: false,
      isUnknown: true,
      raw: trimmed,
    };
  }

  // Strip a trailing "(unit unverified)" marker if re-parsing formatted output.
  const withoutUnverified = trimmed
    .replace(/\s*\(unit unverified\)\s*$/i, "")
    .trim();

  const inchMatch = withoutUnverified.match(INCH_PATTERN);
  if (inchMatch) {
    const num = parseFractionOrDecimal(inchMatch[1]);
    if (num !== null) {
      return {
        numericValue: num,
        unit: "in",
        explicitUnit: true,
        isUnknown: false,
        raw: trimmed,
      };
    }
  }

  const mmMatch = withoutUnverified.match(MM_PATTERN);
  if (mmMatch) {
    const num = parseFractionOrDecimal(mmMatch[1]);
    if (num !== null) {
      return {
        numericValue: num,
        unit: "mm",
        explicitUnit: true,
        isUnknown: false,
        raw: trimmed,
      };
    }
  }

  const bareMatch = withoutUnverified.match(BARE_NUMBER_PATTERN);
  if (bareMatch) {
    const num = parseFractionOrDecimal(bareMatch[1]);
    if (num !== null) {
      return {
        numericValue: num,
        unit: fallbackUnit,
        explicitUnit: false,
        isUnknown: false,
        raw: trimmed,
      };
    }
  }

  return {
    numericValue: null,
    unit: null,
    explicitUnit: false,
    isUnknown: false,
    raw: trimmed,
  };
}

/**
 * Formats a measurement consistently across forms, summary rail, review,
 * receipt, owner quote evidence, and owner Copilot context.
 */
export function formatMeasurement(
  input: StructuredMeasurement | TrackedMeasurementLike | null | undefined,
  options?: {
    fallbackUnit?: MeasurementUnit | null;
    unknownLabel?: string;
  },
): string {
  if (!input) return "";
  const unknownLabel = options?.unknownLabel ?? "Unknown";
  if (input.provenance === "unknown") return unknownLabel;

  // Determine whether this is a TrackedMeasurementLike (has `value` string) or StructuredMeasurement.
  if ("value" in input) {
    const rawVal = input.value.trim();
    if (!rawVal || UNKNOWN_TEXT.test(rawVal)) return unknownLabel;

    // Explicit unit in the text always takes precedence.
    const parsedExplicit = parseMeasurementText(rawVal, null);
    if (parsedExplicit.explicitUnit && parsedExplicit.numericValue !== null) {
      return `${formatNumberClean(parsedExplicit.numericValue)} ${parsedExplicit.unit}`;
    }

    // Explicit stored unit on the field takes precedence over fallbackUnit.
    if (input.unit === "in" || input.unit === "mm") {
      const num =
        typeof input.numericValue === "number" &&
        Number.isFinite(input.numericValue)
          ? input.numericValue
          : parsedExplicit.numericValue;
      if (num !== null) {
        return `${formatNumberClean(num)} ${input.unit}`;
      }
      return rawVal;
    }

    // Explicitly null unit means unverified legacy bare number — never guess.
    if (input.unit === null) {
      const num =
        typeof input.numericValue === "number" &&
        Number.isFinite(input.numericValue)
          ? input.numericValue
          : parsedExplicit.numericValue;
      if (num !== null) {
        return `${formatNumberClean(num)} (unit unverified)`;
      }
      return rawVal;
    }

    // Legacy field without stored `unit`: apply fallbackUnit only if provided and reliable.
    const parsedWithFallback = parseMeasurementText(
      rawVal,
      options?.fallbackUnit ?? null,
    );
    if (parsedWithFallback.numericValue !== null) {
      if (parsedWithFallback.unit) {
        return `${formatNumberClean(parsedWithFallback.numericValue)} ${parsedWithFallback.unit}`;
      }
      return `${formatNumberClean(parsedWithFallback.numericValue)} (unit unverified)`;
    }
    return rawVal;
  }

  // StructuredMeasurement path
  if (input.numericValue !== null && Number.isFinite(input.numericValue)) {
    if (input.unit === "in" || input.unit === "mm") {
      return `${formatNumberClean(input.numericValue)} ${input.unit}`;
    }
    return `${formatNumberClean(input.numericValue)} (unit unverified)`;
  }
  const fallbackRaw = input.raw?.trim() || "";
  if (!fallbackRaw || UNKNOWN_TEXT.test(fallbackRaw)) return unknownLabel;
  return fallbackRaw;
}

/**
 * Normalizes an incoming tracked measurement field (length or diameter) into a
 * canonical TrackedField with unambiguous value, numericValue, and unit.
 * Never duplicates units ("6 in" -> "6 in"), never overwrites an explicit unit
 * with `fallbackUnit`, and preserves provenance verbatim.
 */
export function normalizeTrackedMeasurement<T extends TrackedMeasurementLike>(
  field: T,
  fallbackUnit: MeasurementUnit | null,
): T & { unit: MeasurementUnit | null; numericValue: number | null } {
  const notePart = field.note?.trim() ? { note: field.note.trim() } : {};
  if (field.provenance === "unknown") {
    return {
      ...field,
      value: "Unknown",
      numericValue: null,
      unit: null,
      provenance: "unknown",
      ...notePart,
    };
  }

  const rawText = field.value.trim();
  const parsedExplicit = parseMeasurementText(rawText, null);

  if (parsedExplicit.isUnknown) {
    return {
      ...field,
      value: "Unknown",
      numericValue: null,
      unit: null,
      provenance: "unknown",
      ...notePart,
    };
  }

  // 1. Explicit unit inside the text always wins (e.g. "6 in" stays "6 in" even if form is mm).
  if (parsedExplicit.explicitUnit && parsedExplicit.numericValue !== null) {
    return {
      ...field,
      value: `${formatNumberClean(parsedExplicit.numericValue)} ${parsedExplicit.unit}`,
      numericValue: parsedExplicit.numericValue,
      unit: parsedExplicit.unit,
      ...notePart,
    };
  }

  // 2. Explicit stored unit on the patch (e.g. from catalog click or unit-locked field).
  if (field.unit === "in" || field.unit === "mm") {
    const num =
      parsedExplicit.numericValue ??
      (typeof field.numericValue === "number" &&
      Number.isFinite(field.numericValue)
        ? field.numericValue
        : null);
    return {
      ...field,
      value: num !== null ? `${formatNumberClean(num)} ${field.unit}` : rawText,
      numericValue: num,
      unit: field.unit,
      ...notePart,
    };
  }

  // 3. Explicitly unverified unit (unit === null) stays null — never guess.
  if (field.unit === null) {
    const num =
      parsedExplicit.numericValue ??
      (typeof field.numericValue === "number" &&
      Number.isFinite(field.numericValue)
        ? field.numericValue
        : null);
    return {
      ...field,
      value:
        num !== null ? `${formatNumberClean(num)} (unit unverified)` : rawText,
      numericValue: num,
      unit: null,
      ...notePart,
    };
  }

  // 4. Bare number with no unit specified yet -> attach fallbackUnit if available.
  if (parsedExplicit.numericValue !== null) {
    if (fallbackUnit === "in" || fallbackUnit === "mm") {
      return {
        ...field,
        value: `${formatNumberClean(parsedExplicit.numericValue)} ${fallbackUnit}`,
        numericValue: parsedExplicit.numericValue,
        unit: fallbackUnit,
        ...notePart,
      };
    }
    return {
      ...field,
      value: `${formatNumberClean(parsedExplicit.numericValue)} (unit unverified)`,
      numericValue: parsedExplicit.numericValue,
      unit: null,
      ...notePart,
    };
  }

  // 5. Non-numeric descriptive text.
  return {
    ...field,
    value: rawText,
    numericValue: null,
    unit: null,
    ...notePart,
  };
}

/**
 * Converts a tracked field (current or legacy) to a StructuredMeasurement.
 */
export function toStructuredMeasurement(
  field: TrackedMeasurementLike | null | undefined,
  legacyFallbackUnit: MeasurementUnit | null = null,
): StructuredMeasurement | null {
  if (!field) return null;
  if (field.provenance === "unknown") {
    return {
      numericValue: null,
      unit: null,
      raw: "Unknown",
      provenance: "unknown",
      ...(field.note?.trim() ? { note: field.note.trim() } : {}),
    };
  }
  const normalized = normalizeTrackedMeasurement(
    field,
    field.unit === null ? null : legacyFallbackUnit,
  );
  return {
    numericValue: normalized.numericValue,
    unit: normalized.unit,
    ...(normalized.numericValue === null ? { raw: normalized.value } : {}),
    provenance: normalized.provenance,
    ...(normalized.note?.trim() ? { note: normalized.note.trim() } : {}),
  };
}

/**
 * Converts a measurement to inches when its unit is known.
 * Never guesses for unit=null and never changes provenance/certainty.
 */
export function measurementToInches(
  input: StructuredMeasurement | TrackedMeasurementLike | null | undefined,
): number | null {
  if (!input || input.provenance === "unknown") return null;
  if ("value" in input) {
    const structured = toStructuredMeasurement(input, null);
    return structured ? measurementToInches(structured) : null;
  }
  if (input.numericValue === null || !Number.isFinite(input.numericValue)) {
    return null;
  }
  if (input.unit === "in") return input.numericValue;
  if (input.unit === "mm") {
    return Number((input.numericValue / 25.4).toFixed(4));
  }
  return null;
}

/**
 * Converts a StructuredMeasurement between "in" and "mm" while strictly
 * preserving provenance (a unit conversion never increases certainty).
 */
export function convertMeasurement(
  m: StructuredMeasurement,
  targetUnit: MeasurementUnit,
): StructuredMeasurement {
  if (
    m.provenance === "unknown" ||
    m.numericValue === null ||
    m.unit === null ||
    m.unit === targetUnit
  ) {
    return { ...m };
  }
  const converted =
    m.unit === "in" && targetUnit === "mm"
      ? Number((m.numericValue * 25.4).toFixed(4))
      : Number((m.numericValue / 25.4).toFixed(4));
  return {
    ...m,
    numericValue: converted,
    unit: targetUnit,
  };
}

/**
 * Extracts a Length or Diameter measurement from a legacy quote's plain-text
 * `evidence` block. Never guesses a unit for bare numbers — marks unit=null
 * so it displays "unit unverified" unless recovered from a reliable linked draft.
 */
export function parseLegacyEvidenceMeasurement(
  evidence: string | undefined,
  label: "Length" | "Diameter",
): StructuredMeasurement | null {
  if (!evidence) return null;
  const regex = new RegExp(`^${label}:\\s*(.+)$`, "im");
  const match = evidence.match(regex);
  if (!match) return null;
  const line = match[1].trim();
  if (!line) return null;

  let provenance: MeasurementProvenance = "customer_provided";
  let valuePart = line;
  const parenMatch = line.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    valuePart = parenMatch[1].trim();
    const meta = parenMatch[2].toLowerCase();
    if (meta.includes("not sure") || meta.includes("unknown")) {
      provenance = "unknown";
    } else if (meta.includes("uncertain")) {
      provenance = "customer_uncertain";
    } else if (meta.includes("ocr")) {
      provenance = "ocr_suggested";
    } else if (meta.includes("confirmed")) {
      provenance = "customer_confirmed";
    } else {
      provenance = "customer_provided";
    }
  }

  if (provenance === "unknown" || UNKNOWN_TEXT.test(valuePart)) {
    return {
      numericValue: null,
      unit: null,
      raw: "Unknown",
      provenance: "unknown",
    };
  }

  const parsed = parseMeasurementText(valuePart, null);
  return {
    numericValue: parsed.numericValue,
    unit: parsed.explicitUnit ? parsed.unit : null,
    ...(parsed.numericValue === null ? { raw: valuePart } : {}),
    provenance,
  };
}
