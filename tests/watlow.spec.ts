import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import type { Workspace } from "../lib/client";
import type { Quote } from "../lib/domain";

test("Outlook sample to approved PDF draft, with clarification and explicit price review", async ({
  page,
  request,
}, info) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New quote" }).click();
  await page.getByRole("button", { name: "Outlook inbox" }).click();
  await page.getByRole("button", { name: /Import sample email/ }).click();
  await expect(
    page.getByRole("heading", { name: "Molding press heaters" }),
  ).toBeVisible();
  await expect(page.locator(".state-chip")).toHaveText("Pending identification");
  const sidebar = page.getByRole("complementary", { name: "Quote context" });
  await expect(sidebar.getByText("G4A87-L12", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("G6A92-L12", { exact: true })).toBeVisible();
  await sidebar
    .getByRole("button", { name: "Review", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Confirm G6A92-L12" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("dialog").getByRole("link", { name: /NLM-1086/ }),
  ).toHaveAttribute("href", "/samples/NLM-1086.pdf");
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.getByRole("button", { name: "Draft clarification" }).click();
  await expect(page.getByLabel("Reply text")).toHaveValue(
    /4-inch or the 6-inch/,
  );
  await page
    .getByRole("button", { name: "Save sample clarification draft" })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Sample mailbox draft");
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.getByRole("button", { name: "Check customer reply" }).click();
  await page.getByRole("button", { name: "Load sample reply" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "It was the 6-inch heater",
  );
  await page.getByRole("button", { name: "Close dialog" }).click();
  const conversation = page.getByRole("region", { name: "Quote conversation" });
  await conversation
    .getByRole("button", { name: "Review the customer’s choice", exact: true })
    .click();
  await expect(
    conversation.getByRole("button", { name: "Confirm this part" }),
  ).toBeEnabled({ timeout: 30000 });
  await expect(page.getByRole("heading", { name: "Quote line" })).toHaveCount(
    0,
  );
  await conversation.getByRole("button", { name: "Confirm this part" }).click();
  await expect(page.getByRole("heading", { name: "Quote line" })).toBeVisible();
  await expect(page.locator(".lineitem")).toContainText("Qty 2");
  await expect(page.locator(".lineitem")).toContainText("Unit price —");
  await page.getByRole("button", { name: "Confirm current cost" }).click();
  await expect(page.getByRole("dialog")).toContainText("$180.00");
  await page
    .getByLabel("Current supplier unit cost ($)", { exact: true })
    .fill("120");
  await page
    .getByRole("button", { name: "Confirm cost and suggest price" })
    .click();
  await expect(
    page.getByLabel("Quoted unit price ($)", { exact: true }),
  ).toHaveValue("150.00");
  await page
    .getByLabel("Quoted unit price ($)", { exact: true })
    .fill("155.50");
  await page
    .getByRole("button", { name: "Approve quote", exact: true })
    .click();
  await page.getByRole("button", { name: "Prepare Outlook draft" }).click();
  await expect(page.getByRole("dialog")).toContainText("$311.00");
  const href = await page
    .getByRole("dialog")
    .getByRole("link", { name: /\.pdf/ })
    .getAttribute("href");
  const pdf = await request.get(href!);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  const bytes = await pdf.body();
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  await writeFile(info.outputPath("approved-quote.pdf"), bytes);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "View prepared draft" }).first(),
  ).toBeVisible();
});

test("server enforces match, cost, approval and stale-update rules", async ({
  request,
}) => {
  const quote: Quote = await (
    await request.post("/api/desk", { data: { action: "sample" } })
  ).json();
  const action = (v: object) =>
    request.post("/api/desk", { data: { id: quote.id, rev: 0, ...v } });
  for (const body of [
    { action: "confirm", match: "history-NLM-1086" },
    { action: "approve", priceCents: 18000 },
    { action: "cost", costCents: 1, markup: 0 },
    { action: "deliver" },
    { action: "reply" },
  ]) {
    expect((await action(body)).ok()).toBeFalsy();
  }
  expect(
    (await request.get("/api/quotes/" + quote.id + "/pdf")).ok(),
  ).toBeFalsy();
  expect((await action({ action: "clarify" })).ok()).toBeTruthy();
  expect((await action({ action: "clarify" })).status()).toBe(409);
  const s: Workspace = await (await request.get("/api/desk")).json();
  expect(s.quotes.find((q) => q.id === quote.id)?.priceCents).toBeNull();
});

