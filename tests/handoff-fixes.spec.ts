import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "../lib/client";
import {
  createIsolatedStorage,
  startAppProcess,
  startFixtureServer,
  type ManagedProcess,
} from "./helpers/app-process";
import {
  getOwnerCookieHeader,
  signInAsOwner,
  signInOwnerApi,
} from "./helpers/auth";
import {
  applyDraftPatch,
  buildCustomerReceipt,
  buildOwnerQuoteFromDraft,
  createEmptyCustomerDraft,
  type CustomerDraft,
} from "../lib/customer-rfq";
import {
  canonicalCustomerForRecord,
  confirmationDecision,
  convertMeasurement,
  formatMeasurement,
  hydrateLegacyQuote,
  matchesFor,
  measurementToInches,
  normalizeTrackedMeasurement,
  quoteMeasurementLines,
  resolveQuoteAccount,
  sameAccount,
  type Attachment,
  type Quote,
  type RecordItem,
} from "../lib/domain";
import {
  searchQuoteSources,
  type SearchQuoteSourcesSuccess,
} from "../lib/search";

const FIXTURE_URL = "http://127.0.0.1:3188";
const WATLOW_PROMPT =
  "Can you quote me two more of the Watlow cartridge heaters we bought for our molding press last year? I think they were 240V. The part number’s worn off, but I attached a photo.";

async function waitForCustomerChatIdle(page: Page, timeout = 30000) {
  await expect(page.locator(".compose-box")).toHaveAttribute(
    "data-responding",
    "false",
    { timeout },
  );
}

async function resetFixtureStats(fixtureUrl = FIXTURE_URL) {
  const res = await fetch(`${fixtureUrl}/reset-stats`, { method: "POST" });
  expect(res.ok).toBe(true);
}

async function getFixtureStats(fixtureUrl = FIXTURE_URL): Promise<{
  inferenceCalls: number;
  requests: Array<{ messages: unknown[] }>;
}> {
  const res = await fetch(`${fixtureUrl}/stats`);
  expect(res.ok).toBe(true);
  return (await res.json()) as {
    inferenceCalls: number;
    requests: Array<{ messages: unknown[] }>;
  };
}

async function seedReviewedRecordAt(
  baseUrl: string,
  fields: {
    customer: string;
    manufacturer: string;
    part: string;
    description: string;
    machine: string;
    specs: string;
    reference: string;
    date: string;
    lastCents: number | null;
  },
): Promise<RecordItem> {
  const ownerCookie = await getOwnerCookieHeader(baseUrl);
  const bytes = await readFile(
    join(process.cwd(), "public", "samples", "NLM-1041.pdf"),
  );
  const form = new FormData();
  form.append(
    "file",
    new Blob([bytes], { type: "application/pdf" }),
    fields.reference + ".pdf",
  );
  const uploadRes = await fetch(`${baseUrl}/api/desk`, {
    method: "POST",
    headers: { origin: baseUrl, cookie: ownerCookie },
    body: form,
  });
  expect(uploadRes.ok).toBeTruthy();
  const uploaded = (await uploadRes.json()) as Attachment;
  const fileId = uploaded.url.split("/").pop()!;
  const res = await fetch(`${baseUrl}/api/desk`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      origin: baseUrl,
      cookie: ownerCookie,
    },
    body: JSON.stringify({
      action: "record",
      ...fields,
      file: fileId,
    }),
  });
  expect(res.ok).toBeTruthy();
  return (await res.json()) as RecordItem;
}

function makeQuote(overrides: Partial<Quote> = {}): Quote {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    seq: 42,
    rev: 0,
    title: "Watlow cartridge heaters — Molding press",
    customer: "Northline Molding (Jordan Taylor)",
    company: "Northline Molding",
    contactName: "Jordan Taylor",
    email: "jordan@northline.example",
    notes: "Need three Watlow cartridge heaters for molding press.",
    quantity: 3,
    channel: "Web",
    sample: false,
    created: "2026-11-24T12:00:00.000Z",
    files: [],
    replies: [],
    confirmed: null,
    costCents: null,
    priceCents: null,
    markup: 25,
    approved: null,
    clarification: null,
    delivery: null,
    ...overrides,
  };
}

function makeRecord(overrides: Partial<RecordItem> = {}): RecordItem {
  return {
    id: "rec-1",
    customer: "Northline Molding",
    manufacturer: "Watlow",
    part: "G6A92-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Molding press",
    specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
    reference: "NLM-9001",
    date: "2025-11-18",
    lastCents: 18500,
    original: {
      name: "NLM-9001.pdf",
      mime: "application/pdf",
      url: "/api/files/rec-1",
    },
    sample: false,
    ...overrides,
  };
}

