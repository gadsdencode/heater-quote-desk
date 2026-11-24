import { test, expect } from "@playwright/test";

test("CopilotKit renders source cards for the Watlow request", async ({
  page,
  request,
}) => {
  test.setTimeout(150000);
  await request.post("/api/desk", { data: { action: "sample" } });
  await page.goto("/");
  const chat = page.getByRole("region", { name: "Quote conversation" });
  // An empty thread must not stage a fake assistant turn before the owner asks.
  await expect(chat.locator('[data-role="assistant-turn"]')).toHaveCount(0);
  await chat
    .getByRole("button", { name: "Compare the matches", exact: true })
    .click({ timeout: 40000 });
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
});
