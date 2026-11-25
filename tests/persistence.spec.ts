import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Workspace } from "../lib/client";
import { quoteNo, type Attachment, type Quote, type RecordItem } from "../lib/domain";
import {
  createIsolatedStorage,
  startAppProcess,
  startFixtureServer,
  type ManagedProcess,
} from "./helpers/app-process";
import { getOwnerCookieHeader, signInAsOwner } from "./helpers/auth";

const ownerCookieCache = new Map<string, string>();
async function ownerCookieFor(baseUrl: string): Promise<string> {
  const cached = ownerCookieCache.get(baseUrl);
  if (cached) return cached;
  const cookie = await getOwnerCookieHeader(baseUrl);
  ownerCookieCache.set(baseUrl, cookie);
  return cookie;
}
test.afterEach(() => {
  ownerCookieCache.clear();
});

type FixtureStats = {
  inferenceCalls: number;
  requests: Array<{
    timestamp: string;
    stream: boolean;
    messages: Array<{ role: string; content: unknown }>;
  }>;
};

async function getStats(fixtureUrl: string): Promise<FixtureStats> {
  const res = await fetch(`${fixtureUrl}/stats`);
  expect(res.ok).toBe(true);
  return (await res.json()) as FixtureStats;
}

async function resetStats(fixtureUrl: string): Promise<void> {
  const res = await fetch(`${fixtureUrl}/reset-stats`, { method: "POST" });
  expect(res.ok).toBe(true);
}

async function apiJson<T>(
  baseUrl: string,
  path: string,
  init?: RequestInit & { skipAuth?: boolean },
): Promise<{ status: number; ok: boolean; body: T }> {
  const cookie = init?.skipAuth ? "" : await ownerCookieFor(baseUrl);
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      origin: baseUrl,
      ...(cookie ? { cookie } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, ok: res.ok, body: body as T };
}

async function seedReviewedRecord(
  baseUrl: string,
  fields: {
    customer: string;
    manufacturer: string;
    part: string;
    description: string;
    machine: string;
    specs: string;
    reference: string;
    date: string;
    lastCents: number | null;
  },
): Promise<RecordItem> {
  const bytes = await readFile(
    join(process.cwd(), "public", "samples", "NLM-1041.pdf"),
  );
  const form = new FormData();
  form.append(
    "file",
    new Blob([bytes], { type: "application/pdf" }),
    `${fields.reference}.pdf`,
  );
  const cookie = await ownerCookieFor(baseUrl);
  const uploadRes = await fetch(`${baseUrl}/api/desk`, {
    method: "POST",
    headers: { origin: baseUrl, cookie },
    body: form,
  });
  expect(uploadRes.ok).toBe(true);
  const uploaded = (await uploadRes.json()) as Attachment;
  const fileId = uploaded.url.split("/").pop()!;

  const recRes = await apiJson<RecordItem>(baseUrl, "/api/desk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "record",
      ...fields,
      file: fileId,
    }),
  });
  expect(recRes.ok).toBe(true);
  return recRes.body;
}

async function createQuote(
  baseUrl: string,
  fields: {
    title: string;
    customer: string;
    email: string;
    notes: string;
    quantity?: number;
  },
): Promise<Quote> {
  const res = await apiJson<Quote>(baseUrl, "/api/desk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "create",
      channel: "Phone",
      quantity: fields.quantity ?? 2,
      files: [],
      ...fields,
    }),
  });
  expect(res.ok).toBe(true);
  return res.body;
}

async function openQuoteFromQueue(
  page: Page,
  baseUrl: string,
  matchPattern: string | RegExp,
  expectedHeading?: string,
) {
  await signInAsOwner(page, { baseUrl });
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
  await expect(
    page
      .getByRole("complementary", { name: "Quote context" })
      .getByRole("heading", {
        name:
          expectedHeading ??
          (typeof matchPattern === "string" ? matchPattern : undefined),
      }),
  ).toBeVisible();
  // Wait for history connect to settle (loaded or empty, never stuck loading).
  await expect(page.locator(".studio-log")).toHaveAttribute(
    "data-history-state",
    /^(empty|loaded)$/,
    { timeout: 20000 },
  );
}

function quoteCode(q: Quote): string {
  return quoteNo(q);
}

