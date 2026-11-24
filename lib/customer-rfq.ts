import { z } from "zod";
import catalog from "@/data/watlow.json";
import { catalogSpecs, type Attachment } from "./domain";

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
});

export type TrackedField = z.infer<typeof trackedFieldSchema>;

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

  // Attachments, OCR suggestions, public catalog note & verification items
  attachments: CustomerAttachment[];
  ocrSuggestions: OcrSuggestion[];
  suggestedCatalogPart: string | null;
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
  if (/cartridge|firerod/.test(lowerDesc)) itemType = "cartridge heaters";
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
    pushUnique(`Voltage (${draft.voltage.value} suggested from attachment, unconfirmed)`);
  }
  if (draft.wattage?.provenance === "customer_uncertain") {
    pushUnique(`Wattage (${draft.wattage.value} is an uncertain clue)`);
  } else if (draft.wattage?.provenance === "unknown") {
    pushUnique("Wattage unknown");
  }
  if (draft.lengthValue?.provenance === "unknown") {
    pushUnique("Heater length not yet confirmed");
  } else if (draft.lengthValue?.provenance === "customer_uncertain") {
    pushUnique(`Heater length (${draft.lengthValue.value} is an uncertain clue)`);
  } else if (draft.lengthValue?.provenance === "ocr_suggested") {
    pushUnique(`Heater length (${draft.lengthValue.value} suggested from attachment, unconfirmed)`);
  }
  if (draft.diameterValue?.provenance === "unknown") {
    pushUnique("Heater diameter not yet confirmed");
  } else if (draft.diameterValue?.provenance === "customer_uncertain") {
    pushUnique(`Heater diameter (${draft.diameterValue.value} is an uncertain clue)`);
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
  if (patch.partNumber !== undefined) {
    next.partNumber = patch.partNumber;
    if (patch.partNumber.trim() && patch.partNumberUnknown === undefined) {
      next.partNumberUnknown = false;
    }
  }
  if (patch.partNumberUnknown !== undefined) {
    next.partNumberUnknown = patch.partNumberUnknown;
  }
  if (patch.machine !== undefined) next.machine = patch.machine;
  if (patch.voltage !== undefined) next.voltage = patch.voltage;
  if (patch.wattage !== undefined) next.wattage = patch.wattage;
  if (patch.lengthValue !== undefined) next.lengthValue = patch.lengthValue;
  if (patch.diameterValue !== undefined) next.diameterValue = patch.diameterValue;
  if (patch.dimensionsUnit !== undefined) {
    next.dimensionsUnit = patch.dimensionsUnit;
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
  if (patch.ocrSuggestions !== undefined) {
    next.ocrSuggestions = patch.ocrSuggestions;
  }
  if (patch.suggestedCatalogPart !== undefined) {
    next.suggestedCatalogPart = patch.suggestedCatalogPart;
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
    lengthValue: draft.lengthValue,
    diameterValue: draft.diameterValue,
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
    unresolvedItems: computeUnresolvedItems(draft),
    receipt:
      draft.status === "submitted" && draft.submittedReference && draft.submittedAt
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

  const classify = (label: string, field: TrackedField | null) => {
    if (!field || !field.value.trim()) return;
    if (
      field.provenance === "customer_confirmed" ||
      field.provenance === "customer_provided"
    ) {
      confirmedDetails.push({
        label,
        value: field.value,
        origin: originLabel(field.provenance),
      });
    } else if (
      field.provenance === "customer_uncertain" ||
      field.provenance === "ocr_suggested"
    ) {
      uncertainClues.push({
        label,
        value: field.value,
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
  classify("Length", draft.lengthValue);
  classify("Diameter", draft.diameterValue);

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
 * Preserves customer wording, contact details, quantity, attachments (mapped to owner /api/files/:id),
 * confirmed specs, uncertain clues, OCR provenance, and unresolved items.
 * Always leaves part confirmation, current cost, selling price, and approval pending.
 */
export function buildOwnerQuoteFromDraft(
  draft: CustomerDraft,
  ownerFiles: Attachment[],
) {
  const title = (draft.title.trim() || generateRequestTitle(draft)).slice(0, 160);
  const customerLabel = draft.company.trim()
    ? `${draft.company.trim()} (${draft.contactName.trim()})`
    : draft.contactName.trim();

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

  const evidenceLines: string[] = [];
  evidenceLines.push("Intake source: Web customer request");
  evidenceLines.push(
    `Contact: ${draft.contactName.trim()} · ${draft.contactEmail.trim()}` +
      (draft.company.trim() ? ` · ${draft.company.trim()}` : "") +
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

  const formatTracked = (label: string, f: TrackedField | null) => {
    if (!f || !f.value.trim()) return;
    if (f.provenance === "customer_confirmed") {
      evidenceLines.push(`${label}: ${f.value} (customer confirmed)`);
    } else if (f.provenance === "customer_provided") {
      evidenceLines.push(`${label}: ${f.value} (customer provided)`);
    } else if (f.provenance === "customer_uncertain") {
      evidenceLines.push(
        `${label}: ${f.value} (customer uncertain clue — needs verification${f.note ? `; ${f.note}` : ""})`,
      );
    } else if (f.provenance === "ocr_suggested") {
      evidenceLines.push(`${label}: ${f.value} (OCR suggested — unconfirmed)`);
    } else {
      evidenceLines.push(`${label}: Unknown (customer not sure — team to verify)`);
    }
  };

  formatTracked("Voltage", draft.voltage);
  formatTracked("Wattage", draft.wattage);
  formatTracked("Length", draft.lengthValue);
  formatTracked("Diameter", draft.diameterValue);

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
    email: draft.contactEmail.trim(),
    notes: noteParts.join("\n").slice(0, 24000),
    evidence: evidenceLines.join("\n").slice(0, 6000),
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

  // If the customer explicitly asks for a different manufacturer (not Watlow), return no Watlow catalog hits.
  if (mfgLower && !mfgLower.includes("watlow")) {
    return {
      ok: true,
      candidates: [],
      distinguishingQuestion: null,
      lengthOptions: [],
      verificationNotice:
        "No matching items in our public Watlow pilot catalog. Submit your details and our team will source the exact part.",
    };
  }

  // Subtype conflict: if customer explicitly asks for a non-cartridge type (e.g. band/immersion), don't show cartridge heaters.
  if (
    /\b(?:band|strip|immersion|tubular|coil|radiant|duct|circulation|silicone|thermocouple)\b/i.test(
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
