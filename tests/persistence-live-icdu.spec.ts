import { test, expect, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import type { Quote } from "../lib/domain";
import {
  createIsolatedStorage,
  startAppProcess,
  type ManagedProcess,
} from "./helpers/app-process";
import { getOwnerCookieHeader, signInAsOwner } from "./helpers/auth";

const liveEnabled = process.env.QUOTE_LIVE_AI_TEST === "1";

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
  const cookie = await getOwnerCookieHeader(baseUrl);
  const res = await fetch(`${baseUrl}/api/desk`, {
    method: "POST",
    headers: {
      origin: baseUrl,
      cookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action: "create",
      channel: "Phone",
      quantity: fields.quantity ?? 2,
      files: [],
      ...fields,
    }),
  });
  expect(res.ok).toBe(true);
  return (await res.json()) as Quote;
}

async function openQuoteFromQueue(page: Page, baseUrl: string, title: string) {
  await signInAsOwner(page, { baseUrl });
  await page.getByRole("button", { name: "Quote queue", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(title) }).first().click();
  await expect(
    page
      .getByRole("complementary", { name: "Quote context" })
      .getByRole("heading", { name: title }),
  ).toBeVisible();
  await expect(page.locator(".studio-log")).toHaveAttribute(
    "data-history-state",
    /^(empty|loaded)$/,
    { timeout: 20000 },
  );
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
  await expect(nextTurn).toBeVisible({ timeout: 90000 });
  await expect(
    page.getByRole("button", { name: "Send message" }),
  ).toBeVisible({ timeout: 90000 });
  return nextTurn;
}

test.describe("Live ICDU restart-and-recall verification", () => {
  test.skip(
    !liveEnabled,
    "Set QUOTE_LIVE_AI_TEST=1 to run against the live Mac mini ICDU model.",
  );
  test.describe.configure({ timeout: 240000 });

  test("F. Live Mac mini ICDU recalls a fresh fictional nickname after full server restart", async ({
    browser,
  }) => {
    const storage = createIsolatedStorage();
    let procA: ManagedProcess | null = null;
    let procB: ManagedProcess | null = null;

    try {
      const code = randomBytes(2).toString("hex").toUpperCase();
      const nickname = `Silver Heron ${code}`;
      const quoteATitle = `Granite Kiln Heaters ${code}`;
      const quoteBTitle = `Harbor Press Heaters ${code}`;

      procA = await startAppProcess({
        port: 3194,
        storage,
        useLiveLlm: true,
      });

      const quoteA = await createQuote(procA.url, {
        title: quoteATitle,
        customer: "Granite Ceramics",
        email: "buyer@granite-ceramics.example",
        notes: "Need two 240V replacement cartridge heaters for kiln zone 3.",
      });
      await createQuote(procA.url, {
        title: quoteBTitle,
        customer: "Harbor Stamping",
        email: "ops@harbor-stamping.example",
        notes: "Need replacement cartridge heaters for press 6.",
      });
      expect(JSON.stringify(quoteA)).not.toContain(nickname);

      // Process A: Give the live model the fictional nickname strictly in chat.
      const ctxA = await browser.newContext();
      try {
        const pageA = await ctxA.newPage();
        await openQuoteFromQueue(pageA, procA.url, quoteATitle);
        const replyA = await sendChatMessage(
          pageA,
          `Please remember this for our chat only (no tool calls needed): the internal job nickname for this quote is ${nickname}. Just confirm briefly.`,
        );
        await expect(replyA).not.toBeEmpty();
      } finally {
        await ctxA.close();
      }

      // Terminate Process A completely and start Process B against the same storage.
      await procA.stop();
      procA = null;

      procB = await startAppProcess({
        port: 3195,
        storage,
        useLiveLlm: true,
      });

      const ctxB = await browser.newContext();
      try {
        const pageB = await ctxB.newPage();
        await openQuoteFromQueue(pageB, procB.url, quoteATitle);

        const chatB = pageB.getByRole("region", { name: "Quote conversation" });
        await expect(chatB.locator('[data-role="owner-turn"]')).toHaveCount(1);
        await expect(chatB.locator('[data-role="assistant-turn"]')).toHaveCount(
          1,
        );
        await expect(chatB.locator('[data-role="owner-turn"]').nth(0)).toContainText(
          nickname,
        );

        // Ask with zero hint — real Mac mini ICDU must recall the exact nickname!
        const recallTurn = await sendChatMessage(
          pageB,
          "What internal job nickname did I give you for this quote?",
        );
        await expect(recallTurn).toContainText(nickname);

        // Open a separate quote and verify the nickname is absent from its transcript.
        await openQuoteFromQueue(pageB, procB.url, quoteBTitle);
        await expect(pageB.locator(".studio-log")).toHaveAttribute(
          "data-history-state",
          "empty",
        );
        await expect(
          pageB.getByRole("region", { name: "Quote conversation" }),
        ).not.toContainText(nickname);
      } finally {
        await ctxB.close();
      }
    } finally {
      if (procA) await procA.stop();
      if (procB) await procB.stop();
      await storage.cleanup();
    }
  });
});
