import { test, expect } from "@playwright/test";
test("CopilotKit renders source cards for the Watlow request", async ({
  page,
  request,
}) => {
  test.setTimeout(150000);
  await request.post("/api/desk", { data: { action: "sample" } });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Ask copilot about this quote" })
    .click();
  const chat = page.getByRole("region", { name: "Quote conversation" });
  await chat
    .getByText("Compare the matches", { exact: true })
    .first()
    .click({ timeout: 40000 });
  await expect(
    chat.locator("a.toolcard").filter({ hasText: "G6A92-L12" }),
  ).toBeVisible({ timeout: 75000 });
  await expect(
    chat.locator("a.toolcard").filter({ hasText: "G4A87-L12" }),
  ).toBeVisible();
});
