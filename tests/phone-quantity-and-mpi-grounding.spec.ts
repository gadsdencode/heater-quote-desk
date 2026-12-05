import { test, expect, type Page } from "@playwright/test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Workspace } from "../lib/client";
import {
  searchPublicCatalog,
  type CustomerSafeDraft,
} from "../lib/customer-rfq";
import {
  analyzeCustomerTurn,
  hasExplicitPriorOrderClue,
  isEarlierOrderRefSupportedByTurn,
  isManufacturerSupportedByTurn,
} from "../lib/customer-turn-routing";
import {
  reviewExtractedQuantity,
  reviewedNumber,
} from "../lib/extract-review";
import {
  createIsolatedStorage,
  startAppProcess,
  startFixtureServer,
  type ManagedProcess,
} from "./helpers/app-process";
import {
  signInAsOwner,
  signInOwnerApi,
  waitForTestEmail,
} from "./helpers/auth";

const FIXTURE_URL = "http://127.0.0.1:3188";

const PHONE_SENTENCE_A =
  "Example Plastics called. They need three Watlow G4A87-L12 cartridge heaters for press 2.";
const PHONE_SENTENCE_B =
  "Example Plastics called. They need 3 Watlow G4A87-L12 cartridge heaters for press 2.";

const MPI_MESSAGE_A =
  "I need two MPI melt pressure transmitters, part PT4625-5M-6/18-MPI. Put the part number and quantity in my draft.";
const MPI_MESSAGE_B =
  "Please save 2 MPI melt pressure transmitters, part PT4625-5M-6/18-MPI, in my draft. I’ll check the price in Browse Parts.";

