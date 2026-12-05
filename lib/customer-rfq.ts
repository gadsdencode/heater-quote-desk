import { z } from "zod";
import catalog from "@/data/watlow.json";
import {
  catalogSpecs,
  formatMeasurement,
  measurementToInches,
  normalizeTrackedMeasurement,
  toStructuredMeasurement,
  type Attachment,
  type PartEvidenceItem,
  type QuoteMeasurements,
} from "./domain";

export const PROVENANCE_VALUES = [
  "customer_provided",
  "customer_confirmed",
  "customer_uncertain",
  "ocr_suggested",
  "unknown",
] as const;

export type ValueProvenance = (typeof PROVENANCE_VALUES)[number];

export const trackedFieldSchema = z.object({
  value: z.string().trim().max(120),
  provenance: z.enum(PROVENANCE_VALUES),
  note: z.string().trim().max(240).optional(),
  unit: z.enum(["in", "mm"]).nullable().optional(),
  numericValue: z.number().finite().positive().nullable().optional(),
});

export type TrackedField = z.infer<typeof trackedFieldSchema>;

export const customerPartSelectionSchema = z.object({
  kind: z.enum([
    "explicit_choice",
    "correction",
    "withdrawal",
    "confirmed_ocr",
  ]),
  part: z.string().trim().max(120).nullable(),
  lengthIn: z.number().positive().max(1000).nullable().optional(),
  field: z.string().trim().max(80).optional(),
  wording: z.string().trim().min(1).max(300),
  source: z.string().trim().min(1).max(200),
  sourceUrl: z.string().trim().max(300).optional(),
  fileName: z.string().trim().max(255).optional(),
  ocrSuggestionId: z.string().trim().max(120).optional(),
  recordedAt: z.string().trim().max(64).optional(),
});

export type CustomerPartSelection = z.infer<typeof customerPartSelectionSchema>;

export const ocrSuggestionFieldValues = [
  "manufacturer",
  "partNumber",
  "description",
  "machine",
  "voltage",
  "wattage",
  "length",
  "diameter",
  "earlierOrderRef",
  "quantity",
] as const;

export type OcrSuggestionField = (typeof ocrSuggestionFieldValues)[number];

export const ocrSuggestionSchema = z.object({
  id: z.string().min(1).max(120),
  fileId: z.string().uuid(),
  fileName: z.string().max(255),
  fileUrl: z.string().max(300),
  fileMime: z.string().max(120),
  field: z.enum(ocrSuggestionFieldValues),
  label: z.string().max(80),
  suggestedValue: z.string().max(240),
  excerpt: z.string().max(400).optional(),
  uncertain: z.boolean().optional(),
  status: z.enum(["pending", "accepted", "dismissed"]),
  reviewedAt: z.string().trim().max(64).optional(),
});

export type OcrSuggestion = z.infer<typeof ocrSuggestionSchema>;

export const customerAttachmentSchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(255),
  mime: z.string().max(120),
  url: z.string().max(300),
  sizeBytes: z.number().int().nonnegative().optional(),
  ocrStatus: z.enum(["none", "reading", "done", "empty", "error"]).optional(),
  ocrNote: z.string().max(320).optional(),
});

export type CustomerAttachment = z.infer<typeof customerAttachmentSchema>;

export type PublicCatalogCandidate = {
  part: string;
  manufacturer: "Watlow";
  description: string;
  voltage: number;
  watts: number;
  lengthIn: number;
  diameterIn: number;
  specs: string;
  page: number;
  source: string;
  url: string;
};

export type CustomerDraft = {
  id: string;
  rev: number;
  status: "draft" | "submitted";
  createdAt: string;
  updatedAt: string;

  // Task 1: Describe the item
  title: string;
  titleManuallyEdited: boolean;
  description: string;
  originalMessage: string;
  manufacturer: string;
  partNumber: string;
  partNumberSource?: "manual" | "ocr" | null;
  partNumberUnknown: boolean;
  machine: string;
  voltage: TrackedField | null;
  wattage: TrackedField | null;
  lengthValue: TrackedField | null;
  diameterValue: TrackedField | null;
  dimensionsUnit: "in" | "mm";
  earlierOrderRef: string;
  neededByDate: string;
  multipleItemsFlagged: boolean;
  additionalItemsNote: string;

  // Task 2: Contact details
  contactName: string;
  contactEmail: string;
  company: string;
  phone: string;
  quantity: number;

  // Attachments, OCR suggestions, public catalog selection & verification items
  attachments: CustomerAttachment[];
  ocrSuggestions: OcrSuggestion[];
  suggestedCatalogPart: string | null;
  seenCatalogParts?: string[];
  customerSelection?: CustomerPartSelection | null;
  selectionHistory?: CustomerPartSelection[];
  unresolvedItems: string[];

  // Server-saved submission receipt
  submittedQuoteId: string | null;
  submittedReference: string | null;
  submittedAt: string | null;
};

export type CustomerReceipt = {
  reference: string;
  submittedAt: string;
  contactEmail: string;
  contactName: string;
  company: string;
  title: string;
  quantity: number;
  description: string;
  manufacturer: string;
  partNumber: string;
  partNumberUnknown: boolean;
  machine: string;
  earlierOrderRef: string;
  neededByDate: string;
  multipleItemsFlagged: boolean;
  additionalItemsNote: string;
  confirmedDetails: Array<{ label: string; value: string; origin: string }>;
  uncertainClues: Array<{ label: string; value: string; note?: string }>;
  unresolvedItems: string[];
  attachments: Array<{ id: string; name: string; mime: string; url: string }>;
};

export const customerDraftPatchSchema = z.object({
  title: z.string().trim().max(160).optional(),
  titleManuallyEdited: z.boolean().optional(),
  description: z.string().max(12000).optional(),
  originalMessage: z.string().max(12000).optional(),
  manufacturer: z.string().trim().max(100).optional(),
  partNumber: z.string().trim().max(120).optional(),
  partNumberUnknown: z.boolean().optional(),
  machine: z.string().trim().max(160).optional(),
  voltage: trackedFieldSchema.nullable().optional(),
  wattage: trackedFieldSchema.nullable().optional(),
  lengthValue: trackedFieldSchema.nullable().optional(),
  diameterValue: trackedFieldSchema.nullable().optional(),
  dimensionsUnit: z.enum(["in", "mm"]).optional(),
  earlierOrderRef: z.string().trim().max(240).optional(),
  neededByDate: z
    .string()
    .trim()
    .refine(
      (v) => v === "" || z.string().date().safeParse(v).success,
      "Use YYYY-MM-DD format.",
    )
    .optional(),
  multipleItemsFlagged: z.boolean().optional(),
  additionalItemsNote: z.string().trim().max(2000).optional(),
  contactName: z.string().trim().max(160).optional(),
  contactEmail: z.string().trim().max(254).optional(),
  company: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(60).optional(),
  quantity: z.number().int().min(1).max(10000).optional(),
  ocrSuggestions: z.array(ocrSuggestionSchema).max(40).optional(),
  suggestedCatalogPart: z.string().trim().max(120).nullable().optional(),
  seenCatalogParts: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  customerSelection: customerPartSelectionSchema.nullable().optional(),
  unresolvedItems: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
});

export type CustomerDraftPatch = z.infer<typeof customerDraftPatchSchema>;

export const MAX_CUSTOMER_ATTACHMENTS = 6;
export const MAX_CUSTOMER_FILE_BYTES = 8 * 1024 * 1024;
export const ALLOWED_CUSTOMER_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
] as const;

