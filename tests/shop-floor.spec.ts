import { expect, test, type Browser, type Page } from "@playwright/test";
import { getOwnerCookieHeader, signInAsOwner, signInUserUi, waitForTestEmail } from "./helpers/auth";
import type { Workspace } from "../lib/client";
import type { Quote } from "../lib/domain";

const WATLOW_PROMPT =
  "Can you quote me two more of the Watlow cartridge heaters we bought for our molding press last year? I think they were 240V. The part number’s worn off, but I attached a photo.";

async function createVerifiedCustomer(
  browser: Browser,
  input: { name: string; email: string; password: string },
) {
  const mailboxDir = process.env.EMAIL_TEST_MAILBOX_DIR;
  if (!mailboxDir) {
    throw new Error("EMAIL_TEST_MAILBOX_DIR is not set for the isolated test mailbox.");
  }
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await page.goto("/sign-in?mode=signup");
    await page.getByLabel("Full name").fill(input.name);
    await page.getByLabel("Email address").fill(input.email);
    await page.getByLabel("Password (minimum 8 characters)").fill(input.password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("status")).toContainText(/verification link/i, {
      timeout: 15000,
    });
    const msg = await waitForTestEmail(
      mailboxDir,
      (mail) =>
        mail.kind === "verification" &&
        mail.to.toLowerCase() === input.email.toLowerCase(),
    );
    const verifyUrl = msg.meta?.actionUrl || msg.links[0];
    expect(verifyUrl).toBeTruthy();
    await page.goto(verifyUrl!);
    await page.waitForLoadState("networkidle");
  } finally {
    await ctx.close();
  }
}

async function ownerDesk(cookie: string): Promise<Workspace> {
  const res = await fetch("http://localhost:3187/api/desk", {
    headers: { cookie },
  });
  expect(res.ok).toBe(true);
  return (await res.json()) as Workspace;
}

