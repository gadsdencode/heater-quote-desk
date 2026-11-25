import { test, expect, type Locator, type Page } from "@playwright/test";
import type { Workspace } from "../lib/client";
import { signInOwnerApi } from "./helpers/auth";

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

async function waitForCustomerChatIdle(page: Page, timeout = 90000) {
  await expect(page.locator(".compose-box")).toHaveAttribute(
    "data-responding",
    "false",
    { timeout },
  );
}

test.describe("Live Mac mini ICDU customer quote assistant", () => {
  test.skip(
    process.env.QUOTE_LIVE_AI_TEST !== "1",
    "Runs only when QUOTE_LIVE_AI_TEST=1 against the configured Mac mini ICDU server.",
  );

  test("Watlow customer request end-to-end against live ICDU model", async ({
    page,
    request,
  }) => {
    test.setTimeout(300000);

    await page.goto("/request-quote");
    await expect(
      page.getByRole("heading", { name: "What can we help you quote?" }),
    ).toBeVisible();

    const sidebar = page.getByRole("complementary", { name: "Your request" });

    // Attach worn-off nameplate photo.
    await page
      .locator('input[type="file"][aria-label="Add photo or document"]')
      .setInputFiles("public/samples/cartridge-heater.png");
    await expect(
      sidebar.locator('img[alt*="cartridge-heater.png"]'),
    ).toBeVisible({ timeout: 20000 });

    // 1. Send the Watlow customer request.
    await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
    await page.getByRole("button", { name: "Send message" }).click();

    const firstAssistant = page.locator('[data-role="assistant-turn"]').last();
    await expect(firstAssistant).toBeVisible({ timeout: 90000 });
    await waitForCustomerChatIdle(page, 90000);

    const firstText = await assertCustomerSafeText(
      firstAssistant,
      "live first assistant turn",
    );
    console.log("[LIVE CUSTOMER TURN 1]\n", firstText);

    // Must not claim to have found prior order; must keep quantity 2 and uncertain 240V.
    expect(firstText).not.toMatch(
      /\bi found your (?:prior|previous|last) order\b/i,
    );
    await expect(sidebar).toContainText(/2\s*units/i);
    await expect(sidebar).toContainText(/240/i);

    // 2. Edit quantity 2 -> 3 in form & add contact info, then verify live model uses 3!
    await page
      .getByRole("navigation", { name: "Quote request steps" })
      .getByRole("button", { name: "Enter details directly" })
      .click();
    await page.getByLabel("Quantity *").fill("3");
    await page.getByLabel("Contact name *").fill("Morgan LiveTest");
    await page.getByLabel("Reply email *").fill("morgan@livetest.example");
    await expect(
      sidebar.locator('[data-summary-quantity="3"]'),
    ).toContainText("3 units", { timeout: 15000 });

    await page
      .getByRole("navigation", { name: "Quote request steps" })
      .getByRole("button", { name: "Quote assistant" })
      .click();
    await page
      .locator("#customer-rfq-input")
      .fill(
        "It was the 6-inch heater. How many units are on my request now?",
      );
    await page.getByRole("button", { name: "Send message" }).click();

    const secondAssistant = page.locator('[data-role="assistant-turn"]').last();
    await expect(secondAssistant).toBeVisible({ timeout: 90000 });
    await waitForCustomerChatIdle(page, 90000);

    const secondText = await assertCustomerSafeText(
      secondAssistant,
      "live second assistant turn",
    );
    console.log("[LIVE CUSTOMER TURN 2]\n", secondText);
    expect(secondText).toMatch(/\b3\b|\bthree\b/i);

    // 3. Submit via Review & submit and verify Web queue entry in owner workspace.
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
    const submitted = desk.quotes.find(
      (q) => q.email === "morgan@livetest.example" && q.channel === "Web",
    );
    expect(submitted).toBeDefined();
    expect(submitted!.quantity).toBe(3);
    expect(submitted!.confirmed).toBeNull();
    expect(submitted!.priceCents).toBeNull();
  });
});