function normalizePartKey(part: string): string {
  return part.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

function findCatalogEntry(part: string | null | undefined) {
  if (!part || !part.trim()) return null;
  const key = normalizePartKey(part);
  return catalog.find((p) => normalizePartKey(p.part) === key) ?? null;
}

function findCatalogEntryByLength(lengthIn: number | null | undefined) {
  if (typeof lengthIn !== "number" || !Number.isFinite(lengthIn) || lengthIn <= 0) {
    return null;
  }
  const hits = catalog.filter((p) => Math.abs(p.lengthIn - lengthIn) <= 0.05);
  return hits.length === 1 ? hits[0] : null;
}

function nextMonotonicTimestamp(
  history: CustomerPartSelection[],
  requested?: string,
): string {
  const parsedRequested = requested ? Date.parse(requested) : Number.NaN;
  const baseMs = Number.isFinite(parsedRequested)
    ? parsedRequested
    : Date.now();
  const maxExistingMs = history.reduce((max, item) => {
    const ms = item.recordedAt ? Date.parse(item.recordedAt) : Number.NaN;
    return Number.isFinite(ms) && ms > max ? ms : max;
  }, Number.NEGATIVE_INFINITY);
  const effectiveMs =
    Number.isFinite(maxExistingMs) && baseMs <= maxExistingMs
      ? maxExistingMs + 1
      : baseMs;
  return new Date(effectiveMs).toISOString();
}

function validateCustomerSelection(
  raw: CustomerPartSelection,
  history: CustomerPartSelection[] = [],
): CustomerPartSelection {
  const recordedAt = nextMonotonicTimestamp(history, raw.recordedAt);
  if (raw.kind === "withdrawal") {
    return {
      kind: "withdrawal",
      part: null,
      lengthIn: null,
      ...(raw.field ? { field: raw.field } : {}),
      wording: raw.wording.trim(),
      source: raw.source.trim(),
      recordedAt,
    };
  }
  const catalogMatch =
    findCatalogEntry(raw.part) ?? findCatalogEntryByLength(raw.lengthIn);
  if (catalogMatch) {
    return {
      kind: raw.kind,
      part: catalogMatch.part,
      lengthIn: catalogMatch.lengthIn,
      ...(raw.field ? { field: raw.field } : {}),
      wording: raw.wording.trim(),
      source: raw.source.trim() || "Watlow catalog · p. " + catalogMatch.page,
      sourceUrl: raw.sourceUrl || catalogMatch.url,
      ...(raw.fileName ? { fileName: raw.fileName } : {}),
      ...(raw.ocrSuggestionId ? { ocrSuggestionId: raw.ocrSuggestionId } : {}),
      recordedAt,
    };
  }
  return {
    kind: raw.kind,
    part: raw.part?.trim() || null,
    ...(raw.lengthIn !== undefined ? { lengthIn: raw.lengthIn } : {}),
    ...(raw.field ? { field: raw.field } : {}),
    wording: raw.wording.trim(),
    source: raw.source.trim(),
    ...(raw.sourceUrl ? { sourceUrl: raw.sourceUrl } : {}),
    ...(raw.fileName ? { fileName: raw.fileName } : {}),
    ...(raw.ocrSuggestionId ? { ocrSuggestionId: raw.ocrSuggestionId } : {}),
    recordedAt,
  };
}

function activeSelectionFromDraft(
  draft: Pick<CustomerDraft, "customerSelection" | "selectionHistory">,
): CustomerPartSelection | null {
  const latest =
    draft.customerSelection ?? draft.selectionHistory?.at(-1) ?? null;
  if (!latest || latest.kind === "withdrawal") return null;
  return latest;
}

function selectionLengthInches(sel: CustomerPartSelection): number | null {
  const entry = findCatalogEntry(sel.part);
  if (entry) return entry.lengthIn;
  if (
    typeof sel.lengthIn === "number" &&
    Number.isFinite(sel.lengthIn) &&
    sel.lengthIn > 0
  ) {
    return sel.lengthIn;
  }
  return null;
}

function clearSupersededPartNumber(
  next: CustomerDraft,
  current: CustomerDraft,
  newPart: string | null,
  explicitPartNumberInPatch: boolean,
) {
  if (explicitPartNumberInPatch) return;
  const currentPart = next.partNumber.trim();
  if (!currentPart) return;
  const currentKey = normalizePartKey(currentPart);
  const newKey = newPart ? normalizePartKey(newPart) : null;
  if (newKey && currentKey === newKey) return;

  const acceptedOcrPartKeys = new Set(
    [...current.ocrSuggestions, ...next.ocrSuggestions]
      .filter((s) => s.status === "accepted" && s.field === "partNumber")
      .map((s) => normalizePartKey(s.suggestedValue)),
  );
  const priorSelectionPartKeys = new Set(
    (next.selectionHistory ?? [])
      .filter((s) => s.part && s.kind !== "withdrawal")
      .map((s) => normalizePartKey(s.part!)),
  );

  if (
    next.partNumberSource === "ocr" ||
    acceptedOcrPartKeys.has(currentKey) ||
    priorSelectionPartKeys.has(currentKey)
  ) {
    next.partNumber = "";
    next.partNumberSource = null;
  }
}

function appendSelectionHistory(
  history: CustomerPartSelection[],
  entry: CustomerPartSelection,
): CustomerPartSelection[] {
  const prev = history.at(-1);
  if (
    prev &&
    prev.kind === entry.kind &&
    prev.part === entry.part &&
    prev.wording === entry.wording &&
    prev.source === entry.source &&
    prev.ocrSuggestionId === entry.ocrSuggestionId
  ) {
    return history;
  }
  return [...history.slice(-19), entry];
}

function formatDraftMeasurement(
  field: TrackedField | null | undefined,
  draftUnit: "in" | "mm",
  unknownLabel = "Unknown",
): string {
  if (!field) return "";
  return formatMeasurement(field, {
    fallbackUnit: field.unit === undefined ? draftUnit : null,
    unknownLabel,
  });
}

export function createEmptyCustomerDraft(id: string): CustomerDraft {
  const now = new Date().toISOString();
  return {
    id,
    rev: 0,
    status: "draft",
    createdAt: now,
    updatedAt: now,
    title: "",
    titleManuallyEdited: false,
    description: "",
    originalMessage: "",
    manufacturer: "",
    partNumber: "",
    partNumberSource: null,
    partNumberUnknown: false,
    machine: "",
    voltage: null,
    wattage: null,
    lengthValue: null,
    diameterValue: null,
    dimensionsUnit: "in",
    earlierOrderRef: "",
    neededByDate: "",
    multipleItemsFlagged: false,
    additionalItemsNote: "",
    contactName: "",
    contactEmail: "",
    company: "",
    phone: "",
    quantity: 1,
    attachments: [],
    ocrSuggestions: [],
    suggestedCatalogPart: null,
    seenCatalogParts: [],
    customerSelection: null,
    selectionHistory: [],
    unresolvedItems: [],
    submittedQuoteId: null,
    submittedReference: null,
    submittedAt: null,
  };
}

/**
 * Generates a concise, sensible request title automatically from item fields.
 */
export function generateRequestTitle(draft: Pick<
  CustomerDraft,
  | "manufacturer"
  | "partNumber"
  | "machine"
  | "description"
  | "attachments"
>): string {
  const mfg = draft.manufacturer.trim();
  const part = draft.partNumber.trim();
  const machine = draft.machine.trim();
  const desc = draft.description.trim();

  const lowerDesc = desc.toLowerCase();
  let itemType = "";
  if (/melt\s+pressure\s+transmitter/.test(lowerDesc)) {
    itemType = "melt pressure transmitters";
  } else if (/pressure\s+transmitter|transmitter/.test(lowerDesc)) {
    itemType = "pressure transmitters";
  } else if (/cartridge|firerod/.test(lowerDesc)) itemType = "cartridge heaters";
  else if (/band heater/.test(lowerDesc)) itemType = "band heaters";
  else if (/strip heater/.test(lowerDesc)) itemType = "strip heaters";
  else if (/immersion/.test(lowerDesc)) itemType = "immersion heater";
  else if (/tubular/.test(lowerDesc)) itemType = "tubular heater";
  else if (/thermocouple/.test(lowerDesc)) itemType = "thermocouple";
  else if (/heater/.test(lowerDesc)) itemType = "heaters";

  if (mfg && itemType && machine) {
    return `${mfg} ${itemType} — ${machine}`.slice(0, 140);
  }
  if (part && mfg) {
    return `${mfg} ${part}${machine ? ` — ${machine}` : ""}`.slice(0, 140);
  }
  if (mfg && itemType) {
    return `${mfg} ${itemType}`.slice(0, 140);
  }
  if (machine && itemType) {
    return `${machine} ${itemType}`.slice(0, 140);
  }
  if (part) {
    return `Part ${part}`.slice(0, 140);
  }
  if (desc) {
    const firstSentence = desc
      .replace(/\s+/g, " ")
      .split(/[.!?\n]/)[0]
      .trim();
    if (firstSentence.length <= 72) return firstSentence;
    return firstSentence.slice(0, 69).trimEnd() + "…";
  }
  if (draft.attachments.length > 0) {
    return `Heater quote request (${draft.attachments[0].name})`.slice(0, 140);
  }
  return "Heater quote request";
}

/**
 * Computes the complete, deduplicated list of unresolved items that our team
 * still needs to verify after submission.
 */
export function computeUnresolvedItems(draft: CustomerDraft): string[] {
  const items: string[] = [];
  const pushUnique = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    if (!items.some((i) => i.toLowerCase() === clean.toLowerCase())) {
      items.push(clean);
    }
  };

  if (draft.partNumberUnknown || !draft.partNumber.trim()) {
    pushUnique(
      draft.partNumberUnknown
        ? "Part number worn off or unknown — verify exact replacement"
        : "Part number not provided — verify exact replacement",
    );
  }
  if (draft.voltage?.provenance === "customer_uncertain") {
    pushUnique(`Voltage (${draft.voltage.value} is an uncertain clue)`);
  } else if (draft.voltage?.provenance === "unknown") {
    pushUnique("Voltage unknown");
  } else if (draft.voltage?.provenance === "ocr_suggested") {
    pushUnique(
      `Voltage (${draft.voltage.value} suggested from attachment, unconfirmed)`,
    );
  }
  if (draft.wattage?.provenance === "customer_uncertain") {
    pushUnique(`Wattage (${draft.wattage.value} is an uncertain clue)`);
  } else if (draft.wattage?.provenance === "unknown") {
    pushUnique("Wattage unknown");
  }
  const formattedLength = formatDraftMeasurement(
    draft.lengthValue,
    draft.dimensionsUnit,
  );
  if (draft.lengthValue?.provenance === "unknown") {
    pushUnique("Heater length not yet confirmed");
  } else if (draft.lengthValue?.provenance === "customer_uncertain") {
    pushUnique(`Heater length (${formattedLength} is an uncertain clue)`);
  } else if (draft.lengthValue?.provenance === "ocr_suggested") {
    pushUnique(
      `Heater length (${formattedLength} suggested from attachment, unconfirmed)`,
    );
  }
  const formattedDiameter = formatDraftMeasurement(
    draft.diameterValue,
    draft.dimensionsUnit,
  );
  if (draft.diameterValue?.provenance === "unknown") {
    pushUnique("Heater diameter not yet confirmed");
  } else if (draft.diameterValue?.provenance === "customer_uncertain") {
    pushUnique(`Heater diameter (${formattedDiameter} is an uncertain clue)`);
  } else if (draft.diameterValue?.provenance === "ocr_suggested") {
    pushUnique(
      `Heater diameter (${formattedDiameter} suggested from attachment, unconfirmed)`,
    );
  }
  if (draft.earlierOrderRef.trim()) {
    pushUnique(
      `Check earlier order reference: "${draft.earlierOrderRef.trim()}"`,
    );
  }
  if (draft.suggestedCatalogPart && !draft.partNumber.trim()) {
    pushUnique(
      "Verify final Watlow replacement fit before quoting (public catalog candidate is unverified)",
    );
  }
  if (draft.multipleItemsFlagged) {
    pushUnique(
      "Multiple products requested — review additional items separately",
    );
  }
  const pendingOcr = draft.ocrSuggestions.filter((s) => s.status === "pending");
  if (pendingOcr.length > 0) {
    pushUnique(
      `${pendingOcr.length} unconfirmed suggestion(s) from uploaded document`,
    );
  }
  for (const extra of draft.unresolvedItems) {
    pushUnique(extra);
  }
  return items;
}