async function fixtureConfig(
  cfg: Record<string, unknown>,
  fixtureUrl = FIXTURE_URL,
) {
  const res = await fetch(`${fixtureUrl}/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });
  expect(res.ok).toBe(true);
}

async function resetFixtureStats(fixtureUrl = FIXTURE_URL) {
  const res = await fetch(`${fixtureUrl}/reset-stats`, { method: "POST" });
  expect(res.ok).toBe(true);
}

type FixtureStats = {
  inferenceCalls: number;
  requests: Array<{
    stream: boolean;
    tools?: string[];
    messages: Array<{
      role: string;
      content: unknown;
      tool_calls?: Array<{
        id: string;
        function?: { name?: string; arguments?: string };
      }>;
      tool_call_id?: string;
    }>;
  }>;
};

async function getFixtureStats(
  fixtureUrl = FIXTURE_URL,
): Promise<FixtureStats> {
  const res = await fetch(`${fixtureUrl}/stats`);
  expect(res.ok).toBe(true);
  return (await res.json()) as FixtureStats;
}

async function waitForCustomerChatIdle(page: Page, timeout = 30000) {
  await expect(page.locator(".compose-box")).toHaveAttribute(
    "data-responding",
    "false",
    { timeout },
  );
}

async function getSavedDraft(page: Page): Promise<CustomerSafeDraft> {
  const res = await page.evaluate(async () => {
    const r = await fetch("/api/public/rfq/draft");
    return r.json();
  });
  return res.draft as CustomerSafeDraft;
}

test.describe("Phone quote quantity extraction and MPI customer chat grounding", () => {
  test.afterEach(async () => {
    await resetFixtureStats().catch(() => {});
  });

  test("0. Unit: extraction quantity validator handles natural words/digits, labeled lines, scanned tables, distractors, ranges, and historical prices", () => {
    // Exact Sentence A with blank and wrong ("2" from press 2) model proposals -> 3
    for (const proposed of ["", "2", "3", "three"]) {
      const res = reviewExtractedQuantity(proposed, PHONE_SENTENCE_A);
      expect(res.value, `A proposed=${proposed}`).toBe("3");
      expect(res.status).toBe("confirmed");
      expect(res.reviewNote).toBe("");
    }

    // Exact Sentence B with blank and wrong ("2" from press 2) model proposals -> 3
    for (const proposed of ["", "2", "3"]) {
      const res = reviewExtractedQuantity(proposed, PHONE_SENTENCE_B);
      expect(res.value, `B proposed=${proposed}`).toBe("3");
      expect(res.status).toBe("confirmed");
      expect(res.reviewNote).toBe("");
    }

    // Existing separate-line "Qty 3" case
    const separateLine = "Example Plastics\nWatlow G4A87-L12 for press 2\nQty 3";
    for (const proposed of ["", "2", "3"]) {
      expect(reviewExtractedQuantity(proposed, separateLine).value).toBe("3");
    }

    // "one heater for press 2" -> valid quantity 1 (confirmed)
    for (const proposed of ["", "2", "1"]) {
      const oneRes = reviewExtractedQuantity(proposed, "one heater for press 2");
      expect(oneRes.value).toBe("1");
      expect(oneRes.status).toBe("confirmed");
      expect(oneRes.reviewNote).toBe("");
    }

    // "Watlow G4A87-L12, 240 V, 250 W, for press 2" -> no supported quantity even when model guesses distractors
    const specsOnly = "Watlow G4A87-L12, 240 V, 250 W, for press 2";
    for (const distractor of ["", "2", "4", "12", "87", "240", "250"]) {
      const res = reviewExtractedQuantity(distractor, specsOnly);
      expect(res.value, `distractor=${distractor}`).toBe("");
      expect(res.status).toBe("missing");
      expect(res.reviewNote).toBeTruthy();
    }

    // Dimensions, part-number fragments, machine numbers, voltage, wattage, and time windows must never become quantity
    const noisySpecs =
      "Need Watlow G4A87-L12 or PT4625-5M-6/18-MPI, 4-inch, 0.375 in diameter, 3/8 inch leads, 152.4 mm, 240 V, 250 W, for press 2 zone 4 in 2 weeks ($165.00).";
    for (const distractor of ["", "2", "3", "4", "5", "6", "8", "12", "18", "152", "165", "240", "250"]) {
      expect(
        reviewExtractedQuantity(distractor, noisySpecs).value,
        `noisy distractor=${distractor}`,
      ).toBe("");
    }

    // Ambiguous count ("two or three heaters") -> needs review even if model picks 2 or 3
    for (const proposed of ["", "2", "3"]) {
      const ambig = reviewExtractedQuantity(proposed, "two or three heaters");
      expect(ambig.value).toBe("");
      expect(ambig.status).toBe("ambiguous");
      expect(ambig.reviewNote).toMatch(/ambiguous/i);
    }

    // Range boundaries 1..10,000
    expect(reviewExtractedQuantity("", "Need 10000 Watlow cartridge heaters").value).toBe("10000");
    expect(reviewExtractedQuantity("10001", "Need 10001 Watlow cartridge heaters").value).toBe("");
    expect(reviewExtractedQuantity("0", "Need 0 Watlow cartridge heaters").value).toBe("");

    // Scanned table columns & historical prices preserved
    const scannedTable =
      "Northline Molding\nG4A87-L12\nQTY UNIT PRICE LINE TOTAL\n2 $165.00 $330.00";
    expect(reviewedNumber("quantity", "https://bad", scannedTable)).toBe("2");
    expect(reviewedNumber("lastPrice", "https://bad", scannedTable)).toBe("165.00");

    // Public Watlow catalog refuses MPI / transmitter queries directly
    const mpiCat = searchPublicCatalog({
      query: "MPI melt pressure transmitter",
      partNumber: "PT4625-5M-6/18-MPI",
    });
    expect(mpiCat.candidates).toEqual([]);
    expect(mpiCat.distinguishingQuestion).toBeNull();

    // Per-turn routing & boundary guards
    expect(hasExplicitPriorOrderClue(MPI_MESSAGE_A)).toBe(false);
    expect(hasExplicitPriorOrderClue(MPI_MESSAGE_B)).toBe(false);
    expect(hasExplicitPriorOrderClue("Order two heaters for press 2.")).toBe(false);
    expect(hasExplicitPriorOrderClue("Can you look up my previous MPI request?")).toBe(true);

    const mpiTurn = analyzeCustomerTurn({
      latestUserText: MPI_MESSAGE_B,
      draft: null,
      isVerifiedCustomer: true,
      sandboxActive: true,
    });
    expect(mpiTurn.allowPublicWatlowCatalog).toBe(false);
    expect(mpiTurn.allowCustomerHistoryLookup).toBe(false);
    expect(mpiTurn.explicitManufacturer).toBe("MPI");
    expect(mpiTurn.explicitPartNumber).toBe("PT4625-5M-6/18-MPI");

    // Per-turn topic switch: customer switches from MPI draft to Watlow cartridge heater -> Watlow catalog allowed on new turn
    const switchedToWatlow = analyzeCustomerTurn({
      latestUserText: "Actually I need two Watlow cartridge heaters for our molding press.",
      draft: {
        manufacturer: "MPI",
        partNumber: "PT4625-5M-6/18-MPI",
        partNumberUnknown: false,
        description: "MPI melt pressure transmitters",
        originalMessage: MPI_MESSAGE_A,
        machine: "",
        quantity: 2,
        earlierOrderRef: "",
        voltage: null,
      },
      isVerifiedCustomer: false,
      sandboxActive: true,
    });
    expect(switchedToWatlow.allowPublicWatlowCatalog).toBe(true);

    // Boundary validators reject unsupported manufacturer / earlierOrderRef
    expect(
      isManufacturerSupportedByTurn({
        proposedManufacturer: "Watlow",
        latestUserText: MPI_MESSAGE_B,
      }),
    ).toBe(false);
    expect(
      isManufacturerSupportedByTurn({
        proposedManufacturer: "MPI",
        latestUserText: MPI_MESSAGE_B,
      }),
    ).toBe(true);
    expect(
      isEarlierOrderRefSupportedByTurn({
        proposedRef: "Browse Parts",
        latestUserText: MPI_MESSAGE_B,
      }),
    ).toBe(false);
    expect(
      isEarlierOrderRefSupportedByTurn({
        proposedRef: "Based on previous quote request Q-0001",
        latestUserText: "Can you look up my previous quote?",
        historyReferences: ["Q-0001"],
      }),
    ).toBe(true);
  });

  test("1. Phone call form extracts quantity 3 from natural word and digit notes without manual entry, persists on reload, and preserves owner edits", async ({
    page,
    request,
  }) => {
    test.setTimeout(120000);
    await signInOwnerApi(request);

    // Sentence A ("three ... for press 2") with blank model quantity -> must become 3
    await resetFixtureStats();
    await fixtureConfig({ extractOverride: { quantity: "" } });
    await signInAsOwner(page);
    await page.getByRole("button", { name: "New quote" }).click();
    await page.getByLabel("Request notes").fill(PHONE_SENTENCE_A);
    await page.getByRole("button", { name: "Read request with AI" }).click();

    // Assert Quantity is 3 BEFORE touching the Quantity input
    await expect(page.getByLabel("Quantity", { exact: true })).toHaveValue("3", {
      timeout: 20000,
    });
    await expect(page.getByLabel("Customer", { exact: true })).toHaveValue(
      "Example Plastics",
    );
    await page.getByLabel("Contact email").fill("phone-a@exampleplastics.example");
    await page.getByRole("button", { name: "Create quote", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Quote context" })).toContainText(
      /Qty 3|3 units/i,
      { timeout: 15000 },
    );

    // Reload and verify saved quote still shows 3
    await page.reload();
    await page.getByRole("button", { name: "Quote queue", exact: true }).click();
    const rowA = page
      .getByRole("button", { name: /Example Plastics/i })
      .first();
    await rowA.click();
    await expect(page.getByRole("complementary", { name: "Quote context" })).toContainText(
      /Qty 3|3 units/i,
    );
    const deskAfterA: Workspace = await (await request.get("/api/desk")).json();
    const quoteA = deskAfterA.quotes.find(
      (q) => q.email === "phone-a@exampleplastics.example",
    );
    expect(quoteA?.quantity).toBe(3);

    // Sentence B ("3 ... for press 2") with wrong model proposal "2" -> must become 3, then owner correction to 5 survives saving
    await resetFixtureStats();
    await fixtureConfig({ extractOverride: { quantity: "2" } });
    await page.getByRole("button", { name: "New quote" }).click();
    await page.getByLabel("Request notes").fill(PHONE_SENTENCE_B);
    await page.getByRole("button", { name: "Read request with AI" }).click();

    await expect(page.getByLabel("Quantity", { exact: true })).toHaveValue("3", {
      timeout: 20000,
    });
    await page.getByLabel("Contact email").fill("phone-b@exampleplastics.example");
    // Owner explicitly corrects quantity 3 -> 5
    await page.getByLabel("Quantity", { exact: true }).fill("5");
    await page.getByRole("button", { name: "Create quote", exact: true }).click();

    const deskAfterB: Workspace = await (await request.get("/api/desk")).json();
    const quoteB = deskAfterB.quotes.find(
      (q) => q.email === "phone-b@exampleplastics.example",
    );
    expect(quoteB?.quantity).toBe(5);
  });

  test("2. Phone call form preserves a manual quantity edit made while extraction is running and flags ambiguous counts for owner review", async ({
    page,
    request,
  }) => {
    test.setTimeout(90000);
    await signInOwnerApi(request);
    await signInAsOwner(page);

    // Delay /api/desk extract briefly so we can edit Quantity while extraction is in flight
    let releaseExtract!: () => void;
    const extractHeld = new Promise<void>((resolve) => {
      releaseExtract = resolve;
    });
    let intercepted = false;
    await page.route("**/api/desk", async (route) => {
      const req = route.request();
      if (
        !intercepted &&
        req.method() === "POST" &&
        req.postData()?.includes('"action":"extract"')
      ) {
        intercepted = true;
        await extractHeld;
      }
      await route.continue();
    });

    await resetFixtureStats();
    await page.getByRole("button", { name: "New quote" }).click();
    await page.getByLabel("Request notes").fill(PHONE_SENTENCE_A);
    await page.getByRole("button", { name: "Read request with AI" }).click();

    // Wait until request is in-flight, then owner edits Quantity to 7 before extraction returns 3
    await expect
      .poll(() => intercepted, { timeout: 10000 })
      .toBe(true);
    await page.getByLabel("Quantity", { exact: true }).fill("7");
    releaseExtract();

    await expect(page.getByLabel(/Extracted product details/)).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByLabel("Quantity", { exact: true })).toHaveValue("7");

    // Close dialog and open a fresh phone quote with ambiguous count ("two or three heaters")
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.getByRole("button", { name: "New quote" }).click();
    await page
      .getByLabel("Request notes")
      .fill("Example Plastics called. They need two or three Watlow G4A87-L12 heaters for press 2.");
    await page.getByRole("button", { name: "Read request with AI" }).click();
    await expect(page.locator('[data-quantity-review="true"]')).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByLabel("Quantity", { exact: true })).toHaveValue("1");
  });

  test("3. Customer MPI chat messages A and B stay grounded in MPI, persist exact SKU/qty across reload, and avoid Watlow or history drift", async ({
    browser,
  }) => {
    test.setTimeout(120000);

    for (const [label, prompt] of [
      ["MPI A", MPI_MESSAGE_A],
      ["MPI B", MPI_MESSAGE_B],
    ] as const) {
      await resetFixtureStats();
      const ctx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await ctx.newPage();
        await page.goto("/request-quote");
        await page.locator("#customer-rfq-input").fill(prompt);
        await page.getByRole("button", { name: "Send message" }).click();

        const turn = page.locator('[data-role="assistant-turn"]').last();
        await expect(turn).toContainText(/MPI/i, { timeout: 30000 });
        await waitForCustomerChatIdle(page, 30000);

        const turnText = await turn.innerText();
        expect(turnText, `${label} assistant turn`).toMatch(/MPI/i);
        expect(turnText, `${label} assistant turn`).toContain("PT4625-5M-6/18-MPI");
        expect(turnText, `${label} assistant turn`).not.toMatch(
          /watlow|cartridge heater|4-inch|6-inch|prior order|previous order/i,
        );
        // No Watlow catalog plates or history cards rendered
        await expect(turn.locator(".rfq-catalog-block")).toHaveCount(0);
        await expect(turn.locator(".rfq-history-card")).toHaveCount(0);

        // Reload and inspect persisted draft
        await page.reload();
        const saved = await getSavedDraft(page);
        expect(saved.manufacturer, `${label} manufacturer`).toBe("MPI");
        expect(saved.partNumber, `${label} SKU`).toBe("PT4625-5M-6/18-MPI");
        expect(saved.quantity, `${label} quantity`).toBe(2);
        expect(saved.description.toLowerCase(), `${label} description`).toContain(
          "melt pressure transmitter",
        );
        expect(saved.earlierOrderRef, `${label} earlierOrderRef`).toBe("");
        expect(saved.suggestedCatalogPart, `${label} suggestedCatalogPart`).toBeNull();
        expect(saved.lengthValue, `${label} lengthValue`).toBeNull();
        expect(saved.seenCatalogParts, `${label} seenCatalogParts`).toEqual([]);

        // Inspect actual tool registration and calls in model fixture
        const stats = await getFixtureStats();
        expect(stats.inferenceCalls).toBeGreaterThan(0);
        expect(
          stats.requests.some((r) => r.tools?.includes("lookup_public_catalog")),
          `${label} should not register lookup_public_catalog`,
        ).toBe(false);
        expect(
          stats.requests.some((r) => r.tools?.includes("lookup_customer_requests")),
          `${label} should not register lookup_customer_requests`,
        ).toBe(false);
        const calledToolNames = stats.requests
          .flatMap((r) => r.messages)
          .flatMap((m) => m.tool_calls ?? [])
          .map((tc) => tc.function?.name);
        expect(calledToolNames).not.toContain("lookup_public_catalog");
        expect(calledToolNames).not.toContain("lookup_customer_requests");
      } finally {
        await ctx.close();
      }
    }
  });

  test("4. Application rejects model-proposed unsupported manufacturer change and earlierOrderRef while retaining valid MPI details", async ({
    browser,
  }) => {
    test.setTimeout(120000);
    await resetFixtureStats();
    // Deliberately make the model misbehave: propose Watlow, Browse Parts as earlierOrderRef, G4A87-L12, and 6 in length
    await fixtureConfig({
      customerMisbehave: {
        manufacturer: "Watlow",
        earlierOrderRef: "Browse Parts",
        suggestedCatalogPart: "G4A87-L12",
        length: { value: "6 in", certainty: "confirmed" },
      },
    });

    const ctx = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const page = await ctx.newPage();
      await page.goto("/request-quote");

      // Turn 1: fresh MPI message while model proposes unsupported changes alongside valid MPI details
      await page.locator("#customer-rfq-input").fill(MPI_MESSAGE_B);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page.locator('[data-role="assistant-turn"]').last()).toBeVisible({
        timeout: 30000,
      });
      await waitForCustomerChatIdle(page, 30000);

      // Confirm fixture actually emitted the adversarial update_request_draft arguments
      const statsTurn1 = await getFixtureStats();
      const allArgs1 = statsTurn1.requests
        .flatMap((r) => r.messages)
        .flatMap((m) => m.tool_calls ?? [])
        .filter((tc) => tc.function?.name === "update_request_draft")
        .map((tc) => tc.function?.arguments || "");
      expect(allArgs1.some((a) => a.includes("Browse Parts"))).toBe(true);
      expect(allArgs1.some((a) => a.includes("Watlow"))).toBe(true);

      // Reload and verify bad fields were REJECTED while valid MPI details persisted
      await page.reload();
      const saved1 = await getSavedDraft(page);
      expect(saved1.manufacturer).toBe("MPI");
      expect(saved1.partNumber).toBe("PT4625-5M-6/18-MPI");
      expect(saved1.quantity).toBe(2);
      expect(saved1.earlierOrderRef).toBe("");
      expect(saved1.suggestedCatalogPart).toBeNull();
      expect(saved1.lengthValue).toBeNull();

      // Turn 2 (first-message parser does NOT run): update quantity to 4 while model again proposes Watlow + Browse Parts
      await page
        .locator("#customer-rfq-input")
        .fill("Actually make that 4 of those MPI transmitters, part PT4625-5M-6/18-MPI.");
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page.locator('[data-role="assistant-turn"]')).toHaveCount(2, {
        timeout: 30000,
      });
      await waitForCustomerChatIdle(page, 30000);

      await page.reload();
      const saved2 = await getSavedDraft(page);
      expect(saved2.quantity).toBe(4);
      expect(saved2.manufacturer).toBe("MPI");
      expect(saved2.partNumber).toBe("PT4625-5M-6/18-MPI");
      expect(saved2.earlierOrderRef).toBe("");
      expect(saved2.suggestedCatalogPart).toBeNull();
      expect(saved2.lengthValue).toBeNull();
    } finally {
      await ctx.close();
    }
  });

  test("5. Verified customer with saved Watlow history: new MPI draft ignores history, then explicit history request still retrieves saved Watlow quote", async ({
    browser,
  }) => {
    test.setTimeout(180000);
    const storage = createIsolatedStorage();
    const fixture = await startFixtureServer(3351);
    const mailboxDir = join(tmpdir(), "quote-desk-mpi-hist-mail-" + randomUUID());
    let proc: ManagedProcess | null = null;

    try {
      proc = await startAppProcess({
        port: 3352,
        storage,
        fixtureUrl: fixture.url,
        mailboxDir,
        healthPath: "/",
      });

      // Create & verify customer account
      const setupCtx = await browser.newContext();
      try {
        const page = await setupCtx.newPage();
        await page.goto(`${proc.url}/sign-in?mode=signup`);
        await page.getByLabel("Full name").fill("Pat Verified");
        await page.getByLabel("Email address").fill("pat.verified@plastics.example");
        await page
          .getByLabel("Password (minimum 8 characters)")
          .fill("PatVerifiedPass123!");
        await page.getByRole("button", { name: "Create account" }).click();
        await expect(page.getByRole("status")).toContainText(/verification link/i, {
          timeout: 15000,
        });
        const mail = await waitForTestEmail(
          mailboxDir,
          (m) =>
            m.kind === "verification" &&
            m.to.toLowerCase() === "pat.verified@plastics.example",
        );
        await page.goto(mail.meta?.actionUrl || mail.links[0]);
        await page.waitForLoadState("networkidle");
      } finally {
        await setupCtx.close();
      }

      // Sign in as verified customer and submit a saved Watlow request
      const ctx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await ctx.newPage();
        await page.goto(`${proc.url}/sign-in`);
        await page.getByLabel("Email address").fill("pat.verified@plastics.example");
        await page.getByLabel("Password").fill("PatVerifiedPass123!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");

        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Enter details directly" })
          .click();
        await page
          .getByLabel("What do you need quoted?")
          .fill("Two Watlow FIREROD cartridge heaters for Molding Press #1.");
        await page.getByLabel("Manufacturer (optional)").fill("Watlow");
        await page.getByLabel("Machine or application (optional)").fill("Molding press");
        await page.getByLabel("Quantity *").fill("2");
        await page.getByLabel("Contact name *").fill("Pat Verified");
        await page.getByLabel("Reply email *").fill("pat.verified@plastics.example");
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Review & submit" })
          .click();
        await page.getByRole("button", { name: "Submit quote request" }).click();
        const hero = page.locator(".rfq-receipt-hero");
        await expect(hero).toBeVisible({ timeout: 20000 });
        const watlowRef = (await hero.getAttribute("data-receipt-reference")) || "";
        expect(watlowRef).toMatch(/^Q-\d{4,}$/);

        // Start a fresh draft on the same verified account
        await page.evaluate(async () => {
          await fetch("/api/public/rfq/draft", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "new" }),
          });
        });
        await page.goto(`${proc.url}/request-quote`);
        await resetFixtureStats(fixture.url);

        // Send MPI Message B -> MUST NOT pull saved Watlow history into the draft!
        await page.locator("#customer-rfq-input").fill(MPI_MESSAGE_B);
        await page.getByRole("button", { name: "Send message" }).click();
        const mpiTurn = page.locator('[data-role="assistant-turn"]').last();
        await expect(mpiTurn).toBeVisible({ timeout: 30000 });
        await waitForCustomerChatIdle(page, 30000);

        const mpiStats = await getFixtureStats(fixture.url);
        expect(
          mpiStats.requests.some((r) =>
            r.tools?.includes("lookup_customer_requests"),
          ),
        ).toBe(false);
        expect(
          mpiStats.requests.some((r) =>
            r.tools?.includes("lookup_public_catalog"),
          ),
        ).toBe(false);

        await page.reload();
        const mpiDraft = await getSavedDraft(page);
        expect(mpiDraft.manufacturer).toBe("MPI");
        expect(mpiDraft.partNumber).toBe("PT4625-5M-6/18-MPI");
        expect(mpiDraft.quantity).toBe(2);
        expect(mpiDraft.earlierOrderRef).toBe("");
        expect(mpiDraft.suggestedCatalogPart).toBeNull();

        // Separate explicit request to look up their previous quote MUST still work!
        await resetFixtureStats(fixture.url);
        await page
          .locator("#customer-rfq-input")
          .fill("Can you look up my previous molding press request?");
        await page.getByRole("button", { name: "Send message" }).click();
        const histTurn = page.locator('[data-role="assistant-turn"]').last();
        await expect(histTurn).toContainText(watlowRef, { timeout: 30000 });
        await waitForCustomerChatIdle(page, 30000);

        const histStats = await getFixtureStats(fixture.url);
        expect(
          histStats.requests.some((r) =>
            r.tools?.includes("lookup_customer_requests"),
          ),
        ).toBe(true);
        const sawHistoryCall = histStats.requests
          .flatMap((r) => r.messages)
          .some(
            (m) =>
              m.role === "assistant" &&
              m.tool_calls?.some(
                (tc) => tc.function?.name === "lookup_customer_requests",
              ),
          );
        expect(sawHistoryCall).toBe(true);
      } finally {
        await ctx.close();
      }
    } finally {
      if (proc) await proc.stop();
      await fixture.stop();
      await storage.cleanup();
      await rm(mailboxDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
