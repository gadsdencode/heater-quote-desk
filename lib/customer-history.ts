import "server-only";
import { z } from "zod";
import catalog from "@/data/watlow.json";
import {
  getCustomerLinkedRawRequest,
  listCustomerLinkedRawRequests,
  type LinkedRawCustomerRequest,
} from "./store";
import {
  formatMeasurement,
  measurementToInches,
  quoteNo,
  type Quote,
} from "./domain";
import type { CustomerDraftPatch, TrackedField } from "./customer-rfq";

export type CustomerVisibleStatus =
  | "Received"
  | "Needs details"
  | "In review"
  | "Quote ready";

export type CustomerSpecItem = {
  label: string;
  value: string;
  certainty: "confirmed" | "uncertain" | "unknown";
  note?: string;
};

export type CustomerSafeRequestSummary = {
  quoteId: string;
  reference: string;
  date: string;
  submittedAt: string;
  status: CustomerVisibleStatus;
  title: string;
  description: string;
  quantity: number;
  machine: string;
  manufacturer: string;
  requestedPartNumber: string;
  confirmedPartNumber: string | null;
  partNumberUnknown: boolean;
  specs: CustomerSpecItem[];
  earlierOrderRef: string;
  neededByDate: string;
  url: string;
};

export type CustomerSafeRequestDetail = CustomerSafeRequestSummary & {
  contactName: string;
  contactEmail: string;
  company: string;
  multipleItemsFlagged: boolean;
  additionalItemsNote: string;
  unresolvedItems: string[];
  attachments: Array<{
    name: string;
    mime: string;
  }>;
  recordKind: "previous_quote_request";
  statusNote: string;
};

export function customerVisibleStatusForQuote(q: Quote): CustomerVisibleStatus {
  if (q.delivery || q.approved) return "Quote ready";
  if (q.clarification && !q.replies.length) return "Needs details";
  if (q.confirmed) return "In review";
  return "Received";
}

function statusDescription(status: CustomerVisibleStatus): string {
  switch (status) {
    case "Quote ready":
      return "Your quote has been prepared by Heaters & Controls Company. Current pricing for any new request still requires current supplier cost confirmation.";
    case "Needs details":
      return "Our team has a quick clarification question before finalizing the exact part.";
    case "In review":
      return "Part selection is under review with our quoting desk.";
    case "Received":
      return "Your quote request was received and is queued for team review.";
  }
}

function certaintyOf(field: TrackedField): "confirmed" | "uncertain" | "unknown" {
  if (field.provenance === "unknown") return "unknown";
  if (
    field.provenance === "customer_uncertain" ||
    field.provenance === "ocr_suggested"
  ) {
    return "uncertain";
  }
  return "confirmed";
}