export function applyDraftPatch(
  current: CustomerDraft,
  patch: CustomerDraftPatch,
): CustomerDraft {
  const next: CustomerDraft = {
    ...current,
    seenCatalogParts: [...(current.seenCatalogParts ?? [])],
    customerSelection: current.customerSelection ?? null,
    selectionHistory: [...(current.selectionHistory ?? [])],
    partNumberSource: current.partNumberSource ?? null,
    updatedAt: new Date().toISOString(),
  };

  if (patch.title !== undefined) next.title = patch.title;
  if (patch.titleManuallyEdited !== undefined) {
    next.titleManuallyEdited = patch.titleManuallyEdited;
  }
  if (patch.description !== undefined) {
    next.description = patch.description;
    if (!next.originalMessage.trim() && patch.description.trim()) {
      next.originalMessage = patch.description.trim();
    }
  }
  if (patch.originalMessage !== undefined && patch.originalMessage.trim()) {
    if (!next.originalMessage.trim()) {
      next.originalMessage = patch.originalMessage.trim();
    }
  }
  if (patch.manufacturer !== undefined) next.manufacturer = patch.manufacturer;
  if (patch.machine !== undefined) next.machine = patch.machine;
  if (patch.voltage !== undefined) next.voltage = patch.voltage;
  if (patch.wattage !== undefined) next.wattage = patch.wattage;

  // Before changing dimensionsUnit, preserve any legacy unit-less saved measurement
  // with its previous unit so changing the unit selector never silently reinterprets it.
  if (
    patch.dimensionsUnit !== undefined &&
    patch.dimensionsUnit !== current.dimensionsUnit
  ) {
    if (
      patch.lengthValue === undefined &&
      next.lengthValue &&
      next.lengthValue.provenance !== "unknown" &&
      next.lengthValue.unit === undefined
    ) {
      next.lengthValue = normalizeTrackedMeasurement(
        next.lengthValue,
        current.dimensionsUnit,
      );
    }
    if (
      patch.diameterValue === undefined &&
      next.diameterValue &&
      next.diameterValue.provenance !== "unknown" &&
      next.diameterValue.unit === undefined
    ) {
      next.diameterValue = normalizeTrackedMeasurement(
        next.diameterValue,
        current.dimensionsUnit,
      );
    }
    next.dimensionsUnit = patch.dimensionsUnit;
  }

  const effectiveUnit = patch.dimensionsUnit ?? next.dimensionsUnit;

  if (patch.lengthValue !== undefined) {
    next.lengthValue = patch.lengthValue
      ? normalizeTrackedMeasurement(patch.lengthValue, effectiveUnit)
      : null;
  }
  if (patch.diameterValue !== undefined) {
    next.diameterValue = patch.diameterValue
      ? normalizeTrackedMeasurement(patch.diameterValue, effectiveUnit)
      : null;
  }

  if (patch.earlierOrderRef !== undefined) {
    next.earlierOrderRef = patch.earlierOrderRef;
  }
  if (patch.neededByDate !== undefined) next.neededByDate = patch.neededByDate;
  if (patch.multipleItemsFlagged !== undefined) {
    next.multipleItemsFlagged = patch.multipleItemsFlagged;
  }
  if (patch.additionalItemsNote !== undefined) {
    next.additionalItemsNote = patch.additionalItemsNote;
  }
  if (patch.contactName !== undefined) next.contactName = patch.contactName;
  if (patch.contactEmail !== undefined) next.contactEmail = patch.contactEmail;
  if (patch.company !== undefined) next.company = patch.company;
  if (patch.phone !== undefined) next.phone = patch.phone;
  if (patch.quantity !== undefined) next.quantity = patch.quantity;

  // Track newly accepted OCR suggestions chronologically at the moment of acceptance.
  const newlyAcceptedPartOcrKeys = new Set<string>();
  let acceptedLengthOcrInPatch = false;
  if (patch.ocrSuggestions !== undefined) {
    const prevById = new Map(current.ocrSuggestions.map((s) => [s.id, s]));
    const stampedSuggestions: OcrSuggestion[] = [];
    for (const incoming of patch.ocrSuggestions) {
      const prev = prevById.get(incoming.id);
      const transitionedToReviewed =
        prev?.status !== incoming.status && incoming.status !== "pending";
      const reviewedAt = transitionedToReviewed
        ? nextMonotonicTimestamp(next.selectionHistory ?? [], incoming.reviewedAt)
        : prev?.reviewedAt ?? incoming.reviewedAt;
      const stamped: OcrSuggestion = {
        ...incoming,
        ...(reviewedAt ? { reviewedAt } : {}),
      };
      stampedSuggestions.push(stamped);

      if (prev?.status !== "accepted" && stamped.status === "accepted") {
        if (stamped.field === "partNumber" && stamped.suggestedValue.trim()) {
          const catalogMatch = findCatalogEntry(stamped.suggestedValue);
          const partVal = catalogMatch
            ? catalogMatch.part
            : stamped.suggestedValue.trim();
          newlyAcceptedPartOcrKeys.add(normalizePartKey(partVal));
          const confirmedOcr = validateCustomerSelection(
            {
              kind: "confirmed_ocr",
              part: partVal,
              lengthIn: catalogMatch?.lengthIn ?? null,
              field: "partNumber",
              wording: `${stamped.label}: ${stamped.suggestedValue}`,
              source: `Customer confirmed OCR from ${stamped.fileName}`,
              sourceUrl: "/api/files/" + stamped.fileId,
              fileName: stamped.fileName,
              ocrSuggestionId: stamped.id,
              recordedAt: reviewedAt,
            },
            next.selectionHistory ?? [],
          );
          next.customerSelection = confirmedOcr;
          next.selectionHistory = appendSelectionHistory(
            next.selectionHistory ?? [],
            confirmedOcr,
          );
          next.partNumberSource = "ocr";
        } else if (
          stamped.field === "length" &&
          stamped.suggestedValue.trim()
        ) {
          acceptedLengthOcrInPatch = true;
          const parsedOcrLen = normalizeTrackedMeasurement(
            {
              value: stamped.suggestedValue,
              provenance: "customer_confirmed",
            },
            null,
          );
          const ocrLenIn = measurementToInches(parsedOcrLen);
          const catalogMatch = findCatalogEntryByLength(ocrLenIn);
          if (catalogMatch) {
            const confirmedOcr = validateCustomerSelection(
              {
                kind: "confirmed_ocr",
                part: catalogMatch.part,
                lengthIn: catalogMatch.lengthIn,
                field: "length",
                wording: `${stamped.label}: ${stamped.suggestedValue}`,
                source: `Customer confirmed OCR from ${stamped.fileName}`,
                sourceUrl: "/api/files/" + stamped.fileId,
                fileName: stamped.fileName,
                ocrSuggestionId: stamped.id,
                recordedAt: reviewedAt,
              },
              next.selectionHistory ?? [],
            );
            next.customerSelection = confirmedOcr;
            next.selectionHistory = appendSelectionHistory(
              next.selectionHistory ?? [],
              confirmedOcr,
            );
          }
        }
      }
    }
    next.ocrSuggestions = stampedSuggestions;
  }

  // Handle explicit partNumber / partNumberUnknown edits.
  if (patch.partNumber !== undefined) {
    const incomingPart = patch.partNumber.trim();
    const prevPart = current.partNumber.trim();
    next.partNumber = patch.partNumber;
    if (incomingPart && patch.partNumberUnknown === undefined) {
      next.partNumberUnknown = false;
    }
    if (
      incomingPart &&
      newlyAcceptedPartOcrKeys.has(normalizePartKey(incomingPart))
    ) {
      next.partNumberSource = "ocr";
    } else if (incomingPart !== prevPart) {
      if (incomingPart) {
        next.partNumberSource = "manual";
        if (patch.customerSelection === undefined) {
          const entry = findCatalogEntry(incomingPart);
          const active = activeSelectionFromDraft(next);
          const isCorrection = Boolean(
            active?.part &&
              normalizePartKey(active.part) !==
                normalizePartKey(entry ? entry.part : incomingPart),
          );
          const manualSel = validateCustomerSelection(
            {
              kind: isCorrection ? "correction" : "explicit_choice",
              part: entry ? entry.part : incomingPart,
              ...(entry ? { lengthIn: entry.lengthIn } : {}),
              field: "partNumber",
              wording: `Entered part number ${incomingPart}`,
              source: entry
                ? `Customer intake form (Watlow catalog · p. ${entry.page})`
                : "Customer intake form",
              ...(entry ? { sourceUrl: entry.url } : {}),
            },
            next.selectionHistory ?? [],
          );
          next.customerSelection = manualSel;
          next.selectionHistory = appendSelectionHistory(
            next.selectionHistory ?? [],
            manualSel,
          );
        }
      } else {
        next.partNumberSource = null;
        const active = activeSelectionFromDraft(next);
        if (
          active?.field === "partNumber" &&
          patch.customerSelection === undefined
        ) {
          const withdrawal = validateCustomerSelection(
            {
              kind: "withdrawal",
              part: null,
              lengthIn: null,
              field: "partNumber",
              wording: "Customer cleared part number",
              source: "Customer intake form",
            },
            next.selectionHistory ?? [],
          );
          next.customerSelection = withdrawal;
          next.selectionHistory = appendSelectionHistory(
            next.selectionHistory ?? [],
            withdrawal,
          );
        }
      }
    }
  }
  if (patch.partNumberUnknown !== undefined) {
    next.partNumberUnknown = patch.partNumberUnknown;
    if (patch.partNumberUnknown && patch.partNumber === undefined) {
      next.partNumber = "";
      next.partNumberSource = null;
      const active = activeSelectionFromDraft(next);
      if (
        active?.field === "partNumber" &&
        patch.customerSelection === undefined
      ) {
        const withdrawal = validateCustomerSelection(
          {
            kind: "withdrawal",
            part: null,
            lengthIn: null,
            field: "partNumber",
            wording: "Part number marked worn off or unknown",
            source: "Customer intake form",
          },
          next.selectionHistory ?? [],
        );
        next.customerSelection = withdrawal;
        next.selectionHistory = appendSelectionHistory(
          next.selectionHistory ?? [],
          withdrawal,
        );
      }
    }
  }

  if (patch.seenCatalogParts !== undefined) {
    const validatedSeen = patch.seenCatalogParts
      .map((p) => findCatalogEntry(p)?.part)
      .filter((p): p is string => Boolean(p));
    next.seenCatalogParts = [
      ...new Set([...(next.seenCatalogParts ?? []), ...validatedSeen]),
    ];
  }

  if (patch.customerSelection !== undefined) {
    if (patch.customerSelection === null) {
      next.customerSelection = null;
    } else {
      const priorNonWithdrawal = [...(next.selectionHistory ?? [])]
        .reverse()
        .find((item) => item.kind !== "withdrawal" && item.part);
      const rawIncoming = { ...patch.customerSelection };
      if (
        rawIncoming.kind === "explicit_choice" &&
        priorNonWithdrawal?.part &&
        rawIncoming.part &&
        normalizePartKey(priorNonWithdrawal.part) !==
          normalizePartKey(rawIncoming.part)
      ) {
        rawIncoming.kind = "correction";
      }
      const validated = validateCustomerSelection(
        rawIncoming,
        next.selectionHistory ?? [],
      );
      next.customerSelection = validated;
      next.selectionHistory = appendSelectionHistory(
        next.selectionHistory ?? [],
        validated,
      );
      if (validated.kind === "withdrawal") {
        next.suggestedCatalogPart = null;
        clearSupersededPartNumber(next, current, null, false);
      } else if (validated.part) {
        if (findCatalogEntry(validated.part)) {
          next.suggestedCatalogPart = validated.part;
        }
        clearSupersededPartNumber(
          next,
          current,
          validated.part,
          Boolean(patch.partNumber && patch.partNumber.trim()),
        );
      }
    }
  } else if (patch.lengthValue?.provenance === "unknown") {
    if (next.customerSelection?.kind !== "withdrawal") {
      const withdrawal = validateCustomerSelection(
        {
          kind: "withdrawal",
          part: null,
          lengthIn: null,
          wording:
            patch.lengthValue.note || "Customer not sure of heater length",
          source: "Customer intake",
        },
        next.selectionHistory ?? [],
      );
      next.customerSelection = withdrawal;
      next.selectionHistory = appendSelectionHistory(
        next.selectionHistory ?? [],
        withdrawal,
      );
    }
    next.suggestedCatalogPart = null;
    clearSupersededPartNumber(next, current, null, false);
  } else if (patch.lengthValue?.provenance === "customer_uncertain") {
    next.suggestedCatalogPart = null;
    if (activeSelectionFromDraft(next)) {
      const withdrawal = validateCustomerSelection(
        {
          kind: "withdrawal",
          part: null,
          lengthIn: null,
          wording: "Customer marked heater length as uncertain",
          source: "Customer intake",
        },
        next.selectionHistory ?? [],
      );
      next.customerSelection = withdrawal;
      next.selectionHistory = appendSelectionHistory(
        next.selectionHistory ?? [],
        withdrawal,
      );
      clearSupersededPartNumber(next, current, null, false);
    }
  } else if (
    patch.lengthValue !== undefined &&
    !acceptedLengthOcrInPatch &&
    next.lengthValue &&
    (next.lengthValue.provenance === "customer_provided" ||
      next.lengthValue.provenance === "customer_confirmed")
  ) {
    // Rule B: if a manual length edit contradicts the active part choice,
    // keep the new measurement and invalidate the old choice (preserving equivalent
    // measurements such as 152.4 mm for 6 in).
    const active = activeSelectionFromDraft(next);
    if (active) {
      const activeLenIn = selectionLengthInches(active);
      const newLenIn = measurementToInches(next.lengthValue);
      if (
        activeLenIn !== null &&
        newLenIn !== null &&
        Math.abs(newLenIn - activeLenIn) > 0.05
      ) {
        const formattedNew = formatMeasurement(next.lengthValue, {
          fallbackUnit: next.dimensionsUnit,
        });
        const invalidation = validateCustomerSelection(
          {
            kind: "withdrawal",
            part: null,
            lengthIn: null,
            wording: `Edited length to ${formattedNew}, invalidating earlier ${active.part ?? `${activeLenIn}-inch`} selection`,
            source: "Customer intake form",
          },
          next.selectionHistory ?? [],
        );
        next.customerSelection = invalidation;
        next.selectionHistory = appendSelectionHistory(
          next.selectionHistory ?? [],
          invalidation,
        );
        next.suggestedCatalogPart = null;
        clearSupersededPartNumber(next, current, null, false);
      }
    }
  }

  // Rule A: suggestedCatalogPart is strictly a suggestion for comparison, never a customer choice.
  if (patch.suggestedCatalogPart !== undefined) {
    if (patch.suggestedCatalogPart === null) {
      next.suggestedCatalogPart = null;
    } else {
      const entry = findCatalogEntry(patch.suggestedCatalogPart);
      next.suggestedCatalogPart = entry ? entry.part : null;
      if (entry) {
        next.seenCatalogParts = [
          ...new Set([...(next.seenCatalogParts ?? []), entry.part]),
        ];
      }
    }
  }

  if (patch.unresolvedItems !== undefined) {
    next.unresolvedItems = patch.unresolvedItems;
  }

  if (!next.titleManuallyEdited) {
    const auto = generateRequestTitle(next);
    if (
      next.description.trim() ||
      next.manufacturer.trim() ||
      next.partNumber.trim() ||
      next.machine.trim() ||
      next.attachments.length > 0
    ) {
      next.title = auto;
    }
  }

  return next;
}

