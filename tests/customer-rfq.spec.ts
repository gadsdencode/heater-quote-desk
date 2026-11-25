import { test, expect, type Locator, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "../lib/client";
import {
  createIsolatedStorage,
  startAppProcess,
  startFixtureServer,
} from "./helpers/app-process";
import {
  getOwnerCookieHeader,
  signInAsOwner,
  signInOwnerApi,
} from "./helpers/auth";

const FIXTURE_URL = "http://127.0.0.1:3188";
const SCREENSHOT_DIR = join(
  process.cwd(),
  "test-results",
  "customer-rfq-screenshots",
);

const WATLOW_PROMPT =
  "Can you quote me two more of the Watlow cartridge heaters we bought for our molding press last year? I think they were 240V. The part number’s worn off, but I attached a photo.";

const CUSTOMER_LEAK_PATTERN =
  /\b(?:update_request_draft|lookup_public_catalog|inspect_customer_uploads|open_intake_control|compare_parts|review_part|search_quote_sources|matchId|draftId|quoteId|confirmedCostCents|markupPercent|quotedUnitCents|history-NLM-|NLM-1041|NLM-1086|QUOTE_LLM_BASE_URL|\.env\.local|icdu-api)\b/i;

async function assertCustomerSafeText(locator: Locator, label: string) {
  const text = (await locator.innerText()).trim();
  expect(text, `Internal or owner data leaked in ${label}:\n${text}`).not.toMatch(
    CUSTOMER_LEAK_PATTERN,
  );
  return text;
}

async function fixtureConfig(chunkDelayMs: number) {
  const res = await fetch(`${FIXTURE_URL}/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chunkDelayMs }),
  });
  expect(res.ok).toBe(true);
}

async function resetFixtureStats() {
  const res = await fetch(`${FIXTURE_URL}/reset-stats`, { method: "POST" });
  expect(res.ok).toBe(true);
}

async function getFixtureStats(): Promise<{
  inferenceCalls: number;
  requests: Array<{ messages: unknown[] }>;
}> {
  const res = await fetch(`${FIXTURE_URL}/stats`);
  expect(res.ok).toBe(true);
  return (await res.json()) as {
    inferenceCalls: number;
    requests: Array<{ messages: unknown[] }>;
  };
}

async function waitForCustomerChatIdle(page: Page, timeout = 30000) {
  await expect(page.locator(".compose-box")).toHaveAttribute(
    "data-responding",
    "false",
    { timeout },
  );
}

test.describe("Customer Request-for-Quote (/request-quote) end-to-end", () => {
  test.beforeAll(async () => {
    await mkdir(SCREENSHOT_DIR, { recursive: true });
  });

  test.afterEach(async () => {
    await fixtureConfig(0).catch(() => {});
  });

  test("1. Full Watlow customer journey: chat + photo + uncertain 240V + catalog candidates + 6-inch + qty 2->3 edit + idempotent submit + owner handoff", async ({
    browser,
    request,
  }) => {
    test.setTimeout(180000);
    await resetFixtureStats();

    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    try {
      const page = await ctx.newPage();
      await page.goto("/request-quote");

      // Opens with "What can we help you quote?" + immediately usable composer + attach + direct form.
      await expect(
        page.getByRole("heading", { name: "What can we help you quote?" }),
      ).toBeVisible();
      const sidebar = page.getByRole("complementary", { name: "Your request" });
      await expect(sidebar).toBeVisible();
      await expect(page.locator("#customer-rfq-input")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Add photo or document" }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Enter details directly" }).first(),
      ).toBeVisible();

      // Attach customer photo via the real file input.
      await page
        .locator('input[type="file"][aria-label="Add photo or document"]')
        .setInputFiles("public/samples/cartridge-heater.png");
      await expect(
        sidebar.locator('img[alt*="cartridge-heater.png"]'),
      ).toBeVisible({ timeout: 15000 });

      // Slow stream slightly to assert Border Beam while responding.
      await fixtureConfig(600);
      await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await page.getByRole("button", { name: "Send message" }).click();

      const compose = page.locator(".compose-box");
      await expect(compose).toHaveAttribute("data-responding", "true", {
        timeout: 15000,
      });
      await expect(page.locator(".response-beam")).toBeVisible();
      await expect(
        page.locator('.compose-caption [role="status"]'),
      ).toContainText("Responding…");

      await fixtureConfig(0);
      const firstAssistant = page
        .locator('[data-role="assistant-turn"]')
        .last();
      await expect(firstAssistant).toBeVisible({ timeout: 30000 });
      await waitForCustomerChatIdle(page, 30000);
      await expect(page.locator(".response-beam")).toHaveCount(0);

      // Summary shows qty 2, Watlow, molding press, photo, and 240 V marked uncertain.
      await expect(
        sidebar.locator('[data-summary-quantity="2"]'),
      ).toContainText("2 units");
      await expect(sidebar).toContainText("Watlow");
      await expect(sidebar).toContainText("Molding press");
      await expect(sidebar).toContainText("240 V");
      await expect(sidebar).toContainText("Uncertain");
      await expect(sidebar).toContainText("Unknown / worn off");

      // Assistant does NOT claim to have found prior order & shows both public catalog candidates.
      const replyText = await assertCustomerSafeText(
        firstAssistant,
        "first assistant reply",
      );
      expect(replyText).toMatch(/team will check|cannot look up prior/i);
      expect(replyText).not.toMatch(/\bfound your (?:prior|previous|last) order\b/i);
      await expect(firstAssistant).toContainText("G4A87-L12");
      await expect(firstAssistant).toContainText("G6A92-L12");
      await expect(firstAssistant).toContainText(
        "Was it the 4-inch or the 6-inch heater?",
      );
      await expect(
        firstAssistant.getByRole("link", { name: /Watlow catalog · p\. 37/i }),
      ).toHaveAttribute(
        "href",
        "https://watlow.cld.bz/Watlow-Heating-Solutions/41/",
      );
      await expect(
        firstAssistant.getByRole("link", { name: /Watlow catalog · p\. 38/i }),
      ).toHaveAttribute(
        "href",
        "https://watlow.cld.bz/Watlow-Heating-Solutions/42/",
      );
      // Suggestion card has single-pass Shine Border when awaiting customer choice.
      await expect(
        firstAssistant.locator(
          '[data-suggestion-state="pending"] .approval-shine',
        ),
      ).toHaveCount(1);

      await page.screenshot({
        path: join(SCREENSHOT_DIR, "desktop-customer-rfq-chat.png"),
        fullPage: false,
      });

      // Answer "6-inch" -> records customer-provided detail while leaving final verification with owner.
      await firstAssistant.getByRole("button", { name: "6-inch" }).click();
      await expect(sidebar).toContainText("6 in", { timeout: 15000 });
      await waitForCustomerChatIdle(page, 30000);

      // Open direct form: quantity 2 is already populated! Edit quantity 2 -> 3 and enter contact info.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      const qtyInput = page.getByLabel("Quantity *");
      await expect(qtyInput).toHaveValue("2");
      await qtyInput.fill("3");
      await expect(
        sidebar.locator('[data-summary-quantity="3"]'),
      ).toContainText("3 units", { timeout: 10000 });

      await page.getByLabel("Contact name *").fill("Jordan Taylor");
      await page.getByLabel("Reply email *").fill("jordan@northline-plastics.example");
      await page.getByLabel("Company (optional)").fill("Northline Plastics");
      await page.getByLabel("Company (optional)").blur();
      await expect(sidebar).toContainText("jordan@northline-plastics.example");
      await page.waitForTimeout(250);

      // Refresh page -> confirm corrections (qty 3, contact, uncertain 240 V, 6 in, photo) persist!
      await page.reload();
      await expect(
        page
          .getByRole("complementary", { name: "Your request" })
          .locator('[data-summary-quantity="3"]'),
      ).toContainText("3 units", { timeout: 15000 });

      // Next AI response uses updated quantity 3!
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Quote assistant" })
        .click();
      await page
        .locator("#customer-rfq-input")
        .fill("Can you confirm my quantity and summarize my request?");
      await page.getByRole("button", { name: "Send message" }).click();
      const qtyConfirmTurn = page
        .locator('[data-role="assistant-turn"]')
        .last();
      await expect(qtyConfirmTurn).toContainText(/\bquantity 3\b|\b3\b/i, {
        timeout: 30000,
      });
      await waitForCustomerChatIdle(page, 30000);

      // Verify zero owner-only fields ever entered the customer model prompt/context.
      const stats = await getFixtureStats();
      expect(stats.inferenceCalls).toBeGreaterThan(0);
      const serialized = JSON.stringify(stats.requests);
      expect(serialized).not.toMatch(
        /\b(?:confirmedCostCents|markupPercent|quotedUnitCents|history-NLM-|NLM-1041|NLM-1086|lastCents)\b/,
      );

      // Go to Review & submit: verify qty 3, email, uncertain 240 V, 6 in, photo, unresolved items.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await expect(page.locator('[data-review-quantity="3"]')).toContainText(
        "3 units",
      );
      await expect(
        page.locator('[data-review-email="jordan@northline-plastics.example"]'),
      ).toBeVisible();
      await expect(page.locator('[data-review-unresolved="true"]')).toContainText(
        "240 V",
      );
      await expect(page.locator(".rfq-flow-inner")).toContainText(
        "cartridge-heater.png",
      );

      await page.screenshot({
        path: join(SCREENSHOT_DIR, "desktop-customer-rfq-review.png"),
        fullPage: false,
      });

      // Explicit customer click on "Submit quote request".
      await page
        .getByRole("button", { name: "Submit quote request" })
        .click();
      const receiptHero = page.locator(".rfq-receipt-hero");
      await expect(receiptHero).toBeVisible({ timeout: 20000 });
      await expect(receiptHero).toContainText("Quote request received");
      await expect(receiptHero).toContainText("jordan@northline-plastics.example");
      const reference = await receiptHero.getAttribute("data-receipt-reference");
      expect(reference).toMatch(/^Q-\d{4}$/);

      // Duplicate submission retry returns exact same reference and creates ZERO extra quotes.
      const retryRes = await page.evaluate(async () => {
        const res = await fetch("/api/public/rfq/submit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        return { status: res.status, body: await res.json() };
      });
      expect(retryRes.status).toBe(200);
      expect(retryRes.body.alreadySubmitted).toBe(true);
      expect(retryRes.body.receipt.reference).toBe(reference);

      // Refresh receipt -> still shows the saved receipt.
      await page.reload();
      await expect(page.locator(".rfq-receipt-hero")).toContainText(reference!);
      await expect(page.locator(".rfq-review-highlights")).toContainText(
        "3 units",
      );

      // Verify owner's Quote queue has EXACTLY ONE Web quote for this submission.
      await signInOwnerApi(request);
      const desk: Workspace = await (await request.get("/api/desk")).json();
      const matchingQuotes = desk.quotes.filter(
        (q) => q.email === "jordan@northline-plastics.example" && q.channel === "Web",
      );
      expect(matchingQuotes).toHaveLength(1);
      const handedOff = matchingQuotes[0];
      expect(handedOff.quantity).toBe(3);
      expect(handedOff.channel).toBe("Web");
      expect(handedOff.confirmed).toBeNull();
      expect(handedOff.costCents).toBeNull();
      expect(handedOff.priceCents).toBeNull();
      expect(handedOff.approved).toBeNull();
      expect(handedOff.files).toHaveLength(1);
      expect(handedOff.files[0].url).toMatch(/^\/api\/files\//);
      expect(handedOff.evidence).toContain("customer uncertain clue");
      expect(handedOff.evidence).toContain("6 in (customer provided)");
      expect(handedOff.company).toBe("Northline Plastics");
      expect(handedOff.contactName).toBe("Jordan Taylor");
      expect(handedOff.partEvidence?.some((e) => e.kind === "customer_choice" && e.part === "G6A92-L12")).toBe(true);

      // Owner opens Quote queue, inspects photo, and confirms G6A92-L12 directly
      // WITHOUT any second clarification or fabricated reply!
      const ownerCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const ownerPage = await ownerCtx.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage
        .getByRole("button", { name: "Quote queue", exact: true })
        .click();
      const queueRow = ownerPage
        .getByRole("button", { name: new RegExp(reference!) })
        .first();
      await expect(queueRow).toContainText("Web");
      await queueRow.click();

      const ownerSidebar = ownerPage.getByRole("complementary", {
        name: "Quote context",
      });
      await expect(ownerSidebar).toContainText("Web");
      await expect(ownerSidebar).toContainText("3 units");
      await expect(
        ownerSidebar.locator(`img[src="${handedOff.files[0].url}"]`),
      ).toBeVisible();

      await ownerPage.screenshot({
        path: join(SCREENSHOT_DIR, "desktop-owner-web-handoff.png"),
        fullPage: false,
      });

      // Owner can open the original photo cleanly.
      await ownerSidebar
        .getByRole("button", { name: /Enlarge attachment/ })
        .click();
      await expect(
        ownerPage.getByRole("dialog", { name: "Customer photo" }),
      ).toBeVisible();
      await ownerPage.getByRole("button", { name: "Close dialog" }).click();

      // Owner is NOT asked to draft a clarification — customer's 6-inch choice
      // is immediately eligible for review and direct confirmation!
      const ownerChat = ownerPage.getByRole("region", {
        name: "Quote conversation",
      });
      await expect(
        ownerChat.getByRole("button", { name: "Draft clarification", exact: true }),
      ).toHaveCount(0);
      await expect(
        ownerChat.getByRole("button", {
          name: "Review the customer’s choice",
          exact: true,
        }),
      ).toBeVisible();

      // Confirm G6A92-L12 directly via Review matching parts (no clarification, no synthetic reply).
      await ownerChat
        .getByRole("button", { name: "Review matching parts", exact: true })
        .click();
      const reviewDialog = ownerPage.getByRole("dialog", {
        name: "Review product matches",
      });
      await expect(
        reviewDialog.locator('[data-customer-selection="true"]'),
      ).toContainText("G6A92-L12");
      await expect(
        reviewDialog.getByRole("button", { name: "Confirm G4A87-L12" }),
      ).toBeDisabled();
      await expect(
        reviewDialog.getByRole("button", { name: "Confirm G6A92-L12" }),
      ).toBeEnabled();
      await reviewDialog.getByRole("button", { name: "Confirm G6A92-L12" }).click();

      await expect(ownerPage.locator(".lineitem")).toContainText("G6A92-L12");
      await expect(ownerPage.locator(".lineitem")).toContainText("Qty 3");
      await expect(ownerPage.locator(".lineitem")).toContainText("Unit price —");

      // Verify server state: G6A92-L12 confirmed with Qty 3, blank price, zero clarification/replies.
      const deskAfterConfirm: Workspace = await (
        await request.get("/api/desk")
      ).json();
      const confirmedQuote = deskAfterConfirm.quotes.find(
        (q) => q.id === handedOff.id,
      )!;
      expect(confirmedQuote.confirmed?.part).toBe("G6A92-L12");
      expect(confirmedQuote.quantity).toBe(3);
      expect(confirmedQuote.costCents).toBeNull();
      expect(confirmedQuote.priceCents).toBeNull();
      expect(confirmedQuote.clarification).toBeNull();
      expect(confirmedQuote.replies).toHaveLength(0);

      await ownerPage
        .getByRole("button", { name: "Confirm current cost" })
        .click();
      await ownerPage
        .getByLabel("Current supplier unit cost ($)", { exact: true })
        .fill("120");
      await ownerPage
        .getByRole("button", { name: "Confirm cost and suggest price" })
        .click();
      await ownerPage
        .getByLabel("Quoted unit price ($)", { exact: true })
        .fill("155.50");
      await ownerPage
        .getByRole("button", { name: "Approve quote", exact: true })
        .click();
      await ownerPage
        .getByRole("button", { name: "Prepare Outlook draft" })
        .click();
      await expect(
        ownerPage.getByRole("dialog", { name: "Prepared email" }),
      ).toContainText("$466.50");
      await ownerCtx.close();
    } finally {
      await ctx.close();
    }
  });

  test("2. 'I’m not sure' allows submission, OCR side-by-side confirmation distinguishes provenance, and multi-item requests flag extra items", async ({
    browser,
    request,
  }) => {
    test.setTimeout(120000);
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 840 },
    });
    try {
      const page = await ctx.newPage();
      await page.goto("/request-quote");

      await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await page.getByRole("button", { name: "Send message" }).click();
      const firstAssistant = page
        .locator('[data-role="assistant-turn"]')
        .last();
      await expect(
        firstAssistant.getByRole("button", { name: "I’m not sure" }),
      ).toBeVisible({ timeout: 30000 });
      await waitForCustomerChatIdle(page, 30000);

      // Choose "I'm not sure" -> still allows submission!
      await firstAssistant.getByRole("button", { name: "I’m not sure" }).click();
      await waitForCustomerChatIdle(page, 30000);
      await expect(
        page.getByRole("complementary", { name: "Your request" }),
      ).toContainText("Not sure");

      // Switch to Enter details directly -> upload readable PDF -> run OCR -> confirm one suggestion beside original.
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
      const ocrCard = page
        .locator('.rfq-attach-area [data-suggestion-state="pending"]')
        .first();
      await expect(ocrCard).toBeVisible({ timeout: 30000 });
      // Confirm first OCR suggestion (leaves others unconfirmed so provenance distinction is verified).
      await ocrCard.getByRole("button", { name: "Confirm" }).first().click();

      // Flag multiple products
      await page
        .getByLabel(/requesting multiple different products/i)
        .check();
      await page
        .getByLabel("Additional items to include for review")
        .fill("Also need 4x Type J bayonet thermocouples for Zone 2.");

      // Fill contact details & submit despite unknown length!
      await page.getByLabel("Contact name *").fill("Alex Rivera");
      await page.getByLabel("Reply email *").fill("alex@midwestmold.example");

      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await page.getByRole("button", { name: "Submit quote request" }).click();
      await expect(page.locator(".rfq-receipt-hero")).toContainText(
        "Quote request received",
        { timeout: 20000 },
      );

      await signInOwnerApi(request);
      const desk: Workspace = await (await request.get("/api/desk")).json();
      const created = desk.quotes.find(
        (q) => q.email === "alex@midwestmold.example",
      );
      expect(created).toBeDefined();
      expect(created!.channel).toBe("Web");
      expect(created!.notes).toContain("Multiple products flagged");
      expect(created!.notes).toContain("Type J bayonet thermocouples");
      expect(created!.evidence).toContain("Customer confirmed from OCR");
      expect(created!.evidence).toContain("OCR suggested (not confirmed");
      expect(created!.evidence).toContain("Unknown (customer not sure");

      // Genuinely ambiguous ("I'm not sure") + pending unconfirmed OCR must stay
      // pending on the owner side — neither part can be confirmed.
      for (const match of ["catalog-G4A87-L12", "catalog-G6A92-L12"]) {
        const denied = await request.post("/api/desk", {
          data: {
            id: created!.id,
            rev: created!.rev,
            action: "confirm",
            match,
          },
        });
        expect(denied.status()).toBe(409);
      }
    } finally {
      await ctx.close();
    }
  });

  test("3. Phone width (390x844) layout + reduced motion static cues", async ({
    browser,
  }) => {
    test.setTimeout(120000);

    // --- Phone width (390 x 844) ---
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    try {
      const page = await mobileCtx.newPage();
      await page.goto("/request-quote");

      const strip = page.getByRole("complementary", {
        name: "Your request summary",
      });
      await expect(strip).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "What can we help you quote?" }),
      ).toBeVisible();

      // No horizontal overflow at 390px.
      const noOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(noOverflow).toBe(true);

      await page
        .locator('input[type="file"][aria-label="Add photo or document"]')
        .setInputFiles("public/samples/cartridge-heater.png");
      await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await page.getByRole("button", { name: "Send message" }).click();
      await waitForCustomerChatIdle(page, 30000);

      await expect(strip).toContainText("Qty 2");
      await expect(strip).toContainText("240 V (uncertain)");

      await page.screenshot({
        path: join(SCREENSHOT_DIR, "mobile-390-customer-rfq.png"),
        fullPage: false,
      });

      // Details button opens full Your request sheet & Escape restores focus.
      const detailsBtn = page.getByRole("button", {
        name: "Open your request details",
      });
      await detailsBtn.click();
      const dialog = page.getByRole("dialog", { name: "Your request" });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText("2 units");
      await expect(dialog).toContainText("Uncertain");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(detailsBtn).toBeFocused();

      // Edit contact & review at phone width.
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      await page.getByLabel("Contact name *").fill("Sam Mobile");
      await page.getByLabel("Reply email *").fill("sam@mobile.example");
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await expect(
        page.getByRole("button", { name: "Submit quote request" }),
      ).toBeEnabled();

      await page.screenshot({
        path: join(SCREENSHOT_DIR, "mobile-390-customer-rfq-review.png"),
        fullPage: false,
      });
    } finally {
      await mobileCtx.close();
    }

    // --- Reduced motion ---
    const reducedCtx = await browser.newContext({
      viewport: { width: 1280, height: 840 },
      reducedMotion: "reduce",
    });
    try {
      const page = await reducedCtx.newPage();
      await page.goto("/request-quote");

      await fixtureConfig(1000);
      await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await page.getByRole("button", { name: "Send message" }).click();

      // Static responding cue & text status, ZERO Border Beam element.
      const compose = page.locator(".compose-box");
      await expect(compose).toHaveAttribute("data-responding", "true", {
        timeout: 15000,
      });
      await expect(compose).toHaveCSS("border-color", "rgb(165, 142, 120)");
      await expect(
        page.locator('.compose-caption [role="status"]'),
      ).toContainText("Responding…");
      await expect(page.locator(".response-beam")).toHaveCount(0);

      await fixtureConfig(0);
      await waitForCustomerChatIdle(page, 30000);

      // Suggestion card retains static gold border with ZERO Shine Border animation.
      const pendingSuggestion = page
        .locator('[data-suggestion-state="pending"]')
        .first();
      await expect(pendingSuggestion).toBeVisible();
      await expect(pendingSuggestion).toHaveCSS(
        "border-color",
        "rgb(186, 161, 106)",
      );
      await expect(pendingSuggestion.locator(".approval-shine")).toHaveCount(0);
    } finally {
      await reducedCtx.close();
    }
  });

  test("4. Restart persistence, multi-session isolation, AI-unavailable fallback, and owner route protection", async ({
    browser,
  }) => {
    test.setTimeout(180000);
    const storage = createIsolatedStorage();
    const fixture = await startFixtureServer(3298);

    try {
      // --- Phase A: Start server 1, create draft + chat + upload photo, then RESTART ---
      const proc1 = await startAppProcess({
        port: 3291,
        storage,
        fixtureUrl: fixture.url,
        healthPath: "/request-quote",
      });

      const ctxA = await browser.newContext({
        viewport: { width: 1280, height: 840 },
      });
      let sessionAFileUrl = "";
      let sessionADraftId = "";
      try {
        const pageA = await ctxA.newPage();
        await pageA.goto(`${proc1.url}/request-quote`);
        await pageA
          .locator('input[type="file"][aria-label="Add photo or document"]')
          .setInputFiles("public/samples/cartridge-heater.png");
        await expect(
          pageA
            .getByRole("complementary", { name: "Your request" })
            .locator('img[alt*="cartridge-heater.png"]'),
        ).toBeVisible({ timeout: 15000 });

        await pageA.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
        await pageA.getByRole("button", { name: "Send message" }).click();
        await expect(
          pageA.locator('[data-role="assistant-turn"]').first(),
        ).toBeVisible({ timeout: 30000 });
        await waitForCustomerChatIdle(pageA, 30000);

        const draftState = await pageA.evaluate(async () => {
          const r = await fetch("/api/public/rfq/draft");
          return r.json();
        });
        sessionADraftId = draftState.draft.id;
        sessionAFileUrl = draftState.draft.attachments[0].url;
        expect(sessionADraftId).toBeTruthy();
        expect(sessionAFileUrl).toMatch(/^\/api\/public\/rfq\/files\//);

        // Stop proc1 completely and start proc2 against the exact same DB!
        await proc1.stop();

        const proc2 = await startAppProcess({
          port: 3291,
          storage,
          fixtureUrl: fixture.url,
          healthPath: "/request-quote",
        });
        try {
          // Reload Session A after restart -> draft, photo, and chat transcript restored!
          await pageA.reload();
          const sidebarA = pageA.getByRole("complementary", {
            name: "Your request",
          });
          await expect(
            sidebarA.locator('[data-summary-quantity="2"]'),
          ).toContainText("2 units", { timeout: 20000 });
          await expect(sidebarA).toContainText("240 V");
          await expect(sidebarA).toContainText("Uncertain");
          await expect(
            sidebarA.locator(`img[src="${sessionAFileUrl}"]`),
          ).toBeVisible();
          await expect(
            pageA.locator('[data-role="customer-turn"]').first(),
          ).toContainText("Watlow cartridge heaters", { timeout: 20000 });

          // Session B (separate browser context) can access ONLY its own data!
          const ctxB = await browser.newContext({
            viewport: { width: 1280, height: 840 },
          });
          try {
            const pageB = await ctxB.newPage();
            await pageB.goto(`${proc2.url}/request-quote`);
            await expect(
              pageB.getByRole("heading", { name: "What can we help you quote?" }),
            ).toBeVisible();
            await expect(
              pageB.getByRole("complementary", { name: "Your request" }),
            ).not.toContainText("Molding press");

            // Cross-session file access is denied (404).
            const crossFileStatus = await pageB.evaluate(async (url) => {
              const r = await fetch(url);
              return r.status;
            }, sessionAFileUrl);
            expect(crossFileStatus).toBe(404);

            // Cross-session Copilot thread connect is denied (403).
            const crossThreadStatus = await pageB.evaluate(async (threadId) => {
              const r = await fetch(
                "/api/public/rfq/copilot/agent/customer_rfq/connect",
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ threadId }),
                },
              );
              return r.status;
            }, sessionADraftId);
            expect(crossThreadStatus).toBe(403);
          } finally {
            await ctxB.close();
          }
        } finally {
          await proc2.stop();
        }
      } finally {
        await ctxA.close();
      }

      // --- Phase B: AI-unavailable manual fallback works end-to-end ---
      const noAiProc = await startAppProcess({
        port: 3292,
        storage,
        healthPath: "/request-quote",
        extraEnv: {
          QUOTE_LLM_BASE_URL: "",
          QUOTE_MODEL: "",
          QUOTE_LLM_API_KEY: "",
        },
      });
      const noAiCtx = await browser.newContext({
        viewport: { width: 1280, height: 840 },
      });
      try {
        const page = await noAiCtx.newPage();
        await page.goto(`${noAiProc.url}/request-quote`);
        await expect(
          page.getByRole("heading", { name: "What can we help you quote?" }),
        ).toBeVisible();
        // Zero internal server names or .env.local config errors shown to customer.
        await assertCustomerSafeText(page.locator("body"), "AI unavailable page");

        await page
          .getByLabel("What do you need quoted?")
          .fill(WATLOW_PROMPT);
        await page
          .locator('input[type="file"][aria-label="Add photo or document"]')
          .setInputFiles("public/samples/cartridge-heater.png");
        await expect(page.locator(".rfq-attachment-grid")).toContainText(
          "cartridge-heater.png",
          { timeout: 15000 },
        );
        await page.getByLabel("Contact name *").fill("Pat Manual");
        await page.getByLabel("Reply email *").fill("pat@manual.example");
        await page.getByLabel("Quantity *").fill("2");

        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Review & submit" })
          .click();
        await page.getByRole("button", { name: "Submit quote request" }).click();
        await expect(page.locator(".rfq-receipt-hero")).toContainText(
          "Quote request received",
          { timeout: 20000 },
        );
        await expect(page.locator(".rfq-receipt-hero")).toContainText(
          "pat@manual.example",
        );
      } finally {
        await noAiCtx.close();
        await noAiProc.stop();
      }

      // --- Phase C: Owner authentication & Public-Only deployment isolation ---
      const authProc = await startAppProcess({
        port: 3293,
        storage,
        fixtureUrl: fixture.url,
        healthPath: "/request-quote",
      });
      try {
        // Missing credentials must be rejected (no open fallback)
        expect((await fetch(`${authProc.url}/api/desk`)).status).toBe(401);
        expect(
          (await fetch(`${authProc.url}/api/copilotkit/info`)).status,
        ).toBe(401);
        expect((await fetch(`${authProc.url}/api/public/rfq/draft`)).status).toBe(
          200,
        );

        // Verified owner session succeeds
        const ownerCookie = await getOwnerCookieHeader(authProc.url);
        const authedDesk = await fetch(`${authProc.url}/api/desk`, {
          headers: { cookie: ownerCookie },
        });
        expect(authedDesk.status).toBe(200);
      } finally {
        await authProc.stop();
      }

      const publicOnlyProc = await startAppProcess({
        port: 3294,
        storage,
        fixtureUrl: fixture.url,
        healthPath: "/request-quote",
        extraEnv: {
          PUBLIC_INTAKE_ONLY: "1",
        },
      });
      try {
        expect((await fetch(`${publicOnlyProc.url}/api/desk`)).status).toBe(403);
        expect(
          (await fetch(`${publicOnlyProc.url}/api/copilotkit/info`)).status,
        ).toBe(403);
        expect(
          (await fetch(`${publicOnlyProc.url}/api/public/rfq/draft`)).status,
        ).toBe(200);
      } finally {
        await publicOnlyProc.stop();
      }
    } finally {
      await fixture.stop();
      await storage.cleanup();
    }
  });
});
