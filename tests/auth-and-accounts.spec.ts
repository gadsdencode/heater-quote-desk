import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Workspace } from "../lib/client";
import {
  createIsolatedStorage,
  startAppProcess,
  startFixtureServer,
  type ManagedProcess,
} from "./helpers/app-process";
import {
  getOwnerCookieHeader,
  signInAsOwner,
  TEST_OWNER_EMAIL,
  TEST_OWNER_PASSWORD,
  waitForTestEmail,
} from "./helpers/auth";

async function waitForCustomerChatIdle(page: Page, timeout = 30000) {
  await expect(page.locator(".compose-box")).toHaveAttribute(
    "data-responding",
    "false",
    { timeout },
  );
}

async function resetFixtureStats(fixtureUrl: string) {
  const res = await fetch(`${fixtureUrl}/reset-stats`, { method: "POST" });
  expect(res.ok).toBe(true);
}

async function getFixtureStats(fixtureUrl: string): Promise<{
  inferenceCalls: number;
  requests: Array<{
    stream: boolean;
    tools?: string[];
    messages: Array<{
      role: string;
      content: unknown;
      tool_calls?: Array<{ id: string; function?: { name?: string; arguments?: string } }>;
      tool_call_id?: string;
    }>;
  }>;
}> {
  const res = await fetch(`${fixtureUrl}/stats`);
  expect(res.ok).toBe(true);
  return (await res.json()) as {
    inferenceCalls: number;
    requests: Array<{
      stream: boolean;
      tools?: string[];
      messages: Array<{
        role: string;
        content: unknown;
        tool_calls?: Array<{ id: string; function?: { name?: string; arguments?: string } }>;
        tool_call_id?: string;
      }>;
    }>;
  };
}

