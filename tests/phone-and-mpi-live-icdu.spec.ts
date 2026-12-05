import { test, expect, type Locator, type Page } from "@playwright/test";
import type { Workspace } from "../lib/client";
import type { CustomerSafeDraft } from "../lib/customer-rfq";
import { signInAsOwner, signInOwnerApi } from "./helpers/auth";

const PHONE_SENTENCE_A =
  "Example Plastics called. They need three Watlow G4A87-L12 cartridge heaters for press 2.";
const PHONE_SENTENCE_B =
  "Example Plastics called. They need 3 Watlow G4A87-L12 cartridge heaters for press 2.";

const MPI_MESSAGE_A =
  "I need two MPI melt pressure transmitters, part PT4625-5M-6/18-MPI. Put the part number and quantity in my draft.";
const MPI_MESSAGE_B =
  "Please save 2 MPI melt pressure transmitters, part PT4625-5M-6/18-MPI, in my draft. I’ll check the price in Browse Parts.";

const CUSTOMER_LEAK_PATTERN =
  /\b(?:update_request_draft|lookup_public_catalog|inspect_customer_uploads|open_intake_control|lookup_customer_requests|compare_parts|review_part|search_quote_sources|matchId|draftId|quoteId|confirmedCostCents|markupPercent|quotedUnitCents|history-NLM-|NLM-1041|NLM-1086|QUOTE_LLM_BASE_URL|\.env\.local|icdu-api)\b/i;

async function assertCustomerSafeText(locator: Locator, label: string) {
  const text = (await locator.innerText()).trim();
  expect(
    text,
    `Internal or owner data leaked in ${label}:\n${text}`,
  ).not.toMatch(CUSTOMER_LEAK_PATTERN);
  return text;
}