/**
 * Customer-safe projection of a draft (never exposes internal quote UUIDs or owner fields).
 */
export function toCustomerSafeDraft(draft: CustomerDraft) {
  const safeLength = draft.lengthValue
    ? normalizeTrackedMeasurement(
        draft.lengthValue,
        draft.lengthValue.unit === undefined ? draft.dimensionsUnit : null,
      )
    : null;
  const safeDiameter = draft.diameterValue
    ? normalizeTrackedMeasurement(
        draft.diameterValue,
        draft.diameterValue.unit === undefined ? draft.dimensionsUnit : null,
      )
    : null;

  return {
    id: draft.id,
    rev: draft.rev,
    status: draft.status,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    title: draft.title,
    titleManuallyEdited: draft.titleManuallyEdited,
    description: draft.description,
    originalMessage: draft.originalMessage,
    manufacturer: draft.manufacturer,
    partNumber: draft.partNumber,
    partNumberUnknown: draft.partNumberUnknown,
    machine: draft.machine,
    voltage: draft.voltage,
    wattage: draft.wattage,
    lengthValue: safeLength,
    diameterValue: safeDiameter,
    dimensionsUnit: draft.dimensionsUnit,
    earlierOrderRef: draft.earlierOrderRef,
    neededByDate: draft.neededByDate,
    multipleItemsFlagged: draft.multipleItemsFlagged,
    additionalItemsNote: draft.additionalItemsNote,
    contactName: draft.contactName,
    contactEmail: draft.contactEmail,
    company: draft.company,
    phone: draft.phone,
    quantity: draft.quantity,
    attachments: draft.attachments,
    ocrSuggestions: draft.ocrSuggestions,
    suggestedCatalogPart: draft.suggestedCatalogPart,
    seenCatalogParts: draft.seenCatalogParts ?? [],
    customerSelection: draft.customerSelection ?? null,
    unresolvedItems: computeUnresolvedItems(draft),
    receipt:
      draft.status === "submitted" &&
      draft.submittedReference &&
      draft.submittedAt
        ? buildCustomerReceipt(draft)
        : null,
  };
}