async function submitGuestRfqViaForm(
  page: Page,
  baseUrl: string,
  input: {
    description: string;
    manufacturer?: string;
    machine?: string;
    voltage?: string;
    voltageUncertain?: boolean;
    quantity?: number;
    contactName: string;
    contactEmail: string;
    company?: string;
    route?: "/" | "/request-quote";
  },
): Promise<string> {
  await page.goto(`${baseUrl}${input.route ?? "/"}`);
  await page
    .getByRole("navigation", { name: "Quote request steps" })
    .getByRole("button", { name: "Enter details directly" })
    .click();

  await page.getByLabel("What do you need quoted?").fill(input.description);
  if (input.manufacturer) {
    await page.getByLabel("Manufacturer (optional)").fill(input.manufacturer);
  }
  if (input.machine) {
    await page.getByLabel("Machine or application (optional)").fill(input.machine);
  }
  if (input.voltage) {
    const detailsEl = page.locator("details.rfq-optional-specs");
    const specsToggle = detailsEl.locator("summary");
    if (!(await detailsEl.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await specsToggle.click();
    }
    await page.getByLabel("Voltage", { exact: true }).fill(input.voltage);
    if (input.voltageUncertain) {
      await page
        .getByLabel("Voltage certainty")
        .selectOption("customer_uncertain");
    }
  }
  await page.getByLabel("Contact name *").fill(input.contactName);
  await page.getByLabel("Reply email *").fill(input.contactEmail);
  if (input.quantity !== undefined) {
    await page.getByLabel("Quantity *").fill(String(input.quantity));
  }
  if (input.company) {
    await page.getByLabel("Company (optional)").fill(input.company);
    await page.getByLabel("Company (optional)").blur();
  }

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

async function createAndVerifyCustomer(
  browser: { newContext: (opts?: Record<string, unknown>) => Promise<BrowserContext> },
  baseUrl: string,
  mailboxDir: string,
  input: { name: string; email: string; password: string },
): Promise<void> {
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await page.goto(`${baseUrl}/sign-in?mode=signup`);
    await page.getByLabel("Full name").fill(input.name);
    await page.getByLabel("Email address").fill(input.email);
    await page
      .getByLabel("Password (minimum 8 characters)")
      .fill(input.password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("status")).toContainText(
      /verification link/i,
      { timeout: 15000 },
    );

    const msg = await waitForTestEmail(
      mailboxDir,
      (m) =>
        m.kind === "verification" &&
        m.to.toLowerCase() === input.email.toLowerCase(),
    );
    const verifyUrl = msg.meta?.actionUrl || msg.links[0];
    expect(verifyUrl).toBeTruthy();

    await page.goto(verifyUrl);
    await page.waitForLoadState("networkidle");
  } finally {
    await ctx.close();
  }
}

test.describe("Guest-first access, owner sign-in, optional customer accounts & scoped AI history", () => {
  test("1. Guest default on /, draft sharing with /request-quote, dismiss signup, reload receipt, owner handoff, and signup-mail failure resilience", async ({
    browser,
  }) => {
    test.setTimeout(180000);
    const storage = createIsolatedStorage();
    const fixture = await startFixtureServer(3311);
    let proc: ManagedProcess | null = null;
    let mailFailProc: ManagedProcess | null = null;

    try {
      proc = await startAppProcess({
        port: 3312,
        storage,
        fixtureUrl: fixture.url,
        healthPath: "/",
      });

      // --- Part A: Fresh guest opens `/` (default customer intake), shares draft with `/request-quote`, submits Watlow RFQ, dismisses signup, reloads receipt ---
      const guestCtx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      let guestRef = "";
      try {
        const page = await guestCtx.newPage();
        await page.goto(proc.url);

        // `/` serves customer intake by default, with small accessible Sign in (no public "Owner view" switch).
        await expect(
          page.getByRole("heading", { name: "What can we help you quote?" }),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Sign in" }),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Owner view" }),
        ).toHaveCount(0);

        // Verify mobile viewport keeps Sign in visible and accessible
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(
          page.getByRole("link", { name: "Sign in" }),
        ).toBeVisible();
        await page.setViewportSize({ width: 1360, height: 860 });

        // Start filling draft on `/`, then navigate to `/request-quote` and confirm exact same draft resumes.
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Enter details directly" })
          .click();
        await page
          .getByLabel("What do you need quoted?")
          .fill("Two Watlow cartridge heaters for molding press, probably 240V.");
        const patchSaved = page.waitForResponse(
          (r) =>
            r.url().includes("/api/public/rfq/draft") &&
            r.request().method() === "PATCH" &&
            r.ok(),
        );
        await page.getByLabel("Manufacturer (optional)").fill("Watlow");
        await page.getByLabel("Manufacturer (optional)").blur();
        await patchSaved;
        await expect(
          page.getByRole("complementary", { name: "Your request" }),
        ).toContainText("Watlow");

        await page.goto(`${proc.url}/request-quote`);
        await expect(
          page.getByRole("complementary", { name: "Your request" }),
        ).toContainText("Watlow");

        // Go back to `/` and complete submission without creating an account.
        guestRef = await submitGuestRfqViaForm(page, proc.url, {
          route: "/",
          description:
            "Two Watlow cartridge heaters for our molding press. I think they were 240V.",
          manufacturer: "Watlow",
          machine: "Molding press",
          voltage: "240 V",
          voltageUncertain: true,
          quantity: 2,
          contactName: "Sam Guest",
          contactEmail: "sam.guest@molding.example",
          company: "Northline Molding",
        });

        // Success reference appears FIRST, with optional account offer underneath.
        const hero = page.locator(".rfq-receipt-hero");
        await expect(hero).toContainText(`Reference ${guestRef}`);
        const offer = page.locator('[data-account-offer="true"]');
        await expect(offer).toBeVisible();
        await expect(
          offer.getByRole("button", { name: "Create account" }),
        ).toBeVisible();
        await expect(
          offer.getByRole("button", { name: "Sign in" }),
        ).toBeVisible();
        await expect(
          offer.getByRole("button", { name: "Maybe later" }),
        ).toBeVisible();

        // Dismiss signup offer and reload — receipt stays intact via guest session!
        await offer.getByRole("button", { name: "Maybe later" }).click();
        await expect(offer).toHaveCount(0);

        await page.reload();
        await expect(page.locator(".rfq-receipt-hero")).toContainText(
          `Reference ${guestRef}`,
        );
        await expect(page.locator(".rfq-receipt-hero")).toContainText(
          "sam.guest@molding.example",
        );
      } finally {
        await guestCtx.close();
      }

      // Verify EXACTLY ONE RFQ reached the owner.
      const ownerCookie = await getOwnerCookieHeader(proc.url);
      const desk: Workspace = await (
        await fetch(`${proc.url}/api/desk`, {
          headers: { cookie: ownerCookie },
        })
      ).json();
      const matchingQuotes = desk.quotes.filter(
        (q) => q.email === "sam.guest@molding.example",
      );
      expect(matchingQuotes).toHaveLength(1);
      expect(matchingQuotes[0].quantity).toBe(2);

      // --- Part B: Signup-mail delivery failure MUST leave submitted guest RFQ and receipt intact ---
      await proc.stop();
      proc = null;

      mailFailProc = await startAppProcess({
        port: 3313,
        storage,
        fixtureUrl: fixture.url,
        healthPath: "/",
        extraEnv: {
          EMAIL_FORCE_FAILURE: "1",
        },
      });

      const failCtx = await browser.newContext();
      try {
        const page = await failCtx.newPage();
        const failRef = await submitGuestRfqViaForm(page, mailFailProc.url, {
          description: "Two Watlow heaters for molding press — mail failure test",
          manufacturer: "Watlow",
          machine: "Molding press",
          quantity: 2,
          contactName: "Dana Mailfail",
          contactEmail: "dana.mailfail@molding.example",
        });

        const offer = page.locator('[data-account-offer="true"]');
        await offer.getByRole("button", { name: "Create account" }).click();
        await expect(offer.getByLabel("Submitted email")).toHaveValue(
          "dana.mailfail@molding.example",
        );
        await offer
          .getByLabel("Create a password (minimum 8 characters)")
          .fill("SafePass123!");
        await offer
          .getByRole("button", { name: /Create account & send verification/i })
          .click();

        // Mail failure is clearly reported while receipt stays intact and reloadable.
        await expect(offer.getByRole("alert")).toContainText(
          /could not send the verification email.*safely saved/i,
          { timeout: 15000 },
        );
        await expect(page.locator(".rfq-receipt-hero")).toContainText(
          `Reference ${failRef}`,
        );

        await page.reload();
        await expect(page.locator(".rfq-receipt-hero")).toContainText(
          `Reference ${failRef}`,
        );
        await expect(page.locator(".rfq-receipt-hero")).toContainText(
          "dana.mailfail@molding.example",
        );

        // Owner still has the submitted RFQ intact.
        const failOwnerCookie = await getOwnerCookieHeader(mailFailProc.url);
        const deskAfterFail: Workspace = await (
          await fetch(`${mailFailProc.url}/api/desk`, {
            headers: { cookie: failOwnerCookie },
          })
        ).json();
        expect(
          deskAfterFail.quotes.filter(
            (q) => q.email === "dana.mailfail@molding.example",
          ),
        ).toHaveLength(1);
      } finally {
        await failCtx.close();
      }
    } finally {
      if (mailFailProc) await mailFailProc.stop();
      if (proc) await proc.stop();
      await fixture.stop();
      await storage.cleanup();
    }
  });

  test("2. Owner sign-in from public header -> /owner, reopen / -> /owner, sign out -> /, missing credentials denied, no signup escalation, and PUBLIC_INTAKE_ONLY=1 isolation", async ({
    browser,
  }) => {
    test.setTimeout(180000);
    const storage = createIsolatedStorage();
    const fixture = await startFixtureServer(3321);
    let proc: ManagedProcess | null = null;
    let publicOnlyProc: ManagedProcess | null = null;

    try {
      proc = await startAppProcess({
        port: 3322,
        storage,
        fixtureUrl: fixture.url,
        healthPath: "/",
      });

      // --- Missing credentials denied across all owner routes (no open fallback) ---
      const unauthDesk = await fetch(`${proc.url}/api/desk`);
      expect(unauthDesk.status).toBe(401);
      const unauthCopilot = await fetch(`${proc.url}/api/copilotkit/info`);
      expect(unauthCopilot.status).toBe(401);
      const unauthOutlook = await fetch(`${proc.url}/api/outlook/connect`, {
        redirect: "manual",
      });
      expect(unauthOutlook.status).toBe(401);
      const unauthFile = await fetch(
        `${proc.url}/api/files/00000000-0000-4000-8000-000000000000`,
      );
      expect(unauthFile.status).toBe(401);
      const unauthPdf = await fetch(
        `${proc.url}/api/quotes/00000000-0000-4000-8000-000000000000/pdf`,
      );
      expect(unauthPdf.status).toBe(401);
      // Legacy token endpoint retired
      const legacyAuth = await fetch(`${proc.url}/api/owner-auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "anything" }),
      });
      expect(legacyAuth.status).toBe(410);

      // Unauthenticated browser visiting /owner redirects to /sign-in without loading owner data
      const anonCtx = await browser.newContext();
      try {
        const page = await anonCtx.newPage();
        await page.goto(`${proc.url}/owner`);
        await page.waitForURL((u) => u.pathname === "/sign-in");
        await expect(
          page.getByRole("heading", { name: "Sign in" }),
        ).toBeVisible();
      } finally {
        await anonCtx.close();
      }

      // Public signup with forged role="owner" MUST still create a customer, never an owner
      const forgedRes = await fetch(`${proc.url}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", origin: proc.url },
        body: JSON.stringify({
          email: "forged-owner@example.com",
          password: "ForgedPassword123!",
          name: "Forged Owner",
          role: "owner",
        }),
      });
      expect(forgedRes.ok).toBe(true);
      const forgedJson = (await forgedRes.json()) as {
        user?: { role?: string };
      };
      expect(forgedJson.user?.role).toBe("customer");

      // --- Owner signs in from the public header on `/`, lands on `/owner`, reopens `/` -> `/owner`, signs out -> `/` ---
      const ownerCtx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await ownerCtx.newPage();
        await page.goto(proc.url);
        await page.getByRole("link", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/sign-in");

        await page.getByLabel("Email address").fill(TEST_OWNER_EMAIL);
        await page.getByLabel("Password").fill(TEST_OWNER_PASSWORD);
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/owner", {
          timeout: 20000,
        });
        await expect(
          page.getByRole("navigation", { name: "Workspace" }),
        ).toBeVisible();

        // Reopen `/` while signed in as owner -> server sends owner directly to `/owner`
        await page.goto(proc.url);
        await page.waitForURL((u) => u.pathname === "/owner", {
          timeout: 15000,
        });
        await expect(
          page.getByRole("navigation", { name: "Workspace" }),
        ).toBeVisible();

        // Sign out returns to customer intake on `/`
        await page.getByRole("button", { name: "Sign out" }).click();
        await page.waitForURL((u) => u.pathname === "/", { timeout: 15000 });
        await expect(
          page.getByRole("heading", { name: "What can we help you quote?" }),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Sign in" }),
        ).toBeVisible();

        // After sign-out, `/owner` redirects to `/sign-in` again
        await page.goto(`${proc.url}/owner`);
        await page.waitForURL((u) => u.pathname === "/sign-in");
      } finally {
        await ownerCtx.close();
      }

      // --- PUBLIC_INTAKE_ONLY=1: guest quoting & customer accounts work; owner UI & APIs disabled ---
      await proc.stop();
      proc = null;

      publicOnlyProc = await startAppProcess({
        port: 3323,
        storage,
        fixtureUrl: fixture.url,
        healthPath: "/",
        extraEnv: {
          PUBLIC_INTAKE_ONLY: "1",
        },
      });

      // Even with a verified owner session cookie, every owner API returns 403 on PUBLIC_INTAKE_ONLY=1
      const ownerCookie = await getOwnerCookieHeader(publicOnlyProc.url);
      expect(
        (
          await fetch(`${publicOnlyProc.url}/api/desk`, {
            headers: { cookie: ownerCookie },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${publicOnlyProc.url}/api/copilotkit/info`, {
            headers: { cookie: ownerCookie },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${publicOnlyProc.url}/api/outlook/connect`, {
            headers: { cookie: ownerCookie },
            redirect: "manual",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(
            `${publicOnlyProc.url}/api/files/00000000-0000-4000-8000-000000000000`,
            { headers: { cookie: ownerCookie } },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(
            `${publicOnlyProc.url}/api/quotes/00000000-0000-4000-8000-000000000000/pdf`,
            { headers: { cookie: ownerCookie } },
          )
        ).status,
      ).toBe(403);

      // `/owner` page shows public-only disabled message
      const pubOwnerCtx = await browser.newContext();
      try {
        const page = await pubOwnerCtx.newPage();
        await page.goto(`${publicOnlyProc.url}/owner`);
        await expect(page.getByText(/disabled on this public intake/i)).toBeVisible();
      } finally {
        await pubOwnerCtx.close();
      }

      // Customer account creation, verification, sign-in, and My requests ALL work on PUBLIC_INTAKE_ONLY=1
      await createAndVerifyCustomer(
        browser,
        publicOnlyProc.url,
        publicOnlyProc.mailboxDir,
        {
          name: "Public Customer",
          email: "public.customer@example.com",
          password: "PublicPass123!",
        },
      );
      const pubCustCtx = await browser.newContext();
      try {
        const page = await pubCustCtx.newPage();
        await page.goto(`${publicOnlyProc.url}/sign-in`);
        await page.getByLabel("Email address").fill("public.customer@example.com");
        await page.getByLabel("Password").fill("PublicPass123!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");
        await expect(
          page.getByRole("link", { name: "My requests" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Sign out" }),
        ).toBeVisible();
      } finally {
        await pubCustCtx.close();
      }
    } finally {
      if (publicOnlyProc) await publicOnlyProc.stop();
      if (proc) await proc.stop();
      await fixture.stop();
      await storage.cleanup();
    }
  });

  test("3. Customer claim via cross-device verification email, restart persistence, repeated claim idempotency, existing account claim, mismatched account rejection, draft preservation, password reset & reorder", async ({
    browser,
  }) => {
    test.setTimeout(240000);
    const storage = createIsolatedStorage();
    const fixture = await startFixtureServer(3331);
    const sharedMailbox = join(tmpdir(), "quote-desk-claim-mail-" + randomUUID());
    let proc1: ManagedProcess | null = null;
    let proc2: ManagedProcess | null = null;

    try {
      proc1 = await startAppProcess({
        port: 3332,
        storage,
        fixtureUrl: fixture.url,
        mailboxDir: sharedMailbox,
        healthPath: "/",
      });

      // --- 3A. Guest submits RFQ on Device 1, creates account, verifies on FRESH Browser (Device 2) ---
      const device1 = await browser.newContext();
      let ref1 = "";
      let verifyLink1 = "";
      try {
        const page = await device1.newPage();
        ref1 = await submitGuestRfqViaForm(page, proc1.url, {
          description:
            "Two Watlow FIREROD heaters for Molding Press #4, I think 240V.",
          manufacturer: "Watlow",
          machine: "Molding press",
          voltage: "240 V",
          voltageUncertain: true,
          quantity: 2,
          contactName: "Alice Mold",
          contactEmail: "alice@northline.example",
          company: "Northline Molding",
        });

        const offer = page.locator('[data-account-offer="true"]');
        await offer.getByRole("button", { name: "Create account" }).click();
        await expect(offer.getByLabel("Submitted email")).toHaveValue(
          "alice@northline.example",
        );
        await offer
          .getByLabel("Create a password (minimum 8 characters)")
          .fill("AlicePass123!");
        await offer
          .getByRole("button", { name: /Create account & send verification/i })
          .click();
        await expect(
          offer.locator('[data-verification-sent="true"]'),
        ).toBeVisible({ timeout: 15000 });

        const mail = await waitForTestEmail(
          sharedMailbox,
          (m) =>
            m.kind === "verification" &&
            m.to.toLowerCase() === "alice@northline.example",
        );
        verifyLink1 = mail.meta?.actionUrl || mail.links[0];
        expect(verifyLink1).toContain("verify-email");
      } finally {
        await device1.close();
      }

      // Open verification email in a COMPLETELY FRESH browser context (no rfq_session cookie!)
      const device2 = await browser.newContext();
      let savedClaimUrl = "";
      try {
        const page = await device2.newPage();
        await page.goto(verifyLink1);
        await page.waitForURL((u) => u.pathname === "/claim", {
          timeout: 20000,
        });
        savedClaimUrl = page.url();
        await expect(
          page.locator('[data-claim-status="saved"]'),
        ).toContainText(ref1, { timeout: 20000 });

        // Repeated claim: reopening the claim URL and verification link MUST remain idempotent (1 link, 1 RFQ)
        await page.goto(savedClaimUrl);
        await expect(
          page.locator('[data-claim-status="saved"]'),
        ).toContainText(ref1, { timeout: 15000 });

        // Also test reopening the original verification email link
        await page.goto(verifyLink1);
        await page.waitForURL((u) => u.pathname === "/claim", {
          timeout: 20000,
        });
        await expect(
          page.locator('[data-claim-status="saved"]'),
        ).toContainText(ref1, { timeout: 15000 });

        // Check My requests shows EXACTLY ONE entry for ref1
        await page.goto(`${proc1.url}/my-requests`);
        await expect(page.locator("[data-request-reference]")).toHaveCount(1);
        await expect(
          page.locator(`[data-request-reference="${ref1}"]`),
        ).toBeVisible();
      } finally {
        await device2.close();
      }

      // --- 3B. Restart the app completely and sign in again on fresh browser: still sees ref1 exactly once ---
      await proc1.stop();
      proc1 = null;

      proc2 = await startAppProcess({
        port: 3332,
        storage,
        fixtureUrl: fixture.url,
        mailboxDir: sharedMailbox,
        healthPath: "/",
      });

      const afterRestartCtx = await browser.newContext();
      try {
        const page = await afterRestartCtx.newPage();
        await page.goto(`${proc2.url}/sign-in`);
        await page.getByLabel("Email address").fill("alice@northline.example");
        await page.getByLabel("Password").fill("AlicePass123!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");
        await page.getByRole("link", { name: "My requests" }).click();
        await page.waitForURL((u) => u.pathname === "/my-requests");
        await expect(page.locator("[data-request-reference]")).toHaveCount(1);
        await expect(
          page.locator(`[data-request-reference="${ref1}"]`),
        ).toBeVisible();

        // Start a new request from the saved request -> prefills draft while keeping original intact
        await page
          .locator(`[data-request-reference="${ref1}"]`)
          .getByRole("button", { name: "Start new request" })
          .click();
        await page.waitForURL((u) => u.pathname === "/");
        const sidebar = page.getByRole("complementary", { name: "Your request" });
        await expect(sidebar).toContainText("Watlow");
        await expect(sidebar).toContainText("Molding press");
        await expect(sidebar).toContainText("240 V");
        await expect(sidebar).toContainText("Uncertain");

        // Original request is still intact in My requests
        await page.goto(`${proc2.url}/my-requests`);
        await expect(page.locator("[data-request-reference]")).toHaveCount(1);
      } finally {
        await afterRestartCtx.close();
      }

      // --- 3C. Existing account claiming a second guest RFQ via Sign in on receipt ---
      const existingClaimCtx = await browser.newContext();
      let ref2 = "";
      try {
        const page = await existingClaimCtx.newPage();
        ref2 = await submitGuestRfqViaForm(page, proc2.url, {
          description: "Four Watlow replacement heaters for Die Plate #2",
          manufacturer: "Watlow",
          machine: "Die plate",
          quantity: 4,
          contactName: "Alice Mold",
          contactEmail: "alice@northline.example",
          company: "Northline Molding",
        });

        const offer = page.locator('[data-account-offer="true"]');
        await offer.getByRole("button", { name: "Sign in" }).click();
        await expect(offer.getByLabel("Email address")).toHaveValue(
          "alice@northline.example",
        );
        await offer.getByLabel("Password").fill("AlicePass123!");
        await offer
          .getByRole("button", { name: /Sign in & save request/i })
          .click();

        await expect(
          page.locator('[data-account-saved="true"]'),
        ).toContainText(ref2, { timeout: 15000 });

        await page.goto(`${proc2.url}/my-requests`);
        await expect(page.locator("[data-request-reference]")).toHaveCount(2);
        await expect(
          page.locator(`[data-request-reference="${ref1}"]`),
        ).toBeVisible();
        await expect(
          page.locator(`[data-request-reference="${ref2}"]`),
        ).toBeVisible();
      } finally {
        await existingClaimCtx.close();
      }

      // --- 3D. Mismatched account CANNOT claim another user's receipt, and email/ref alone proves no ownership ---
      await createAndVerifyCustomer(browser, proc2.url, sharedMailbox, {
        name: "Bob Unrelated",
        email: "bob@northline.example",
        password: "BobPass123!",
      });

      const mismatchCtx = await browser.newContext();
      try {
        const page = await mismatchCtx.newPage();
        await submitGuestRfqViaForm(page, proc2.url, {
          description: "Alice private guest quote for Press #9",
          manufacturer: "Watlow",
          machine: "Press #9",
          quantity: 1,
          contactName: "Alice Mold",
          contactEmail: "alice@northline.example",
          company: "Northline Molding",
        });

        // Bob signs in on Alice's receipt page -> claim MUST be rejected!
        const offer = page.locator('[data-account-offer="true"]');
        await offer.getByRole("button", { name: "Sign in" }).click();
        await offer.getByLabel("Email address").fill("bob@northline.example");
        await offer.getByLabel("Password").fill("BobPass123!");
        await offer
          .getByRole("button", { name: /Sign in & save request/i })
          .click();

        await expect(
          page.locator(".rfq-account-offer-card").getByRole("alert"),
        ).toContainText(/different email address/i, { timeout: 15000 });

        // Bob's My requests remains empty!
        await page.goto(`${proc2.url}/my-requests`);
        await expect(page.locator("[data-request-reference]")).toHaveCount(0);

        // Bob attempting to reuse Alice's claim link also fails with 403 / error!
        await page.goto(savedClaimUrl);
        await expect(
          page.locator('[data-claim-status="error"]'),
        ).toContainText(/different email address/i, { timeout: 15000 });
      } finally {
        await mismatchCtx.close();
      }

      // --- 3E. Preserving an in-progress guest draft when signing in, plus automatic server-side linking on submit ---
      const draftPreserveCtx = await browser.newContext();
      try {
        const page = await draftPreserveCtx.newPage();
        await page.goto(proc2.url);
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Enter details directly" })
          .click();
        await page
          .getByLabel("What do you need quoted?")
          .fill("In-progress guest draft before signing in as Bob");
        const draftSaved = page.waitForResponse(
          (r) =>
            r.url().includes("/api/public/rfq/draft") &&
            r.request().method() === "PATCH" &&
            r.ok(),
        );
        await page.getByLabel("Machine or application (optional)").fill("Press 77");
        await page.getByLabel("Machine or application (optional)").blur();
        await draftSaved;
        await expect(
          page.getByRole("complementary", { name: "Your request" }),
        ).toContainText("Press 77");

        // Click Sign in from header -> sign in as Bob -> returns to `/` with in-progress draft intact!
        await page.getByRole("link", { name: "Sign in" }).click();
        await page.getByLabel("Email address").fill("bob@northline.example");
        await page.getByLabel("Password").fill("BobPass123!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");

        await expect(
          page.getByRole("complementary", { name: "Your request" }),
        ).toContainText("Press 77");

        // Complete contact info & submit while signed in -> automatically linked to Bob!
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Enter details directly" })
          .click();
        await page.getByLabel("Contact name *").fill("Bob Unrelated");
        await page.getByLabel("Reply email *").fill("bob@northline.example");
        await page
          .getByRole("navigation", { name: "Quote request steps" })
          .getByRole("button", { name: "Review & submit" })
          .click();
        await page.getByRole("button", { name: "Submit quote request" }).click();
        await expect(
          page.locator('[data-account-saved="true"]'),
        ).toBeVisible({ timeout: 20000 });
      } finally {
        await draftPreserveCtx.close();
      }

      // --- 3F. Password recovery end-to-end ---
      const resetCtx = await browser.newContext();
      try {
        const page = await resetCtx.newPage();
        await page.goto(`${proc2.url}/forgot-password`);
        await page.getByLabel("Email address").fill("alice@northline.example");
        await page.getByRole("button", { name: "Send reset link" }).click();
        await expect(page.getByRole("status")).toContainText(
          /password reset link/i,
          { timeout: 15000 },
        );

        const resetMail = await waitForTestEmail(
          sharedMailbox,
          (m) =>
            m.kind === "password_reset" &&
            m.to.toLowerCase() === "alice@northline.example",
        );
        const resetUrl = resetMail.meta?.actionUrl || resetMail.links[0];
        await page.goto(resetUrl);
        await page.waitForURL((u) => u.pathname === "/reset-password", {
          timeout: 15000,
        });
        await page
          .getByLabel("New password (minimum 8 characters)")
          .fill("AliceNewPass456!");
        await page.getByLabel("Confirm new password").fill("AliceNewPass456!");
        await page.getByRole("button", { name: "Update password" }).click();
        await expect(page.getByRole("status")).toContainText(
          /password has been updated/i,
          { timeout: 15000 },
        );

        await page.goto(`${proc2.url}/sign-in`);
        await page.getByLabel("Email address").fill("alice@northline.example");
        await page.getByLabel("Password").fill("AliceNewPass456!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");
        await expect(
          page.getByRole("link", { name: "My requests" }),
        ).toBeVisible();
      } finally {
        await resetCtx.close();
      }
    } finally {
      if (proc2) await proc2.stop();
      if (proc1) await proc1.stop();
      await fixture.stop();
      await storage.cleanup();
      await rm(sharedMailbox, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("4. Scoped customer AI history tool & same-company isolation + guest fallback + shared-device sign-out/switch isolation", async ({
    browser,
  }) => {
    test.setTimeout(240000);
    const storage = createIsolatedStorage();
    const fixture = await startFixtureServer(3341);
    const mailboxDir = join(tmpdir(), "quote-desk-ai-mail-" + randomUUID());
    let proc: ManagedProcess | null = null;

    try {
      proc = await startAppProcess({
        port: 3342,
        storage,
        fixtureUrl: fixture.url,
        mailboxDir,
        healthPath: "/",
      });

      // Create & verify two customers at the EXACT SAME COMPANY ("Northline Molding")
      await createAndVerifyCustomer(browser, proc.url, mailboxDir, {
        name: "Alice Molding",
        email: "alice-ai@northline.example",
        password: "AliceAiPass123!",
      });
      await createAndVerifyCustomer(browser, proc.url, mailboxDir, {
        name: "Bob Molding",
        email: "bob-ai@northline.example",
        password: "BobAiPass123!",
      });

      // Seed Customer A's request while signed in as A
      let refA = "";
      let quoteIdA = "";
      const seedCtxA = await browser.newContext();
      try {
        const page = await seedCtxA.newPage();
        await page.goto(`${proc.url}/sign-in`);
        await page.getByLabel("Email address").fill("alice-ai@northline.example");
        await page.getByLabel("Password").fill("AliceAiPass123!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");

        refA = await submitGuestRfqViaForm(page, proc.url, {
          description:
            "Two Watlow FIREROD cartridge heaters for Molding Press #1 (uncertain 240V).",
          manufacturer: "Watlow",
          machine: "Molding press",
          voltage: "240 V",
          voltageUncertain: true,
          quantity: 2,
          contactName: "Alice Molding",
          contactEmail: "alice-ai@northline.example",
          company: "Northline Molding",
        });
        await expect(
          page.locator('[data-account-saved="true"]'),
        ).toBeVisible({ timeout: 15000 });
        const savedHref = await page
          .locator('[data-account-saved="true"]')
          .getByRole("link", { name: "View saved request" })
          .getAttribute("href");
        quoteIdA = savedHref!.split("/").pop()!;
      } finally {
        await seedCtxA.close();
      }

      // Seed Customer B's distinct request at the SAME company while signed in as B
      let refB = "";
      const seedCtxB = await browser.newContext();
      try {
        const page = await seedCtxB.newPage();
        await page.goto(`${proc.url}/sign-in`);
        await page.getByLabel("Email address").fill("bob-ai@northline.example");
        await page.getByLabel("Password").fill("BobAiPass123!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");

        refB = await submitGuestRfqViaForm(page, proc.url, {
          description:
            "Three secret ceramic band heaters for Extruder Barrel B-99 (480V).",
          manufacturer: "Watlow",
          machine: "Extruder Barrel B-99",
          voltage: "480 V",
          quantity: 3,
          contactName: "Bob Molding",
          contactEmail: "bob-ai@northline.example",
          company: "Northline Molding",
        });
        await expect(
          page.locator('[data-account-saved="true"]'),
        ).toBeVisible({ timeout: 15000 });
      } finally {
        await seedCtxB.close();
      }

      // Owner adds private internal cost ($120), markup (25%), clarification note, and approves Quote A
      const ownerCookie = await getOwnerCookieHeader(proc.url);
      const desk1: Workspace = await (
        await fetch(`${proc.url}/api/desk`, { headers: { cookie: ownerCookie } })
      ).json();
      const qA = desk1.quotes.find((q) => q.id === quoteIdA)!;
      expect(qA).toBeDefined();

      const clarifyRes = await fetch(`${proc.url}/api/desk`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: proc.url,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          id: qA.id,
          rev: qA.rev,
          action: "clarify",
          body: "INTERNAL-OWNER-SECRET-NOTE-7788: Confirm 6 inch length.",
        }),
      });
      expect(clarifyRes.ok).toBe(true);
      const afterClarify = (await clarifyRes.json()) as { rev: number };

      const replyRes = await fetch(`${proc.url}/api/desk`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: proc.url,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          id: qA.id,
          rev: afterClarify.rev,
          action: "reply",
          text: "It was the 6-inch heater.",
        }),
      });
      expect(replyRes.ok).toBe(true);
      const afterReply = (await replyRes.json()) as { rev: number };

      const confirmRes = await fetch(`${proc.url}/api/desk`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: proc.url,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          id: qA.id,
          rev: afterReply.rev,
          action: "confirm",
          match: "catalog-G6A92-L12",
        }),
      });
      expect(confirmRes.ok).toBe(true);
      const afterConfirm = (await confirmRes.json()) as { rev: number };

      const costRes = await fetch(`${proc.url}/api/desk`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: proc.url,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          id: qA.id,
          rev: afterConfirm.rev,
          action: "cost",
          costCents: 12000,
          markup: 25,
        }),
      });
      expect(costRes.ok).toBe(true);

      // --- Part 4A & 5: Shared device browser context! Sign in as A, ask AI about molding press ---
      await resetFixtureStats(fixture.url);
      const sharedDeviceCtx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await sharedDeviceCtx.newPage();
        await page.goto(`${proc.url}/sign-in`);
        await page.getByLabel("Email address").fill("alice-ai@northline.example");
        await page.getByLabel("Password").fill("AliceAiPass123!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");

        // Ask the acceptance-scenario prompt!
        const promptText =
          "Can you quote me two more of the heaters from my molding press request?";
        await page.locator("#customer-rfq-input").fill(promptText);
        await page.getByRole("button", { name: "Send message" }).click();

        const assistantTurn = page
          .locator('[data-role="assistant-turn"]')
          .last();
        await expect(assistantTurn).toBeVisible({ timeout: 30000 });
        await waitForCustomerChatIdle(page, 30000);

        // Assert assistant cited A's reference, distinguished requested vs bought, preserved uncertainty, and provided a working link
        await expect(assistantTurn).toContainText(refA);
        await expect(assistantTurn).toContainText(/previously requested/i);
        await expect(assistantTurn).toContainText(/uncertain/i);
        await expect(assistantTurn).toContainText(/current-cost confirmation|current pricing/i);

        const sourceLink = assistantTurn
          .locator(`a[href="/my-requests/${quoteIdA}"]`)
          .first();
        await expect(sourceLink).toBeVisible();

        // Inspect outbound model fixture traffic:
        // 1) lookup_customer_requests tool WAS registered and ACTUALLY RAN!
        const statsA = await getFixtureStats(fixture.url);
        const sawHistoryToolRegistered = statsA.requests.some((r) =>
          r.tools?.includes("lookup_customer_requests"),
        );
        expect(sawHistoryToolRegistered).toBe(true);

        const allMessagesA = statsA.requests.flatMap((r) => r.messages);
        const sawHistoryToolCall = allMessagesA.some(
          (m) =>
            m.role === "assistant" &&
            m.tool_calls?.some(
              (tc) => tc.function?.name === "lookup_customer_requests",
            ),
        );
        expect(sawHistoryToolCall).toBe(true);

        const toolResultPayloads = allMessagesA
          .filter((m) => m.role === "tool")
          .map((m) => JSON.stringify(m.content));
        const historyToolResult = toolResultPayloads.find((p) =>
          p.includes(refA),
        );
        expect(historyToolResult).toBeTruthy();

        // 2) B's request AND owner-only fields MUST be completely absent from BOTH tool result and full model context!
        expect(historyToolResult).not.toContain("markup");
        expect(historyToolResult).not.toContain("costCents");
        expect(historyToolResult).not.toContain("priceCents");
        expect(historyToolResult).not.toContain("12000");
        expect(historyToolResult).not.toContain("INTERNAL-OWNER-SECRET-NOTE-7788");
        expect(historyToolResult).not.toContain(refB);
        expect(historyToolResult).not.toContain("Extruder Barrel B-99");

        const fullContextA = JSON.stringify(statsA.requests);
        expect(fullContextA).not.toContain(refB);
        expect(fullContextA).not.toContain("Extruder Barrel B-99");
        expect(fullContextA).not.toContain("bob-ai@northline.example");
        expect(fullContextA).not.toContain("INTERNAL-OWNER-SECRET-NOTE-7788");
        expect(fullContextA).not.toContain("12000");
        expect(fullContextA).not.toContain("15000");
        expect(fullContextA).not.toContain("costCents");
        expect(fullContextA).not.toContain("priceCents");
        expect(fullContextA).not.toContain("markupPercent");
        expect(fullContextA).not.toContain('"markup":');
        expect(fullContextA).not.toContain("NLM-1041");
        expect(fullContextA).not.toContain("NLM-1086");

        // Clicking the cited link opens A's saved request detail page!
        await sourceLink.click();
        await page.waitForURL(
          (u) => u.pathname === `/my-requests/${quoteIdA}`,
        );
        await expect(
          page.locator(`[data-saved-request-reference="${refA}"]`),
        ).toBeVisible();

        // --- Shared device: Sign out of A -> private history & chat wiped! ---
        await page.getByRole("button", { name: "Sign out" }).click();
        await page.waitForURL((u) => u.pathname === "/", { timeout: 15000 });
        await expect(
          page.locator('[data-role="assistant-turn"]'),
        ).toHaveCount(0);
        await expect(page.locator("body")).not.toContainText(refA);

        // Sign in as B on the SAME browser context!
        await page.getByRole("link", { name: "Sign in" }).click();
        await page.getByLabel("Email address").fill("bob-ai@northline.example");
        await page.getByLabel("Password").fill("BobAiPass123!");
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL((u) => u.pathname === "/");

        // A's chat history is NOT visible on `/`
        await expect(
          page.locator('[data-role="assistant-turn"]'),
        ).toHaveCount(0);
        await expect(page.locator("body")).not.toContainText(refA);

        // Visible navigation: B's `/my-requests` shows ONLY B's request, NEVER A's!
        await page.getByRole("link", { name: "My requests" }).click();
        await page.waitForURL((u) => u.pathname === "/my-requests");
        await expect(
          page.locator(`[data-request-reference="${refB}"]`),
        ).toBeVisible();
        await expect(
          page.locator(`[data-request-reference="${refA}"]`),
        ).toHaveCount(0);

        // Direct navigation to A's detail page is blocked
        await page.goto(`${proc.url}/my-requests/${quoteIdA}`);
        await expect(
          page.getByRole("heading", { name: "Request not found" }),
        ).toBeVisible();

        // Server-side API checks under B's browser cookies:
        const bListRes = await page.request.get(`${proc.url}/api/customer/requests`);
        expect(bListRes.ok()).toBe(true);
        const bList = (await bListRes.json()) as {
          requests: Array<{ reference: string; quoteId: string }>;
        };
        expect(bList.requests.map((r) => r.reference)).toEqual([refB]);

        const bDirectA = await page.request.get(
          `${proc.url}/api/customer/requests/${quoteIdA}`,
        );
        expect(bDirectA.status()).toBe(404);

        const bReceipt = await page.request.get(
          `${proc.url}/api/public/rfq/receipt`,
        );
        expect(bReceipt.status()).toBe(404);
      } finally {
        await sharedDeviceCtx.close();
      }

      // --- Part 4B: Run the exact same question as a GUEST -> history tool NOT registered, guest flow works ---
      await resetFixtureStats(fixture.url);
      const guestCtx = await browser.newContext({
        viewport: { width: 1360, height: 860 },
      });
      try {
        const page = await guestCtx.newPage();
        await page.goto(proc.url);
        await page
          .locator("#customer-rfq-input")
          .fill(
            "Can you quote me two more of the Watlow cartridge heaters from my molding press request last year?",
          );
        await page.getByRole("button", { name: "Send message" }).click();
        const guestReply = page.locator('[data-role="assistant-turn"]').last();
        await expect(guestReply).toBeVisible({ timeout: 30000 });
        await waitForCustomerChatIdle(page, 30000);

        const guestStats = await getFixtureStats(fixture.url);
        expect(guestStats.requests.length).toBeGreaterThan(0);
        expect(
          guestStats.requests.some((r) =>
            r.tools?.includes("lookup_customer_requests"),
          ),
        ).toBe(false);
        expect(JSON.stringify(guestStats.requests)).not.toContain(refA);
        expect(JSON.stringify(guestStats.requests)).not.toContain(refB);
        await expect(guestReply).toContainText(/team will check|cannot look up/i);
      } finally {
        await guestCtx.close();
      }
    } finally {
      if (proc) await proc.stop();
      await fixture.stop();
      await storage.cleanup();
      await rm(mailboxDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("5. First-time visitor never sees misleading 'Could not load earlier messages' on connect failure, no duplicate error banner, and returning visitor with history gets accurate restore copy", async ({
    browser,
  }) => {
    test.setTimeout(120000);
    const ctx = await browser.newContext({
      viewport: { width: 1360, height: 860 },
    });
    try {
      const page = await ctx.newPage();

      // 1) Simulate a connect failure on a brand-new first-time guest draft (zero prior messages)
      let blockConnect = true;
      await page.route("**/api/public/rfq/copilot/**", async (route) => {
        if (blockConnect && route.request().url().includes("/connect")) {
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({
              error: "Temporary connection error",
            }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto("/");
      const errorCard = page.locator(".history-error-stage");
      await expect(errorCard).toBeVisible({ timeout: 20000 });
      await expect(errorCard).toContainText(
        "The quote assistant couldn’t connect right now",
      );
      await expect(errorCard).not.toContainText(/earlier messages/i);
      // No duplicate top banner when the center stage already shows the connection error
      await expect(page.locator(".demo-error")).toHaveCount(0);

      // 2) Unblock connect and click Retry -> recovers cleanly into the welcome state
      blockConnect = false;
      await errorCard.getByRole("button", { name: "Retry" }).click();
      await expect(
        page.getByRole("heading", { name: "What can we help you quote?" }),
      ).toBeVisible({ timeout: 20000 });

      // 3) Send one real message so this draft genuinely HAS earlier messages
      await page
        .locator("#customer-rfq-input")
        .fill("Need two Watlow cartridge heaters for molding press.");
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(
        page.locator('[data-role="assistant-turn"]').last(),
      ).toBeVisible({ timeout: 30000 });
      await waitForCustomerChatIdle(page, 30000);

      // 4) Reload with connect blocked -> now it accurately says "Could not load earlier messages" with no duplicate banner
      blockConnect = true;
      await page.reload();
      await expect(errorCard).toBeVisible({ timeout: 20000 });
      await expect(errorCard).toContainText("Could not load earlier messages");
      await expect(page.locator(".demo-error")).toHaveCount(0);

      // 5) Retry with connect restored -> earlier messages come back cleanly
      blockConnect = false;
      await errorCard.getByRole("button", { name: "Retry" }).click();
      await expect(
        page.locator('[data-role="customer-turn"]').first(),
      ).toContainText("Watlow cartridge heaters", { timeout: 20000 });
    } finally {
      await ctx.close();
    }
  });
});