test.describe("Deterministic decision, measurement, and account identity rules", () => {
  test("1. Measurement formatting: metric, catalog inches on mm form, already-unitized text, selector changes, conversion certainty, and legacy unknown unit", () => {
    // Entering 152.4 and 9.525 with mm selected produces unambiguous mm values.
    let draft = createEmptyCustomerDraft("draft-metric");
    draft = applyDraftPatch(draft, { dimensionsUnit: "mm" });
    draft = applyDraftPatch(draft, {
      lengthValue: { value: "152.4", provenance: "customer_provided" },
      diameterValue: { value: "9.525", provenance: "customer_provided" },
      contactName: "Jordan Taylor",
      contactEmail: "jordan@northline.example",
      description: "Metric cartridge heater replacement",
    });

    expect(formatMeasurement(draft.lengthValue)).toBe("152.4 mm");
    expect(formatMeasurement(draft.diameterValue)).toBe("9.525 mm");
    expect(draft.lengthValue?.unit).toBe("mm");
    expect(draft.diameterValue?.unit).toBe("mm");
    expect(measurementToInches(draft.lengthValue)).toBe(6);
    expect(measurementToInches(draft.diameterValue)).toBe(0.375);

    // Changing the unit selector back to inches must NOT silently reinterpret saved mm measurements.
    const afterSelectorToggle = applyDraftPatch(draft, { dimensionsUnit: "in" });
    expect(formatMeasurement(afterSelectorToggle.lengthValue)).toBe("152.4 mm");
    expect(formatMeasurement(afterSelectorToggle.diameterValue)).toBe("9.525 mm");

    // Selecting the 6-inch catalog card while the form is set to mm still represents 6 inches (never "6 mm").
    let metricCatalogDraft = createEmptyCustomerDraft("draft-cat-mm");
    metricCatalogDraft = applyDraftPatch(metricCatalogDraft, {
      dimensionsUnit: "mm",
    });
    metricCatalogDraft = applyDraftPatch(metricCatalogDraft, {
      lengthValue: {
        value: "6 in",
        numericValue: 6,
        unit: "in",
        provenance: "customer_provided",
      },
      suggestedCatalogPart: "G6A92-L12",
    });
    expect(formatMeasurement(metricCatalogDraft.lengthValue)).toBe("6 in");
    expect(formatMeasurement(metricCatalogDraft.lengthValue)).not.toBe("6 mm");
    expect(measurementToInches(metricCatalogDraft.lengthValue)).toBe(6);

    // Already-unitized text such as "6 in" or "6 in in" never duplicates units.
    const alreadyUnitized = normalizeTrackedMeasurement(
      { value: "6 in", provenance: "customer_provided" },
      "in",
    );
    expect(alreadyUnitized.value).toBe("6 in");
    expect(formatMeasurement(alreadyUnitized)).toBe("6 in");
    const dupGuard = normalizeTrackedMeasurement(
      { value: "6 in in", provenance: "customer_provided" },
      "in",
    );
    expect(dupGuard.value).toBe("6 in");

    // Unknown stays unknown.
    const unknownLen = normalizeTrackedMeasurement(
      { value: "Unknown", provenance: "unknown" },
      "mm",
    );
    expect(formatMeasurement(unknownLen)).toBe("Unknown");
    expect(unknownLen.unit).toBeNull();
    expect(measurementToInches(unknownLen)).toBeNull();

    // Unit conversion never increases certainty/provenance.
    const uncertainMm = {
      numericValue: 152.4,
      unit: "mm" as const,
      provenance: "customer_uncertain" as const,
      note: "Rough caliper read",
    };
    const convertedIn = convertMeasurement(uncertainMm, "in");
    expect(convertedIn.numericValue).toBe(6);
    expect(convertedIn.unit).toBe("in");
    expect(convertedIn.provenance).toBe("customer_uncertain");

    const ocrMm = {
      numericValue: 101.6,
      unit: "mm" as const,
      provenance: "ocr_suggested" as const,
    };
    const convertedOcr = convertMeasurement(ocrMm, "in");
    expect(convertedOcr.numericValue).toBe(4);
    expect(convertedOcr.provenance).toBe("ocr_suggested");

    // Receipt and owner quote preserve formatted metric units.
    const receipt = buildCustomerReceipt({
      ...draft,
      status: "submitted",
      submittedReference: "Q-0099",
      submittedAt: "2026-11-24T12:00:00.000Z",
    });
    expect(receipt.confirmedDetails).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Length", value: "152.4 mm" }),
        expect.objectContaining({ label: "Diameter", value: "9.525 mm" }),
      ]),
    );
    const ownerPayload = buildOwnerQuoteFromDraft(draft, []);
    expect(ownerPayload.evidence).toContain("Length: 152.4 mm (customer provided)");
    expect(ownerPayload.evidence).toContain("Diameter: 9.525 mm (customer provided)");

    // Legacy quote recovery: reliable linked draft recovers "152.4 mm",
    // while a legacy bare number with no reliable link displays "unit unverified".
    const legacyQuoteWithoutMeasurements = makeQuote({
      company: undefined,
      contactName: undefined,
      measurements: undefined,
      partEvidence: undefined,
      evidence: [
        "Intake source: Web customer request",
        "Contact: Jordan Taylor · jordan@northline.example · Northline Molding",
        "Length: 152.4 (customer provided)",
        "Diameter: 9.525 (customer provided)",
      ].join("\n"),
    });

    const hydratedUnlinked = hydrateLegacyQuote(
      legacyQuoteWithoutMeasurements,
      null,
    );
    const unlinkedLines = quoteMeasurementLines(hydratedUnlinked);
    expect(unlinkedLines).toEqual([
      {
        label: "Length",
        formatted: "152.4 (unit unverified)",
        provenance: "customer_provided",
      },
      {
        label: "Diameter",
        formatted: "9.525 (unit unverified)",
        provenance: "customer_provided",
      },
    ]);

    const hydratedFromDraft = hydrateLegacyQuote(
      legacyQuoteWithoutMeasurements,
      {
        id: "legacy-draft-1",
        company: "Northline Molding",
        contactName: "Jordan Taylor",
        dimensionsUnit: "mm",
        lengthValue: { value: "152.4", provenance: "customer_provided" },
        diameterValue: { value: "9.525", provenance: "customer_provided" },
      },
    );
    const recoveredLines = quoteMeasurementLines(hydratedFromDraft);
    expect(recoveredLines).toEqual([
      {
        label: "Length",
        formatted: "152.4 mm",
        provenance: "customer_provided",
      },
      {
        label: "Diameter",
        formatted: "9.525 mm",
        provenance: "customer_provided",
      },
    ]);
  });

  test("2. Confirmation eligibility: bare notes/seen catalog/pending OCR never auto-qualify; explicit choice resolves immediately; OCR conflict blocks both; withdrawal/voltage-only/corrections enforced", () => {
    const historyRecords: RecordItem[] = [
      makeRecord({
        id: "hist-g4",
        part: "G4A87-L12",
        specs: "4 in long · 240 V · 250 W · 0.375 in dia.",
        reference: "NLM-2041",
      }),
      makeRecord({
        id: "hist-g6",
        part: "G6A92-L12",
        specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
        reference: "NLM-2086",
      }),
    ];

    // 2a. Bare part number in notes or prose NEVER makes a part eligible on its own.
    const bareNotesQuote = makeQuote({
      notes: "Maybe G4A87-L12? Not really sure which cartridge heater we need.",
      evidence: "Generated note mentioning G4A87-L12",
      partEvidence: [
        {
          id: "seen-G4A87-L12",
          kind: "catalog_suggestion_seen",
          part: "G4A87-L12",
          wording: "Viewed public catalog candidate G4A87-L12",
          source: "Watlow catalog · p. 37",
        },
      ],
    });
    const bareMatches = matchesFor(bareNotesQuote, historyRecords);
    const bareDecision = confirmationDecision(bareNotesQuote, bareMatches);
    expect(bareDecision.resolvedPart).toBeNull();
    expect(bareDecision.eligibleMatchIds).toEqual([]);
    expect(bareDecision.needsClarification).toBe(true);

    // Also when no prior customer orders exist (catalog-only): bare notes still do not auto-qualify.
    const bareCatalogQuote = makeQuote({
      company: "Brand New Co",
      customer: "Brand New Co (Sam)",
      notes: "Might be G4A87-L12",
      partEvidence: undefined,
    });
    const bareCatalogMatches = matchesFor(bareCatalogQuote, []);
    const bareCatalogDecision = confirmationDecision(
      bareCatalogQuote,
      bareCatalogMatches,
    );
    expect(bareCatalogDecision.resolvedPart).toBeNull();
    expect(bareCatalogDecision.eligibleMatchIds).toEqual([]);

    // 2b. Unaccepted pending OCR alone NEVER makes G4A87-L12 eligible.
    const pendingOcrOnlyQuote = makeQuote({
      evidence:
        "OCR suggested (not confirmed by customer): Part number: G4A87-L12 (NLM-1041.pdf)",
      partEvidence: [
        {
          id: "ocr-1",
          kind: "pending_ocr_suggestion",
          part: "G4A87-L12",
          field: "partNumber",
          wording: "Part number: G4A87-L12",
          source: "Unconfirmed OCR from NLM-1041.pdf",
          fileName: "NLM-1041.pdf",
        },
      ],
    });
    const ocrOnlyMatches = matchesFor(pendingOcrOnlyQuote, []);
    expect(ocrOnlyMatches.map((m) => m.part).sort()).toEqual([
      "G4A87-L12",
      "G6A92-L12",
    ]);
    const ocrOnlyDecision = confirmationDecision(
      pendingOcrOnlyQuote,
      ocrOnlyMatches,
    );
    expect(ocrOnlyDecision.resolvedPart).toBeNull();
    expect(ocrOnlyDecision.eligibleMatchIds).toEqual([]);

    // 2c. Explicit 6-inch customer selection with no conflicting evidence -> G6A92-L12 eligible immediately.
    const explicit6Quote = makeQuote({
      partEvidence: [
        {
          id: "seen-G4A87-L12",
          kind: "catalog_suggestion_seen",
          part: "G4A87-L12",
          wording: "Viewed public catalog candidate G4A87-L12",
          source: "Watlow catalog · p. 37",
        },
        {
          id: "seen-G6A92-L12",
          kind: "catalog_suggestion_seen",
          part: "G6A92-L12",
          wording: "Viewed public catalog candidate G6A92-L12",
          source: "Watlow catalog · p. 38",
        },
        {
          id: "sel-1",
          kind: "customer_choice",
          part: "G6A92-L12",
          wording: "Selected 6-inch heater (G6A92-L12)",
          source: "Watlow catalog · p. 38",
        },
      ],
    });
    const explicit6Matches = matchesFor(explicit6Quote, historyRecords);
    const explicit6Decision = confirmationDecision(
      explicit6Quote,
      explicit6Matches,
    );
    expect(explicit6Decision.needsClarification).toBe(false);
    expect(explicit6Decision.conflict).toBeNull();
    expect(explicit6Decision.resolvedPart).toBe("G6A92-L12");
    expect(explicit6Decision.resolvedOrigin).toBe("customer_selection");
    expect(explicit6Decision.eligibleMatchIds).toEqual(["hist-g6"]);

    // 2d. Explicit 6-inch selection + pending OCR reading G4A87-L12 -> CONFLICT blocking BOTH parts!
    const conflictQuote = makeQuote({
      partEvidence: [
        ...explicit6Quote.partEvidence!,
        {
          id: "ocr-g4",
          kind: "pending_ocr_suggestion",
          part: "G4A87-L12",
          field: "partNumber",
          wording: "Part number: G4A87-L12",
          source: "Unconfirmed OCR from NLM-1041.pdf",
          fileName: "NLM-1041.pdf",
        },
      ],
    });
    const conflictDecision = confirmationDecision(
      conflictQuote,
      explicit6Matches,
    );
    expect(conflictDecision.conflict).not.toBeNull();
    expect(conflictDecision.conflict!.summary).toContain("G6A92-L12");
    expect(conflictDecision.conflict!.summary).toContain("G4A87-L12");
    expect(conflictDecision.resolvedPart).toBeNull();
    expect(conflictDecision.eligibleMatchIds).toEqual([]);
    expect(conflictDecision.needsClarification).toBe(true);

    // 2e. Dismissing the conflicting OCR reading makes ONLY G6A92-L12 eligible.
    const dismissedConflictQuote = makeQuote({
      partEvidence: conflictQuote.partEvidence!.map((item) =>
        item.id === "ocr-g4"
          ? {
              ...item,
              resolution: {
                status: "dismissed" as const,
                reason: "Owner inspected original",
                resolvedAt: "2026-11-24T12:10:00.000Z",
              },
            }
          : item,
      ),
    });
    const afterDismissDecision = confirmationDecision(
      dismissedConflictQuote,
      explicit6Matches,
    );
    expect(afterDismissDecision.conflict).toBeNull();
    expect(afterDismissDecision.resolvedPart).toBe("G6A92-L12");
    expect(afterDismissDecision.eligibleMatchIds).toEqual(["hist-g6"]);

    // 2f. Withdrawal ("I'm not sure") + voltage-only reply ("Yes, 240 V") keep part pending.
    const withdrawnQuote = makeQuote({
      partEvidence: explicit6Quote.partEvidence,
      replies: [
        { id: "r1", text: "Actually, I’m not sure which length it was." },
        { id: "r2", text: "Yes, 240 V" },
      ],
    });
    const withdrawnDecision = confirmationDecision(
      withdrawnQuote,
      explicit6Matches,
    );
    expect(withdrawnDecision.resolvedPart).toBeNull();
    expect(withdrawnDecision.eligibleMatchIds).toEqual([]);
    expect(withdrawnDecision.needsClarification).toBe(true);

    // 2g. Later explicit correction from 6-inch to 4-inch supersedes earlier choice.
    const correctedQuote = makeQuote({
      partEvidence: explicit6Quote.partEvidence,
      replies: [{ id: "r3", text: "Correction, it was the 4-inch heater." }],
    });
    const correctedDecision = confirmationDecision(
      correctedQuote,
      explicit6Matches,
    );
    expect(correctedDecision.resolvedPart).toBe("G4A87-L12");
    expect(correctedDecision.eligibleMatchIds).toEqual(["hist-g4"]);
    expect(correctedDecision.eligibleMatchIds).not.toContain("hist-g6");
  });

  test("3. Account identity rules: stable accountId, exact normalized company, parenthetical legal names, no email-domain joins, and legacy combined labels", () => {
    const moldingRec = makeRecord({
      id: "r-molding",
      customer: "Northline Molding",
      reference: "NLM-5001",
    });
    const toolingRec = makeRecord({
      id: "r-tooling",
      customer: "Northline Tooling",
      reference: "NLT-5002",
    });
    const parenLegalRec = makeRecord({
      id: "r-paren",
      customer: "Northline Molding (US)",
      reference: "NLM-US-5003",
    });

    // Web quote from Jordan at Northline Molding matches Northline Molding,
    // excludes Northline Tooling and Northline Molding (US).
    const jordanQuote = makeQuote({
      customer: "Northline Molding (Jordan Taylor)",
      company: "Northline Molding",
      contactName: "Jordan Taylor",
      email: "jordan@northline.example",
    });
    expect(sameAccount(jordanQuote, moldingRec)).toBe(true);
    expect(sameAccount(jordanQuote, toolingRec)).toBe(false);
    expect(sameAccount(jordanQuote, parenLegalRec)).toBe(false);

    // Legal company name containing parentheses is NOT stripped and matches only itself.
    const usQuote = makeQuote({
      customer: "Northline Molding (US) (Jordan Taylor)",
      company: "Northline Molding (US)",
      contactName: "Jordan Taylor",
    });
    expect(sameAccount(usQuote, parenLegalRec)).toBe(true);
    expect(sameAccount(usQuote, moldingRec)).toBe(false);

    // Missing company never joins by email domain alone.
    const missingCompanyQuote = makeQuote({
      customer: "Jordan Taylor",
      company: "",
      contactName: "Jordan Taylor",
      email: "jordan@northline.example",
    });
    expect(sameAccount(missingCompanyQuote, moldingRec)).toBe(false);

    // Stable accountId takes precedence when present on both sides.
    const acctAQuote = makeQuote({
      accountId: "acct-northline-1",
      company: "Northline Molding",
    });
    const acctARec = makeRecord({
      accountId: "acct-northline-1",
      customer: "Northline Molding LLC",
    });
    const acctBRec = makeRecord({
      accountId: "acct-other-2",
      customer: "Northline Molding",
    });
    expect(sameAccount(acctAQuote, acctARec)).toBe(true);
    expect(sameAccount(acctAQuote, acctBRec)).toBe(false);

    // Legacy Web quote with combined label + structured Contact line (no linked draft) recovers cleanly.
    const legacyWebQuote = makeQuote({
      company: undefined,
      contactName: undefined,
      customer: "Northline Molding (Jordan Taylor)",
      evidence:
        "Intake source: Web customer request\nContact: Jordan Taylor · jordan@northline.example · Northline Molding",
    });
    const resolvedLegacy = resolveQuoteAccount(legacyWebQuote);
    expect(resolvedLegacy.company).toBe("Northline Molding");
    expect(resolvedLegacy.contactName).toBe("Jordan Taylor");
    expect(sameAccount(legacyWebQuote, moldingRec)).toBe(true);

    // Legacy non-Web quote whose legal company name contains parentheses is NOT stripped.
    const phoneParenQuote = makeQuote({
      channel: "Phone",
      company: undefined,
      contactName: undefined,
      customer: "Northline Molding (US)",
      evidence: undefined,
    });
    expect(resolveQuoteAccount(phoneParenQuote).company).toBe(
      "Northline Molding (US)",
    );
    expect(sameAccount(phoneParenQuote, moldingRec)).toBe(false);
    expect(sameAccount(phoneParenQuote, parenLegalRec)).toBe(true);

    // Approved quote writes canonical company name while retaining contactName separately.
    const canonical = canonicalCustomerForRecord(jordanQuote);
    expect(canonical.customer).toBe("Northline Molding");
    expect(canonical.company).toBe("Northline Molding");
    expect(canonical.contactName).toBe("Jordan Taylor");
  });

  test("4. Bug 1 regression (unit): manual length edit contradicting active choice invalidates old choice; 152.4 mm and voltage-only edits preserve it", () => {
    // Customer explicitly clicks 6-inch (G6A92-L12).
    let draft = createEmptyCustomerDraft("draft-bug1-manual-edit");
    draft = applyDraftPatch(draft, {
      description: WATLOW_PROMPT,
      manufacturer: "Watlow",
      quantity: 2,
      contactName: "Manual Edit",
      contactEmail: "manual-edit@example.com",
      lengthValue: {
        value: "6 in",
        numericValue: 6,
        unit: "in",
        provenance: "customer_provided",
      },
      suggestedCatalogPart: "G6A92-L12",
      customerSelection: {
        kind: "explicit_choice",
        part: "G6A92-L12",
        lengthIn: 6,
        wording: "Selected 6-inch heater (G6A92-L12)",
        source: "Watlow catalog · p. 38",
      },
    });

    // Equivalent measurement (152.4 mm for 6 in) must preserve the valid choice.
    const metricEquivalent = applyDraftPatch(draft, {
      dimensionsUnit: "mm",
      lengthValue: {
        value: "152.4 mm",
        numericValue: 152.4,
        unit: "mm",
        provenance: "customer_provided",
      },
    });
    const equivQuote = makeQuote(buildOwnerQuoteFromDraft(metricEquivalent, []));
    const equivMatches = matchesFor(equivQuote, []);
    const equivDecision = confirmationDecision(equivQuote, equivMatches);
    expect(equivDecision.resolvedPart).toBe("G6A92-L12");
    expect(equivDecision.eligibleMatchIds).toEqual(["catalog-G6A92-L12"]);

    // Voltage-only edit must also preserve the valid choice.
    const voltageOnly = applyDraftPatch(draft, {
      voltage: { value: "240 V", provenance: "customer_provided" },
    });
    const voltQuote = makeQuote(buildOwnerQuoteFromDraft(voltageOnly, []));
    const voltDecision = confirmationDecision(
      voltQuote,
      matchesFor(voltQuote, []),
    );
    expect(voltDecision.resolvedPart).toBe("G6A92-L12");
    expect(voltDecision.eligibleMatchIds).toEqual(["catalog-G6A92-L12"]);

    // Contradicting manual length edit (6 in -> 4 in) saves 4 in and invalidates old 6-inch choice.
    const editedTo4 = applyDraftPatch(draft, {
      lengthValue: {
        value: "4 in",
        numericValue: 4,
        unit: "in",
        provenance: "customer_provided",
      },
    });
    expect(editedTo4.lengthValue?.numericValue).toBe(4);
    expect(editedTo4.lengthValue?.unit).toBe("in");
    expect(editedTo4.suggestedCatalogPart).toBeNull();

    const editedQuote = makeQuote(buildOwnerQuoteFromDraft(editedTo4, []));
    const editedMatches = matchesFor(editedQuote, []);
    const editedDecision = confirmationDecision(editedQuote, editedMatches);
    expect(editedQuote.measurements?.length?.numericValue).toBe(4);
    expect(editedQuote.measurements?.length?.unit).toBe("in");
    expect(editedDecision.resolvedPart).toBeNull();
    expect(editedDecision.eligibleMatchIds).toEqual([]);
    expect(editedDecision.needsClarification).toBe(true);

    // Companion: explicitly selecting 4-inch after the edit makes ONLY G4A87-L12 eligible.
    const reselected4 = applyDraftPatch(editedTo4, {
      lengthValue: {
        value: "4 in",
        numericValue: 4,
        unit: "in",
        provenance: "customer_provided",
      },
      suggestedCatalogPart: "G4A87-L12",
      customerSelection: {
        kind: "explicit_choice",
        part: "G4A87-L12",
        lengthIn: 4,
        wording: "Selected 4-inch heater (G4A87-L12)",
        source: "Watlow catalog · p. 37",
      },
    });
    const reselectedQuote = makeQuote(buildOwnerQuoteFromDraft(reselected4, []));
    const reselectedDecision = confirmationDecision(
      reselectedQuote,
      matchesFor(reselectedQuote, []),
    );
    expect(reselectedDecision.resolvedPart).toBe("G4A87-L12");
    expect(reselectedDecision.eligibleMatchIds).toEqual(["catalog-G4A87-L12"]);
  });

  test("5. Bug 2 regression (unit): photo reading accepted then corrected to 6-inch or withdrawn with 'I’m not sure' preserves chronological order and retains prior evidence", () => {
    const fileId = "22222222-2222-4222-8222-222222222222";
    const ocrPartSuggestion = {
      id: "ocr-part-g4",
      fileId,
      fileName: "NLM-1041.pdf",
      fileUrl: `/api/public/rfq/files/${fileId}`,
      fileMime: "application/pdf",
      field: "partNumber" as const,
      label: "Part number",
      suggestedValue: "G4A87-L12",
      status: "pending" as const,
    };

    let base = createEmptyCustomerDraft("draft-bug2-photo");
    base = applyDraftPatch(base, {
      description: WATLOW_PROMPT,
      manufacturer: "Watlow",
      quantity: 2,
      contactName: "Photo Order",
      contactEmail: "photo-order@example.com",
      ocrSuggestions: [ocrPartSuggestion],
    });

    // Step 1: Customer accepts G4A87-L12 read from the attachment.
    const afterAccept = applyDraftPatch(base, {
      ocrSuggestions: [{ ...ocrPartSuggestion, status: "accepted" }],
      partNumber: "G4A87-L12",
      partNumberUnknown: false,
    });
    const acceptedQuote = makeQuote(buildOwnerQuoteFromDraft(afterAccept, []));
    const acceptedDecision = confirmationDecision(
      acceptedQuote,
      matchesFor(acceptedQuote, []),
    );
    expect(acceptedDecision.resolvedPart).toBe("G4A87-L12");
    expect(acceptedDecision.eligibleMatchIds).toEqual(["catalog-G4A87-L12"]);

    // Ending A: Customer later picks 6-inch (G6A92-L12).
    const afterPick6 = applyDraftPatch(afterAccept, {
      lengthValue: {
        value: "6 in",
        numericValue: 6,
        unit: "in",
        provenance: "customer_provided",
      },
      suggestedCatalogPart: "G6A92-L12",
      customerSelection: {
        kind: "explicit_choice",
        part: "G6A92-L12",
        lengthIn: 6,
        wording: "Selected 6-inch heater (G6A92-L12)",
        source: "Watlow catalog · p. 38",
      },
    });
    // Retrying a form save must NOT reintroduce G4A87-L12 from the earlier photo-populated partNumber.
    const afterRetrySave = applyDraftPatch(afterPick6, {
      partNumber: afterPick6.partNumber,
      lengthValue: afterPick6.lengthValue,
    });
    const correctedQuote = makeQuote(buildOwnerQuoteFromDraft(afterRetrySave, []));
    const correctedDecision = confirmationDecision(
      correctedQuote,
      matchesFor(correctedQuote, []),
    );
    expect(correctedDecision.resolvedPart).toBe("G6A92-L12");
    expect(correctedDecision.eligibleMatchIds).toEqual(["catalog-G6A92-L12"]);
    // Earlier photo reading remains visible as prior evidence.
    expect(
      correctedQuote.partEvidence?.some(
        (item) =>
          item.kind === "customer_confirmed_ocr" &&
          item.part === "G4A87-L12" &&
          item.fileName === "NLM-1041.pdf",
      ),
    ).toBe(true);

    // Ending B: After accepting the photo reading, customer selects "I'm not sure".
    const afterWithdraw = applyDraftPatch(afterAccept, {
      lengthValue: {
        value: "Unknown",
        numericValue: null,
        unit: null,
        provenance: "unknown",
        note: "Customer not sure of heater length",
      },
      suggestedCatalogPart: null,
      customerSelection: {
        kind: "withdrawal",
        part: null,
        lengthIn: null,
        wording: "I’m not sure which length it was.",
        source: "Public catalog length selector",
      },
    });
    const afterWithdrawRetry = applyDraftPatch(afterWithdraw, {
      partNumber: afterWithdraw.partNumber,
      lengthValue: afterWithdraw.lengthValue,
    });
    const withdrawnQuote = makeQuote(
      buildOwnerQuoteFromDraft(afterWithdrawRetry, []),
    );
    const withdrawnDecision = confirmationDecision(
      withdrawnQuote,
      matchesFor(withdrawnQuote, []),
    );
    expect(withdrawnDecision.resolvedPart).toBeNull();
    expect(withdrawnDecision.eligibleMatchIds).toEqual([]);
    expect(withdrawnDecision.needsClarification).toBe(true);
    expect(
      withdrawnQuote.partEvidence?.some(
        (item) =>
          item.kind === "customer_confirmed_ocr" &&
          item.part === "G4A87-L12" &&
          item.fileName === "NLM-1041.pdf",
      ),
    ).toBe(true);
  });

  test("6. Bug 3 & legacy compatibility regression (unit): AI suggestedCatalogPart + firm length never establishes choice; legacy suggestion-only and unordered conflicts reopen for clarification", () => {
    // 6a. Customer supplies firm 6 in length without choosing a part; later patch suggests G4A87-L12 (and control G6A92-L12).
    let base = createEmptyCustomerDraft("draft-bug3-suggestion");
    base = applyDraftPatch(base, {
      description: WATLOW_PROMPT,
      manufacturer: "Watlow",
      quantity: 2,
      contactName: "Suggestion Only",
      contactEmail: "suggestion-only@example.com",
      lengthValue: {
        value: "6 in",
        numericValue: 6,
        unit: "in",
        provenance: "customer_provided",
      },
    });

    for (const suggestedPart of ["G4A87-L12", "G6A92-L12"] as const) {
      const afterSuggestion = applyDraftPatch(base, {
        suggestedCatalogPart: suggestedPart,
      });
      expect(afterSuggestion.customerSelection).toBeNull();
      expect(afterSuggestion.selectionHistory ?? []).toHaveLength(0);
      const ownerPayload = buildOwnerQuoteFromDraft(afterSuggestion, []);
      expect(
        ownerPayload.partEvidence.some(
          (e) =>
            e.kind === "customer_choice" || e.kind === "customer_correction",
        ),
      ).toBe(false);
      const q = makeQuote(ownerPayload);
      const dec = confirmationDecision(q, matchesFor(q, []));
      expect(dec.resolvedPart).toBeNull();
      expect(dec.eligibleMatchIds).toEqual([]);
      expect(dec.needsClarification).toBe(true);
    }

    // 6b. Old saved draft containing ONLY suggestedCatalogPart + firm length stays pending on build AND legacy hydration.
    const oldSavedDraft: CustomerDraft = {
      ...createEmptyCustomerDraft("draft-legacy-suggestion"),
      description: WATLOW_PROMPT,
      manufacturer: "Watlow",
      contactName: "Legacy Draft",
      contactEmail: "legacy-draft@example.com",
      lengthValue: {
        value: "6 in",
        numericValue: 6,
        unit: "in",
        provenance: "customer_provided",
      },
      suggestedCatalogPart: "G6A92-L12",
      customerSelection: undefined,
      selectionHistory: undefined,
    };
    const legacyFromDraft = makeQuote(buildOwnerQuoteFromDraft(oldSavedDraft, []));
    const legacyFromDraftDecision = confirmationDecision(
      legacyFromDraft,
      matchesFor(legacyFromDraft, []),
    );
    expect(legacyFromDraftDecision.resolvedPart).toBeNull();
    expect(legacyFromDraftDecision.eligibleMatchIds).toEqual([]);
    expect(legacyFromDraftDecision.needsClarification).toBe(true);

    const legacyOpenQuote = hydrateLegacyQuote(
      makeQuote({ partEvidence: undefined, measurements: undefined }),
      {
        id: "draft-legacy-suggestion",
        company: "Northline Molding",
        contactName: "Jordan Taylor",
        dimensionsUnit: "in",
        lengthValue: { value: "6 in", provenance: "customer_provided" },
        suggestedCatalogPart: "G6A92-L12",
      },
    );
    const legacyHydratedDecision = confirmationDecision(
      legacyOpenQuote,
      matchesFor(legacyOpenQuote, []),
    );
    expect(legacyHydratedDecision.resolvedPart).toBeNull();
    expect(legacyHydratedDecision.eligibleMatchIds).toEqual([]);
    expect(legacyHydratedDecision.needsClarification).toBe(true);

    // 6c. Conflicting legacy choices with NO reliable chronological order reopen for clarification.
    const unorderedConflictQuote = makeQuote({
      partEvidence: [
        {
          id: "sel-1",
          kind: "customer_choice",
          part: "G6A92-L12",
          wording: "Selected 6-inch heater (G6A92-L12)",
          source: "Watlow catalog · p. 38",
          recordedAt: "2026-11-24T12:05:00.000Z",
        },
        {
          id: "ocr-legacy-1",
          kind: "customer_confirmed_ocr",
          part: "G4A87-L12",
          field: "partNumber",
          wording: "Part number: G4A87-L12",
          source: "Customer confirmed OCR from NLM-1041.pdf",
          fileName: "NLM-1041.pdf",
        },
      ],
    });
    const unorderedDecision = confirmationDecision(
      unorderedConflictQuote,
      matchesFor(unorderedConflictQuote, []),
    );
    expect(unorderedDecision.resolvedPart).toBeNull();
    expect(unorderedDecision.eligibleMatchIds).toEqual([]);
    expect(unorderedDecision.needsClarification).toBe(true);

    // Legacy open quote saved with old suggestion fallback ID or contradicting 4 in measurement stays pending.
    const legacySyntheticOpenQuote = makeQuote({
      partEvidence: [
        {
          id: "sel-catalog-G6A92-L12",
          kind: "customer_choice",
          part: "G6A92-L12",
          wording: "Selected 6-inch heater (G6A92-L12)",
          source: "Watlow catalog · p. 38",
        },
      ],
    });
    expect(
      confirmationDecision(
        legacySyntheticOpenQuote,
        matchesFor(legacySyntheticOpenQuote, []),
      ).eligibleMatchIds,
    ).toEqual([]);

    const legacyContradictingLenQuote = makeQuote({
      measurements: {
        length: {
          numericValue: 4,
          unit: "in",
          provenance: "customer_provided",
        },
      },
      partEvidence: [
        {
          id: "sel-1",
          kind: "customer_choice",
          part: "G6A92-L12",
          wording: "Selected 6-inch heater (G6A92-L12)",
          source: "Watlow catalog · p. 38",
          recordedAt: "2026-11-24T12:05:00.000Z",
        },
      ],
    });
    expect(
      confirmationDecision(
        legacyContradictingLenQuote,
        matchesFor(legacyContradictingLenQuote, []),
      ).eligibleMatchIds,
    ).toEqual([]);

    // 6d. Verifiable single choice, completed approvals, and single repeat-order history match are preserved.
    const completedApproval = hydrateLegacyQuote(
      makeQuote({
        partEvidence: undefined,
        confirmed: {
          id: "catalog-G6A92-L12",
          part: "G6A92-L12",
          manufacturer: "Watlow",
          description: "Watlow FIREROD cartridge heater",
          specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
          source: "Watlow catalog · p. 38",
          url: "https://watlow.cld.bz/Watlow-Heating-Solutions/42/",
          lastCents: null,
        },
        costCents: 13000,
        priceCents: 16250,
        approved: "2026-11-24T13:00:00.000Z",
      }),
      {
        id: "draft-legacy-approved",
        company: "Northline Molding",
        contactName: "Jordan Taylor",
        suggestedCatalogPart: "G6A92-L12",
      },
    );
    expect(completedApproval.confirmed?.part).toBe("G6A92-L12");
    expect(completedApproval.approved).toBe("2026-11-24T13:00:00.000Z");
    expect(completedApproval.priceCents).toBe(16250);
    const verifiableLegacy = hydrateLegacyQuote(
      makeQuote({ partEvidence: undefined }),
      {
        id: "draft-legacy-part",
        company: "Northline Molding",
        contactName: "Jordan Taylor",
        partNumber: "G6A92-L12",
      },
    );
    const verifiableDecision = confirmationDecision(
      verifiableLegacy,
      matchesFor(verifiableLegacy, []),
    );
    expect(verifiableDecision.resolvedPart).toBe("G6A92-L12");
    expect(verifiableDecision.eligibleMatchIds).toEqual(["catalog-G6A92-L12"]);

    const singleHistoryQuote = makeQuote({ partEvidence: undefined });
    const singleHistoryMatches = matchesFor(singleHistoryQuote, [
      makeRecord({ id: "hist-only-g6", part: "G6A92-L12" }),
    ]);
    const singleHistoryDecision = confirmationDecision(
      singleHistoryQuote,
      singleHistoryMatches,
    );
    expect(singleHistoryDecision.resolvedPart).toBe("G6A92-L12");
    expect(singleHistoryDecision.resolvedOrigin).toBe("single_history");
    expect(singleHistoryDecision.eligibleMatchIds).toEqual(["hist-only-g6"]);
  });
});