async function sendChatMessage(page: Page, text: string) {
  const chat = page.getByRole("region", { name: "Quote conversation" });
  const priorAssistants = await chat
    .locator('[data-role="assistant-turn"]')
    .count();
  await page.locator("#copilot-input").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  const nextTurn = chat
    .locator('[data-role="assistant-turn"]')
    .nth(priorAssistants);
  await expect(nextTurn).toBeVisible({ timeout: 30000 });
  // Wait for streaming/run to finish (Send button returns instead of Stop button).
  await expect(
    page.getByRole("button", { name: "Send message" }),
  ).toBeVisible({ timeout: 30000 });
  return nextTurn;
}

function uniqueNickname() {
  const code = randomBytes(2).toString("hex").toUpperCase();
  return `Copper Finch ${code}`;
}

test.describe("Durable per-quote chat history (fixture)", () => {
  test.describe.configure({ mode: "serial", timeout: 180000 });

  test("A–E. Restart recovery across two separate app processes, zero inference on reopen, stateless model recall, and cross-quote isolation", async ({
    browser,
  }) => {
    const storage = createIsolatedStorage();
    let fixture: ManagedProcess | null = null;
    let procA: ManagedProcess | null = null;
    let procB: ManagedProcess | null = null;

    try {
      fixture = await startFixtureServer(3198);
      const nickname = uniqueNickname();
      const suffix = nickname.split(" ").pop()!;
      const quoteATitle = `Alder Press 9 Heaters ${suffix}`;
      const quoteBTitle = `Birch Sealer Bar Heaters ${suffix}`;

      // Step A: Start Process A, create two fictional quotes (nickname absent from all quote metadata).
      procA = await startAppProcess({
        port: 3191,
        storage,
        fixtureUrl: fixture.url,
      });

      const quoteA = await createQuote(procA.url, {
        title: quoteATitle,
        customer: "Alder Precision Thermal",
        email: "buyer@alder-precision.example",
        notes: "Need two 240V Watlow cartridge heaters for press 9.",
      });
      const quoteB = await createQuote(procA.url, {
        title: quoteBTitle,
        customer: "Birch Valley Packaging",
        email: "ops@birch-valley.example",
        notes: "Need replacement cartridge heaters for sealer bar 2.",
      });

      // Confirm nickname does not exist in quote title, notes, or customer fields.
      expect(JSON.stringify(quoteA)).not.toContain(nickname);
      expect(JSON.stringify(quoteB)).not.toContain(nickname);

      const contextA = await browser.newContext();
      try {
        const pageA = await contextA.newPage();
        await openQuoteFromQueue(pageA, procA.url, quoteATitle);
        const ownerMsg = `For our internal tracking, the internal job nickname for this quote is ${nickname}.`;
        const replyA = await sendChatMessage(pageA, ownerMsg);
        await expect(replyA).toContainText(
          "noted that internal job nickname",
        );
      } finally {
        await contextA.close();
      }

      // Step B: Terminate Process A completely and start Process B against the same database.
      await procA.stop();
      procA = null;
      await resetStats(fixture.url);

      procB = await startAppProcess({
        port: 3192,
        storage,
        fixtureUrl: fixture.url,
      });

      // Reopen in a fresh browser context from the queue.
      const contextB = await browser.newContext();
      try {
        const pageB = await contextB.newPage();
        await openQuoteFromQueue(pageB, procB.url, quoteATitle);

        // Step C: Verify original turns appear exactly once and in order, with ZERO inference calls on reopen.
        const chatB = pageB.getByRole("region", { name: "Quote conversation" });
        const ownerTurns = chatB.locator('[data-role="owner-turn"]');
        const assistantTurns = chatB.locator('[data-role="assistant-turn"]');
        await expect(ownerTurns).toHaveCount(1);
        await expect(assistantTurns).toHaveCount(1);
        await expect(ownerTurns.nth(0)).toContainText(nickname);
        await expect(assistantTurns.nth(0)).toContainText(
          "noted that internal job nickname",
        );

        const statsAfterReopen = await getStats(fixture.url);
        expect(statsAfterReopen.inferenceCalls).toBe(0);

        // Step D: Ask for the nickname with zero hint; verify stateless fixture finds it in outbound history.
        const recallTurn = await sendChatMessage(
          pageB,
          "What internal job nickname did I give you for this quote?",
        );
        await expect(recallTurn).toContainText(nickname);
        await expect(ownerTurns).toHaveCount(2);
        await expect(assistantTurns).toHaveCount(2);

        const statsAfterRecall = await getStats(fixture.url);
        expect(statsAfterRecall.inferenceCalls).toBe(1);
        const recallReq = statsAfterRecall.requests[0];
        const earlierUserMessages = recallReq.messages.filter(
          (m) => m.role === "user",
        );
        expect(
          earlierUserMessages.some((m) =>
            JSON.stringify(m.content).includes(nickname),
          ),
        ).toBe(true);
        // Confirm nickname was NOT injected into system prompt.
        const systemMessages = recallReq.messages.filter(
          (m) => m.role === "system",
        );
        expect(
          systemMessages.some((m) =>
            JSON.stringify(m.content).includes(nickname),
          ),
        ).toBe(false);

        // Step E: Open a different quote and verify complete isolation in UI and outbound model context.
        await resetStats(fixture.url);
        await openQuoteFromQueue(pageB, procB.url, quoteBTitle);
        const chatOther = pageB.getByRole("region", {
          name: "Quote conversation",
        });
        await expect(pageB.locator(".studio-log")).toHaveAttribute(
          "data-history-state",
          "empty",
        );
        await expect(chatOther).not.toContainText(nickname);
        expect((await getStats(fixture.url)).inferenceCalls).toBe(0);

        const otherReply = await sendChatMessage(
          pageB,
          "What internal job nickname did I give you for this quote?",
        );
        await expect(otherReply).toContainText(
          "have not given me an internal job nickname",
        );
        await expect(otherReply).not.toContainText(nickname);

        const otherStats = await getStats(fixture.url);
        expect(otherStats.inferenceCalls).toBe(1);
        expect(JSON.stringify(otherStats.requests[0].messages)).not.toContain(
          nickname,
        );
      } finally {
        await contextB.close();
      }
    } finally {
      if (procA) await procA.stop();
      if (procB) await procB.stop();
      if (fixture) await fixture.stop();
      await storage.cleanup();
    }
  });

  test("Workflow regressions: cited search & comparison snapshot, completed & declined approvals, and stale pending approval across restart", async ({
    browser,
  }) => {
    const storage = createIsolatedStorage();
    let fixture: ManagedProcess | null = null;
    let procA: ManagedProcess | null = null;
    let procB: ManagedProcess | null = null;

    try {
      fixture = await startFixtureServer(3198);
      const tag = randomBytes(2).toString("hex").toUpperCase();

      procA = await startAppProcess({
        port: 3191,
        storage,
        fixtureUrl: fixture.url,
      });

      // --- Scenario 1 setup: Cited search + compare_parts evidence preservation after shortlist changes ---
      const cedarCustomer = `Cedar Ridge Plastics ${tag}`;
      const crp201 = await seedReviewedRecord(procA.url, {
        customer: cedarCustomer,
        manufacturer: "Watlow",
        part: "G6A92-L12",
        description: "Watlow FIREROD cartridge heater",
        machine: "Extruder 1",
        specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
        reference: `CRP-201-${tag}`,
        date: "2025-05-10",
        lastCents: 17100,
      });
      const crp202 = await seedReviewedRecord(procA.url, {
        customer: cedarCustomer,
        manufacturer: "Watlow",
        part: "G6A92-L12",
        description: "Watlow FIREROD cartridge heater",
        machine: "Extruder 1",
        specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
        reference: `CRP-202-${tag}`,
        date: "2025-02-04",
        lastCents: 16400,
      });
      const evidenceQuote = await createQuote(procA.url, {
        title: `Cedar Evidence Quote ${tag}`,
        customer: cedarCustomer,
        email: "ops@cedar.example",
        notes: "Need two Watlow cartridge heaters for Extruder 1 (240V).",
      });

      // --- Scenario 2 setup: Declined then Confirmed part approval ---
      const approvalSampleRes = await apiJson<Quote>(procA.url, "/api/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sample" }),
      });
      expect(approvalSampleRes.ok).toBe(true);
      const approvalQuote = approvalSampleRes.body;
      const clarifyApproval = await apiJson<Quote>(procA.url, "/api/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: approvalQuote.id,
          rev: approvalQuote.rev,
          action: "clarify",
        }),
      });
      expect(clarifyApproval.ok).toBe(true);
      const reply1 = await apiJson<Quote>(procA.url, "/api/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: approvalQuote.id,
          rev: clarifyApproval.body.rev,
          action: "reply",
          text: "It is the 6 in long one (G6A92-L12).",
        }),
      });
      expect(reply1.ok).toBe(true);

      // --- Scenario 3 setup: Pending approval made stale by later customer correction ---
      const staleSampleRes = await apiJson<Quote>(procA.url, "/api/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sample" }),
      });
      expect(staleSampleRes.ok).toBe(true);
      const staleQuote = staleSampleRes.body;
      const clarifyStale = await apiJson<Quote>(procA.url, "/api/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: staleQuote.id,
          rev: staleQuote.rev,
          action: "clarify",
        }),
      });
      expect(clarifyStale.ok).toBe(true);
      const staleReply1 = await apiJson<Quote>(procA.url, "/api/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: staleQuote.id,
          rev: clarifyStale.body.rev,
          action: "reply",
          text: "Measured 6 in long (G6A92-L12).",
        }),
      });
      expect(staleReply1.ok).toBe(true);

      const ctxA = await browser.newContext();
      try {
        const pageA = await ctxA.newPage();

        // 1. Run compare_parts and search_quote_sources on Cedar quote.
        await openQuoteFromQueue(pageA, procA.url, evidenceQuote.title);
        const compareTurn = await sendChatMessage(
          pageA,
          "Compare the candidate parts using their original sources.",
        );
        await expect(compareTurn).toContainText(`CRP-201-${tag}`);
        await expect(compareTurn).toContainText("$171.00");

        const searchTurn = await sendChatMessage(
          pageA,
          "Search prior orders for G6A92-L12",
        );
        await expect(searchTurn).toContainText(`CRP-201-${tag}`);
        await expect(searchTurn).toContainText(`CRP-202-${tag}`);
        await expect(searchTurn).toContainText("$164.00");

        // Now mutate the shortlist by adding a newer order CRP-299 at $199.00.
        await seedReviewedRecord(procA.url, {
          customer: cedarCustomer,
          manufacturer: "Watlow",
          part: "G6A92-L12",
          description: "Watlow FIREROD cartridge heater",
          machine: "Extruder 1",
          specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
          reference: `CRP-299-${tag}`,
          date: "2026-01-15",
          lastCents: 19900,
        });

        // 2. Run review_part on approval sample quote: Decline first, then Confirm on second prompt.
        await openQuoteFromQueue(
          pageA,
          procA.url,
          quoteCode(approvalQuote),
          approvalQuote.title,
        );
        await pageA
          .locator("#copilot-input")
          .fill(
            "Use review_part to show the owner matchId=history-NLM-1086",
          );
        await pageA.getByRole("button", { name: "Send message" }).click();
        const declineBtn = pageA.getByRole("button", { name: "Decline" });
        await expect(declineBtn).toBeVisible({ timeout: 30000 });
        await declineBtn.click();
        await expect(
          pageA.locator('[data-approval-state="declined"]').first(),
        ).toBeVisible({ timeout: 20000 });
        await expect(
          pageA.getByRole("button", { name: "Send message" }),
        ).toBeVisible({ timeout: 30000 });

        await pageA
          .locator("#copilot-input")
          .fill(
            "Use review_part to show the owner matchId=history-NLM-1086",
          );
        await pageA.getByRole("button", { name: "Send message" }).click();
        const confirmBtn = pageA.getByRole("button", {
          name: "Confirm this part",
        });
        await expect(confirmBtn).toBeVisible({ timeout: 30000 });
        await confirmBtn.click();
        await expect(
          pageA.locator('[data-approval-state="confirmed"]').first(),
        ).toBeVisible({ timeout: 20000 });
        await expect(pageA.locator(".lineitem")).toContainText("G6A92-L12");
        await expect(
          pageA.getByRole("button", { name: "Send message" }),
        ).toBeVisible({ timeout: 30000 });

        // 3. Run pending review_part on stale sample quote and test stale-click revalidation + post-restart staleness.
        await openQuoteFromQueue(
          pageA,
          procA.url,
          quoteCode(staleQuote),
          staleQuote.title,
        );
        await pageA
          .locator("#copilot-input")
          .fill(
            "Use review_part to show the owner matchId=history-NLM-1086",
          );
        await pageA.getByRole("button", { name: "Send message" }).click();
        const stalePendingConfirm = pageA.getByRole("button", {
          name: "Confirm this part",
        });
        await expect(stalePendingConfirm).toBeVisible({ timeout: 30000 });
        // Give the server run a moment to finish persisting the pending tool call turn.
        await pageA.waitForTimeout(500);

        // Customer sends a correction in the background BEFORE the owner clicks Confirm!
        const correction = await apiJson<Quote>(procA.url, "/api/desk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: staleQuote.id,
            rev: staleReply1.body.rev,
            action: "reply",
            text: "Correction: we re-measured and actually need the 4-inch heater G4A87-L12 instead.",
          }),
        });
        expect(correction.ok).toBe(true);

        // Clicking Confirm on the now-stale card must be rejected by server revalidation!
        await stalePendingConfirm.click();
        await expect(
          pageA
            .locator(
              '[data-approval-state="pending"], [data-approval-state="stale"]',
            )
            .first(),
        ).toBeVisible();
        const deskMid = (
          await apiJson<Workspace>(procA.url, "/api/desk")
        ).body;
        const spruceMid = deskMid.quotes.find((q) => q.id === staleQuote.id)!;
        expect(spruceMid.confirmed).toBeNull();
      } finally {
        await ctxA.close();
      }

      // Capture exact quote states BEFORE restart.
      const deskBefore = (
        await apiJson<Workspace>(procA.url, "/api/desk")
      ).body;
      const snap = (id: string) => {
        const q = deskBefore.quotes.find((v) => v.id === id)!;
        return {
          rev: q.rev,
          confirmed: q.confirmed,
          costCents: q.costCents,
          priceCents: q.priceCents,
          deliveryCount: q.delivery ? 1 : 0,
        };
      };
      const beforeEvidence = snap(evidenceQuote.id);
      const beforeApproval = snap(approvalQuote.id);
      const beforeStale = snap(staleQuote.id);
      expect(beforeApproval.confirmed?.part).toBe("G6A92-L12");
      expect(beforeStale.confirmed).toBeNull();

      // Terminate Process A and start Process B.
      await procA.stop();
      procA = null;
      await resetStats(fixture.url);

      procB = await startAppProcess({
        port: 3192,
        storage,
        fixtureUrl: fixture.url,
      });

      const ctxB = await browser.newContext();
      try {
        const pageB = await ctxB.newPage();

        // Reopen Cedar quote: verify historical compare & search evidence intact despite new CRP-299 in shortlist.
        await openQuoteFromQueue(pageB, procB.url, evidenceQuote.title);
        const sidebarB = pageB.getByRole("complementary", {
          name: "Quote context",
        });
        // Current sidebar shortlist now shows the newer CRP-299!
        await expect(sidebarB).toContainText(`CRP-299-${tag}`);

        // Meanwhile, the historical compare_parts snapshot STILL shows CRP-201 & $171.00 (not CRP-299)!
        const compareBox = pageB.locator('[data-compare-snapshot="true"]').first();
        await expect(compareBox).toBeVisible();
        await expect(compareBox).toContainText(`CRP-201-${tag}`);
        await expect(compareBox).toContainText("$171.00");
        await expect(
          compareBox.getByRole("link", { name: new RegExp(`CRP-201-${tag}`) }),
        ).toHaveAttribute("href", crp201.original.url);
        await expect(compareBox).not.toContainText(`CRP-299-${tag}`);

        // And the historical search_quote_sources card STILL shows CRP-201 ($171.00) and CRP-202 ($164.00) with original links!
        const searchBox = pageB.locator('[data-search-status="matches"]').first();
        await expect(searchBox).toBeVisible();
        await expect(
          searchBox.getByRole("link", { name: new RegExp(`CRP-201-${tag}`) }),
        ).toHaveAttribute("href", crp201.original.url);
        await expect(
          searchBox.getByRole("link", { name: new RegExp(`CRP-202-${tag}`) }),
        ).toHaveAttribute("href", crp202.original.url);
        await expect(searchBox).toContainText("$171.00");
        await expect(searchBox).toContainText("$164.00");

        // Reopen approval sample quote: declined and confirmed approval cards render read-only with no action buttons.
        await openQuoteFromQueue(
          pageB,
          procB.url,
          quoteCode(approvalQuote),
          approvalQuote.title,
        );
        const declinedCard = pageB.locator('[data-approval-state="declined"]');
        const confirmedCard = pageB.locator('[data-approval-state="confirmed"]');
        await expect(declinedCard).toHaveCount(1);
        await expect(confirmedCard).toHaveCount(1);
        await expect(declinedCard).toContainText("Review declined");
        await expect(confirmedCard).toContainText("Owner confirmed G6A92-L12.");
        await expect(
          pageB.getByRole("button", { name: "Confirm this part" }),
        ).toHaveCount(0);
        await expect(
          pageB.getByRole("button", { name: "Decline" }),
        ).toHaveCount(0);

        // Reopen stale sample quote: pending approval made stale by customer correction has NO Confirm button.
        await openQuoteFromQueue(
          pageB,
          procB.url,
          quoteCode(staleQuote),
          staleQuote.title,
        );
        const staleCard = pageB.locator('[data-approval-state="stale"]').first();
        await expect(staleCard).toBeVisible();
        await expect(staleCard).toContainText("G4A87-L12");
        await expect(staleCard).toContainText("G6A92-L12");
        await expect(
          pageB.getByRole("button", { name: "Confirm this part" }),
        ).toHaveCount(0);

        // Zero inference calls across ALL three reopens!
        expect((await getStats(fixture.url)).inferenceCalls).toBe(0);

        // Quote rev, confirmed part, pricing, and draft count are strictly unchanged after reopening!
        const deskAfter = (
          await apiJson<Workspace>(procB.url, "/api/desk")
        ).body;
        const snapAfter = (id: string) => {
          const q = deskAfter.quotes.find((v) => v.id === id)!;
          return {
            rev: q.rev,
            confirmed: q.confirmed,
            costCents: q.costCents,
            priceCents: q.priceCents,
            deliveryCount: q.delivery ? 1 : 0,
          };
        };
        expect(snapAfter(evidenceQuote.id)).toEqual(beforeEvidence);
        expect(snapAfter(approvalQuote.id)).toEqual(beforeApproval);
        expect(snapAfter(staleQuote.id)).toEqual(beforeStale);
      } finally {
        await ctxB.close();
      }
    } finally {
      if (procA) await procA.stop();
      if (procB) await procB.stop();
      if (fixture) await fixture.stop();
      await storage.cleanup();
    }
  });

  test("Two tabs, refreshes without duplication, hosted storage 503 enforcement, and preserved unsent draft", async ({
    browser,
  }) => {
    const storage = createIsolatedStorage();
    let fixture: ManagedProcess | null = null;
    let procMain: ManagedProcess | null = null;
    let procBrokenHosted: ManagedProcess | null = null;

    try {
      fixture = await startFixtureServer(3198);
      const tag = randomBytes(2).toString("hex").toUpperCase();

      procMain = await startAppProcess({
        port: 3191,
        storage,
        fixtureUrl: fixture.url,
      });

      const quote = await createQuote(procMain.url, {
        title: `Two-Tab Durability Quote ${tag}`,
        customer: "Willow Industrial",
        email: "ops@willow.example",
        notes: "Need two cartridge heaters for curing oven.",
      });

      const ctx = await browser.newContext();
      try {
        const tab1 = await ctx.newPage();
        const tab2 = await ctx.newPage();

        await openQuoteFromQueue(tab1, procMain.url, quote.title);
        await openQuoteFromQueue(tab2, procMain.url, quote.title);

        // Turn 1 in Tab 1
        await sendChatMessage(tab1, "Note for this quote: Alpha turn from tab 1");
        // Reload Tab 2 -> sees Turn 1 once
        await openQuoteFromQueue(tab2, procMain.url, quote.title);
        await expect(tab2.locator('[data-role="owner-turn"]')).toHaveCount(1);
        await expect(tab2.locator('[data-role="assistant-turn"]')).toHaveCount(
          1,
        );

        // Turn 2 in Tab 2
        await sendChatMessage(tab2, "Note for this quote: Beta turn from tab 2");

        // Reload Tab 1 -> sees BOTH turns in exact order, no duplicates, no lost turns
        await openQuoteFromQueue(tab1, procMain.url, quote.title);
        const ownerTurns = tab1.locator('[data-role="owner-turn"]');
        const assistantTurns = tab1.locator('[data-role="assistant-turn"]');
        await expect(ownerTurns).toHaveCount(2);
        await expect(assistantTurns).toHaveCount(2);
        await expect(ownerTurns.nth(0)).toContainText("Alpha turn from tab 1");
        await expect(ownerTurns.nth(1)).toContainText("Beta turn from tab 2");

        // Simulate hosted storage outage on connect (HTTP 503):
        // UI must distinguish "history could not load" from "no conversation yet" and preserve unsent draft.
        let failConnect = true;
        await tab1.route("**/api/copilotkit/agent/default/connect", async (route) => {
          if (failConnect) {
            await route.fulfill({
              status: 503,
              contentType: "application/json",
              body: JSON.stringify({
                error:
                  "Hosted conversation storage is unavailable. Configure DATABASE_URL or POSTGRES_URL.",
              }),
            });
          } else {
            await route.continue();
          }
        });

        await tab1.reload();
        await tab1
          .getByRole("button", { name: "Quote queue", exact: true })
          .click();
        await tab1
          .getByRole("button", { name: new RegExp(quote.title) })
          .first()
          .click();

        await expect(tab1.locator(".studio-log")).toHaveAttribute(
          "data-history-state",
          "error",
          { timeout: 20000 },
        );
        await expect(tab1.locator(".history-error-stage")).toContainText(
          "Conversation history could not be loaded",
        );

        // Type an unsent draft message and try sending while storage is down -> must be preserved!
        const unsentDraft = `Unsent message during outage ${tag}`;
        await tab1.locator("#copilot-input").fill(unsentDraft);
        await tab1.getByRole("button", { name: "Send message" }).click();
        await expect(tab1.locator("#copilot-input")).toHaveValue(unsentDraft);

        // Storage recovers -> click Retry loading history -> history restores AND unsent draft stays intact!
        failConnect = false;
        await tab1
          .getByRole("button", { name: "Retry loading history" })
          .click();
        await expect(tab1.locator(".studio-log")).toHaveAttribute(
          "data-history-state",
          "loaded",
          { timeout: 20000 },
        );
        await expect(tab1.locator('[data-role="owner-turn"]')).toHaveCount(2);
        await expect(tab1.locator("#copilot-input")).toHaveValue(unsentDraft);
      } finally {
        await ctx.close();
      }

      // Server-side hosted storage enforcement: VERCEL=1 with no DATABASE_URL/POSTGRES_URL MUST return 503, never fallback.
      procBrokenHosted = await startAppProcess({
        port: 3193,
        fixtureUrl: fixture.url,
        provisionOwner: false,
        extraEnv: {
          VERCEL: "1",
          DATABASE_URL: "",
          POSTGRES_URL: "",
        },
        healthPath: "/",
      });

      const desk503 = await apiJson<{ error: string }>(
        procBrokenHosted.url,
        "/api/desk",
        { skipAuth: true },
      );
      expect(desk503.status).toBe(503);
      expect(desk503.body.error).toMatch(/DATABASE_URL|POSTGRES_URL/i);

      const connect503 = await apiJson<{ error: string }>(
        procBrokenHosted.url,
        "/api/copilotkit/agent/default/connect",
        {
          method: "POST",
          skipAuth: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ threadId: quote.id }),
        },
      );
      expect(connect503.status).toBe(503);
      expect(connect503.body.error).toMatch(/DATABASE_URL|POSTGRES_URL/i);
    } finally {
      if (procMain) await procMain.stop();
      if (procBrokenHosted) await procBrokenHosted.stop();
      if (fixture) await fixture.stop();
      await storage.cleanup();
    }
  });
});