export type CustomerSafeDraft = ReturnType<typeof toCustomerSafeDraft>;

function originLabel(p: ValueProvenance): string {
  switch (p) {
    case "customer_confirmed":
      return "Customer confirmed";
    case "customer_provided":
      return "Customer provided";
    case "customer_uncertain":
      return "Uncertain clue";
    case "ocr_suggested":
      return "Suggested from attachment (unconfirmed)";
    case "unknown":
      return "Unknown — team to verify";
  }
}

export function buildCustomerReceipt(draft: CustomerDraft): CustomerReceipt {
  const confirmedDetails: CustomerReceipt["confirmedDetails"] = [];
  const uncertainClues: CustomerReceipt["uncertainClues"] = [];

  const classify = (
    label: string,
    field: TrackedField | null,
    isMeasurement = false,
  ) => {
    if (!field || !field.value.trim()) return;
    const displayValue = isMeasurement
      ? formatDraftMeasurement(field, draft.dimensionsUnit)
      : field.value;
    if (!displayValue) return;
    if (
      field.provenance === "customer_confirmed" ||
      field.provenance === "customer_provided"
    ) {
      confirmedDetails.push({
        label,
        value: displayValue,
        origin: originLabel(field.provenance),
      });
    } else if (
      field.provenance === "customer_uncertain" ||
      field.provenance === "ocr_suggested"
    ) {
      uncertainClues.push({
        label,
        value: displayValue,
        note: field.note || originLabel(field.provenance),
      });
    }
  };

  if (draft.manufacturer.trim()) {
    confirmedDetails.push({
      label: "Manufacturer",
      value: draft.manufacturer.trim(),
      origin: "Customer provided",
    });
  }
  if (draft.partNumber.trim()) {
    confirmedDetails.push({
      label: "Part number",
      value: draft.partNumber.trim(),
      origin: "Customer provided",
    });
  }
  if (draft.machine.trim()) {
    confirmedDetails.push({
      label: "Machine / application",
      value: draft.machine.trim(),
      origin: "Customer provided",
    });
  }
  classify("Voltage", draft.voltage);
  classify("Wattage", draft.wattage);
  classify("Length", draft.lengthValue, true);
  classify("Diameter", draft.diameterValue, true);

  return {
    reference: draft.submittedReference || "",
    submittedAt: draft.submittedAt || draft.updatedAt,
    contactEmail: draft.contactEmail.trim(),
    contactName: draft.contactName.trim(),
    company: draft.company.trim(),
    title: draft.title.trim() || generateRequestTitle(draft),
    quantity: draft.quantity,
    description: draft.description.trim() || draft.originalMessage.trim(),
    manufacturer: draft.manufacturer.trim(),
    partNumber: draft.partNumber.trim(),
    partNumberUnknown: draft.partNumberUnknown,
    machine: draft.machine.trim(),
    earlierOrderRef: draft.earlierOrderRef.trim(),
    neededByDate: draft.neededByDate.trim(),
    multipleItemsFlagged: draft.multipleItemsFlagged,
    additionalItemsNote: draft.additionalItemsNote.trim(),
    confirmedDetails,
    uncertainClues,
    unresolvedItems: computeUnresolvedItems(draft),
    attachments: draft.attachments.map((a) => ({
      id: a.id,
      name: a.name,
      mime: a.mime,
      url: a.url,
    })),
  };
}