function partKey(part: string): string {
  return part.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

function catalogEntryForPart(part: string | null | undefined) {
  if (!part?.trim()) return null;
  const key = partKey(part);
  return catalog.find((entry) => partKey(entry.part) === key) ?? null;
}

function measurementConflicts(
  field: TrackedField | null | undefined,
  targetInches: number,
): boolean {
  if (!field || field.provenance === "unknown") return false;
  const inches = measurementToInches(field);
  if (inches === null) return false;
  return Math.abs(inches - targetInches) > 0.05;
}

function alignedInchField(amount: number, noun: string): TrackedField {
  return {
    value: `${amount} in`,
    numericValue: amount,
    unit: "in",
    provenance: "customer_provided",
    note: `Matches the ${noun} on the confirmed part from the previous request. Confirm it still applies.`,
  };
}

function specsFromLinkedRequest(raw: LinkedRawCustomerRequest): CustomerSpecItem[] {
  const { draft, quote } = raw;
  const specs: CustomerSpecItem[] = [];

  if (draft) {
    if (draft.voltage) {
      specs.push({
        label: "Voltage",
        value: draft.voltage.provenance === "unknown" ? "Unknown" : draft.voltage.value,
        certainty: certaintyOf(draft.voltage),
        ...(draft.voltage.note ? { note: draft.voltage.note } : {}),
      });
    }
    if (draft.wattage) {
      specs.push({
        label: "Wattage",
        value: draft.wattage.provenance === "unknown" ? "Unknown" : draft.wattage.value,
        certainty: certaintyOf(draft.wattage),
        ...(draft.wattage.note ? { note: draft.wattage.note } : {}),
      });
    }
    const confirmedCatalog = catalogEntryForPart(quote.confirmed?.part);
    if (draft.lengthValue || confirmedCatalog) {
      const originalLength = draft.lengthValue
        ? draft.lengthValue.provenance === "unknown"
          ? "Unknown"
          : formatMeasurement(draft.lengthValue, {
              fallbackUnit:
                draft.lengthValue.unit === undefined
                  ? draft.dimensionsUnit
                  : null,
            })
        : "";
      const confirmedLengthDiffers = Boolean(
        confirmedCatalog &&
          (!draft.lengthValue ||
            draft.lengthValue.provenance === "unknown" ||
            measurementConflicts(draft.lengthValue, confirmedCatalog.lengthIn)),
      );
      if (confirmedLengthDiffers && confirmedCatalog) {
        specs.push({
          label: "Length",
          value: `${confirmedCatalog.lengthIn} in`,
          certainty: "confirmed",
          note: originalLength
            ? `Original request recorded ${originalLength}. Confirmed part ${confirmedCatalog.part} is ${confirmedCatalog.lengthIn} in.`
            : `Confirmed part ${confirmedCatalog.part} is ${confirmedCatalog.lengthIn} in. The original request did not record a length.`,
        });
      } else if (draft.lengthValue) {
        specs.push({
          label: "Length",
          value: originalLength || "Unknown",
          certainty: certaintyOf(draft.lengthValue),
          ...(draft.lengthValue.note ? { note: draft.lengthValue.note } : {}),
        });
      }
    }
    if (draft.diameterValue) {
      specs.push({
        label: "Diameter",
        value:
          draft.diameterValue.provenance === "unknown"
            ? "Unknown"
            : formatMeasurement(draft.diameterValue, {
                fallbackUnit:
                  draft.diameterValue.unit === undefined
                    ? draft.dimensionsUnit
                    : null,
              }),
        certainty: certaintyOf(draft.diameterValue),
        ...(draft.diameterValue.note ? { note: draft.diameterValue.note } : {}),
      });
    }
    return specs;
  }

  // Fallback when linked directly to a Quote without a customer_drafts row
  if (quote.measurements?.length) {
    specs.push({
      label: "Length",
      value: formatMeasurement(quote.measurements.length),
      certainty:
        quote.measurements.length.provenance === "unknown"
          ? "unknown"
          : quote.measurements.length.provenance === "customer_uncertain"
            ? "uncertain"
            : "confirmed",
    });
  }
  if (quote.measurements?.diameter) {
    specs.push({
      label: "Diameter",
      value: formatMeasurement(quote.measurements.diameter),
      certainty:
        quote.measurements.diameter.provenance === "unknown"
          ? "unknown"
          : quote.measurements.diameter.provenance === "customer_uncertain"
            ? "uncertain"
            : "confirmed",
    });
  }
  return specs;
}

/**
 * Projects a linked Quote + optional CustomerDraft into a strictly customer-safe view.
 * NEVER includes owner notes, supplier cost, markup, internal replies, clarification/delivery bodies,
 * or owner-side historical records.
 */
export function toCustomerSafeRequestDetail(
  raw: LinkedRawCustomerRequest,
): CustomerSafeRequestDetail {
  const { link, quote, draft } = raw;
  const status = customerVisibleStatusForQuote(quote);
  const reference = link.reference || quoteNo(quote);
  const submittedAt = draft?.submittedAt || quote.created || link.createdAt;
  const date = submittedAt.slice(0, 10);

  const description =
    draft?.description?.trim() ||
    draft?.originalMessage?.trim() ||
    quote.title;

  const requestedPartNumber =
    draft?.partNumber?.trim() || draft?.suggestedCatalogPart?.trim() || "";
  const confirmedPartNumber = quote.confirmed?.part?.trim() || null;

  return {
    quoteId: quote.id,
    reference,
    date,
    submittedAt,
    status,
    title: draft?.title?.trim() || quote.title,
    description,
    quantity: draft?.quantity ?? quote.quantity,
    machine: draft?.machine?.trim() || "",
    manufacturer:
      draft?.manufacturer?.trim() || quote.confirmed?.manufacturer?.trim() || "",
    requestedPartNumber,
    confirmedPartNumber,
    partNumberUnknown: Boolean(draft?.partNumberUnknown && !requestedPartNumber),
    specs: specsFromLinkedRequest(raw),
    earlierOrderRef: draft?.earlierOrderRef?.trim() || "",
    neededByDate: draft?.neededByDate?.trim() || "",
    url: `/my-requests/${encodeURIComponent(quote.id)}`,
    contactName: draft?.contactName?.trim() || quote.contactName?.trim() || "",
    contactEmail: draft?.contactEmail?.trim() || quote.email,
    company: draft?.company?.trim() || quote.company?.trim() || "",
    multipleItemsFlagged: Boolean(draft?.multipleItemsFlagged),
    additionalItemsNote: draft?.additionalItemsNote?.trim() || "",
    unresolvedItems: draft?.unresolvedItems ? [...draft.unresolvedItems] : [],
    attachments: (draft?.attachments ?? []).map((a) => ({
      name: a.name,
      mime: a.mime,
    })),
    recordKind: "previous_quote_request",
    statusNote: statusDescription(status),
  };
}

export async function listCustomerSavedRequests(
  userId: string,
): Promise<CustomerSafeRequestSummary[]> {
  const rows = await listCustomerLinkedRawRequests(userId);
  return rows.map((row) => {
    const detail = toCustomerSafeRequestDetail(row);
    return {
      quoteId: detail.quoteId,
      reference: detail.reference,
      date: detail.date,
      submittedAt: detail.submittedAt,
      status: detail.status,
      title: detail.title,
      description: detail.description,
      quantity: detail.quantity,
      machine: detail.machine,
      manufacturer: detail.manufacturer,
      requestedPartNumber: detail.requestedPartNumber,
      confirmedPartNumber: detail.confirmedPartNumber,
      partNumberUnknown: detail.partNumberUnknown,
      specs: detail.specs,
      earlierOrderRef: detail.earlierOrderRef,
      neededByDate: detail.neededByDate,
      url: detail.url,
    };
  });
}

export async function getCustomerSavedRequestDetail(
  userId: string,
  quoteId: string,
): Promise<CustomerSafeRequestDetail | null> {
  const row = await getCustomerLinkedRawRequest(userId, quoteId);
  if (!row) return null;
  return toCustomerSafeRequestDetail(row);
}

/**
 * Builds a draft prefill patch from a previously saved customer request while preserving
 * uncertainty provenance and keeping the original request intact.
 */
export async function buildReorderDraftPatchForCustomer(input: {
  userId: string;
  sourceQuoteId: string;
  fallbackName?: string;
  fallbackEmail?: string;
}): Promise<{ patch: CustomerDraftPatch; sourceReference: string } | null> {
  const row = await getCustomerLinkedRawRequest(input.userId, input.sourceQuoteId);
  if (!row) return null;
  const detail = toCustomerSafeRequestDetail(row);
  const { draft } = row;

  const patch: CustomerDraftPatch = {
    title: detail.title,
    description: detail.description,
    manufacturer: detail.manufacturer,
    machine: detail.machine,
    quantity: detail.quantity,
    earlierOrderRef: `Based on previous quote request ${detail.reference}`,
    contactName: detail.contactName || input.fallbackName || "",
    contactEmail: detail.contactEmail || input.fallbackEmail || "",
    company: detail.company,
  };

  if (draft) {
    const confirmedPart = detail.confirmedPartNumber;
    const confirmedCatalog = catalogEntryForPart(confirmedPart);
    const originalPart = draft.partNumber.trim();
    const partSuperseded = Boolean(
      confirmedPart &&
        originalPart &&
        partKey(originalPart) !== partKey(confirmedPart),
    );
    const carryConfirmedPart = Boolean(
      confirmedPart && (partSuperseded || !originalPart),
    );

    if (carryConfirmedPart && confirmedPart) {
      const carriedPart = confirmedCatalog?.part ?? confirmedPart;
      patch.partNumber = carriedPart;
      patch.partNumberUnknown = false;
      patch.suggestedCatalogPart = carriedPart;
      patch.customerSelection = {
        kind: partSuperseded ? "correction" : "explicit_choice",
        part: carriedPart,
        lengthIn: confirmedCatalog?.lengthIn ?? null,
        field: "partNumber",
        wording: partSuperseded
          ? `Carry forward confirmed part ${carriedPart} instead of ${originalPart}.`
          : `Carry forward confirmed part ${carriedPart} from the previous request.`,
        source: "Previous request confirmed by the quoting desk",
      };
    } else if (originalPart) {
      patch.partNumber = originalPart;
      patch.partNumberUnknown = false;
    } else {
      patch.partNumberUnknown = draft.partNumberUnknown;
    }

    if (draft.voltage) patch.voltage = { ...draft.voltage };
    if (draft.wattage) patch.wattage = { ...draft.wattage };

    const alignLength = Boolean(
      confirmedCatalog &&
        (partSuperseded ||
          !draft.lengthValue ||
          draft.lengthValue.provenance === "unknown" ||
          measurementConflicts(draft.lengthValue, confirmedCatalog.lengthIn)),
    );
    if (alignLength && confirmedCatalog) {
      patch.lengthValue = alignedInchField(confirmedCatalog.lengthIn, "length");
      patch.dimensionsUnit = "in";
    } else if (draft.lengthValue) {
      patch.lengthValue = { ...draft.lengthValue };
    }

    const alignDiameter = Boolean(
      confirmedCatalog &&
        draft.diameterValue &&
        measurementConflicts(draft.diameterValue, confirmedCatalog.diameterIn),
    );
    if (alignDiameter && confirmedCatalog) {
      patch.diameterValue = alignedInchField(
        confirmedCatalog.diameterIn,
        "diameter",
      );
    } else if (draft.diameterValue) {
      patch.diameterValue = { ...draft.diameterValue };
    }

    if (!alignLength) patch.dimensionsUnit = draft.dimensionsUnit;
    if (draft.phone.trim()) patch.phone = draft.phone.trim();
  } else if (detail.confirmedPartNumber) {
    const carriedPart =
      catalogEntryForPart(detail.confirmedPartNumber)?.part ??
      detail.confirmedPartNumber;
    patch.partNumber = carriedPart;
    patch.partNumberUnknown = false;
    patch.suggestedCatalogPart = carriedPart;
    const entry = catalogEntryForPart(carriedPart);
    if (entry) {
      patch.lengthValue = alignedInchField(entry.lengthIn, "length");
      patch.dimensionsUnit = "in";
    }
    patch.customerSelection = {
      kind: "explicit_choice",
      part: carriedPart,
      lengthIn: entry?.lengthIn ?? null,
      field: "partNumber",
      wording: `Carry forward confirmed part ${carriedPart} from the previous request.`,
      source: "Previous request confirmed by the quoting desk",
    };
  }

  // Prices, supplier cost, and markup stay on the original quote. This patch
  // never copies them onto the new request.

  return { patch, sourceReference: detail.reference };
}

// ---------- Read-only AI history lookup tool (verified customer only) ----------

export const customerHistoryLookupParamsSchema = z.object({
  query: z
    .string()
    .trim()
    .max(240)
    .optional()
    .describe(
      "Free-text search terms from the customer's message (for example 'molding press', 'Watlow', 'cartridge heater').",
    ),
  machine: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Machine or application mentioned by the customer."),
  manufacturer: z
    .string()
    .trim()
    .max(80)
    .optional()
    .describe("Manufacturer name if mentioned (for example 'Watlow')."),
  reference: z
    .string()
    .trim()
    .max(40)
    .optional()
    .describe("Quote request reference if the customer gave one (for example 'Q-0002')."),
  limit: z.number().int().min(1).max(10).optional(),
});

export type CustomerHistoryLookupParams = z.infer<
  typeof customerHistoryLookupParamsSchema
>;

export type CustomerHistoryLookupItem = {
  recordKind: "previous_quote_request";
  reference: string;
  date: string;
  status: CustomerVisibleStatus;
  title: string;
  description: string;
  quantity: number;
  machine: string;
  manufacturer: string;
  requestedPartNumber: string | null;
  confirmedPartNumber: string | null;
  partNumberUnknown: boolean;
  specs: CustomerSpecItem[];
  url: string;
};

export type CustomerHistoryLookupResult = {
  ok: true;
  totalSavedRequests: number;
  results: CustomerHistoryLookupItem[];
  note: string;
};

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export async function searchCustomerSavedRequests(
  userId: string,
  params: CustomerHistoryLookupParams,
): Promise<CustomerHistoryLookupResult> {
  const all = await listCustomerSavedRequests(userId);
  const limit = params.limit ?? 5;

  if (all.length === 0) {
    return {
      ok: true,
      totalSavedRequests: 0,
      results: [],
      note: "No previously saved quote requests are linked to this signed-in account yet.",
    };
  }

  const refFilter = params.reference?.trim().toLowerCase() || "";
  const tokens = [
    ...tokenize(params.query || ""),
    ...tokenize(params.machine || ""),
    ...tokenize(params.manufacturer || ""),
  ];

  const scored = all.map((item) => {
    const haystack = [
      item.reference,
      item.title,
      item.description,
      item.machine,
      item.manufacturer,
      item.requestedPartNumber,
      item.confirmedPartNumber ?? "",
      ...item.specs.map((s) => `${s.label} ${s.value}`),
    ]
      .join(" ")
      .toLowerCase();

    let score = 0;
    if (refFilter && item.reference.toLowerCase().includes(refFilter)) {
      score += 50;
    }
    if (
      params.machine?.trim() &&
      item.machine.toLowerCase().includes(params.machine.trim().toLowerCase())
    ) {
      score += 20;
    }
    if (
      params.manufacturer?.trim() &&
      item.manufacturer
        .toLowerCase()
        .includes(params.manufacturer.trim().toLowerCase())
    ) {
      score += 10;
    }
    for (const tok of tokens) {
      if (haystack.includes(tok)) score += 4;
    }
    return { item, score };
  });

  const hasFilters = Boolean(
    refFilter ||
      tokens.length > 0 ||
      params.machine?.trim() ||
      params.manufacturer?.trim(),
  );

  const matched = hasFilters
    ? scored
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((s) => s.item)
    : all.slice(0, limit);

  return {
    ok: true,
    totalSavedRequests: all.length,
    results: matched.map((item) => ({
      recordKind: "previous_quote_request",
      reference: item.reference,
      date: item.date,
      status: item.status,
      title: item.title,
      description: item.description,
      quantity: item.quantity,
      machine: item.machine,
      manufacturer: item.manufacturer,
      requestedPartNumber: item.requestedPartNumber || null,
      confirmedPartNumber: item.confirmedPartNumber,
      partNumberUnknown: item.partNumberUnknown,
      specs: item.specs,
      url: item.url,
    })),
    note:
      matched.length > 0
        ? "These are previous quote requests saved to this customer's account (not verified completed purchases). Preserve uncertain specs, let the customer confirm their current choice, and remember that current pricing requires current supplier cost and owner confirmation."
        : "No saved quote requests on this account matched those search terms.",
  };
}
