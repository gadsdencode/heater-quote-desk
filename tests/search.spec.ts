import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "../lib/client";
import { matchesFor, type Attachment, type Quote, type RecordItem } from "../lib/domain";
import {
  parseSearchResult,
  searchQuoteSources,
  type SearchQuoteSourcesSuccess,
} from "../lib/search";
import { signInAsOwner, signInOwnerApi } from "./helpers/auth";

test.beforeEach(async ({ request }) => {
  await signInOwnerApi(request);
});

async function uploadSamplePdf(
  request: APIRequestContext,
  filename: string,
): Promise<Attachment> {
  const bytes = await readFile(join(process.cwd(), "public", "samples", "NLM-1041.pdf"));
  const res = await request.post("/api/desk", {
    multipart: {
      file: {
        name: filename,
        mimeType: "application/pdf",
        buffer: bytes,
      },
    },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as Attachment;
}

async function seedReviewedRecord(
  request: APIRequestContext,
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
  const uploaded = await uploadSamplePdf(request, fields.reference + ".pdf");
  const fileId = uploaded.url.split("/").pop()!;
  const res = await request.post("/api/desk", {
    data: {
      action: "record",
      ...fields,
      file: fileId,
    },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as RecordItem;
}

async function createLiveQuote(
  request: APIRequestContext,
  fields: {
    title: string;
    customer: string;
    email: string;
    notes: string;
    quantity?: number;
  },
): Promise<Quote> {
  const res = await request.post("/api/desk", {
    data: {
      action: "create",
      channel: "Phone",
      quantity: fields.quantity ?? 2,
      files: [],
      ...fields,
    },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as Quote;
}

async function openQuoteByTitle(page: Page, title: string) {
  await signInAsOwner(page);
  await page.getByRole("button", { name: "Quote queue", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(title) }).first().click();
  await expect(
    page
      .getByRole("complementary", { name: "Quote context" })
      .getByRole("heading", { name: title }),
  ).toBeVisible();
}

async function askCopilot(page: Page, question: string) {
  const chat = page.getByRole("region", { name: "Quote conversation" });
  const priorCount = await chat.locator('[data-role="assistant-turn"]').count();
  const input = page.locator("#copilot-input");
  await input.fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  const nextTurn = chat.locator('[data-role="assistant-turn"]').nth(priorCount);
  await expect(nextTurn).toBeVisible({ timeout: 30000 });
  return nextTurn;
}

test("1. Server tool discovers a seeded Northline order absent from initial context", async ({
  page,
  request,
}) => {
  // Seed a primary reviewed order (present in initial shortlist) plus two additional
  // Northline orders that matchesFor omits: a second order for the same part (NLM-7742)
  // and a reviewed handwritten record with no part number (NLM-HW-519).
  await seedReviewedRecord(request, {
    customer: "Northline Molding",
    manufacturer: "Watlow",
    part: "G6A92-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Molding press",
    specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
    reference: "NLM-8001",
    date: "2025-11-20",
    lastCents: 18200,
  });
  const olderOrder = await seedReviewedRecord(request, {
    customer: "Northline Molding",
    manufacturer: "Watlow",
    part: "G6A92-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Molding press",
    specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
    reference: "NLM-7742",
    date: "2025-04-12",
    lastCents: 16950,
  });
  const handwrittenOrder = await seedReviewedRecord(request, {
    customer: "Northline Molding",
    manufacturer: "Watlow",
    part: "",
    description: "Watlow cartridge heater (handwritten ticket)",
    machine: "Molding press",
    specs: "240 V",
    reference: "NLM-HW-519",
    date: "2024-09-18",
    lastCents: null,
  });

  const quote = await createLiveQuote(request, {
    title: "Northline Press 4 Replacement",
    customer: "Northline Molding",
    email: "buyer@northline.example",
    notes:
      "Can you quote two Watlow cartridge heaters for our molding press? I think they were 240V.",
  });

  // Prove NLM-7742 and NLM-HW-519 are completely absent from the initial candidate shortlist.
  const deskBefore: Workspace = await (await request.get("/api/desk")).json();
  const initialCandidates = matchesFor(quote, deskBefore.records);
  expect(initialCandidates.map((m) => m.source)).toEqual(["NLM-8001"]);
  expect(initialCandidates.some((m) => m.source === "NLM-7742")).toBe(false);
  expect(initialCandidates.some((m) => m.source === "NLM-HW-519")).toBe(false);

  await openQuoteByTitle(page, "Northline Press 4 Replacement");
  const sidebar = page.getByRole("complementary", { name: "Quote context" });
  await expect(sidebar).not.toContainText("NLM-7742");
  await expect(sidebar).not.toContainText("NLM-HW-519");

  const assistantTurn = await askCopilot(
    page,
    "Did we sell Northline another Watlow cartridge heater for this press?",
  );

  // Assert the NEW assistant turn contains the hidden seeded order and its exact original link.
  const olderCard = assistantTurn
    .locator("article.search-hit")
    .filter({ hasText: "NLM-7742" });
  await expect(olderCard).toBeVisible({ timeout: 30000 });
  await expect(
    olderCard.getByRole("link", { name: /NLM-7742/ }),
  ).toHaveAttribute("href", olderOrder.original.url);
  await expect(olderCard).toContainText("$169.50");

  // Also verify the incomplete handwritten record is surfaced with its original link and missing specs.
  const handwrittenCard = assistantTurn
    .locator("article.search-hit")
    .filter({ hasText: "NLM-HW-519" });
  await expect(handwrittenCard).toBeVisible();
  await expect(
    handwrittenCard.getByRole("link", { name: /NLM-HW-519/ }),
  ).toHaveAttribute("href", handwrittenOrder.original.url);
  await expect(handwrittenCard).toContainText("Part number unlisted");
  await expect(handwrittenCard).toContainText(/Unknown \/ missing:.*part number/i);

  // Verify the assistant's grounded text response also cites the discovered reference.
  await expect(assistantTurn).toContainText("NLM-7742");
});

test("2. History-first, explicit catalog, catalog fallback, exact part, handwritten record, conflicts, zero results, and error handling", async ({
  page,
  request,
}) => {
  const desk: Workspace = await (await request.get("/api/desk")).json();
  const sampleQuote = desk.quotes.find((q) => q.sample)!;
  const sampleRecords = desk.records;

  // Add synthetic records for thorough deterministic domain checks (pure, read-only).
  const handwrittenRec: RecordItem = {
    id: "hw-100",
    customer: "Northline Molding",
    manufacturer: "Watlow",
    part: "",
    description: "Watlow cartridge heater handwritten order",
    machine: "Molding press",
    specs: "240 V",
    reference: "NLM-HW-100",
    date: "2024-08-10",
    lastCents: null,
    original: {
      name: "NLM-HW-100.pdf",
      mime: "application/pdf",
      url: "/api/files/hw-100",
    },
    sample: true,
  };
  const lowVoltRec: RecordItem = {
    id: "hist-120v",
    customer: "Northline Molding",
    manufacturer: "Watlow",
    part: "G4A12-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Molding press",
    specs: "4 in long · 120 V · 250 W · 0.375 in dia.",
    reference: "NLM-1200",
    date: "2024-05-01",
    lastCents: 15400,
    original: {
      name: "NLM-1200.pdf",
      mime: "application/pdf",
      url: "/api/files/nlm-1200",
    },
    sample: true,
  };
  const allSampleRecords = [...sampleRecords, handwrittenRec, lowVoltRec];

  // 2a. History-first lookup stays in customer history when history matches.
  const historyFirst = searchQuoteSources(sampleQuote, allSampleRecords, {
    query: "Watlow cartridge heater for molding press 240V",
    scope: "history_first",
  }) as SearchQuoteSourcesSuccess;
  expect(historyFirst.ok).toBe(true);
  expect(historyFirst.fallbackUsed).toBe(false);
  expect(historyFirst.searchedSources).toEqual(["history"]);
  expect(historyFirst.results.every((r) => r.sourceType !== "catalog")).toBe(
    true,
  );
  expect(historyFirst.results.map((r) => r.reference)).toContain("NLM-1041");
  expect(historyFirst.results.map((r) => r.reference)).toContain("NLM-1086");

  // 2b. Explicit catalog lookup returns Watlow printed pages 37 and 38 with exact links.
  const explicitCatalog = searchQuoteSources(sampleQuote, allSampleRecords, {
    query: "Watlow cartridge heater 240V",
    scope: "catalog",
  }) as SearchQuoteSourcesSuccess;
  expect(explicitCatalog.ok).toBe(true);
  expect(explicitCatalog.fallbackUsed).toBe(false);
  expect(explicitCatalog.searchedSources).toEqual(["catalog"]);
  expect(explicitCatalog.results).toHaveLength(2);
  const page37 = explicitCatalog.results.find((r) => r.part === "G4A87-L12")!;
  const page38 = explicitCatalog.results.find((r) => r.part === "G6A92-L12")!;
  expect(page37.catalogPage).toBe(37);
  expect(page37.manufacturerUrl).toBe(
    "https://watlow.cld.bz/Watlow-Heating-Solutions/41/",
  );
  expect(page37.originalUrl).toBe(
    "https://watlow.cld.bz/Watlow-Heating-Solutions/41/",
  );
  expect(page38.catalogPage).toBe(38);
  expect(page38.manufacturerUrl).toBe(
    "https://watlow.cld.bz/Watlow-Heating-Solutions/42/",
  );
  expect(page38.originalUrl).toBe(
    "https://watlow.cld.bz/Watlow-Heating-Solutions/42/",
  );

  // 2c. Catalog fallback for a customer with no history.
  const noHistoryQuote = await createLiveQuote(request, {
    title: "Cascade Cartridge Inquiry",
    customer: "Cascade Extrusion",
    email: "ops@cascade.example",
    notes: "Need a 240V Watlow cartridge heater.",
  });
  const fallbackRes = searchQuoteSources(noHistoryQuote, allSampleRecords, {
    query: "Watlow cartridge heater 240V",
    scope: "history_first",
  }) as SearchQuoteSourcesSuccess;
  expect(fallbackRes.ok).toBe(true);
  expect(fallbackRes.fallbackUsed).toBe(true);
  expect(fallbackRes.searchedSources).toEqual(["history", "catalog"]);
  expect(fallbackRes.results.map((r) => r.catalogPage).sort()).toEqual([37, 38]);

  // 2d. Exact part-number lookup.
  const exactPart = searchQuoteSources(sampleQuote, allSampleRecords, {
    partNumber: "G4A87-L12",
  }) as SearchQuoteSourcesSuccess;
  expect(exactPart.ok).toBe(true);
  expect(exactPart.results[0].part).toBe("G4A87-L12");
  expect(exactPart.results[0].matchQuality).toBe("exact_part");
  expect(exactPart.results[0].reference).toBe("NLM-1041");

  // 2e. Incomplete handwritten record retains original and identifies missing specs.
  const hwHit = historyFirst.results.find((r) => r.sourceId === "hw-100")!;
  expect(hwHit).toBeDefined();
  expect(hwHit.part).toBeNull();
  expect(hwHit.matchQuality).toBe("incomplete_record");
  expect(hwHit.originalUrl).toBe("/api/files/hw-100");
  expect(hwHit.missingSpecs).toEqual(
    expect.arrayContaining(["part number", "wattage", "length", "diameter"]),
  );

  // 2f. Conflicting specs & firm requirement vs uncertain clue.
  // Generic word "heater" + firm 480 V mismatch MUST return zero matches.
  const genericConflict = searchQuoteSources(sampleQuote, allSampleRecords, {
    query: "480V heater",
    voltage: 480,
    voltageCertainty: "firm",
  }) as SearchQuoteSourcesSuccess;
  expect(genericConflict.ok).toBe(true);
  expect(genericConflict.status).toBe("no_matches");
  expect(genericConflict.results).toHaveLength(0);

  // Specific match + firm 480 V mismatch surfaces explicit conflict and NEVER looks like an exact replacement.
  const firmConflict = searchQuoteSources(sampleQuote, allSampleRecords, {
    query: "480V Watlow cartridge heater for molding press",
    voltage: 480,
    voltageCertainty: "firm",
  }) as SearchQuoteSourcesSuccess;
  expect(firmConflict.ok).toBe(true);
  expect(firmConflict.results.length).toBeGreaterThan(0);
  for (const r of firmConflict.results) {
    expect(r.matchQuality).toBe("conflict");
    expect(r.conflicts.join(" ")).toMatch(/Voltage conflict.*480 V.*240 V|120 V/i);
    expect(r.explanation).toMatch(/Not a direct replacement/i);
  }

  // Uncertain clue ("I think it was 240 V") keeps 120 V record inspectable as clue_mismatch rather than hard conflict.
  const clueSearch = searchQuoteSources(sampleQuote, allSampleRecords, {
    query: "Watlow cartridge heater for molding press, I think it was 240 V",
  }) as SearchQuoteSourcesSuccess;
  const clueHit120 = clueSearch.results.find((r) => r.reference === "NLM-1200")!;
  expect(clueHit120).toBeDefined();
  expect(clueHit120.matchQuality).toBe("clue_mismatch");
  expect(clueHit120.conflicts[0]).toMatch(/uncertain clue/i);

  // 2g. Zero results.
  const zeroRes = searchQuoteSources(sampleQuote, allSampleRecords, {
    query: "480V immersion heater XYZ-9999",
    partNumber: "XYZ-9999",
  }) as SearchQuoteSourcesSuccess;
  expect(zeroRes.ok).toBe(true);
  expect(zeroRes.status).toBe("no_matches");
  expect(zeroRes.results).toHaveLength(0);

  // 2h. Distinct failed-search parsing check.
  const parsedErr = parseSearchResult(
    JSON.stringify({ ok: false, status: "error", error: "Storage unavailable" }),
  );
  expect(parsedErr).toEqual({
    ok: false,
    status: "error",
    error: "Storage unavailable",
  });
  const parsedRawErr = parseSearchResult("Error: Tool crashed");
  expect(parsedRawErr?.ok).toBe(false);

  // 2i. End-to-end UI checks: explicit catalog lookup (pages 37 & 38) + zero results + catalog fallback.
  await openQuoteByTitle(page, "Cascade Cartridge Inquiry");
  const fallbackTurn = await askCopilot(
    page,
    "Search for a 240V Watlow cartridge heater",
  );
  const fallbackCard = fallbackTurn.locator('[data-search-status="matches"]');
  await expect(fallbackCard).toBeVisible({ timeout: 30000 });
  await expect(fallbackCard).toHaveAttribute("data-fallback", "true");
  await expect(
    fallbackTurn.getByRole("link", { name: /Watlow catalog · p\. 37/ }),
  ).toHaveAttribute("href", "https://watlow.cld.bz/Watlow-Heating-Solutions/41/");
  await expect(
    fallbackTurn.getByRole("link", { name: /Watlow catalog · p\. 38/ }),
  ).toHaveAttribute("href", "https://watlow.cld.bz/Watlow-Heating-Solutions/42/");

  // Zero results in UI renders distinct no_matches state.
  const zeroTurn = await askCopilot(
    page,
    "Look up part number NO-SUCH-9999 immersion heater",
  );
  await expect(
    zeroTurn.locator('[data-search-status="no_matches"]'),
  ).toBeVisible({ timeout: 30000 });
  await expect(zeroTurn).toContainText("No matching sources found");

  // Direct CopilotKit runtime check with an unknown quote threadId produces a clean error tool result (distinct from no_matches).
  const badRunRes = await request.post("/api/copilotkit/agent/default/run", {
    data: {
      threadId: "00000000-0000-4000-8000-000000000000",
      runId: "run-error-check",
      state: {},
      messages: [
        {
          id: "u-err-1",
          role: "user",
          content: "Search prior orders for Watlow cartridge heater",
        },
      ],
      tools: [
        { name: "compare_parts", description: "Compare", parameters: { type: "object", properties: {} } },
      ],
      context: [{ description: "workspace", value: JSON.stringify({ quoteId: "00000000-0000-4000-8000-000000000000" }) }],
      forwardedProps: {},
    },
  });
  expect(badRunRes.ok()).toBeTruthy();
  const sseBody = await badRunRes.text();
  expect(sseBody).toContain("TOOL_CALL_RESULT");
  expect(sseBody).toMatch(/could not be found/i);
  expect(sseBody).toContain("Source search failed");
});

test("3. Duplicate-part historical orders stay separately citable, prices stay integer cents/labeled, and quote stays strictly read-only", async ({
  page,
  request,
}) => {
  const recA = await seedReviewedRecord(request, {
    customer: "Summit Polymers",
    manufacturer: "Watlow",
    part: "G6A92-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Injection press 2",
    specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
    reference: "SMP-3101",
    date: "2025-03-10",
    lastCents: 17200,
  });
  const recB = await seedReviewedRecord(request, {
    customer: "Summit Polymers",
    manufacturer: "Watlow",
    part: "G6A92-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Injection press 2",
    specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
    reference: "SMP-3209",
    date: "2025-10-22",
    lastCents: 18500,
  });

  const quote = await createLiveQuote(request, {
    title: "Summit Press 2 Cartridge Heaters",
    customer: "Summit Polymers",
    email: "purchasing@summit.example",
    notes: "Quote two Watlow cartridge heaters for injection press 2.",
  });

  // Verify integer cents internally via domain search.
  const deskBefore: Workspace = await (await request.get("/api/desk")).json();
  const quoteBefore = deskBefore.quotes.find((q) => q.id === quote.id)!;
  const domainRes = searchQuoteSources(quoteBefore, deskBefore.records, {
    partNumber: "G6A92-L12",
  }) as SearchQuoteSourcesSuccess;
  expect(domainRes.results).toHaveLength(2);
  expect(domainRes.results.map((r) => r.reference)).toEqual([
    "SMP-3209",
    "SMP-3101",
  ]);
  expect(domainRes.results.map((r) => r.historicalUnitPriceCents)).toEqual([
    18500,
    17200,
  ]);

  await openQuoteByTitle(page, "Summit Press 2 Cartridge Heaters");
  const turn = await askCopilot(page, "Search prior orders for G6A92-L12");

  const card3209 = turn
    .locator("article.search-hit")
    .filter({ hasText: "SMP-3209" });
  const card3101 = turn
    .locator("article.search-hit")
    .filter({ hasText: "SMP-3101" });
  await expect(card3209).toBeVisible({ timeout: 30000 });
  await expect(card3101).toBeVisible({ timeout: 30000 });
  await expect(card3209.getByRole("link", { name: /SMP-3209/ })).toHaveAttribute(
    "href",
    recB.original.url,
  );
  await expect(card3101.getByRole("link", { name: /SMP-3101/ })).toHaveAttribute(
    "href",
    recA.original.url,
  );
  await expect(card3209).toContainText("Historical price $185.00 (ref only)");
  await expect(card3101).toContainText("Historical price $172.00 (ref only)");

  // Compare the stored quote before and after search: must be completely unchanged!
  const deskAfter: Workspace = await (await request.get("/api/desk")).json();
  const quoteAfter = deskAfter.quotes.find((q) => q.id === quote.id)!;
  expect(quoteAfter.rev).toBe(quoteBefore.rev);
  expect(quoteAfter.confirmed).toEqual(quoteBefore.confirmed);
  expect(quoteAfter.costCents).toBe(quoteBefore.costCents);
  expect(quoteAfter.priceCents).toBe(quoteBefore.priceCents);
  expect(quoteAfter.approved).toBe(quoteBefore.approved);
  expect(quoteAfter.clarification).toEqual(quoteBefore.clarification);
  expect(quoteAfter.delivery).toEqual(quoteBefore.delivery);

  // Confirming a part afterwards via the existing manual review workflow must NOT alter
  // the earlier assistant turn's rendered search citations.
  await card3209.getByRole("button", { name: "Open in match review" }).click();
  await expect(
    page.getByRole("dialog", { name: "Review product matches" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Confirm G6A92-L12" }).click();
  await expect(page.locator(".lineitem")).toContainText("G6A92-L12");
  await expect(card3209).toBeVisible();
  await expect(card3101).toBeVisible();
  await expect(card3101).toContainText("Historical price $172.00 (ref only)");

  // Approving this quote writes an approved quote history record (Q-xxxx) that
  // subsequent searches for Summit Polymers discover as an approved_quote source.
  const deskConfirmed: Workspace = await (await request.get("/api/desk")).json();
  let summitQuote = deskConfirmed.quotes.find((q) => q.id === quote.id)!;
  summitQuote = await (
    await request.post("/api/desk", {
      data: {
        id: summitQuote.id,
        rev: summitQuote.rev,
        action: "cost",
        costCents: 12000,
        markup: 25,
      },
    })
  ).json();
  summitQuote = await (
    await request.post("/api/desk", {
      data: {
        id: summitQuote.id,
        rev: summitQuote.rev,
        action: "approve",
        priceCents: 15800,
      },
    })
  ).json();

  const deskApproved: Workspace = await (await request.get("/api/desk")).json();
  const approvedSearch = searchQuoteSources(summitQuote, deskApproved.records, {
    partNumber: "G6A92-L12",
  }) as SearchQuoteSourcesSuccess;
  const approvedHit = approvedSearch.results.find(
    (r) => r.sourceType === "approved_quote",
  );
  expect(approvedHit).toBeDefined();
  expect(approvedHit!.originalUrl).toBe("/api/quotes/" + summitQuote.id + "/pdf");
  expect(approvedHit!.historicalUnitPriceCents).toBe(15800);
});

test("4. Concurrent searches in separate tabs isolate customer identity and sample/live datasets", async ({
  browser,
  request,
}) => {
  const alphaRec = await seedReviewedRecord(request, {
    customer: "Alpha Molding Co",
    manufacturer: "Watlow",
    part: "G4A87-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Alpha press 1",
    specs: "4 in long · 240 V · 250 W · 0.375 in dia.",
    reference: "ALP-5501",
    date: "2025-07-01",
    lastCents: 16100,
  });
  const betaRec = await seedReviewedRecord(request, {
    customer: "Beta Thermal Corp",
    manufacturer: "Watlow",
    part: "G6A92-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Beta press 9",
    specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
    reference: "BET-6602",
    date: "2025-08-15",
    lastCents: 18900,
  });
  const liveNorthlineRec = await seedReviewedRecord(request, {
    customer: "Northline Molding",
    manufacturer: "Watlow",
    part: "G6A92-L12",
    description: "Watlow FIREROD cartridge heater",
    machine: "Live molding press",
    specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
    reference: "NLM-LIVE-901",
    date: "2025-12-01",
    lastCents: 19400,
  });

  await createLiveQuote(request, {
    title: "Alpha Concurrent Quote",
    customer: "Alpha Molding Co",
    email: "buyer@alpha.example",
    notes: "Need Watlow cartridge heater for Alpha press 1.",
  });
  await createLiveQuote(request, {
    title: "Beta Concurrent Quote",
    customer: "Beta Thermal Corp",
    email: "buyer@beta.example",
    notes: "Need Watlow cartridge heater for Beta press 9.",
  });
  await createLiveQuote(request, {
    title: "Northline Live Isolation Quote",
    customer: "Northline Molding",
    email: "live@northline.example",
    notes: "Need Watlow cartridge heater for live molding press.",
  });

  const context = await browser.newContext();
  const tabA = await context.newPage();
  const tabB = await context.newPage();

  try {
    // 4a. Concurrent searches across two different live customers (Alpha vs Beta).
    await Promise.all([
      openQuoteByTitle(tabA, "Alpha Concurrent Quote"),
      openQuoteByTitle(tabB, "Beta Concurrent Quote"),
    ]);

    const [turnA, turnB] = await Promise.all([
      askCopilot(tabA, "Did we sell another Watlow cartridge heater?"),
      askCopilot(tabB, "Did we sell another Watlow cartridge heater?"),
    ]);

    await expect(turnA.getByRole("link", { name: /ALP-5501/ })).toHaveAttribute(
      "href",
      alphaRec.original.url,
      { timeout: 30000 },
    );
    await expect(turnB.getByRole("link", { name: /BET-6602/ })).toHaveAttribute(
      "href",
      betaRec.original.url,
      { timeout: 30000 },
    );

    await expect(turnA).not.toContainText("BET-6602");
    await expect(turnA).not.toContainText("NLM-1041");
    await expect(turnB).not.toContainText("ALP-5501");
    await expect(turnB).not.toContainText("NLM-1086");

    // 4b. Concurrent searches across Sample Northline vs Live Northline (dataset isolation).
    await Promise.all([
      openQuoteByTitle(tabA, "Molding press heaters"),
      openQuoteByTitle(tabB, "Northline Live Isolation Quote"),
    ]);

    const [sampleTurn, liveTurn] = await Promise.all([
      askCopilot(tabA, "Did we sell Northline another Watlow cartridge heater?"),
      askCopilot(tabB, "Did we sell Northline another Watlow cartridge heater?"),
    ]);

    await expect(
      sampleTurn.locator('[data-search-status="matches"]'),
    ).toHaveAttribute("data-dataset", "sample", { timeout: 30000 });
    await expect(sampleTurn).toContainText("NLM-1041");
    await expect(sampleTurn).toContainText("NLM-1086");
    await expect(sampleTurn).not.toContainText("NLM-LIVE-901");

    await expect(
      liveTurn.locator('[data-search-status="matches"]'),
    ).toHaveAttribute("data-dataset", "live", { timeout: 30000 });
    await expect(
      liveTurn.getByRole("link", { name: /NLM-LIVE-901/ }),
    ).toHaveAttribute("href", liveNorthlineRec.original.url);
    await expect(liveTurn).not.toContainText("NLM-1041");
    await expect(liveTurn).not.toContainText("NLM-1086");
  } finally {
    await context.close();
  }
});