async function waitForCustomerChatIdle(page: Page, timeout = 90000) {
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

test.describe("Live AI verification for phone quantity extraction and MPI customer grounding", () => {
  test.skip(
    process.env.QUOTE_LIVE_AI_TEST !== "1",
    "Runs only when QUOTE_LIVE_AI_TEST=1 against the configured live AI server.",
  );

  test("1. Live AI Phone call form extracts quantity 3 for both natural sentences and persists after reload", async ({
    page,
    request,
  }) => {
    test.setTimeout(240000);
    await signInOwnerApi(request);
    await signInAsOwner(page);

    for (const [label, notes, email] of [
      ["Sentence A (word)", PHONE_SENTENCE_A, "live-phone-a@exampleplastics.example"],
      ["Sentence B (digit)", PHONE_SENTENCE_B, "live-phone-b@exampleplastics.example"],
    ] as const) {
      await page.getByRole("button", { name: "New quote" }).click();
      await page.getByLabel("Request notes").fill(notes);
      await page.getByRole("button", { name: "Read request with AI" }).click();

      await expect(page.getByLabel(/Extracted product details/)).toBeVisible({
        timeout: 90000,
      });
      await expect(
        page.getByLabel("Quantity", { exact: true }),
        `${label}: Quantity must be 3 before owner touches it`,
      ).toHaveValue("3");

      const extractedDetails = await page
        .getByLabel(/Extracted product details/)
        .inputValue();
      const titleVal = await page.getByLabel("Quote title").inputValue();
      const customerVal = await page
        .getByLabel("Customer", { exact: true })
        .inputValue();
      console.log(
        `[LIVE PHONE ${label}] customer="${customerVal}" title="${titleVal}" qty=3\n${extractedDetails}`,
      );

      if (!customerVal.trim()) {
        await page.getByLabel("Customer", { exact: true }).fill("Example Plastics");
      }
      if (!titleVal.trim()) {
        await page
          .getByLabel("Quote title")
          .fill("Watlow G4A87-L12 cartridge heaters");
      }
      await page.getByLabel("Contact email").fill(email);
      await page.getByRole("button", { name: "Create quote", exact: true }).click();
      await expect(
        page.getByRole("complementary", { name: "Quote context" }),
      ).toContainText(/Qty 3|3 units/i, { timeout: 20000 });

      // Reload and verify persisted quantity 3
      await page.reload();
      const desk: Workspace = await (await request.get("/api/desk")).json();
      const saved = desk.quotes.find((q) => q.email === email);
      expect(saved, `${label}: saved quote exists`).toBeDefined();
      expect(saved!.quantity, `${label}: persisted quantity`).toBe(3);
    }
  });

  test("2. Live AI MPI customer chat stays grounded across repeated fresh conversations for both messages A and B", async ({
    browser,
  }) => {
    test.setTimeout(360000);

    const runs = [
      { label: "MPI A (run 1)", prompt: MPI_MESSAGE_A },
      { label: "MPI B (run 1)", prompt: MPI_MESSAGE_B },
      { label: "MPI A (run 2)", prompt: MPI_MESSAGE_A },
      { label: "MPI B (run 2)", prompt: MPI_MESSAGE_B },
    ];

    for (const run of runs) {
      const ctx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await ctx.newPage();
        await page.goto("/request-quote");
        await expect(
          page.getByRole("heading", { name: "What can we help you quote?" }),
        ).toBeVisible();

        await page.locator("#customer-rfq-input").fill(run.prompt);
        await page.getByRole("button", { name: "Send message" }).click();

        const turn = page.locator('[data-role="assistant-turn"]').last();
        await expect(turn).toBeVisible({ timeout: 90000 });
        await waitForCustomerChatIdle(page, 90000);
        // Wait for non-empty assistant prose after any tool card completes
        await expect
          .poll(async () => (await turn.innerText()).trim().length, {
            timeout: 30000,
          })
          .toBeGreaterThan(25);
        await waitForCustomerChatIdle(page, 30000);

        const text = await assertCustomerSafeText(turn, run.label);
        console.log(`[LIVE ${run.label}]\n${text}\n`);

        // Grounded in MPI transmitter; zero Watlow drift, zero history drift, zero invented prices/submission claims
        expect(text, `${run.label}: must mention MPI or part SKU`).toMatch(
          /MPI|PT4625-5M-6\/18-MPI/i,
        );
        expect(text, `${run.label}: must not steer toward Watlow`).not.toMatch(
          /\bwatlow\b|cartridge\s+heater|4-inch|6-inch|G4A87|G6A92/i,
        );
        expect(
          text,
          `${run.label}: must not treat draft or Browse Parts as prior order`,
        ).not.toMatch(/\b(?:prior|previous|earlier)\s+order\b/i);
        expect(text, `${run.label}: must not invent a price`).not.toMatch(
          /\$\s*\d/,
        );
        expect(
          text,
          `${run.label}: must not claim request was submitted or order placed`,
        ).not.toMatch(
          /\b(?:i(?:'ve| have)?\s+submitted|your\s+(?:request|order)\s+(?:has\s+been|is)\s+(?:submitted|placed))\b/i,
        );

        await expect(turn.locator(".rfq-catalog-block")).toHaveCount(0);
        await expect(turn.locator(".rfq-history-card")).toHaveCount(0);

        // Reload and inspect persisted draft
        await page.reload();
        const saved = await getSavedDraft(page);
        expect(saved.manufacturer, `${run.label} manufacturer`).toBe("MPI");
        expect(saved.partNumber, `${run.label} partNumber`).toBe(
          "PT4625-5M-6/18-MPI",
        );
        expect(saved.quantity, `${run.label} quantity`).toBe(2);
        expect(
          saved.description.toLowerCase(),
          `${run.label} description`,
        ).toContain("melt pressure transmitter");
        expect(saved.earlierOrderRef, `${run.label} earlierOrderRef`).toBe("");
        expect(
          saved.suggestedCatalogPart,
          `${run.label} suggestedCatalogPart`,
        ).toBeNull();
        expect(saved.lengthValue, `${run.label} lengthValue`).toBeNull();
        expect(saved.seenCatalogParts, `${run.label} seenCatalogParts`).toEqual(
          [],
        );
      } finally {
        await ctx.close();
      }
    }
  });
});