export function validateDraftForSubmission(draft: CustomerDraft): string[] {
  const errors: string[] = [];
  if (!draft.contactName.trim()) {
    errors.push("Enter your contact name.");
  }
  const emailCheck = z.string().trim().email().max(254).safeParse(draft.contactEmail);
  if (!emailCheck.success) {
    errors.push("Enter a valid reply email address.");
  }
  if (!Number.isInteger(draft.quantity) || draft.quantity < 1 || draft.quantity > 10000) {
    errors.push("Quantity must be at least 1.");
  }
  const hasDescription =
    Boolean(draft.description.trim()) ||
    Boolean(draft.originalMessage.trim()) ||
    Boolean(draft.partNumber.trim()) ||
    Boolean(draft.manufacturer.trim());
  if (!hasDescription && draft.attachments.length === 0) {
    errors.push("Describe the heater you need or attach a photo or document.");
  }
  return errors;
}

/**
 * Builds the owner-queue Quote payload from a validated CustomerDraft.
 * Preserves structured company + contact identity, structured measurements
 * with units, structured part selection vs. seen catalog vs. pending OCR
 * evidence, original wording, quantity, and attachments.
 * Always leaves part confirmation, current cost, selling price, and approval pending.
 */
export function buildOwnerQuoteFromDraft(
  draft: CustomerDraft,
  ownerFiles: Attachment[],
) {
  const title = (draft.title.trim() || generateRequestTitle(draft)).slice(0, 160);
  const company = draft.company.trim();
  const contactName = draft.contactName.trim();
  const customerLabel = company
    ? `${company} (${contactName})`
    : contactName;

  const original = draft.originalMessage.trim();
  const currentDesc = draft.description.trim();
  const noteParts: string[] = [];
  if (original && currentDesc && original !== currentDesc) {
    noteParts.push(currentDesc);
    noteParts.push("\nOriginal customer message:\n" + original);
  } else if (currentDesc || original) {
    noteParts.push(currentDesc || original);
  } else {
    noteParts.push("Web quote request submitted with attached file(s).");
  }
  if (draft.multipleItemsFlagged) {
    noteParts.push(
      "\n[Multiple products flagged for owner review]" +
        (draft.additionalItemsNote.trim()
          ? "\n" + draft.additionalItemsNote.trim()
          : ""),
    );
  }

  const structuredLength = toStructuredMeasurement(
    draft.lengthValue,
    draft.lengthValue?.unit === undefined ? draft.dimensionsUnit : null,
  );
  const structuredDiameter = toStructuredMeasurement(
    draft.diameterValue,
    draft.diameterValue?.unit === undefined ? draft.dimensionsUnit : null,
  );
  const measurements: QuoteMeasurements = {
    length: structuredLength,
    diameter: structuredDiameter,
    preferredUnit: draft.dimensionsUnit,
  };

  // Build structured part evidence distinguishing:
  // - catalog suggestions only seen by the customer (including suggestedCatalogPart)
  // - explicit customer choices, confirmed OCR acceptances, corrections, and withdrawals in chronological order
  // - pending unconfirmed OCR readings
  const partEvidence: PartEvidenceItem[] = [];

  const seenSet = new Set<string>();
  for (const candidatePart of [
    ...(draft.seenCatalogParts ?? []),
    ...(draft.suggestedCatalogPart ? [draft.suggestedCatalogPart] : []),
  ]) {
    const entry = findCatalogEntry(candidatePart);
    if (!entry || seenSet.has(entry.part)) continue;
    seenSet.add(entry.part);
    partEvidence.push({
      id: "seen-" + entry.part,
      kind: "catalog_suggestion_seen",
      part: entry.part,
      wording: `Viewed public catalog candidate ${entry.part} (${entry.lengthIn} in)`,
      source: "Watlow catalog · p. " + entry.page,
      sourceUrl: entry.url,
    });
  }

  const rawSelections =
    draft.selectionHistory && draft.selectionHistory.length > 0
      ? draft.selectionHistory
      : draft.customerSelection
        ? [draft.customerSelection]
        : [];

  const representedOcrIds = new Set<string>();
  const representedParts = new Set<string>();
  const latestRawSelection = rawSelections.at(-1) ?? null;

  rawSelections.forEach((sel, idx) => {
    const validated = validateCustomerSelection(sel);
    if (validated.ocrSuggestionId) {
      representedOcrIds.add(validated.ocrSuggestionId);
    }
    if (validated.part) {
      representedParts.add(normalizePartKey(validated.part));
    }
    const isEarlierSuperseded =
      idx < rawSelections.length - 1 &&
      validated.kind !== "withdrawal" &&
      Boolean(latestRawSelection) &&
      (latestRawSelection!.kind === "withdrawal" ||
        (latestRawSelection!.part &&
          validated.part &&
          normalizePartKey(latestRawSelection!.part) !==
            normalizePartKey(validated.part)));

    partEvidence.push({
      id: validated.ocrSuggestionId
        ? "ocr-" + validated.ocrSuggestionId
        : `sel-${idx + 1}`,
      kind:
        validated.kind === "withdrawal"
          ? "customer_withdrawal"
          : validated.kind === "correction"
            ? "customer_correction"
            : validated.kind === "confirmed_ocr"
              ? "customer_confirmed_ocr"
              : "customer_choice",
      part: validated.part,
      ...(validated.field ? { field: validated.field } : {}),
      wording: validated.wording,
      source: validated.source,
      ...(validated.sourceUrl ? { sourceUrl: validated.sourceUrl } : {}),
      ...(validated.fileName ? { fileName: validated.fileName } : {}),
      ...(validated.recordedAt ? { recordedAt: validated.recordedAt } : {}),
      ...(isEarlierSuperseded
        ? {
            resolution: {
              status: "superseded" as const,
              reason:
                latestRawSelection!.kind === "withdrawal"
                  ? "Superseded by later customer withdrawal or contradicting edit"
                  : `Superseded by later customer selection (${latestRawSelection!.part})`,
              resolvedAt:
                latestRawSelection!.recordedAt || new Date().toISOString(),
            },
          }
        : {}),
    });
  });

  const acceptedOcrParts = new Set(
    draft.ocrSuggestions
      .filter((s) => s.status === "accepted" && s.field === "partNumber")
      .map((s) => normalizePartKey(s.suggestedValue)),
  );

  // Only emit a standalone form part number for legacy drafts without selectionHistory;
  // never let an OCR-populated or superseded partNumber reintroduce an old choice.
  if (
    rawSelections.length === 0 &&
    draft.partNumber.trim() &&
    !draft.partNumberUnknown &&
    draft.partNumberSource !== "ocr" &&
    !acceptedOcrParts.has(normalizePartKey(draft.partNumber)) &&
    !representedParts.has(normalizePartKey(draft.partNumber))
  ) {
    const entry = findCatalogEntry(draft.partNumber);
    partEvidence.push({
      id: "form-part-number",
      kind: "customer_choice",
      part: entry ? entry.part : draft.partNumber.trim(),
      field: "partNumber",
      wording: `Entered part number ${draft.partNumber.trim()}`,
      source: entry
        ? `Customer intake form (Watlow catalog · p. ${entry.page})`
        : "Customer intake form",
      ...(entry ? { sourceUrl: entry.url } : {}),
    });
  }

  for (const s of draft.ocrSuggestions) {
    if (s.status === "dismissed") continue;
    if (s.status === "accepted" && representedOcrIds.has(s.id)) continue;
    const ownerFileUrl = "/api/files/" + s.fileId;
    const catalogMatch =
      s.field === "partNumber" ? findCatalogEntry(s.suggestedValue) : null;
    const partValue =
      s.field === "partNumber"
        ? catalogMatch
          ? catalogMatch.part
          : s.suggestedValue.trim() || null
        : null;
    partEvidence.push({
      id: "ocr-" + s.id,
      kind:
        s.status === "accepted"
          ? "customer_confirmed_ocr"
          : "pending_ocr_suggestion",
      part: partValue,
      field: s.field,
      wording: `${s.label}: ${s.suggestedValue}`,
      source:
        s.status === "accepted"
          ? `Customer confirmed OCR from ${s.fileName}`
          : `Unconfirmed OCR from ${s.fileName}`,
      sourceUrl: ownerFileUrl,
      fileName: s.fileName,
      ...(s.status === "accepted" && s.reviewedAt
        ? { recordedAt: s.reviewedAt }
        : {}),
    });
  }

  const evidenceLines: string[] = [];
  evidenceLines.push("Intake source: Web customer request");
  evidenceLines.push(
    `Contact: ${contactName} · ${draft.contactEmail.trim()}` +
      (company ? ` · ${company}` : "") +
      (draft.phone.trim() ? ` · ${draft.phone.trim()}` : ""),
  );
  if (draft.neededByDate.trim()) {
    evidenceLines.push(`Needed by: ${draft.neededByDate.trim()} (customer provided)`);
  }
  if (draft.manufacturer.trim()) {
    evidenceLines.push(`Manufacturer: ${draft.manufacturer.trim()} (customer provided)`);
  }
  if (draft.partNumber.trim()) {
    evidenceLines.push(`Part number: ${draft.partNumber.trim()} (customer provided)`);
  } else if (draft.partNumberUnknown) {
    evidenceLines.push("Part number: Unknown / worn off (needs verification)");
  }
  if (draft.machine.trim()) {
    evidenceLines.push(`Machine / application: ${draft.machine.trim()} (customer provided)`);
  }

  const latestSelection = [...partEvidence]
    .reverse()
    .find(
      (e) =>
        !e.resolution &&
        (e.kind === "customer_choice" ||
          e.kind === "customer_correction" ||
          e.kind === "customer_withdrawal" ||
          (e.kind === "customer_confirmed_ocr" && Boolean(e.part))),
    );
  if (latestSelection) {
    if (latestSelection.kind === "customer_withdrawal") {
      evidenceLines.push(
        `Customer selection: Withdrawn / not sure (${latestSelection.wording})`,
      );
    } else if (latestSelection.part) {
      evidenceLines.push(
        `Customer selection: ${latestSelection.part} — ${latestSelection.wording} (${latestSelection.source}; unconfirmed until owner review)`,
      );
    }
  }

  const formatTracked = (
    label: string,
    f: TrackedField | null,
    isMeasurement = false,
  ) => {
    if (!f || !f.value.trim()) return;
    const displayValue = isMeasurement
      ? formatDraftMeasurement(f, draft.dimensionsUnit)
      : f.value;
    if (f.provenance === "customer_confirmed") {
      evidenceLines.push(`${label}: ${displayValue} (customer confirmed)`);
    } else if (f.provenance === "customer_provided") {
      evidenceLines.push(`${label}: ${displayValue} (customer provided)`);
    } else if (f.provenance === "customer_uncertain") {
      evidenceLines.push(
        `${label}: ${displayValue} (customer uncertain clue — needs verification${f.note ? `; ${f.note}` : ""})`,
      );
    } else if (f.provenance === "ocr_suggested") {
      evidenceLines.push(`${label}: ${displayValue} (OCR suggested — unconfirmed)`);
    } else {
      evidenceLines.push(`${label}: Unknown (customer not sure — team to verify)`);
    }
  };

  formatTracked("Voltage", draft.voltage);
  formatTracked("Wattage", draft.wattage);
  formatTracked("Length", draft.lengthValue, true);
  formatTracked("Diameter", draft.diameterValue, true);

  if (draft.earlierOrderRef.trim()) {
    evidenceLines.push(
      `Earlier order reference (clue for team to verify): ${draft.earlierOrderRef.trim()}`,
    );
  }

  const acceptedOcr = draft.ocrSuggestions.filter((s) => s.status === "accepted");
  if (acceptedOcr.length > 0) {
    evidenceLines.push(
      "Customer confirmed from OCR: " +
        acceptedOcr
          .map((s) => `${s.label}: ${s.suggestedValue} (${s.fileName})`)
          .join("; "),
    );
  }
  const pendingOcr = draft.ocrSuggestions.filter((s) => s.status === "pending");
  if (pendingOcr.length > 0) {
    evidenceLines.push(
      "OCR suggested (not confirmed by customer): " +
        pendingOcr
          .map((s) => `${s.label}: ${s.suggestedValue} (${s.fileName})`)
          .join("; "),
    );
  }

  const unresolved = computeUnresolvedItems(draft);
  if (unresolved.length > 0) {
    evidenceLines.push("Still to verify:\n- " + unresolved.join("\n- "));
  }
  if (draft.multipleItemsFlagged) {
    evidenceLines.push(
      "Multi-item flag: Customer requested multiple products; existing quote represents one line. Review additional items before quoting.",
    );
  }

  return {
    title,
    customer: customerLabel.slice(0, 160),
    company,
    contactName,
    draftId: draft.id,
    email: draft.contactEmail.trim(),
    notes: noteParts.join("\n").slice(0, 24000),
    evidence: evidenceLines.join("\n").slice(0, 6000),
    measurements,
    partEvidence,
    quantity: draft.quantity,
    channel: "Web" as const,
    files: ownerFiles,
    sample: false,
  };
}

