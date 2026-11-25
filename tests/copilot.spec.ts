import { test, expect, type Locator, type Page } from "@playwright/test";
import type { Workspace } from "../lib/client";
import type { Quote } from "../lib/domain";
import { signInAsOwner, signInOwnerApi } from "./helpers/auth";

test.beforeEach(async ({ request }) => {
  await signInOwnerApi(request);
});

const INTERNAL_LEAK_PATTERN =
  /\b(?:compare_parts|review_part|open_review|search_quote_sources|matchId|eligibleMatchIds|quoteId|history-NLM-|catalog-G\d|panel\s*[:=]\s*["']?(?:clarification|pricing|sources)["']?)\b/i;

async function assertNoInternalLeaks(locator: Locator) {
  const text = (await locator.innerText()).trim();
  expect(text).not.toMatch(INTERNAL_LEAK_PATTERN);
}

async function waitForChatIdle(page: Page, timeout = 30000) {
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
  await expect(ownerTurn).toBeVisible({ timeout: 30000 });
  await expect(assistantTurn).toBeVisible({ timeout: 30000 });
  await waitForChatIdle(page, 30000);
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
  await expect(ownerTurn).toBeVisible({ timeout: 30000 });
  await expect(assistantTurn).toBeVisible({ timeout: 30000 });
  return { ownerTurn, assistantTurn };
}

test("CopilotKit renders source cards for the Watlow request", async ({
  page,
  request,
}) => {
  test.setTimeout(150000);
  await request.post("/api/desk", { data: { action: "sample" } });
  await signInAsOwner(page);
  const chat = page.getByRole("region", { name: "Quote conversation" });
  // An empty thread must not stage a fake assistant turn before the owner asks.
  await expect(chat.locator('[data-role="assistant-turn"]')).toHaveCount(0);
  await chat
    .getByRole("button", { name: "Compare the matches", exact: true })
    .click({ timeout: 40000 });
  const ownerTurn = chat.locator('[data-role="owner-turn"]').last();
  const assistantTurn = chat.locator('[data-role="assistant-turn"]').last();
  await expect(assistantTurn).toBeVisible({ timeout: 75000 });
  const g4Card = assistantTurn
    .locator("a.source-plate")
    .filter({ hasText: "G4A87-L12" });
  const g6Card = assistantTurn
    .locator("a.source-plate")
    .filter({ hasText: "G6A92-L12" });
  await expect(g4Card).toBeVisible({ timeout: 75000 });
  await expect(g6Card).toBeVisible({ timeout: 75000 });
  await expect(g4Card).toContainText("NLM-1041");
  await expect(g4Card).toHaveAttribute("href", "/samples/NLM-1041.pdf");
  await expect(g6Card).toContainText("NLM-1086");
  await expect(g6Card).toHaveAttribute("href", "/samples/NLM-1086.pdf");
  await waitForChatIdle(page, 75000);
  await assertNoInternalLeaks(ownerTurn);
  await assertNoInternalLeaks(assistantTurn);
});

test("Watlow copilot walkthrough: visible controls, no leaked internals, comparison & draft tools, 240 V pending, and 6-inch confirmation", async ({
  page,
  request,
}) => {
  test.setTimeout(150000);
  const sampleQuote: Quote = await (
    await request.post("/api/desk", { data: { action: "sample" } })
  ).json();

  await signInAsOwner(page);
  const chat = page.getByRole("region", { name: "Quote conversation" });
  const sidebar = page.getByRole("complementary", { name: "Quote context" });

  await expect(
    sidebar.getByRole("heading", { name: "Molding press heaters" }),
  ).toBeVisible();
  await expect(page.locator(".state-chip")).toHaveText(
    "Pending identification",
  );
  await expect(
    chat.getByRole("button", { name: "Draft clarification", exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("button", { name: "Review the customer’s choice", exact: true }),
  ).toHaveCount(0);

  // 1. Before clarification is drafted, "What is missing?" points to Draft clarification and 4 in vs 6 in.
  const missingBefore = await clickSuggestion(page, "What is missing?");
  await waitForChatIdle(page);
  await assertNoInternalLeaks(missingBefore.ownerTurn);
  await assertNoInternalLeaks(missingBefore.assistantTurn);
  await expect(missingBefore.assistantTurn).toContainText("240 V");
  await expect(missingBefore.assistantTurn).toContainText(/4-inch.*6-inch|4 in.*6 in/i);
  await expect(missingBefore.assistantTurn).toContainText("Draft clarification");
  await expect(missingBefore.assistantTurn).not.toContainText(
    "Check customer reply",
  );

  // 2. Explicitly asking for a comparison ("Show me both orders") renders both source cards.
  const compareTurn = await sendOwnerPrompt(page, "Show me both orders");
  await assertNoInternalLeaks(compareTurn.ownerTurn);
  await assertNoInternalLeaks(compareTurn.assistantTurn);
  const g4Card = compareTurn.assistantTurn
    .locator("a.source-plate")
    .filter({ hasText: "G4A87-L12" });
  const g6Card = compareTurn.assistantTurn
    .locator("a.source-plate")
    .filter({ hasText: "G6A92-L12" });
  await expect(g4Card).toBeVisible();
  await expect(g6Card).toBeVisible();
  await expect(g4Card).toContainText("NLM-1041");
  await expect(g4Card).toContainText("240 V");
  await expect(g4Card).toHaveAttribute("href", "/samples/NLM-1041.pdf");
  await expect(g6Card).toContainText("NLM-1086");
  await expect(g6Card).toContainText("240 V");
  await expect(g6Card).toHaveAttribute("href", "/samples/NLM-1086.pdf");

  // 3. Explicitly asking to draft ("Draft that question") opens the editable clarification dialog
  //    while leaving the owner in control of editing, creating/saving the draft, and sending it.
  const draftTurn = await sendOwnerPrompt(page, "Draft that question");
  await assertNoInternalLeaks(draftTurn.ownerTurn);
  await assertNoInternalLeaks(draftTurn.assistantTurn);
  const clarificationDialog = page.getByRole("dialog", {
    name: "Clarification draft",
  });
  await expect(clarificationDialog).toBeVisible();
  const replyTextarea = clarificationDialog.getByLabel("Reply text");
  await expect(replyTextarea).toBeEditable();
  await expect(replyTextarea).toHaveValue(/4-inch or the 6-inch/);

  // Nothing was saved or sent automatically before the owner acts.
  const deskBeforeSave: Workspace = await (
    await request.get("/api/desk")
  ).json();
  expect(
    deskBeforeSave.quotes.find((q) => q.id === sampleQuote.id)?.clarification,
  ).toBeNull();

  // Owner saves the sample clarification draft and closes the preview.
  await clarificationDialog
    .getByRole("button", { name: "Save sample clarification draft" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Prepared email" }),
  ).toContainText("Sample mailbox draft");
  await page.getByRole("button", { name: "Close dialog" }).click();

  // 4. While waiting for a reply, primary button is "Check customer reply" and copilot points there.
  await expect(page.locator(".state-chip")).toHaveText("Awaiting reply");
  await expect(
    chat.getByRole("button", { name: "Check customer reply", exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("button", { name: "Draft clarification", exact: true }),
  ).toHaveCount(0);

  const waitingTurn = await clickSuggestion(page, "What is missing?");
  await waitForChatIdle(page);
  await assertNoInternalLeaks(waitingTurn.ownerTurn);
  await assertNoInternalLeaks(waitingTurn.assistantTurn);
  await expect(waitingTurn.assistantTurn).toContainText("Check customer reply");
  await expect(waitingTurn.assistantTurn).not.toContainText(
    "Draft clarification",
  );

  // 5. "Yes, 240 V" keeps the quote pending identification and never offers confirmation.
  await chat
    .getByRole("button", { name: "Check customer reply", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Try ambiguous reply (“Yes, 240 V”)" })
    .click();
  await expect(sidebar.getByText("Yes, 240 V", { exact: true })).toBeVisible();
  await expect(page.locator(".state-chip")).toHaveText(
    "Pending identification",
  );
  await expect(page.getByRole("heading", { name: "Quote line" })).toHaveCount(
    0,
  );
  await expect(
    chat.getByRole("button", { name: "Check customer reply", exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("button", {
      name: "Review the customer’s choice",
      exact: true,
    }),
  ).toHaveCount(0);

  const deskAfter240: Workspace = await (await request.get("/api/desk")).json();
  const quoteAfter240 = deskAfter240.quotes.find(
    (q) => q.id === sampleQuote.id,
  )!;
  expect(quoteAfter240.confirmed).toBeNull();
  expect(quoteAfter240.priceCents).toBeNull();

  const stillPendingTurn = await clickSuggestion(page, "What is missing?");
  await waitForChatIdle(page);
  await assertNoInternalLeaks(stillPendingTurn.ownerTurn);
  await assertNoInternalLeaks(stillPendingTurn.assistantTurn);
  await expect(stillPendingTurn.assistantTurn).toContainText(
    "Check customer reply",
  );

  // 6. "It was the 6-inch heater" makes G6A92-L12 eligible and offers "Confirm this part"
  //    with its original order NLM-1086; owner's click adds Qty 2 and leaves new price blank.
  await chat
    .getByRole("button", { name: "Check customer reply", exact: true })
    .click();
  await page.getByRole("button", { name: "Load sample reply" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "It was the 6-inch heater",
  );
  await page.getByRole("button", { name: "Close dialog" }).click();

  await expect(
    chat.getByRole("button", {
      name: "Review the customer’s choice",
      exact: true,
    }),
  ).toBeVisible();

  const reviewTurn = await clickSuggestion(
    page,
    "Review the customer’s choice",
  );
  await expect(reviewTurn.ownerTurn).toContainText(
    "Show me the part the customer chose so I can confirm it.",
  );
  await assertNoInternalLeaks(reviewTurn.ownerTurn);

  await expect(
    reviewTurn.assistantTurn.getByText("G6A92-L12", { exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await expect(
    reviewTurn.assistantTurn.getByRole("link", { name: "NLM-1086" }),
  ).toHaveAttribute("href", "/samples/NLM-1086.pdf");
  const confirmBtn = reviewTurn.assistantTurn.getByRole("button", {
    name: "Confirm this part",
  });
  await expect(confirmBtn).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Quote line" })).toHaveCount(
    0,
  );

  await confirmBtn.click();
  await waitForChatIdle(page);
  await expect(page.getByRole("heading", { name: "Quote line" })).toBeVisible();
  await expect(page.locator(".lineitem")).toContainText("G6A92-L12");
  await expect(page.locator(".lineitem")).toContainText("Qty 2");
  await expect(page.locator(".lineitem")).toContainText("Unit price —");
  await expect(
    chat.getByRole("button", { name: "Confirm current cost", exact: true }),
  ).toBeVisible();

  const deskAfterConfirm: Workspace = await (
    await request.get("/api/desk")
  ).json();
  const confirmedQuote = deskAfterConfirm.quotes.find(
    (q) => q.id === sampleQuote.id,
  )!;
  expect(confirmedQuote.confirmed?.part).toBe("G6A92-L12");
  expect(confirmedQuote.quantity).toBe(2);
  expect(confirmedQuote.costCents).toBeNull();
  expect(confirmedQuote.priceCents).toBeNull();

  // Final sweep across every visible user & assistant turn in the conversation.
  const allTurns = chat.locator(
    '[data-role="owner-turn"], [data-role="assistant-turn"]',
  );
  const totalTurns = await allTurns.count();
  expect(totalTurns).toBeGreaterThanOrEqual(10);
  for (let i = 0; i < totalTurns; i++) {
    await assertNoInternalLeaks(allTurns.nth(i));
  }
});
