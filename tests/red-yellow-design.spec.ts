import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "../lib/client";
import { quoteNo, type Quote } from "../lib/domain";
import { signInAsOwner, signInOwnerApi } from "./helpers/auth";

test.beforeEach(async ({ request }) => {
  await signInOwnerApi(request);
});

const FIXTURE_URL = "http://127.0.0.1:3188";
const SCREENSHOT_DIR = join(process.cwd(), "test-results", "palette-screenshots");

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

async function getFixtureStats(): Promise<{ inferenceCalls: number }> {
  const res = await fetch(`${FIXTURE_URL}/stats`);
  expect(res.ok).toBe(true);
  return (await res.json()) as { inferenceCalls: number };
}

async function createSampleQuote(request: APIRequestContext): Promise<Quote> {
  const res = await request.post("/api/desk", { data: { action: "sample" } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as Quote;
}

async function openQuoteFromQueue(
  page: Page,
  matchPattern: string | RegExp,
  expectedTitle?: string,
) {
  await signInAsOwner(page);
  await page.getByRole("button", { name: "Quote queue", exact: true }).click();
  await page
    .getByRole("button", {
      name:
        typeof matchPattern === "string"
          ? new RegExp(matchPattern)
          : matchPattern,
    })
    .first()
    .click();
  await expect(page.locator(".studio-log")).toHaveAttribute(
    "data-history-state",
    /^(empty|loaded)$/,
    { timeout: 20000 },
  );
  if (expectedTitle) {
    const isMobile = (page.viewportSize()?.width ?? 1280) <= 720;
    if (isMobile) {
      await expect(page.locator(".context-strip")).toContainText(expectedTitle);
    } else {
      await expect(
        page
          .getByRole("complementary", { name: "Quote context" })
          .getByRole("heading", { name: expectedTitle }),
      ).toBeVisible();
    }
  }
}

test.describe("Red-and-yellow Quote Desk palette, motion cues, and layouts", () => {
  test.beforeAll(async () => {
    await mkdir(SCREENSHOT_DIR, { recursive: true });
  });

  test.afterEach(async () => {
    await fixtureConfig(0).catch(() => {});
  });

  test("1. Desktop, 390x844 mobile, and 320px narrow layouts with empty-state SourceCards preview and zero AI call", async ({
    browser,
    request,
  }) => {
    await resetFixtureStats();
    const sample = await createSampleQuote(request);
    const code = quoteNo(sample);

    // Also create a single-match phone quote to verify .source-pair.single full-width preview.
    const singleMatchRes = await request.post("/api/desk", {
      data: {
        action: "create",
        channel: "Phone",
        customer: "Solitary Thermal Co",
        email: "ops@solitary.example",
        title: "Single-Match Cartridge Preview",
        notes: "Need a 240V Watlow cartridge heater G6A92-L12.",
        quantity: 2,
        files: [],
      },
    });
    expect(singleMatchRes.ok()).toBeTruthy();

    // --- Desktop (1440 x 900) ---
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    try {
      const page = await desktopCtx.newPage();
      await openQuoteFromQueue(page, code, sample.title);

      // Verify palette tokens applied on desktop sidebar & primary action.
      const palette = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const primaryBtn = document.querySelector(".primary-quick");
        const sidebar = document.querySelector(".dossier");
        const log = document.querySelector(".studio-log");
        return {
          red: root.getPropertyValue("--red").trim().toLowerCase(),
          graphite: root.getPropertyValue("--graphite").trim().toLowerCase(),
          brass: root.getPropertyValue("--brass").trim().toLowerCase(),
          paper: root.getPropertyValue("--paper").trim().toLowerCase(),
          primaryBg: primaryBtn ? getComputedStyle(primaryBtn).backgroundColor : "",
          sidebarColor: sidebar ? getComputedStyle(sidebar).color : "",
          logBg: log ? getComputedStyle(log).backgroundColor : "",
        };
      });
      expect(palette.red).toBe("#922c37");
      expect(palette.graphite).toBe("#252427");
      expect(palette.brass).toBe("#eac25c");
      expect(palette.paper).toBe("#faf9f6");
      expect(palette.primaryBg).toBe("rgb(146, 44, 55)");
      expect(palette.sidebarColor).toBe("rgb(249, 247, 241)");
      expect(palette.logBg).toBe("rgb(250, 249, 246)");

      // Empty-state workspace preview (outside transcript turns).
      await expect(page.locator(".studio-log")).toHaveAttribute(
        "data-history-state",
        "empty",
      );
      await expect(page.locator('[data-role="owner-turn"]')).toHaveCount(0);
      await expect(page.locator('[data-role="assistant-turn"]')).toHaveCount(0);

      const previewCards = page.locator(".empty-stage .source-plate");
      await expect(previewCards).toHaveCount(2);
      await expect(page.locator(".empty-stage")).toContainText("4 in");
      await expect(page.locator(".empty-stage")).toContainText("6 in");
      await expect(page.locator(".empty-stage")).toContainText("G4A87-L12");
      await expect(page.locator(".empty-stage")).toContainText("G6A92-L12");
      await expect(page.locator(".empty-stage")).toContainText("$165.00");
      await expect(page.locator(".empty-stage")).toContainText("$180.00");
      await expect(
        page.locator(".empty-stage").getByRole("link", { name: /NLM-1041/ }),
      ).toHaveAttribute("href", "/samples/NLM-1041.pdf");
      await expect(
        page.locator(".empty-stage").getByRole("link", { name: /NLM-1086/ }),
      ).toHaveAttribute("href", "/samples/NLM-1086.pdf");

      // Opening a quote must trigger ZERO inference calls and leave composer idle.
      expect((await getFixtureStats()).inferenceCalls).toBe(0);
      await expect(page.locator(".compose-box")).toHaveAttribute(
        "data-responding",
        "false",
      );
      await expect(page.locator(".response-beam")).toHaveCount(0);

      // Keyboard focus on source link & composer.
      await previewCards.first().focus();
      await expect(previewCards.first()).toBeFocused();
      await page.locator("#copilot-input").focus();
      await expect(page.locator("#copilot-input")).toBeFocused();

      await page.screenshot({
        path: join(SCREENSHOT_DIR, "desktop-workbench.png"),
        fullPage: false,
      });

      // Verify single-match empty preview uses full-width .source-pair.single.
      await openQuoteFromQueue(page, "Single-Match Cartridge Preview");
      await expect(page.locator(".empty-stage .source-pair.single")).toBeVisible();
      await expect(page.locator(".empty-stage .source-plate")).toHaveCount(1);
    } finally {
      await desktopCtx.close();
    }

    // --- Phone (390 x 844) ---
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    try {
      const page = await mobileCtx.newPage();
      await openQuoteFromQueue(page, code, sample.title);

      const strip = page.locator(".context-strip");
      await expect(strip).toBeVisible();
      await expect(strip).toContainText(sample.title);
      await expect(strip).toContainText(sample.customer);
      await expect(strip).toContainText(code);
      await expect(strip).toContainText("Qty 2");

      // Verify no horizontal overflow at 390x844.
      const overflow390 = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(overflow390).toBe(true);

      // Verify the 2 empty-stage cards are side by side.
      const cards = page.locator(".empty-stage .source-plate");
      await expect(cards).toHaveCount(2);
      const box0 = await cards.nth(0).boundingBox();
      const box1 = await cards.nth(1).boundingBox();
      expect(box0).not.toBeNull();
      expect(box1).not.toBeNull();
      expect(Math.abs(box0!.y - box1!.y)).toBeLessThanOrEqual(4);
      expect(box1!.x).toBeGreaterThan(box0!.x + box0!.width - 2);

      // Verify both lengths, historical prices, and order links on phone.
      await expect(page.locator(".empty-stage")).toContainText("4 in");
      await expect(page.locator(".empty-stage")).toContainText("6 in");
      await expect(page.locator(".empty-stage")).toContainText("$165.00");
      await expect(page.locator(".empty-stage")).toContainText("$180.00");
      await expect(
        page.locator(".empty-stage").getByRole("link", { name: /NLM-1041/ }),
      ).toHaveAttribute("href", "/samples/NLM-1041.pdf");
      await expect(
        page.locator(".empty-stage").getByRole("link", { name: /NLM-1086/ }),
      ).toHaveAttribute("href", "/samples/NLM-1086.pdf");

      await page.screenshot({
        path: join(SCREENSHOT_DIR, "mobile-390-workbench.png"),
        fullPage: false,
      });

      // Verify Details button is keyboard-focusable and opens full context dialog.
      const detailsBtn = page.getByRole("button", {
        name: "Open quote context",
      });
      await detailsBtn.focus();
      await expect(detailsBtn).toBeFocused();
      await detailsBtn.click();
      const dialog = page.getByRole("dialog", { name: "Quote context" });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(sample.customer);
      await expect(dialog).toContainText("NLM-1041");
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).not.toBeVisible();
    } finally {
      await mobileCtx.close();
    }

    // --- Narrow (<340px container width: 320 x 844 viewport) ---
    const narrowCtx = await browser.newContext({
      viewport: { width: 320, height: 844 },
    });
    try {
      const page = await narrowCtx.newPage();
      await openQuoteFromQueue(page, code, sample.title);

      const cards = page.locator(".empty-stage .source-plate");
      await expect(cards).toHaveCount(2);
      const box0 = await cards.nth(0).boundingBox();
      const box1 = await cards.nth(1).boundingBox();
      expect(box0).not.toBeNull();
      expect(box1).not.toBeNull();
      // Stacked vertically below 340px container width.
      expect(box1!.y).toBeGreaterThanOrEqual(box0!.y + box0!.height - 1);

      const overflow320 = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(overflow320).toBe(true);
    } finally {
      await narrowCtx.close();
    }
  });

  test("2. Composer Border Beam during Compare the matches, Stop response, and idle on history reopen", async ({
    page,
    request,
  }) => {
    const sample = await createSampleQuote(request);
    const code = quoteNo(sample);
    await openQuoteFromQueue(page, code, sample.title);

    // Slow down fixture stream so we can deterministically inspect the active beam.
    await fixtureConfig(1200);

    await page.getByRole("button", { name: "Compare the matches" }).click();

    // During run: composer shows beam, Responding… status, and Stop response button.
    const compose = page.locator(".compose-box");
    const beam = page.locator(".response-beam");
    const status = page.locator('.compose-caption [role="status"]');
    await expect(compose).toHaveAttribute("data-responding", "true", {
      timeout: 15000,
    });
    await expect(beam).toBeVisible();
    await expect(beam).toHaveAttribute("aria-hidden", "true");
    await expect(beam).toHaveCSS("pointer-events", "none");
    await expect(status).toContainText("Responding…");
    await expect(
      page.getByRole("button", { name: "Stop response" }),
    ).toBeVisible();

    // Textarea remains interactive while running.
    await page.locator("#copilot-input").focus();
    await expect(page.locator("#copilot-input")).toBeFocused();

    // After run completes: beam & Responding… disappear, comparison cards remain quiet (no shine).
    await expect(compose).toHaveAttribute("data-responding", "false", {
      timeout: 30000,
    });
    await expect(beam).toHaveCount(0);
    await expect(status).not.toContainText("Responding…");
    await expect(
      page.locator('[data-role="assistant-turn"] .source-plate'),
    ).toHaveCount(2);
    await expect(page.locator(".approval-shine")).toHaveCount(0);

    // Exercise Stop response during an active run.
    await fixtureConfig(2500);
    await page.locator("#copilot-input").fill("Note for this quote: Testing stop response");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(compose).toHaveAttribute("data-responding", "true", {
      timeout: 15000,
    });
    await expect(beam).toBeVisible();
    await page.getByRole("button", { name: "Stop response" }).click();
    await expect(compose).toHaveAttribute("data-responding", "false", {
      timeout: 15000,
    });
    await expect(beam).toHaveCount(0);
    await expect(status).not.toContainText("Responding…");

    // Reopen the quote and verify history restoration alone does NOT show the beam or call the model.
    await resetFixtureStats();
    await openQuoteFromQueue(page, code, sample.title);
    await expect(page.locator(".studio-log")).toHaveAttribute(
      "data-history-state",
      "loaded",
    );
    await expect(compose).toHaveAttribute("data-responding", "false");
    await expect(beam).toHaveCount(0);
    await expect(status).not.toContainText("Responding…");
    expect((await getFixtureStats()).inferenceCalls).toBe(0);
  });

  test("3. Watlow workflow: Yes 240 V unresolved, 6-inch single-pass Shine Border, Decline, Confirm, read-only reopen, and Stale approval", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const sample = await createSampleQuote(request);
    const code = quoteNo(sample);

    // Draft clarification & reply "Yes, 240 V" -> must remain unresolved.
    const clarified: Quote = await (
      await request.post("/api/desk", {
        data: { id: sample.id, rev: sample.rev, action: "clarify" },
      })
    ).json();
    const sharedVoltReply: Quote = await (
      await request.post("/api/desk", {
        data: {
          id: clarified.id,
          rev: clarified.rev,
          action: "reply",
          text: "Yes, 240 V",
        },
      })
    ).json();
    expect(sharedVoltReply.confirmed).toBeNull();

    await openQuoteFromQueue(page, code, sample.title);
    await expect(
      page.getByRole("button", { name: "Review the customer’s choice" }),
    ).toHaveCount(0);

    // Now customer specifies the 6-inch heater -> "Review the customer’s choice" unlocks.
    const resolvedReplyRes = await request.post("/api/desk", {
      data: {
        id: sharedVoltReply.id,
        rev: sharedVoltReply.rev,
        action: "reply",
        text: "It was the 6-inch heater.",
      },
    });
    expect(resolvedReplyRes.ok()).toBeTruthy();

    await openQuoteFromQueue(page, code, sample.title);
    await page
      .getByRole("button", { name: "Review the customer’s choice" })
      .click();

    const pendingCard = page
      .locator('[data-approval-state="pending"]')
      .first();
    await expect(pendingCard).toBeVisible({ timeout: 30000 });
    await expect(pendingCard).toHaveCSS(
      "background-color",
      "rgb(255, 252, 243)",
    );
    await expect(pendingCard).toHaveCSS(
      "border-color",
      "rgb(186, 161, 106)",
    );

    // Inspect ShineBorder computed style (single iteration, 5s, ~85% opacity, aria-hidden, pointer-events: none).
    const shine = pendingCard.locator(".approval-shine");
    await expect(shine).toHaveCount(1);
    await expect(shine).toHaveAttribute("aria-hidden", "true");
    const shineStyle = await shine.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        iterationCount: cs.animationIterationCount,
        duration: cs.animationDuration,
        opacity: Number(cs.opacity),
        pointerEvents: cs.pointerEvents,
      };
    });
    expect(shineStyle.iterationCount).toBe("1");
    expect(shineStyle.duration).toBe("5s");
    expect(shineStyle.opacity).toBeCloseTo(0.85, 2);
    expect(shineStyle.pointerEvents).toBe("none");

    // Capture desktop approval screenshot while actionable approval card is visible.
    await page.screenshot({
      path: join(SCREENSHOT_DIR, "desktop-pending-approval.png"),
      fullPage: false,
    });

    // Verify keyboard focus on Confirm and Decline buttons.
    const confirmBtn = pendingCard.getByRole("button", {
      name: "Confirm this part",
    });
    const declineBtn = pendingCard.getByRole("button", { name: "Decline" });
    await confirmBtn.focus();
    await expect(confirmBtn).toBeFocused();
    await declineBtn.focus();
    await expect(declineBtn).toBeFocused();

    // Decline first -> card becomes read-only with no shine and no action buttons.
    await declineBtn.click();
    const declinedCard = page
      .locator('[data-approval-state="declined"]')
      .first();
    await expect(declinedCard).toBeVisible({ timeout: 20000 });
    await expect(declinedCard.locator(".approval-shine")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Send message" }),
    ).toBeVisible({ timeout: 30000 });

    // Trigger approval again and Confirm -> G6A92-L12 confirmed, qty 2, blank new price.
    await page
      .getByRole("button", { name: "Review the customer’s choice" })
      .click();
    const secondPending = page
      .locator('[data-approval-state="pending"]')
      .first();
    await expect(secondPending).toBeVisible({ timeout: 30000 });
    await expect(secondPending.locator(".approval-shine")).toHaveCount(1);
    await secondPending
      .getByRole("button", { name: "Confirm this part" })
      .click();
    await expect(
      page.locator('[data-approval-state="confirmed"]').first(),
    ).toBeVisible({ timeout: 20000 });
    await expect(
      page.getByRole("button", { name: "Send message" }),
    ).toBeVisible({ timeout: 30000 });

    // Reopen the quote: verify qty 2, blank new price, read-only approvals, NO shine replayed.
    await resetFixtureStats();
    await openQuoteFromQueue(page, code, sample.title);
    await expect(page.locator('[data-approval-state="declined"]')).toHaveCount(
      1,
    );
    await expect(page.locator('[data-approval-state="confirmed"]')).toHaveCount(
      1,
    );
    await expect(page.locator(".approval-shine")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Confirm this part" }),
    ).toHaveCount(0);
    expect((await getFixtureStats()).inferenceCalls).toBe(0);

    const desk: Workspace = await (await request.get("/api/desk")).json();
    const confirmedQuote = desk.quotes.find((q) => q.id === sample.id)!;
    expect(confirmedQuote.confirmed?.part).toBe("G6A92-L12");
    expect(confirmedQuote.quantity).toBe(2);
    expect(confirmedQuote.priceCents).toBeNull();

    // --- Stale approval state (later customer correction) ---
    const staleBase = await createSampleQuote(request);
    const staleClarified: Quote = await (
      await request.post("/api/desk", {
        data: { id: staleBase.id, rev: staleBase.rev, action: "clarify" },
      })
    ).json();
    const staleSix: Quote = await (
      await request.post("/api/desk", {
        data: {
          id: staleClarified.id,
          rev: staleClarified.rev,
          action: "reply",
          text: "It was the 6-inch heater.",
        },
      })
    ).json();

    await openQuoteFromQueue(page, quoteNo(staleBase), staleBase.title);
    await page
      .getByRole("button", { name: "Review the customer’s choice" })
      .click();
    await expect(
      page.locator('[data-approval-state="pending"]').first(),
    ).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(400);

    // Customer corrects to 4-inch heater -> reopen shows stale card with NO shine and NO Confirm button.
    const corrected = await request.post("/api/desk", {
      data: {
        id: staleSix.id,
        rev: staleSix.rev,
        action: "reply",
        text: "Correction: we measured again and need the 4-inch heater G4A87-L12 instead.",
      },
    });
    expect(corrected.ok()).toBeTruthy();

    await openQuoteFromQueue(page, quoteNo(staleBase), staleBase.title);
    const staleCard = page.locator('[data-approval-state="stale"]').first();
    await expect(staleCard).toBeVisible();
    await expect(staleCard.locator(".approval-shine")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Confirm this part" }),
    ).toHaveCount(0);
  });

  test("4. Reduced motion skips beam and hides shine while keeping static cues and controls working", async ({
    browser,
    request,
  }) => {
    const sample = await createSampleQuote(request);
    const clarified: Quote = await (
      await request.post("/api/desk", {
        data: { id: sample.id, rev: sample.rev, action: "clarify" },
      })
    ).json();
    const resolved = await request.post("/api/desk", {
      data: {
        id: clarified.id,
        rev: clarified.rev,
        action: "reply",
        text: "It was the 6-inch heater.",
      },
    });
    expect(resolved.ok()).toBeTruthy();

    const reducedCtx = await browser.newContext({
      viewport: { width: 1280, height: 840 },
      reducedMotion: "reduce",
    });
    try {
      const page = await reducedCtx.newPage();
      await openQuoteFromQueue(page, quoteNo(sample), sample.title);

      await fixtureConfig(1200);
      await page
        .getByRole("button", { name: "Review the customer’s choice" })
        .click();

      // While running under reduced motion: static responding border + "Responding…" + Stop button, NO beam.
      const compose = page.locator(".compose-box");
      await expect(compose).toHaveAttribute("data-responding", "true", {
        timeout: 15000,
      });
      await expect(compose).toHaveCSS("border-color", "rgb(165, 142, 120)");
      await expect(
        page.locator('.compose-caption [role="status"]'),
      ).toContainText("Responding…");
      await expect(
        page.getByRole("button", { name: "Stop response" }),
      ).toBeVisible();
      await expect(page.locator(".response-beam")).toHaveCount(0);

      // Pending approval under reduced motion: steady gold outline + working Confirm/Decline, NO visible shine.
      const pendingCard = page
        .locator('[data-approval-state="pending"]')
        .first();
      await expect(pendingCard).toBeVisible({ timeout: 30000 });
      await expect(pendingCard).toHaveCSS(
        "background-color",
        "rgb(255, 252, 243)",
      );
      await expect(pendingCard).toHaveCSS(
        "border-color",
        "rgb(186, 161, 106)",
      );
      await expect(pendingCard.locator(".approval-shine")).toHaveCount(0);

      // Confirm button works cleanly under reduced motion.
      await pendingCard
        .getByRole("button", { name: "Confirm this part" })
        .click();
      await expect(
        page.locator('[data-approval-state="confirmed"]').first(),
      ).toBeVisible({ timeout: 20000 });
      await expect(page.locator(".lineitem")).toContainText("G6A92-L12");
    } finally {
      await reducedCtx.close();
    }
  });
});