test("phone intake and source-backed catalog lookup", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New quote" }).click();
  await page.getByLabel("Customer", { exact: true }).fill("Example Plastics");
  await page.getByLabel("Contact email").fill("buyer@example.com");
  await page
    .getByLabel("Request notes")
    .fill("Please quote Watlow FIREROD G4A87-L12.");
  if (process.env.QUOTE_LIVE_AI_TEST !== "1") {
    await page
      .getByLabel("Request notes")
      .fill("Please quote the heater identified in the attached sheet.");
    await page
      .locator("input[type=file]")
      .setInputFiles("public/samples/NLM-1041.pdf");
    await page.getByRole("button", { name: "Read request with AI" }).click();
    await expect(page.getByLabel(/Extracted product details/)).toHaveValue(
      /G4A87-L12/,
    );
  }
  await page.getByLabel("Quote title").fill("Replacement cartridge");
  await page.getByLabel("Quantity", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Create quote", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Replacement cartridge" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Watlow catalog · p. 37/ }).first(),
  ).toBeVisible();
});

test("CopilotKit runtime discovers the default quote agent", async ({
  request,
}) => {
  const res = await request.get("/api/copilotkit/info");
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain("default");
});

test("a shared 240 V reply stays pending until the 6-inch heater is named", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  async function clarifiedSample() {
    const created: Quote = await (
      await request.post("/api/desk", { data: { action: "sample" } })
    ).json();
    const saved = await request.post("/api/desk", {
      data: { id: created.id, rev: created.rev, action: "clarify" },
    });
    expect(saved.ok()).toBeTruthy();
    return (await saved.json()) as Quote;
  }
  async function reply(quote: Quote, text: string) {
    const saved = await request.post("/api/desk", {
      data: { id: quote.id, rev: quote.rev, action: "reply", text },
    });
    expect(saved.ok()).toBeTruthy();
    return (await saved.json()) as Quote;
  }
  const ambiguous = await reply(await clarifiedSample(), "Yes, 240 V");
  expect(ambiguous.confirmed).toBeNull();
  expect(ambiguous.priceCents).toBeNull();
  expect(ambiguous.approved).toBeNull();
  for (const match of ["history-NLM-1041", "history-NLM-1086"]) {
    const denied = await request.post("/api/desk", {
      data: {
        id: ambiguous.id,
        rev: ambiguous.rev,
        action: "confirm",
        match,
      },
    });
    expect(denied.status()).toBe(409);
    expect((await denied.json()).error).toContain("ambiguous");
  }
  await page.goto("/");
  const sidebar = page.getByRole("complementary", { name: "Quote context" });
  await expect(sidebar.getByText("Yes, 240 V", { exact: true })).toBeVisible();
  await expect(page.locator(".state-chip")).toHaveText(
    "Pending identification",
  );
  await expect(page.getByRole("heading", { name: "Quote line" })).toHaveCount(
    0,
  );
  await sidebar.getByRole("button", { name: "Review", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Confirm G4A87-L12" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Confirm G6A92-L12" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Close dialog" }).click();
  const pendingChat = page.getByRole("region", { name: "Quote conversation" });
  await expect(
    pendingChat.getByRole("button", {
      name: "Compare the matches",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    pendingChat.getByRole("button", {
      name: "Review the customer’s choice",
      exact: true,
    }),
  ).toHaveCount(0);

  const selected = await reply(
    await clarifiedSample(),
    "It was the 6-inch heater",
  );
  expect(selected.confirmed).toBeNull();
  await page.goto("/");
  await expect(
    page
      .getByRole("complementary", { name: "Quote context" })
      .getByText("It was the 6-inch heater", { exact: true }),
  ).toBeVisible();
  const conversation = page.getByRole("region", { name: "Quote conversation" });
  await conversation
    .getByRole("button", { name: "Review the customer’s choice", exact: true })
    .click();
  const reviewTurn = conversation
    .locator('[data-role="assistant-turn"]')
    .last();
  await expect(reviewTurn.getByText("G6A92-L12", { exact: true })).toBeVisible({
    timeout: 30000,
  });
  await expect(
    reviewTurn.getByRole("link", { name: "NLM-1086" }),
  ).toBeVisible();
  await expect(
    reviewTurn.getByRole("button", { name: "Confirm this part" }),
  ).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Quote line" })).toHaveCount(
    0,
  );
  await reviewTurn.getByRole("button", { name: "Confirm this part" }).click();
  await expect(page.locator(".lineitem")).toContainText("G6A92-L12");
  await expect(page.locator(".lineitem")).toContainText("Qty 2");
  await expect(page.locator(".lineitem")).toContainText("Unit price —");
  await expect(
    page
      .getByRole("complementary", { name: "Quote context" })
      .getByText("$180.00"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve quote" })).toHaveCount(
    0,
  );
});

test("context stays visible across desktop and mobile, and quote switching isolates state", async ({
  page,
  request,
}) => {
  await request.post("/api/desk", { data: { action: "sample" } });
  await request.post("/api/desk", {
    data: {
      action: "create",
      channel: "Phone",
      title: "Extruder zone heater",
      customer: "Acme Thermal",
      email: "ops@acme.example",
      notes: "Need one Watlow FIREROD G4A87-L12 for extruder zone 2.",
      quantity: 1,
      files: [],
    },
  });

  // Desktop: open Northline first, generate an assistant turn, verify sidebar stays visible on scroll & minimize.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "Quote queue", exact: true }).click();
  await page
    .getByRole("button", { name: /Molding press heaters/ })
    .first()
    .click();

  const sidebar = page.getByRole("complementary", { name: "Quote context" });
  const chat = page.getByRole("region", { name: "Quote conversation" });
  await expect(sidebar.locator('img[src="/samples/cartridge-heater.png"]')).toBeVisible();
  await chat
    .getByRole("button", { name: "Compare the matches", exact: true })
    .click();
  await expect(
    chat.locator('[data-role="assistant-turn"] a.source-plate').first(),
  ).toBeVisible({ timeout: 30000 });

  // Scroll transcript and confirm desktop sidebar stays in viewport.
  await page.locator(".studio-log").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(sidebar).toBeInViewport();
  await expect(sidebar.getByText("Northline Molding")).toBeInViewport();

  // Minimizing chat keeps quote context visible.
  await page.getByRole("button", { name: "Minimize conversation" }).click();
  await expect(sidebar).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Resume conversation" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Resume conversation" }).click();

  // Switch to the phone call-in quote (no photo, catalog match only) and verify full isolation.
  await page.getByRole("button", { name: "Quote queue", exact: true }).click();
  await page.getByRole("button", { name: /Extruder zone heater/ }).click();
  await expect(
    sidebar.getByRole("heading", { name: "Extruder zone heater" }),
  ).toBeVisible();
  await expect(sidebar.getByText("Acme Thermal")).toBeVisible();
  await expect(
    sidebar.getByRole("link", { name: /Watlow catalog · p\. 37/ }),
  ).toBeVisible();
  await expect(
    sidebar.locator('img[src="/samples/cartridge-heater.png"]'),
  ).toHaveCount(0);
  await expect(sidebar.getByText("NLM-1041")).toHaveCount(0);
  await expect(sidebar.getByText("NLM-1086")).toHaveCount(0);
  await expect(chat.locator('[data-role="assistant-turn"]')).toHaveCount(0);

  // Mobile phone width: compact green context strip stays visible above scrolling transcript,
  // Details opens the active quote, minimizing keeps context strip visible, and focus returns on Escape.
  await page.setViewportSize({ width: 390, height: 844 });
  const strip = page.getByRole("complementary", {
    name: "Quote context summary",
  });
  await expect(strip).toBeVisible();
  await expect(strip).toContainText("Extruder zone heater");
  await expect(strip).toContainText("Acme Thermal");
  await expect(strip).toContainText("Qty 1");

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);

  // Minimize on phone -> context strip stays visible.
  await page.getByRole("button", { name: "Minimize conversation" }).click();
  await expect(strip).toBeVisible();
  await page.getByRole("button", { name: "Resume conversation" }).click();

  // Details opens the correct active quote (Acme Thermal, not Northline), and Escape restores focus.
  const detailsBtn = page.getByRole("button", { name: "Open quote context" });
  await detailsBtn.click();
  const dialog = page.getByRole("dialog", { name: "Quote context" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Extruder zone heater");
  await expect(dialog).toContainText("Acme Thermal");
  await expect(dialog).toContainText("Watlow catalog · p. 37");
  await expect(dialog).not.toContainText("Northline Molding");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(detailsBtn).toBeFocused();
});