async function ownerAct(
  cookie: string,
  body: Record<string, unknown>,
): Promise<Quote> {
  const res = await fetch("http://localhost:3187/api/desk", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      origin: "http://localhost:3187",
      cookie,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  expect(res.ok, text).toBe(true);
  return JSON.parse(text) as Quote;
}

test.describe("Shop-floor photo path, ambiguity, and corrected repeat request", () => {
  test("mobile Send a part photo opens the picker in one tap and keeps the other paths", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    try {
      const page = await ctx.newPage();
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "What can we help you quote?" })).toBeVisible();
      await expect(page.locator('a[href^="tel:"]')).toHaveCount(0);
      await expect(page.getByText(/offline/i)).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Enter details directly" }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Add photo or document" }).first(),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Enter contact details" })).toBeVisible();

      const photoButton = page
        .locator("[data-part-photo-bar='true']")
        .getByRole("button", { name: "Send a part photo" });
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        photoButton.click(),
      ]);
      expect(chooser.isMultiple()).toBe(false);
      await chooser.setFiles("public/samples/cartridge-heater.png");
      await expect(page.locator(".rfq-notice")).toContainText("cartridge-heater.png", {
        timeout: 15000,
      });
      await page.getByRole("button", { name: "Enter details directly" }).first().click();
      await expect(page.getByRole("button", { name: "View cartridge-heater.png" })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("a failed photo upload can be retried without losing entered details", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    try {
      const page = await ctx.newPage();
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      const description = page.getByLabel("What do you need quoted?");
      const contact = page.getByLabel("Contact name *");
      await description.fill("Zone heater on press 4, nameplate is worn.");
      await contact.fill("Sam Tech");
      await contact.blur();
      await page.waitForTimeout(400);

      let failedOnce = false;
      await page.route("**/api/public/rfq/files", async (route) => {
        if (!failedOnce && route.request().method() === "POST") {
          failedOnce = true;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({
              error: "The connection dropped before the photo was saved.",
            }),
          });
          return;
        }
        await route.continue();
      });

      const photoButton = page
        .locator("[data-part-photo-bar='true']")
        .getByRole("button", { name: "Send a part photo" });
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        photoButton.click(),
      ]);
      await chooser.setFiles("public/samples/cartridge-heater.png");

      const alert = page.locator(".demo-error");
      await expect(alert).toContainText("connection dropped", { timeout: 15000 });
      await expect(alert).toContainText("still on this request");
      await expect(description).toHaveValue("Zone heater on press 4, nameplate is worn.");
      await expect(contact).toHaveValue("Sam Tech");
      await expect(page.getByRole("button", { name: "View cartridge-heater.png" })).toHaveCount(0);

      await alert.getByRole("button", { name: "Retry upload" }).click();
      await expect(page.locator(".rfq-notice")).toContainText("cartridge-heater.png", {
        timeout: 15000,
      });
      await expect(description).toHaveValue("Zone heater on press 4, nameplate is worn.");
      await expect(contact).toHaveValue("Sam Tech");
      await expect(page.getByRole("button", { name: "View cartridge-heater.png" })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("ambiguous Watlow 4-inch and 6-inch choices stay buyer-safe", async ({
    browser,
  }) => {
    test.setTimeout(120000);
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    try {
      const page = await ctx.newPage();
      await page.goto("/");
      await page.locator("#customer-rfq-input").fill(WATLOW_PROMPT);
      await page.getByRole("button", { name: "Send message" }).click();
      const turn = page.locator('[data-role="assistant-turn"]').last();
      await expect(turn).toBeVisible({ timeout: 30000 });
      await expect(turn).toContainText("Was it the 4-inch or the 6-inch heater?");
      await expect(turn.getByRole("button", { name: "I’m not sure" })).toBeVisible();
      const four = turn.locator("[data-buyer-part='G4A87-L12']");
      const six = turn.locator("[data-buyer-part='G6A92-L12']");
      await expect(four).toHaveAttribute("data-buyer-length", "4 in");
      await expect(four).toHaveAttribute("data-buyer-voltage", "240 V");
      await expect(four).toHaveAttribute("data-buyer-watts", "250 W");
      await expect(six).toHaveAttribute("data-buyer-length", "6 in");
      await expect(six).toHaveAttribute("data-buyer-voltage", "240 V");
      await expect(six).toHaveAttribute("data-buyer-watts", "250 W");
      const buyerText = await turn.innerText();
      expect(buyerText).not.toMatch(/\$\s*180|markup|margin|floor price|supplier cost/i);
      await turn.getByRole("button", { name: "6-inch" }).click();
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      await expect(page.getByLabel(/Heater length/)).toHaveValue(/6/, { timeout: 15000 });
    } finally {
      await ctx.close();
    }
  });

  test("a corrected 6-inch repeat does not restore the original 4-inch part", async ({
    browser,
  }) => {
    test.setTimeout(180000);
    const stamp = Date.now();
    const company = `Northline Repeat ${stamp}`;
    const alice = {
      name: "Alice Repeat",
      email: `alice.repeat.${stamp}@northline.example`,
      password: "AlicePass123!",
    };
    const bob = {
      name: "Bob Repeat",
      email: `bob.repeat.${stamp}@northline.example`,
      password: "BobPass123!",
    };
    await createVerifiedCustomer(browser, alice);
    await createVerifiedCustomer(browser, bob);

    const aliceCtx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    let reference = "";
    let originalQuoteId = "";
    try {
      const page = await aliceCtx.newPage();
      await signInUserUi(page, {
        email: alice.email,
        password: alice.password,
        expectedPath: "/",
      });
      reference = await submitFourInchRequest(page, company, alice.email);
    } finally {
      await aliceCtx.close();
    }

    const ownerCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    try {
      const ownerPage = await ownerCtx.newPage();
      await signInAsOwner(ownerPage);
      await ownerPage.getByRole("button", { name: "Quote queue", exact: true }).click();
      await ownerPage.getByRole("button", { name: new RegExp(reference) }).first().click();
      const triage = ownerPage.locator("[data-intake-triage='true']");
      await expect(triage).toBeVisible();
      await expect(triage.locator("[data-triage-section='customer']")).toContainText("G4A87-L12");
      await expect(triage.locator("[data-triage-section='needs-confirmation']")).toContainText(
        /needs your confirmation|needs confirmation/i,
      );
      await expect(triage).not.toContainText("$180");
    } finally {
      await ownerCtx.close();
    }

    const cookie = await getOwnerCookieHeader("http://localhost:3187");
    const before = await ownerDesk(cookie);
    const original = before.quotes.find(
      (quote) => quote.company === company && quote.channel === "Web",
    );
    expect(original).toBeTruthy();
    originalQuoteId = original!.id;
    const corrected = await ownerAct(cookie, {
      id: original!.id,
      rev: original!.rev,
      action: "resolve-evidence",
      resolution: "customer_correction",
      text: "It was the 6-inch heater.",
    });
    const confirmed = await ownerAct(cookie, {
      id: corrected.id,
      rev: corrected.rev,
      action: "confirm",
      match: "catalog-G6A92-L12",
    });
    expect(confirmed.confirmed?.part).toBe("G6A92-L12");
    expect(confirmed.priceCents).toBeNull();
    expect(confirmed.costCents).toBeNull();

    const reorderCtx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    try {
      const page = await reorderCtx.newPage();
      await signInUserUi(page, {
        email: alice.email,
        password: alice.password,
        expectedPath: "/",
      });
      await page.getByRole("link", { name: "My requests" }).click();
      const row = page.locator(`[data-request-reference="${reference}"]`);
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "Start new request" }).click();
      await page.waitForURL((url) => url.pathname === "/");
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Enter details directly" })
        .click();
      const part = page.getByLabel("Part number (if readable)");
      await expect(part).toBeEditable();
      await expect(part).toHaveValue("G6A92-L12");
      await expect(page.getByLabel(/Heater length/)).toHaveValue(/6 in/);
      await expect(page.getByLabel("Voltage certainty")).toHaveValue("customer_uncertain");
      await expect(page.getByText("$180")).toHaveCount(0);

      await page.goto("/my-requests/" + originalQuoteId);
      await expect(page.locator("[data-saved-request-reference]")).toContainText(reference);
      await expect(page.getByText("G4A87-L12").first()).toBeVisible();
      await expect(page.getByText("G6A92-L12").first()).toBeVisible();
      await expect(page.getByText(/Original request recorded/)).toContainText("4");

      await page.goto("/");
      await page
        .getByRole("navigation", { name: "Quote request steps" })
        .getByRole("button", { name: "Review & submit" })
        .click();
      await page.getByRole("button", { name: "Submit quote request" }).click();
      await expect(page.locator(".rfq-receipt-hero")).toBeVisible({ timeout: 20000 });
    } finally {
      await reorderCtx.close();
    }

    const after = await ownerDesk(cookie);
    const fresh = after.quotes.find(
      (quote) =>
        quote.company === company &&
        quote.channel === "Web" &&
        quote.id !== originalQuoteId,
    );
    expect(fresh).toBeTruthy();
    expect(fresh!.confirmed).toBeNull();
    expect(fresh!.priceCents).toBeNull();
    expect(fresh!.costCents).toBeNull();
    expect(fresh!.measurements?.length?.numericValue).toBe(6);
    const preserved = after.quotes.find((quote) => quote.id === originalQuoteId);
    expect(preserved?.confirmed?.part).toBe("G6A92-L12");

    const bobCtx = await browser.newContext();
    try {
      const page = await bobCtx.newPage();
      await signInUserUi(page, {
        email: bob.email,
        password: bob.password,
        expectedPath: "/",
      });
      await page.goto("/my-requests");
      await expect(page.locator("[data-request-reference]")).toHaveCount(0);
      await page.goto("/my-requests/" + originalQuoteId);
      await expect(page.locator(".owner-gate-card")).toContainText("not linked to your account");
    } finally {
      await bobCtx.close();
    }
  });
});

