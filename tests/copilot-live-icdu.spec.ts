import { test, expect, type Locator, type Page } from "@playwright/test";
import type { Workspace } from "../lib/client";
import type { Quote } from "../lib/domain";
import { signInAsOwner, signInOwnerApi } from "./helpers/auth";

const INTERNAL_LEAK_PATTERN =
  /\b(?:compare_parts|review_part|open_review|search_quote_sources|matchId|eligibleMatchIds|quoteId|history-NLM-|catalog-G\d|panel\s*[:=]\s*["']?(?:clarification|pricing|sources)["']?)\b/i;

async function assertNoInternalLeaks(locator: Locator, label: string) {
  const text = (await locator.innerText()).trim();
  expect(text, `Internal token leaked in ${label}:\n${text}`).not.toMatch(
    INTERNAL_LEAK_PATTERN,
  );
  return text;
}

async function waitForChatIdle(page: Page, timeout = 90000) {
  await expect(
    page.getByRole("button", { name: "Send message" }),
  ).toBeVisible({ timeout });
}

async function sendOwnerPrompt(page: Page, text: string) {
  const chat = page.getByRole("region", { name: "Quote conversation" });
  const priorOwner = await chat.locator('[data-role="owner-turn"]').count();
  const priorAssistant = await chat
    .locator('[data-role="assistant-turn"]')
    .count();
  await page.locator("#copilot-input").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  const ownerTurn = chat.locator('[data-role="owner-turn"]').nth(priorOwner);
  const assistantTurn = chat
    .locator('[data-role="assistant-turn"]')
    .nth(priorAssistant);
  await expect(ownerTurn).toBeVisible({ timeout: 90000 });
  await expect(assistantTurn).toBeVisible({ timeout: 90000 });
  await waitForChatIdle(page, 90000);
  return { ownerTurn, assistantTurn };
}

async function clickSuggestion(page: Page, label: string) {
  const chat = page.getByRole("region", { name: "Quote conversation" });
  const priorOwner = await chat.locator('[data-role="owner-turn"]').count();
  const priorAssistant = await chat
    .locator('[data-role="assistant-turn"]')
    .count();
  await chat.getByRole("button", { name: label, exact: true }).click();
  const ownerTurn = chat.locator('[data-role="owner-turn"]').nth(priorOwner);
  const assistantTurn = chat
    .locator('[data-role="assistant-turn"]')
    .nth(priorAssistant);
  await expect(ownerTurn).toBeVisible({ timeout: 90000 });
  await expect(assistantTurn).toBeVisible({ timeout: 90000 });
  return { ownerTurn, assistantTurn };
}

test.describe("Live Mac mini ICDU copilot phrasing & tool routing", () => {
  test.skip(
    process.env.QUOTE_LIVE_AI_TEST !== "1",
    "Runs only when QUOTE_LIVE_AI_TEST=1 against the configured Mac mini ICDU server.",
  );

  test("Original Watlow sample request against live Mac mini: natural owner phrasing, tool invocation, and zero leaked internals", async ({
    page,
    request,
  }) => {
    test.setTimeout(300000);

    // Create the fictional Northline Molding sample quote carrying the original customer request.
    await signInOwnerApi(request);
    const sampleQuote: Quote = await (
      await request.post("/api/desk", { data: { action: "sample" } })
    ).json();

    await signInAsOwner(page);
    const chat = page.getByRole("region", { name: "Quote conversation" });
    const sidebar = page.getByRole("complementary", { name: "Quote context" });

    await expect(
      sidebar.getByRole("heading", { name: "Molding press heaters" }),
    ).toBeVisible();

    // 1. Before clarification is drafted: ask "What is missing?" and verify live phrasing.
    const missingBefore = await clickSuggestion(page, "What is missing?");
    await waitForChatIdle(page);
    await assertNoInternalLeaks(missingBefore.ownerTurn, "missingBefore owner");
    const missingBeforeText = await assertNoInternalLeaks(
      missingBefore.assistantTurn,
      "missingBefore assistant",
    );
    console.log("[LIVE missingBefore]\n", missingBeforeText);
    expect(missingBeforeText).toMatch(/4[\s-]*in|4[\s-]*inch/i);
    expect(missingBeforeText).toMatch(/6[\s-]*in|6[\s-]*inch/i);
    expect(missingBeforeText).toContain("Draft clarification");

    // 2. Ask "Show me both orders" -> live model invokes compare_parts and renders both source cards.
    const compareTurn = await sendOwnerPrompt(page, "Show me both orders");
    await assertNoInternalLeaks(compareTurn.ownerTurn, "compareTurn owner");
    const compareText = await assertNoInternalLeaks(
      compareTurn.assistantTurn,
      "compareTurn assistant",
    );
    console.log("[LIVE compareTurn]\n", compareText);
    const g4Card = compareTurn.assistantTurn
      .locator("a.source-plate")
      .filter({ hasText: "G4A87-L12" });
    const g6Card = compareTurn.assistantTurn
      .locator("a.source-plate")
      .filter({ hasText: "G6A92-L12" });
    await expect(g4Card).toBeVisible({ timeout: 30000 });
    await expect(g6Card).toBeVisible({ timeout: 30000 });
    await expect(g4Card).toContainText("NLM-1041");
    await expect(g6Card).toContainText("NLM-1086");

    // 3. Ask "Draft that question" -> live model invokes open_review to open editable Clarification draft.
    const draftTurn = await sendOwnerPrompt(page, "Draft that question");
    await assertNoInternalLeaks(draftTurn.ownerTurn, "draftTurn owner");
    const draftText = await assertNoInternalLeaks(
      draftTurn.assistantTurn,
      "draftTurn assistant",
    );
    console.log("[LIVE draftTurn]\n", draftText);
    const clarificationDialog = page.getByRole("dialog", {
      name: "Clarification draft",
    });
    await expect(clarificationDialog).toBeVisible({ timeout: 30000 });
    await expect(clarificationDialog.getByLabel("Reply text")).toHaveValue(
      /4-inch or the 6-inch/,
    );
    await clarificationDialog
      .getByRole("button", { name: "Save sample clarification draft" })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Prepared email" }),
    ).toContainText("Sample mailbox draft");
    await page.getByRole("button", { name: "Close dialog" }).click();

    // 4. While waiting for reply -> live model points to "Check customer reply".
    const waitingTurn = await clickSuggestion(page, "What is missing?");
    await waitForChatIdle(page);
    await assertNoInternalLeaks(waitingTurn.ownerTurn, "waitingTurn owner");
    const waitingText = await assertNoInternalLeaks(
      waitingTurn.assistantTurn,
      "waitingTurn assistant",
    );
    console.log("[LIVE waitingTurn]\n", waitingText);
    expect(waitingText).toContain("Check customer reply");

    // 5. "Yes, 240 V" keeps quote pending; then "It was the 6-inch heater" makes G6A92-L12 eligible.
    await chat
      .getByRole("button", { name: "Check customer reply", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Try ambiguous reply (“Yes, 240 V”)" })
      .click();
    await expect(page.locator(".state-chip")).toHaveText(
      "Pending identification",
    );
    await expect(
      chat.getByRole("button", {
        name: "Review the customer’s choice",
        exact: true,
      }),
    ).toHaveCount(0);

    await chat
      .getByRole("button", { name: "Check customer reply", exact: true })
      .click();
    await page.getByRole("button", { name: "Load sample reply" }).click();
    await expect(page.getByRole("dialog")).toContainText(
      "It was the 6-inch heater",
    );
    await page.getByRole("button", { name: "Close dialog" }).click();

    // 6. Click "Review the customer’s choice" -> natural owner prompt -> live model invokes review_part.
    const reviewTurn = await clickSuggestion(
      page,
      "Review the customer’s choice",
    );
    await expect(reviewTurn.ownerTurn).toContainText(
      "Show me the part the customer chose so I can confirm it.",
    );
    await assertNoInternalLeaks(reviewTurn.ownerTurn, "reviewTurn owner");

    const confirmBtn = reviewTurn.assistantTurn.getByRole("button", {
      name: "Confirm this part",
    });
    await expect(confirmBtn).toBeEnabled({ timeout: 90000 });
    await expect(
      reviewTurn.assistantTurn.getByText("G6A92-L12", { exact: true }),
    ).toBeVisible();
    await expect(
      reviewTurn.assistantTurn.getByRole("link", { name: "NLM-1086" }),
    ).toHaveAttribute("href", "/samples/NLM-1086.pdf");

    await confirmBtn.click();
    await waitForChatIdle(page);
    const reviewText = await assertNoInternalLeaks(
      reviewTurn.assistantTurn,
      "reviewTurn assistant",
    );
    console.log("[LIVE reviewTurn]\n", reviewText);

    await expect(page.locator(".lineitem")).toContainText("G6A92-L12");
    await expect(page.locator(".lineitem")).toContainText("Qty 2");
    await expect(page.locator(".lineitem")).toContainText("Unit price —");

    const deskAfter: Workspace = await (await request.get("/api/desk")).json();
    const confirmed = deskAfter.quotes.find((q) => q.id === sampleQuote.id)!;
    expect(confirmed.confirmed?.part).toBe("G6A92-L12");
    expect(confirmed.quantity).toBe(2);
    expect(confirmed.priceCents).toBeNull();
  });
});