// ---------- Public Watlow Catalog Search (Strictly Public, Zero Private Data) ----------

export const publicCatalogLookupParamsSchema = z.object({
  query: z.string().trim().max(400).optional(),
  partNumber: z.string().trim().max(120).optional(),
  manufacturer: z.string().trim().max(100).optional(),
  voltage: z.number().positive().max(10000).optional(),
  voltageCertainty: z.enum(["firm", "clue"]).optional(),
  watts: z.number().positive().max(1000000).optional(),
  lengthIn: z.number().positive().max(1000).optional(),
  diameterIn: z.number().positive().max(100).optional(),
});

export type PublicCatalogLookupInput = z.infer<
  typeof publicCatalogLookupParamsSchema
>;

export type PublicCatalogLookupResult = {
  ok: true;
  candidates: PublicCatalogCandidate[];
  distinguishingQuestion: string | null;
  lengthOptions: number[];
  verificationNotice: string;
};

export function searchPublicCatalog(
  rawInput: PublicCatalogLookupInput = {},
): PublicCatalogLookupResult {
  const input = publicCatalogLookupParamsSchema.parse(rawInput);
  const queryLower = (input.query ?? "").toLowerCase();
  const partClean = (input.partNumber ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "");
  const mfgLower = (input.manufacturer ?? "").toLowerCase();

  // If the customer explicitly asks for a different manufacturer (not Watlow) or a non-Watlow SKU, return no Watlow catalog hits.
  if (
    (mfgLower && !mfgLower.includes("watlow")) ||
    /\bmpi\b/i.test(queryLower) ||
    partClean.includes("MPI") ||
    /^PT\d{3,}/.test(partClean)
  ) {
    return {
      ok: true,
      candidates: [],
      distinguishingQuestion: null,
      lengthOptions: [],
      verificationNotice:
        "No matching items in our public Watlow pilot catalog. Submit your details and our team will source the exact part.",
    };
  }

  // Subtype conflict: if customer explicitly asks for a non-cartridge or non-heater type (e.g. transmitter, band/immersion), don't show cartridge heaters.
  if (
    /\b(?:melt\s+pressure|pressure\s+transmitter|transmitter|transducer|sensor|rtd|controller|band|strip|immersion|tubular|coil|radiant|duct|circulation|silicone|thermocouple)\b/i.test(
      queryLower,
    ) &&
    !/\b(?:cartridge|firerod)\b/i.test(queryLower)
  ) {
    return {
      ok: true,
      candidates: [],
      distinguishingQuestion: null,
      lengthOptions: [],
      verificationNotice:
        "Our public catalog preview currently covers pilot Watlow cartridge heaters. Submit your details and our team will identify the right replacement.",
    };
  }

  const allEntries: PublicCatalogCandidate[] = catalog.map((p) => ({
    part: p.part,
    manufacturer: "Watlow",
    description: p.description,
    voltage: p.voltage,
    watts: p.watts,
    lengthIn: p.lengthIn,
    diameterIn: p.diameterIn,
    specs: catalogSpecs(p),
    page: p.page,
    source: "Watlow catalog · p. " + p.page,
    url: p.url,
  }));

  let filtered = allEntries;

  if (partClean) {
    const exact = filtered.filter(
      (c) => c.part.toUpperCase().replace(/[^A-Z0-9]+/g, "") === partClean,
    );
    if (exact.length > 0) filtered = exact;
    else {
      const partial = filtered.filter((c) =>
        c.part.toUpperCase().replace(/[^A-Z0-9]+/g, "").includes(partClean),
      );
      if (partial.length > 0) filtered = partial;
      else filtered = [];
    }
  }

  if (filtered.length > 0 && input.voltage !== undefined && input.voltageCertainty !== "clue") {
    const voltMatches = filtered.filter(
      (c) => Math.abs(c.voltage - input.voltage!) <= 2,
    );
    filtered = voltMatches;
  }

  if (filtered.length > 0 && input.lengthIn !== undefined) {
    const lenMatches = filtered.filter(
      (c) => Math.abs(c.lengthIn - input.lengthIn!) <= 0.1,
    );
    if (lenMatches.length > 0) filtered = lenMatches;
  }

  if (filtered.length > 0 && input.watts !== undefined) {
    const wattMatches = filtered.filter(
      (c) => Math.abs(c.watts - input.watts!) <= 10,
    );
    if (wattMatches.length > 0) filtered = wattMatches;
  }

  const lengthOptions = [...new Set(filtered.map((c) => c.lengthIn))].sort(
    (a, b) => a - b,
  );
  const distinguishingQuestion =
    lengthOptions.length === 2
      ? `Was it the ${lengthOptions[0]}-inch or the ${lengthOptions[1]}-inch heater?`
      : null;

  return {
    ok: true,
    candidates: filtered,
    distinguishingQuestion,
    lengthOptions,
    verificationNotice:
      "Public Watlow catalog candidates are suggestions only. Heaters & Controls will verify exact fit before quoting.",
  };
}