async function submitFourInchRequest(
  page: Page,
  company: string,
  email: string,
): Promise<string> {
  await page
    .getByRole("navigation", { name: "Quote request steps" })
    .getByRole("button", { name: "Enter details directly" })
    .click();
  await page
    .getByLabel("What do you need quoted?")
    .fill("Two Watlow cartridge heaters for the molding press. I think they were 240 V.");
  await page.getByLabel("Manufacturer (optional)").fill("Watlow");
  await page.getByLabel("Part number (if readable)").fill("G4A87-L12");
  await page.getByLabel("Machine or application (optional)").fill("Molding press");
  const specs = page.locator("details.rfq-optional-specs");
  if (!(await specs.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await specs.locator("summary").click();
  }
  await page.getByLabel("Voltage", { exact: true }).fill("240 V");
  await page.getByLabel("Voltage certainty").selectOption("customer_uncertain");
  await page.getByLabel(/Heater length/).fill("4 in");
  await page.getByLabel("Contact name *").fill("Alice Repeat");
  await page.getByLabel("Reply email *").fill(email);
  await page.getByLabel("Company (optional)").fill(company);
  await page.getByLabel("Company (optional)").blur();
  await page.waitForTimeout(300);
  await page
    .getByRole("navigation", { name: "Quote request steps" })
    .getByRole("button", { name: "Review & submit" })
    .click();
  await page.getByRole("button", { name: "Submit quote request" }).click();
  const hero = page.locator(".rfq-receipt-hero");
  await expect(hero).toBeVisible({ timeout: 20000 });
  const reference = (await hero.getAttribute("data-receipt-reference")) || "";
  expect(reference).toMatch(/^Q-\d{4,}$/);
  return reference;
}