test.describe("Customer-to-owner handoff browser E2E regressions", () => {
  test.beforeEach(async ({ request }) => {
    await signInOwnerApi(request);
  });

  test("1. Pending OCR G4A87-L12 vs explicit 6-inch selection G6A92-L12: conflict shown, both blocked server-side, resolved cleanly via both supported workflows", async ({
    browser,
    request,
  }) => {
    test.setTimeout(150000);

    // Helper to submit a Web quote with pending OCR (G4A87-L12) + explicit 6-inch selection (G6A92-L12).
    async function submitConflictingWebQuote(email: string, company: string) {
      const ctx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await ctx.newPage();
        await page.goto("/request-quote");

        // Send Watlow prompt so public catalog cards appear, then pick 6-inch explicitly.
        await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
        await page.getByRole("button", { name: "Send message" }).click();
        const firstTurn = page.locator('[data-role="assistant-turn"]').last();
        await expect(
          firstTurn.getByRole("button", { name: "6-inch" }),
        ).toBeVisible({ timeout: 30000 });
        await waitForCustomerChatIdle(page, 30000);
        await firstTurn.getByRole("button", { name: "6-inch" }).click();
        await expect(
          page.getByRole("complementary", { name: "Your request" }),
        ).toContainText("6 in", { timeout: 15000 });
        await waitForCustomerChatIdle(page, 30000);

        // Switch to direct form, upload NLM-1041.pdf (G4A87-L12, 4 in), run OCR,
        // and leave the OCR suggestions PENDING (unaccepted!).
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Enter details directly" })
          .click();
        await page
          .locator('input[type="file"][aria-label="Add photo or document"]')
          .setInputFiles("public/samples/NLM-1041.pdf");
        await expect(page.locator(".rfq-attachment-grid")).toContainText(
          "NLM-1041.pdf",
          { timeout: 15000 },
        );
        await page
          .getByRole("button", { name: "Read details from attachment" })
          .click();
        await expect(
          page.locator('.rfq-attach-area [data-suggestion-state="pending"]').first(),
        ).toBeVisible({ timeout: 30000 });

        await page.getByLabel("Contact name *").fill("Casey Conflict");
        await page.getByLabel("Reply email *").fill(email);
        await page.getByLabel("Company (optional)").fill(company);

        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Review & submit" })
          .click();
        await page.getByRole("button", { name: "Submit quote request" }).click();
        const hero = page.locator(".rfq-receipt-hero");
        await expect(hero).toBeVisible({ timeout: 20000 });
        const ref = (await hero.getAttribute("data-receipt-reference"))!;
        return ref;
      } finally {
        await ctx.close();
      }
    }

    // --- Path A: Resolve by inspecting original and dismissing misread OCR readings ---
    const refA = await submitConflictingWebQuote(
      "casey-dismiss@conflict.example",
      "Conflict Dismiss Co",
    );
    const deskBefore: Workspace = await (await request.get("/api/desk")).json();
    const quoteA = deskBefore.quotes.find(
      (q) => q.email === "casey-dismiss@conflict.example",
    )!;
    expect(quoteA).toBeDefined();
    const initialRev = quoteA.rev;

    // Server MUST reject confirmation of BOTH G4A87-L12 and G6A92-L12 and leave quote untouched.
    for (const matchId of ["catalog-G4A87-L12", "catalog-G6A92-L12"]) {
      const denied = await request.post("/api/desk", {
        data: {
          id: quoteA.id,
          rev: quoteA.rev,
          action: "confirm",
          match: matchId,
        },
      });
      expect(denied.status()).toBe(409);
      const body = await denied.json();
      expect(body.error).toContain("G6A92-L12");
      expect(body.error).toContain("G4A87-L12");
    }
    const deskUnchanged: Workspace = await (
      await request.get("/api/desk")
    ).json();
    const stillUnchanged = deskUnchanged.quotes.find((q) => q.id === quoteA.id)!;
    expect(stillUnchanged.rev).toBe(initialRev);
    expect(stillUnchanged.confirmed).toBeNull();
    expect(stillUnchanged.priceCents).toBeNull();

    // Open in Owner UI: sees conflict alert, both origins, original link, and both Confirm buttons disabled.
    const ownerCtx = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const ownerPage = await ownerCtx.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(refA) })
        .first()
        .click();

      const chat = ownerPage.getByRole("region", { name: "Quote conversation" });
      await expect(
        chat.getByRole("button", {
          name: "Review the customer’s choice",
          exact: true,
        }),
      ).toHaveCount(0);
      await chat
        .getByRole("button", { name: "Resolve evidence conflict", exact: true })
        .click();

      const dialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      const conflictBox = dialog.locator('[data-evidence-conflict="true"]');
      await expect(conflictBox).toBeVisible();
      await expect(conflictBox).toContainText("G6A92-L12");
      await expect(conflictBox).toContainText("G4A87-L12");
      await expect(conflictBox).toContainText("NLM-1041.pdf");
      await expect(
        conflictBox.getByRole("link", { name: /Inspect original/i }).first(),
      ).toHaveAttribute("href", /^\/api\/files\//);

      await expect(
        dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeDisabled();

      // Dismiss each conflicting OCR reading through the real UI button.
      while (
        (await conflictBox
          .getByRole("button", { name: "Dismiss OCR reading" })
          .count()) > 0
      ) {
        await conflictBox
          .getByRole("button", { name: "Dismiss OCR reading" })
          .first()
          .click();
        await ownerPage.waitForTimeout(200);
      }

      // Conflict is resolved: ONLY G6A92-L12 is enabled; G4A87-L12 remains disabled!
      await expect(conflictBox).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeEnabled();

      // Server still rejects G4A87-L12 after dismissal.
      const deskResolved: Workspace = await (
        await request.get("/api/desk")
      ).json();
      const resolvedQuoteA = deskResolved.quotes.find(
        (q) => q.id === quoteA.id,
      )!;
      const wrongPartDenied = await request.post("/api/desk", {
        data: {
          id: resolvedQuoteA.id,
          rev: resolvedQuoteA.rev,
          action: "confirm",
          match: "catalog-G4A87-L12",
        },
      });
      expect(wrongPartDenied.status()).toBe(409);

      // Owner confirms G6A92-L12 cleanly.
      await dialog.getByRole("button", { name: "Confirm G6A92-L12" }).click();
      await expect(ownerPage.locator(".lineitem")).toContainText("G6A92-L12");
      await expect(ownerPage.locator(".lineitem")).toContainText("Unit price —");
    } finally {
      await ownerCtx.close();
    }

    // --- Path B: Resolve by recording a customer correction to 4-inch (G4A87-L12) ---
    const refB = await submitConflictingWebQuote(
      "casey-correct@conflict.example",
      "Conflict Correct Co",
    );
    const ownerCtxB = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const ownerPage = await ownerCtxB.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(refB) })
        .first()
        .click();

      await ownerPage
        .getByRole("button", { name: "Resolve evidence conflict", exact: true })
        .click();
      const dialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      await dialog
        .getByLabel("Or record a customer correction")
        .fill("Customer checked the press and confirmed it is the 4-inch heater.");
      await dialog
        .getByRole("button", { name: "Record customer correction" })
        .click();

      // Now ONLY G4A87-L12 is enabled and G6A92-L12 is disabled!
      await expect(
        dialog.locator('[data-evidence-conflict="true"]'),
      ).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeEnabled();
      await dialog.getByRole("button", { name: "Confirm G4A87-L12" }).click();
      await expect(ownerPage.locator(".lineitem")).toContainText("G4A87-L12");
    } finally {
      await ownerCtxB.close();
    }
  });

  test("2. Stale approval card cannot confirm old 6-inch choice after correction to 4-inch", async ({
    browser,
    request,
  }) => {
    test.setTimeout(120000);
    const ctx = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      // Submit a clean 6-inch Web quote.
      const custPage = await ctx.newPage();
      await custPage.goto("/request-quote");
      await custPage.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await custPage.getByRole("button", { name: "Send message" }).click();
      const firstTurn = custPage.locator('[data-role="assistant-turn"]').last();
      await expect(
        firstTurn.getByRole("button", { name: "6-inch" }),
      ).toBeVisible({ timeout: 30000 });
      await waitForCustomerChatIdle(custPage, 30000);
      await firstTurn.getByRole("button", { name: "6-inch" }).click();
      await waitForCustomerChatIdle(custPage, 30000);

      await custPage
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      await custPage.getByLabel("Contact name *").fill("Taylor StaleCheck");
      await custPage.getByLabel("Reply email *").fill("taylor@stalecheck.example");
      await custPage.getByLabel("Company (optional)").fill("StaleCheck Industrial");
      await custPage
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await custPage.getByRole("button", { name: "Submit quote request" }).click();
      const ref = (await custPage
        .locator(".rfq-receipt-hero")
        .getAttribute("data-receipt-reference"))!;

      // Owner opens quote and renders the HITL approval card for G6A92-L12.
      const ownerPage = await ctx.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(ref) })
        .first()
        .click();

      const chat = ownerPage.getByRole("region", { name: "Quote conversation" });
      await chat
        .getByRole("button", {
          name: "Review the customer’s choice",
          exact: true,
        })
        .click();
      const confirmBtn = chat.getByRole("button", { name: "Confirm this part" });
      await expect(confirmBtn).toBeEnabled({ timeout: 30000 });
      await expect(chat).toContainText("G6A92-L12");

      // Record a customer correction from 6-inch to 4-inch before clicking the old card!
      const deskNow: Workspace = await (await request.get("/api/desk")).json();
      const target = deskNow.quotes.find(
        (q) => q.email === "taylor@stalecheck.example",
      )!;
      const corrRes = await request.post("/api/desk", {
        data: {
          id: target.id,
          rev: target.rev,
          action: "resolve-evidence",
          resolution: "customer_correction",
          text: "Correction, we re-measured — it is the 4-inch heater.",
        },
      });
      expect(corrRes.ok()).toBe(true);

      // Clicking the stale G6A92-L12 card MUST NOT confirm G6A92-L12!
      await confirmBtn.click();
      await ownerPage.waitForTimeout(400);

      const deskAfterClick: Workspace = await (
        await request.get("/api/desk")
      ).json();
      const fresh = deskAfterClick.quotes.find((q) => q.id === target.id)!;
      expect(fresh.confirmed).toBeNull();

      // Reloading shows the earlier approval card marked stale with no active Confirm button,
      // and Review product matches enables ONLY G4A87-L12.
      await ownerPage.reload();
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(ref) })
        .first()
        .click();
      await expect(
        ownerPage.locator('[data-approval-state="stale"]').first(),
      ).toBeVisible({ timeout: 20000 });
      await expect(
        ownerPage.getByRole("button", { name: "Confirm this part" }),
      ).toHaveCount(0);

      await ownerPage
        .getByRole("complementary", { name: "Quote context" })
        .getByRole("button", { name: "Review", exact: true })
        .click();
      const reviewDialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      await expect(
        reviewDialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeDisabled();
      await expect(
        reviewDialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeEnabled();
    } finally {
      await ctx.close();
    }
  });

  test("3. Metric form entry (152.4 mm & 9.525 mm) preserves units through customer review, receipt, persisted owner quote after reload, and owner display", async ({
    browser,
    request,
  }) => {
    test.setTimeout(120000);
    const ctx = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const page = await ctx.newPage();
      await page.goto("/request-quote");

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();

      await page
        .getByLabel("What do you need quoted?")
        .fill("Need replacement metric cartridge heater for die block.");
      await page.getByLabel("Manufacturer (optional)").fill("Watlow");

      // Expand optional technical specs, select Millimeters (mm), enter 152.4 and 9.525.
      await page
        .locator("details.rfq-optional-specs summary")
        .click();
      await page.getByLabel("Dimension units").selectOption("mm");
      await page.getByLabel("Heater length (mm)").fill("152.4");
      await page.getByLabel("Diameter (mm)").fill("9.525");
      await page.getByLabel("Diameter (mm)").blur();

      const sidebar = page.getByRole("complementary", { name: "Your request" });
      await expect(sidebar).toContainText("152.4 mm", { timeout: 10000 });
      await expect(sidebar).toContainText("9.525 mm", { timeout: 10000 });

      // Toggling Dimension units to "in" must NOT reinterpret the saved mm measurements!
      await page.getByLabel("Dimension units").selectOption("in");
      await expect(sidebar).toContainText("152.4 mm");
      await expect(sidebar).toContainText("9.525 mm");
      await page.getByLabel("Dimension units").selectOption("mm");

      await page.getByLabel("Contact name *").fill("Dana Metric");
      await page.getByLabel("Reply email *").fill("dana@metric-plant.example");
      await page.getByLabel("Company (optional)").fill("Metric Die Works");
      await page.getByLabel("Quantity *").fill("4");

      // Customer Review & submit screen displays "152.4 mm" and "9.525 mm".
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await expect(page.locator(".rfq-flow-inner")).toContainText("152.4 mm");
      await expect(page.locator(".rfq-flow-inner")).toContainText("9.525 mm");

      await page.getByRole("button", { name: "Submit quote request" }).click();
      const hero = page.locator(".rfq-receipt-hero");
      await expect(hero).toBeVisible({ timeout: 20000 });
      const ref = (await hero.getAttribute("data-receipt-reference"))!;

      // Receipt displays "152.4 mm" and "9.525 mm" (including after reload).
      await expect(page.locator(".rfq-flow-inner")).toContainText("152.4 mm");
      await expect(page.locator(".rfq-flow-inner")).toContainText("9.525 mm");
      await page.reload();
      await expect(page.locator(".rfq-flow-inner")).toContainText("152.4 mm");
      await expect(page.locator(".rfq-flow-inner")).toContainText("9.525 mm");

      // Persisted owner quote has structured metric measurements + unitized evidence.
      const desk: Workspace = await (await request.get("/api/desk")).json();
      const savedQuote = desk.quotes.find(
        (q) => q.email === "dana@metric-plant.example",
      )!;
      expect(savedQuote).toBeDefined();
      expect(savedQuote.evidence).toContain("152.4 mm");
      expect(savedQuote.evidence).toContain("9.525 mm");
      expect(savedQuote.measurements?.length?.numericValue).toBe(152.4);
      expect(savedQuote.measurements?.length?.unit).toBe("mm");
      expect(savedQuote.measurements?.diameter?.numericValue).toBe(9.525);
      expect(savedQuote.measurements?.diameter?.unit).toBe("mm");

      // Owner-facing display after reload shows "152.4 mm" and "9.525 mm".
      const ownerPage = await ctx.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage.reload();
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(ref) })
        .first()
        .click();

      const ownerSidebar = ownerPage.getByRole("complementary", {
        name: "Quote context",
      });
      await expect(ownerSidebar).toContainText("152.4 mm");
      await expect(ownerSidebar).toContainText("9.525 mm");

      await ownerSidebar
        .getByRole("button", { name: "Customer request" })
        .click();
      const reqDialog = ownerPage.getByRole("dialog", {
        name: "Customer request",
      });
      await expect(reqDialog).toContainText("152.4 mm");
      await expect(reqDialog).toContainText("9.525 mm");
    } finally {
      await ctx.close();
    }
  });

  test("4. Repeat-customer account matching across contacts (Northline Molding vs Northline Tooling), approved quote history reuse, and public privacy isolation", async ({
    browser,
  }) => {
    test.setTimeout(180000);
    const storage = createIsolatedStorage();
    let fixture: ManagedProcess | null = null;
    let proc: ManagedProcess | null = null;

    try {
      fixture = await startFixtureServer(3297);
      proc = await startAppProcess({
        port: 3295,
        storage,
        fixtureUrl: fixture.url,
        healthPath: "/request-quote",
      });
      const baseUrl = proc.url;

      // Seed a reviewed live order under "Northline Molding" and a similar live order under "Northline Tooling".
      const moldingRec = await seedReviewedRecordAt(baseUrl, {
        customer: "Northline Molding",
        manufacturer: "Watlow",
        part: "G6A92-L12",
        description: "Watlow FIREROD cartridge heater",
        machine: "Molding press",
        specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
        reference: "NLM-ACCT-601",
        date: "2025-10-14",
        lastCents: 18800,
      });
      await seedReviewedRecordAt(baseUrl, {
        customer: "Northline Tooling",
        manufacturer: "Watlow",
        part: "G6A92-L12",
        description: "Watlow FIREROD cartridge heater",
        machine: "Molding press",
        specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
        reference: "NLT-ACCT-602",
        date: "2025-10-15",
        lastCents: 19900,
      });

      await resetFixtureStats(fixture.url);

      // Submit via /request-quote as Jordan at Northline Molding.
      let jordanRef = "";
      const ctxJordan = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await ctxJordan.newPage();
        await page.goto(`${baseUrl}/request-quote`);

        await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
        await page.getByRole("button", { name: "Send message" }).click();
        const firstTurn = page.locator('[data-role="assistant-turn"]').last();
        await expect(
          firstTurn.getByRole("button", { name: "6-inch" }),
        ).toBeVisible({ timeout: 30000 });
        await waitForCustomerChatIdle(page, 30000);
        await firstTurn.getByRole("button", { name: "6-inch" }).click();
        await waitForCustomerChatIdle(page, 30000);

        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Enter details directly" })
          .click();
        await page.getByLabel("Contact name *").fill("Jordan");
        await page
          .getByLabel("Reply email *")
          .fill("jordan-acct@northline.example");
        await page.getByLabel("Company (optional)").fill("Northline Molding");

        // Public draft API must NOT expose any prior orders or historical prices!
        const draftJson = await page.evaluate(async () => {
          const res = await fetch("/api/public/rfq/draft");
          return res.text();
        });
        expect(draftJson).not.toMatch(
          /NLM-ACCT-601|NLT-ACCT-602|NLM-1041|NLM-1086|18800|19900|\$188|\$199/,
        );

        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Review & submit" })
          .click();
        await page
          .getByRole("button", { name: "Submit quote request" })
          .click();
        const hero = page.locator(".rfq-receipt-hero");
        await expect(hero).toBeVisible({ timeout: 20000 });
        jordanRef = (await hero.getAttribute("data-receipt-reference"))!;

        // Public receipt API & rendered receipt must NOT leak private references or historical prices.
        const receiptText = await page.locator(".rfq-flow-inner").innerText();
        expect(receiptText).not.toMatch(
          /NLM-ACCT-601|NLT-ACCT-602|NLM-1041|NLM-1086|\$188|\$199/,
        );

        const receiptApiText = await page.evaluate(async () => {
          const res = await fetch("/api/public/rfq/receipt");
          return res.text();
        });
        expect(receiptApiText).not.toMatch(
          /NLM-ACCT-601|NLT-ACCT-602|NLM-1041|NLM-1086|18800|19900/,
        );

        // Customer model input must NOT contain any private history or historical price.
        const stats = await getFixtureStats(fixture.url);
        const modelInput = JSON.stringify(stats.requests);
        expect(modelInput).not.toMatch(
          /NLM-ACCT-601|NLT-ACCT-602|NLM-1041|NLM-1086|18800|19900|\$188|\$199/,
        );
      } finally {
        await ctxJordan.close();
      }

      // Verify BOTH owner lookup paths (initial shortlist & server-side searchQuoteSources)
      // find Northline Molding's NLM-ACCT-601 and exclude Northline Tooling's NLT-ACCT-602 and sample records!
      const ownerCookieForDesk = await getOwnerCookieHeader(baseUrl);
      const deskAfterJordan: Workspace = await (
        await fetch(`${baseUrl}/api/desk`, {
          headers: { cookie: ownerCookieForDesk },
        })
      ).json();
      const jordanQuote = deskAfterJordan.quotes.find(
        (q) => q.email === "jordan-acct@northline.example",
      )!;
      expect(jordanQuote).toBeDefined();
      expect(jordanQuote.company).toBe("Northline Molding");
      expect(jordanQuote.contactName).toBe("Jordan");
      expect(jordanQuote.email).toBe("jordan-acct@northline.example");

      const shortlist = matchesFor(jordanQuote, deskAfterJordan.records);
      expect(shortlist.map((m) => m.source)).toContain("NLM-ACCT-601");
      expect(shortlist.map((m) => m.source)).not.toContain("NLT-ACCT-602");
      expect(shortlist.map((m) => m.source)).not.toContain("NLM-1041");
      expect(shortlist.map((m) => m.source)).not.toContain("NLM-1086");

      const historySearch = searchQuoteSources(
        jordanQuote,
        deskAfterJordan.records,
        {
          query: "Watlow cartridge heater molding press",
          scope: "history_only",
        },
      ) as SearchQuoteSourcesSuccess;
      expect(historySearch.ok).toBe(true);
      expect(historySearch.results.map((r) => r.reference)).toContain(
        "NLM-ACCT-601",
      );
      expect(historySearch.results.map((r) => r.reference)).not.toContain(
        "NLT-ACCT-602",
      );
      expect(historySearch.results.map((r) => r.reference)).not.toContain(
        "NLM-1041",
      );

      // Owner opens Jordan's quote in browser, sees NLM-ACCT-601 in sidebar AND via Copilot search,
      // then confirms G6A92-L12, enters cost, and approves Jordan's quote!
      const ownerCtx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const ownerPage = await ownerCtx.newPage();
        await signInAsOwner(ownerPage, { baseUrl });
        await ownerPage
          .getByRole("button", { name: "Quote queue", exact: true })
          .click();
        await ownerPage
          .getByRole("button", { name: new RegExp(jordanRef) })
          .first()
          .click();

        const ownerSidebar = ownerPage.getByRole("complementary", {
          name: "Quote context",
        });
        await expect(ownerSidebar).toContainText("Northline Molding");
        await expect(ownerSidebar).toContainText("Jordan");
        await expect(
          ownerSidebar.getByRole("link", { name: /NLM-ACCT-601/ }),
        ).toHaveAttribute("href", moldingRec.original.url);
        await expect(ownerSidebar).not.toContainText("NLT-ACCT-602");

        // Wait for Copilot history connect to settle before sending a chat prompt (important over Neon latency).
        await expect(ownerPage.locator(".studio-log")).toHaveAttribute(
          "data-history-state",
          /^(empty|loaded)$/,
          { timeout: 20000 },
        );

        // Server-side owner Copilot search also finds NLM-ACCT-601 and excludes NLT-ACCT-602.
        await ownerPage
          .locator("#copilot-input")
          .fill("Search prior orders for Watlow cartridge heater");
        await ownerPage.getByRole("button", { name: "Send message" }).click();
        const searchTurn = ownerPage
          .locator('[data-role="assistant-turn"]')
          .last();
        await expect(searchTurn).toContainText("NLM-ACCT-601", {
          timeout: 30000,
        });
        await expect(searchTurn).not.toContainText("NLT-ACCT-602");

        // Confirm G6A92-L12 directly, confirm cost, and approve Jordan's quote!
        await ownerPage
          .getByRole("button", { name: "Review matching parts", exact: true })
          .click();
        await ownerPage
          .getByRole("button", { name: "Confirm G6A92-L12" })
          .click();
        await ownerPage
          .getByRole("button", { name: "Confirm current cost" })
          .click();
        await ownerPage
          .getByLabel("Current supplier unit cost ($)", { exact: true })
          .fill("130");
        await ownerPage
          .getByRole("button", { name: "Confirm cost and suggest price" })
          .click();
        await ownerPage
          .getByLabel("Quoted unit price ($)", { exact: true })
          .fill("168.00");
        await ownerPage
          .getByRole("button", { name: "Approve quote", exact: true })
          .click();
        await expect(ownerPage.locator(".state-chip")).toHaveText("Approved");
      } finally {
        await ownerCtx.close();
      }

      // Submit a LATER Web request from a DIFFERENT contact (Morgan Lee) at Northline Molding.
      const ctxMorgan = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await ctxMorgan.newPage();
        await page.goto(`${baseUrl}/request-quote`);
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Enter details directly" })
          .click();
        await page
          .getByLabel("What do you need quoted?")
          .fill("Need two more Watlow cartridge heaters for our molding press.");
        await page.getByLabel("Manufacturer (optional)").fill("Watlow");
        await page.getByLabel("Contact name *").fill("Morgan Lee");
        await page.getByLabel("Reply email *").fill("morgan@northline.example");
        await page.getByLabel("Company (optional)").fill("Northline Molding");
        await page.getByLabel("Quantity *").fill("2");

        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Review & submit" })
          .click();
        await page
          .getByRole("button", { name: "Submit quote request" })
          .click();
        await expect(page.locator(".rfq-receipt-hero")).toBeVisible({
          timeout: 20000,
        });

        // Morgan's public receipt must NOT leak Jordan's name, email, quote ref, or price!
        const morganReceiptText = await page
          .locator(".rfq-flow-inner")
          .innerText();
        expect(morganReceiptText).not.toContain("Jordan");
        expect(morganReceiptText).not.toContain(jordanRef);
        expect(morganReceiptText).not.toContain("$168");
        expect(morganReceiptText).not.toContain("NLM-ACCT-601");
      } finally {
        await ctxMorgan.close();
      }

      // Verify owner lookup for Morgan's Web quote finds BOTH NLM-ACCT-601 AND Jordan's approved quote (jordanRef),
      // while excluding NLT-ACCT-602!
      const deskAfterMorgan: Workspace = await (
        await fetch(`${baseUrl}/api/desk`, {
          headers: { cookie: ownerCookieForDesk },
        })
      ).json();
      const morganQuote = deskAfterMorgan.quotes.find(
        (q) => q.email === "morgan@northline.example",
      )!;
      expect(morganQuote).toBeDefined();

      const morganSearch = searchQuoteSources(
        morganQuote,
        deskAfterMorgan.records,
        {
          query: "Watlow cartridge heater molding press",
          scope: "history_only",
        },
      ) as SearchQuoteSourcesSuccess;
      expect(morganSearch.ok).toBe(true);
      const refs = morganSearch.results.map((r) => r.reference);
      expect(refs).toContain("NLM-ACCT-601");
      expect(refs).toContain(jordanRef);
      expect(refs).not.toContain("NLT-ACCT-602");

      // And the approved quote record stored under Northline Molding (not combined display label).
      const approvedRec = deskAfterMorgan.records.find(
        (r) => r.reference === jordanRef,
      );
      expect(approvedRec).toBeDefined();
      expect(approvedRec!.customer).toBe("Northline Molding");
      expect(approvedRec!.company).toBe("Northline Molding");
      expect(approvedRec!.contactName).toBe("Jordan");

      const morganShortlist = matchesFor(morganQuote, deskAfterMorgan.records);
      expect(morganShortlist.some((m) => m.part === "G6A92-L12")).toBe(true);
      expect(morganShortlist.map((m) => m.source)).not.toContain(
        "NLT-ACCT-602",
      );
    } finally {
      if (proc) await proc.stop();
      if (fixture) await fixture.stop();
      await storage.cleanup();
    }
  });

  test("5. Bug 1 E2E: manual length edit (6 in -> 4 in) invalidates old 6-inch choice; companion re-selection of 4-inch enables only G4A87-L12 and leaves price blank", async ({
    browser,
    request,
  }) => {
    test.setTimeout(150000);

    // --- Part A: Click 6-inch, edit to 4 in directly, submit, reopen as owner ---
    const ctxA = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    let refA = "";
    try {
      const page = await ctxA.newPage();
      await page.goto("/request-quote");

      await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await page.getByRole("button", { name: "Send message" }).click();
      const firstTurn = page.locator('[data-role="assistant-turn"]').last();
      await expect(
        firstTurn.getByRole("button", { name: "6-inch" }),
      ).toBeVisible({ timeout: 30000 });
      await waitForCustomerChatIdle(page, 30000);
      await firstTurn.getByRole("button", { name: "6-inch" }).click();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("6 in", { timeout: 15000 });
      await waitForCustomerChatIdle(page, 30000);

      // Open "Enter details directly" and change length to 4 inches.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      const lengthInput = page.getByLabel("Heater length (in)");
      await expect(lengthInput).toBeVisible({ timeout: 10000 });
      await lengthInput.fill("4");
      await lengthInput.blur();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("4 in", { timeout: 10000 });

      await page.getByLabel("Contact name *").fill("Morgan ManualEdit");
      await page
        .getByLabel("Reply email *")
        .fill("morgan-edit-only@manualedit.example");
      await page.getByLabel("Company (optional)").fill("ManualEdit Plastics");

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await page.getByRole("button", { name: "Submit quote request" }).click();
      const hero = page.locator(".rfq-receipt-hero");
      await expect(hero).toBeVisible({ timeout: 20000 });
      refA = (await hero.getAttribute("data-receipt-reference"))!;
    } finally {
      await ctxA.close();
    }

    const deskA: Workspace = await (await request.get("/api/desk")).json();
    const quoteA = deskA.quotes.find(
      (q) => q.email === "morgan-edit-only@manualedit.example",
    )!;
    expect(quoteA).toBeDefined();
    expect(quoteA.measurements?.length?.numericValue).toBe(4);
    expect(quoteA.measurements?.length?.unit).toBe("in");
    const revA = quoteA.rev;

    // Server must reject confirmation of BOTH old 6-inch and unchosen 4-inch, leaving quote intact.
    for (const matchId of ["catalog-G6A92-L12", "catalog-G4A87-L12"]) {
      const denied = await request.post("/api/desk", {
        data: {
          id: quoteA.id,
          rev: quoteA.rev,
          action: "confirm",
          match: matchId,
        },
      });
      expect(denied.status()).toBe(409);
    }
    const deskAAfter: Workspace = await (await request.get("/api/desk")).json();
    const unchangedA = deskAAfter.quotes.find((q) => q.id === quoteA.id)!;
    expect(unchangedA.rev).toBe(revA);
    expect(unchangedA.confirmed).toBeNull();
    expect(unchangedA.priceCents).toBeNull();

    // Owner UI shows 4 in measurement and disables both Confirm buttons.
    const ownerCtxA = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const ownerPage = await ownerCtxA.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(refA) })
        .first()
        .click();
      const ownerSidebar = ownerPage.getByRole("complementary", {
        name: "Quote context",
      });
      await expect(ownerSidebar).toContainText("4 in");
      await ownerSidebar
        .getByRole("button", { name: "Review", exact: true })
        .click();
      const dialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      await expect(
        dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeDisabled();
    } finally {
      await ownerCtxA.close();
    }

    // --- Part B (Companion): After editing to 4 in, explicitly click 4-inch in Watlow comparison ---
    const ctxB = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    let refB = "";
    try {
      const page = await ctxB.newPage();
      await page.goto("/request-quote");

      await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await page.getByRole("button", { name: "Send message" }).click();
      const firstTurn = page.locator('[data-role="assistant-turn"]').first();
      await expect(
        firstTurn.getByRole("button", { name: "6-inch" }),
      ).toBeVisible({ timeout: 30000 });
      await waitForCustomerChatIdle(page, 30000);
      await firstTurn.getByRole("button", { name: "6-inch" }).click();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("6 in", { timeout: 15000 });
      await waitForCustomerChatIdle(page, 30000);

      // Edit length to 4 in directly.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      const lengthInput = page.getByLabel("Heater length (in)");
      await lengthInput.fill("4");
      await lengthInput.blur();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("4 in", { timeout: 10000 });

      // Return to Quote assistant and explicitly select "4-inch" in the Watlow comparison.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Quote assistant" })
        .click();
      await expect(
        firstTurn.getByRole("button", { name: "4-inch" }),
      ).toBeVisible({ timeout: 15000 });
      await firstTurn.getByRole("button", { name: "4-inch" }).click();
      await waitForCustomerChatIdle(page, 30000);

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      await page.getByLabel("Contact name *").fill("Morgan Reselect4");
      await page
        .getByLabel("Reply email *")
        .fill("morgan-reselect4@manualedit.example");
      await page.getByLabel("Company (optional)").fill("ManualEdit Plastics");

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await page.getByRole("button", { name: "Submit quote request" }).click();
      const hero = page.locator(".rfq-receipt-hero");
      await expect(hero).toBeVisible({ timeout: 20000 });
      refB = (await hero.getAttribute("data-receipt-reference"))!;
    } finally {
      await ctxB.close();
    }

    const deskB: Workspace = await (await request.get("/api/desk")).json();
    const quoteB = deskB.quotes.find(
      (q) => q.email === "morgan-reselect4@manualedit.example",
    )!;
    expect(quoteB).toBeDefined();
    const revB = quoteB.rev;

    // Server rejects old 6-inch part and leaves quote intact.
    const denied6 = await request.post("/api/desk", {
      data: {
        id: quoteB.id,
        rev: quoteB.rev,
        action: "confirm",
        match: "catalog-G6A92-L12",
      },
    });
    expect(denied6.status()).toBe(409);
    const deskBAfterDeny: Workspace = await (
      await request.get("/api/desk")
    ).json();
    const stillUnchangedB = deskBAfterDeny.quotes.find(
      (q) => q.id === quoteB.id,
    )!;
    expect(stillUnchangedB.rev).toBe(revB);
    expect(stillUnchangedB.confirmed).toBeNull();
    expect(stillUnchangedB.priceCents).toBeNull();

    // Owner UI enables ONLY G4A87-L12; confirming succeeds and keeps price blank until cost is confirmed.
    const ownerCtxB = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const ownerPage = await ownerCtxB.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(refB) })
        .first()
        .click();
      await ownerPage
        .getByRole("button", { name: "Review matching parts", exact: true })
        .click();
      const dialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      await expect(
        dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeEnabled();
      await dialog.getByRole("button", { name: "Confirm G4A87-L12" }).click();

      await expect(ownerPage.locator(".lineitem")).toContainText("G4A87-L12");
      await expect(ownerPage.locator(".lineitem")).toContainText("Unit price —");

      const deskBConfirmed: Workspace = await (
        await request.get("/api/desk")
      ).json();
      const confirmedB = deskBConfirmed.quotes.find((q) => q.id === quoteB.id)!;
      expect(confirmedB.confirmed?.part).toBe("G4A87-L12");
      expect(confirmedB.costCents).toBeNull();
      expect(confirmedB.priceCents).toBeNull();
    } finally {
      await ownerCtxB.close();
    }
  });

  test("6. Bug 2 E2E: accepted photo reading G4A87-L12 superseded by 6-inch choice (retaining prior evidence) or cleared by 'I’m not sure'", async ({
    browser,
    request,
  }) => {
    test.setTimeout(180000);

    async function setupAcceptedPhotoDraft(page: Page) {
      await page.goto("/request-quote");
      await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await page.getByRole("button", { name: "Send message" }).click();
      const firstTurn = page.locator('[data-role="assistant-turn"]').last();
      await expect(
        firstTurn.getByRole("button", { name: "6-inch" }),
      ).toBeVisible({ timeout: 30000 });
      await waitForCustomerChatIdle(page, 30000);

      // Upload NLM-1041.pdf (G4A87-L12), run OCR, and explicitly Confirm the Part number (G4A87-L12) reading.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      await page
        .locator('input[type="file"][aria-label="Add photo or document"]')
        .setInputFiles("public/samples/NLM-1041.pdf");
      await expect(page.locator(".rfq-attachment-grid")).toContainText(
        "NLM-1041.pdf",
        { timeout: 15000 },
      );
      await page
        .getByRole("button", { name: "Read details from attachment" })
        .click();
      const ocrRow = page
        .locator(".rfq-ocr-row")
        .filter({ hasText: "G4A87-L12" })
        .first();
      await expect(ocrRow).toBeVisible({ timeout: 30000 });
      await ocrRow.getByRole("button", { name: "Confirm" }).click();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("G4A87-L12", { timeout: 10000 });
    }

    // --- Ending A: Accept G4A87-L12 from attachment, then explicitly choose 6-inch ---
    const ctxA = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    let refA = "";
    try {
      const page = await ctxA.newPage();
      await setupAcceptedPhotoDraft(page);

      // Switch back to Quote assistant and pick 6-inch.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Quote assistant" })
        .click();
      const firstTurn = page.locator('[data-role="assistant-turn"]').first();
      await expect(
        firstTurn.getByRole("button", { name: "6-inch" }),
      ).toBeVisible({ timeout: 15000 });
      await firstTurn.getByRole("button", { name: "6-inch" }).click();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("6 in", { timeout: 15000 });
      await waitForCustomerChatIdle(page, 30000);

      // Reload draft to verify outcome persists before submitting.
      await page.reload();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("6 in", { timeout: 15000 });

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      await page.getByLabel("Contact name *").fill("Riley PhotoCorrect");
      await page
        .getByLabel("Reply email *")
        .fill("riley-correct@photoorder.example");
      await page.getByLabel("Company (optional)").fill("PhotoOrder Co");

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await page.getByRole("button", { name: "Submit quote request" }).click();
      const hero = page.locator(".rfq-receipt-hero");
      await expect(hero).toBeVisible({ timeout: 20000 });
      refA = (await hero.getAttribute("data-receipt-reference"))!;
    } finally {
      await ctxA.close();
    }

    const deskA: Workspace = await (await request.get("/api/desk")).json();
    const quoteA = deskA.quotes.find(
      (q) => q.email === "riley-correct@photoorder.example",
    )!;
    expect(quoteA).toBeDefined();
    const revA = quoteA.rev;

    // Earlier photo reading must remain stored as prior evidence.
    expect(
      quoteA.partEvidence?.some(
        (item) =>
          item.kind === "customer_confirmed_ocr" &&
          item.part === "G4A87-L12" &&
          item.fileName === "NLM-1041.pdf",
      ),
    ).toBe(true);

    // Server MUST reject the older 4-inch photo reading and leave quote intact.
    const deniedOldPhoto = await request.post("/api/desk", {
      data: {
        id: quoteA.id,
        rev: quoteA.rev,
        action: "confirm",
        match: "catalog-G4A87-L12",
      },
    });
    expect(deniedOldPhoto.status()).toBe(409);
    const deskAAfterDeny: Workspace = await (
      await request.get("/api/desk")
    ).json();
    const unchangedA = deskAAfterDeny.quotes.find((q) => q.id === quoteA.id)!;
    expect(unchangedA.rev).toBe(revA);
    expect(unchangedA.confirmed).toBeNull();
    expect(unchangedA.priceCents).toBeNull();

    // Owner reloads and inspects: ONLY G6A92-L12 is enabled, and earlier photo remains visible as prior evidence.
    const ownerCtxA = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const ownerPage = await ownerCtxA.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage.reload();
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(refA) })
        .first()
        .click();
      await ownerPage
        .getByRole("button", { name: "Review matching parts", exact: true })
        .click();
      const dialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      await expect(
        dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeEnabled();
      await expect(dialog).toContainText("NLM-1041.pdf");
      await expect(dialog).toContainText("G4A87-L12");
    } finally {
      await ownerCtxA.close();
    }

    // --- Ending B: Accept G4A87-L12 from attachment, then select "I'm not sure" ---
    const ctxB = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    let refB = "";
    try {
      const page = await ctxB.newPage();
      await setupAcceptedPhotoDraft(page);

      // Select "I'm not sure" in Quote assistant.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Quote assistant" })
        .click();
      const firstTurn = page.locator('[data-role="assistant-turn"]').first();
      await expect(
        firstTurn.getByRole("button", { name: "I’m not sure" }),
      ).toBeVisible({ timeout: 15000 });
      await firstTurn.getByRole("button", { name: "I’m not sure" }).click();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("Not sure", { timeout: 15000 });
      await waitForCustomerChatIdle(page, 30000);

      // Reload draft to verify withdrawal persists.
      await page.reload();
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("Not sure", { timeout: 15000 });

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      await page.getByLabel("Contact name *").fill("Riley PhotoUnsure");
      await page
        .getByLabel("Reply email *")
        .fill("riley-unsure@photoorder.example");
      await page.getByLabel("Company (optional)").fill("PhotoOrder Co");

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await page.getByRole("button", { name: "Submit quote request" }).click();
      const hero = page.locator(".rfq-receipt-hero");
      await expect(hero).toBeVisible({ timeout: 20000 });
      refB = (await hero.getAttribute("data-receipt-reference"))!;
    } finally {
      await ctxB.close();
    }

    const deskB: Workspace = await (await request.get("/api/desk")).json();
    const quoteB = deskB.quotes.find(
      (q) => q.email === "riley-unsure@photoorder.example",
    )!;
    expect(quoteB).toBeDefined();
    const revB = quoteB.rev;

    // Server MUST reject BOTH parts and leave quote intact.
    for (const matchId of ["catalog-G4A87-L12", "catalog-G6A92-L12"]) {
      const denied = await request.post("/api/desk", {
        data: {
          id: quoteB.id,
          rev: quoteB.rev,
          action: "confirm",
          match: matchId,
        },
      });
      expect(denied.status()).toBe(409);
    }
    const deskBAfterDeny: Workspace = await (
      await request.get("/api/desk")
    ).json();
    const unchangedB = deskBAfterDeny.quotes.find((q) => q.id === quoteB.id)!;
    expect(unchangedB.rev).toBe(revB);
    expect(unchangedB.confirmed).toBeNull();
    expect(unchangedB.priceCents).toBeNull();

    // Owner reloads and verifies both Confirm buttons are disabled.
    const ownerCtxB = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const ownerPage = await ownerCtxB.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage.reload();
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(refB) })
        .first()
        .click();
      await ownerPage
        .getByRole("complementary", { name: "Quote context" })
        .getByRole("button", { name: "Review", exact: true })
        .click();
      const dialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      await expect(
        dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeDisabled();
    } finally {
      await ownerCtxB.close();
    }
  });

  test("7. Bug 3 E2E: AI update_request_draft suggestions (suggestion-only after 6 in, mismatched alongside length, and matching 6-inch control) never create selection evidence or enable confirmation", async ({
    browser,
    request,
  }) => {
    test.setTimeout(180000);

    async function runAiSuggestionCase(options: {
      email: string;
      preEnterLength6: boolean;
      chatPrompt: string;
    }) {
      const ctx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      let ref = "";
      try {
        const page = await ctx.newPage();
        await page.goto("/request-quote");

        // Enter base Watlow details (and optional firm 6 in length) without choosing a part.
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Enter details directly" })
          .click();
        await page
          .getByLabel("What do you need quoted?")
          .fill("Two Watlow cartridge heaters for molding press, 240 V.");
        await page.getByLabel("Manufacturer (optional)").fill("Watlow");
        if (options.preEnterLength6) {
          await page.locator("details.rfq-optional-specs summary").click();
          const lenInput = page.getByLabel("Heater length (in)");
          await lenInput.fill("6");
          await lenInput.blur();
          await expect(
            page.getByRole("complementary", { name: "Your request" }),
          ).toContainText("6 in", { timeout: 10000 });
        }
        await page.getByLabel("Contact name *").fill("Casey Suggestion");
        await page.getByLabel("Reply email *").fill(options.email);
        await page.getByLabel("Company (optional)").fill("SuggestionCheck Co");
        await page.getByLabel("Quantity *").fill("2");

        // Switch to Quote assistant and trigger the real update_request_draft tool call via the fixture.
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Quote assistant" })
          .click();
        await page.locator("#customer-rfq-input").fill(options.chatPrompt);
        await page.getByRole("button", { name: "Send message" }).click();
        await expect(
          page.locator('[data-role="assistant-turn"]').last(),
        ).toBeVisible({ timeout: 30000 });
        await waitForCustomerChatIdle(page, 30000);

        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Review & submit" })
          .click();
        await page
          .getByRole("button", { name: "Submit quote request" })
          .click();
        const hero = page.locator(".rfq-receipt-hero");
        await expect(hero).toBeVisible({ timeout: 20000 });
        ref = (await hero.getAttribute("data-receipt-reference"))!;
      } finally {
        await ctx.close();
      }

      const desk: Workspace = await (await request.get("/api/desk")).json();
      const saved = desk.quotes.find((q) => q.email === options.email)!;
      expect(saved).toBeDefined();
      const initialRev = saved.rev;

      // No customer choice/correction evidence may be created by an AI suggestion.
      expect(
        (saved.partEvidence ?? []).some(
          (e) =>
            e.kind === "customer_choice" || e.kind === "customer_correction",
        ),
      ).toBe(false);

      // Server MUST reject confirmation of BOTH parts and leave quote intact.
      for (const matchId of ["catalog-G4A87-L12", "catalog-G6A92-L12"]) {
        const denied = await request.post("/api/desk", {
          data: {
            id: saved.id,
            rev: saved.rev,
            action: "confirm",
            match: matchId,
          },
        });
        expect(denied.status()).toBe(409);
      }
      const deskAfter: Workspace = await (await request.get("/api/desk")).json();
      const unchanged = deskAfter.quotes.find((q) => q.id === saved.id)!;
      expect(unchanged.rev).toBe(initialRev);
      expect(unchanged.confirmed).toBeNull();
      expect(unchanged.priceCents).toBeNull();

      return { ref, saved };
    }

    // 7A: Suggestion-only tool call after customer entered firm 6 inches -> G4A87-L12 must NOT be eligible.
    const caseA = await runAiSuggestionCase({
      email: "ai-suggest-after6@suggestion.example",
      preEnterLength6: true,
      chatPrompt: "Please suggest only G4A87-L12 for comparison.",
    });
    expect(caseA.saved.measurements?.length?.numericValue).toBe(6);

    // 7B: Suggestion delivered alongside length (mismatched G4A87-L12 with length 6 in).
    await runAiSuggestionCase({
      email: "ai-suggest-with-len-g4@suggestion.example",
      preEnterLength6: false,
      chatPrompt: "Please suggest G4A87-L12 with length 6 in for reference.",
    });

    // 7C (Control): Matching 6-inch suggestion delivered alongside length 6 in -> STILL needs a customer choice!
    const caseC = await runAiSuggestionCase({
      email: "ai-suggest-with-len-g6@suggestion.example",
      preEnterLength6: false,
      chatPrompt: "Please suggest G6A92-L12 with length 6 in for reference.",
    });

    // Verify in Owner UI on the control case that both Confirm buttons stay disabled.
    const ownerCtx = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const ownerPage = await ownerCtx.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: new RegExp(caseC.ref) })
        .first()
        .click();
      await ownerPage
        .getByRole("complementary", { name: "Quote context" })
        .getByRole("button", { name: "Review", exact: true })
        .click();
      const dialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      await expect(
        dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeDisabled();
    } finally {
      await ownerCtx.close();
    }
  });
});
