import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "../lib/client";
import { matchesFor, type Attachment, type Quote, type RecordItem } from "../lib/domain";
import { signInAsOwner, signInOwnerApi } from "./helpers/auth";

test.describe("Live ICDU source-backed search", () => {
  test.skip(
    process.env.QUOTE_LIVE_AI_TEST !== "1",
    "Runs only when QUOTE_LIVE_AI_TEST=1 against the configured ICDU server.",
  );

  test("5. Live ICDU invokes search_quote_sources and cites a fictional seeded order in the new assistant turn", async ({
    page,
    request,
  }) => {
    test.setTimeout(150000);
    await signInOwnerApi(request);

    const samplePdf = await readFile(
      join(process.cwd(), "public", "samples", "NLM-1041.pdf"),
    );

    async function seedFictionalRecord(fields: {
      customer: string;
      manufacturer: string;
      part: string;
      description: string;
      machine: string;
      specs: string;
      reference: string;
      date: string;
      lastCents: number | null;
    }): Promise<RecordItem> {
      const uploadRes = await request.post("/api/desk", {
        multipart: {
          file: {
            name: fields.reference + ".pdf",
            mimeType: "application/pdf",
            buffer: samplePdf,
          },
        },
      });
      expect(uploadRes.ok()).toBeTruthy();
      const uploaded = (await uploadRes.json()) as Attachment;
      const recRes = await request.post("/api/desk", {
        data: {
          action: "record",
          ...fields,
          file: uploaded.url.split("/").pop()!,
        },
      });
      expect(recRes.ok()).toBeTruthy();
      return (await recRes.json()) as RecordItem;
    }

    // Seed two fictional Redwood Plastics orders for the same part so RWP-4812
    // is NOT present in the initial candidate shortlist (matchesFor keeps only the newest).
    await seedFictionalRecord({
      customer: "Redwood Plastics",
      manufacturer: "Watlow",
      part: "G6A92-L12",
      description: "Watlow FIREROD cartridge heater",
      machine: "Molding press 5",
      specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
      reference: "RWP-5010",
      date: "2025-11-15",
      lastCents: 18400,
    });
    const hiddenOrder = await seedFictionalRecord({
      customer: "Redwood Plastics",
      manufacturer: "Watlow",
      part: "G6A92-L12",
      description: "Watlow FIREROD cartridge heater",
      machine: "Molding press 5",
      specs: "6 in long · 240 V · 250 W · 0.375 in dia.",
      reference: "RWP-4812",
      date: "2025-02-19",
      lastCents: 17100,
    });

    const createRes = await request.post("/api/desk", {
      data: {
        action: "create",
        channel: "Phone",
        title: "Redwood Press 5 Heaters",
        customer: "Redwood Plastics",
        email: "purchasing@redwood-fictional.example",
        notes:
          "Can you quote two Watlow cartridge heaters for molding press 5? I think they were 240V.",
        quantity: 2,
        files: [],
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const quote = (await createRes.json()) as Quote;

    const beforeDesk: Workspace = await (await request.get("/api/desk")).json();
    const initial = matchesFor(quote, beforeDesk.records);
    expect(initial.some((m) => m.source === "RWP-4812")).toBe(false);

    await signInAsOwner(page);
    await page.getByRole("button", { name: "Quote queue", exact: true }).click();
    await page.getByRole("button", { name: /Redwood Press 5 Heaters/ }).click();

    const sidebar = page.getByRole("complementary", { name: "Quote context" });
    await expect(
      sidebar.getByRole("heading", { name: "Redwood Press 5 Heaters" }),
    ).toBeVisible();
    await expect(sidebar).not.toContainText("RWP-4812");

    const chat = page.getByRole("region", { name: "Quote conversation" });
    await page
      .locator("#copilot-input")
      .fill(
        "Did we sell Redwood Plastics another Watlow cartridge heater for this press? Search our prior orders.",
      );
    await page.getByRole("button", { name: "Send message" }).click();

    const assistantTurn = chat.locator('[data-role="assistant-turn"]').last();
    await expect(assistantTurn).toBeVisible({ timeout: 90000 });

    const rwpCard = assistantTurn
      .locator("article.search-hit")
      .filter({ hasText: "RWP-4812" });
    await expect(rwpCard).toBeVisible({ timeout: 90000 });
    await expect(
      rwpCard.getByRole("link", { name: /RWP-4812/ }),
    ).toHaveAttribute("href", hiddenOrder.original.url);
    await expect(rwpCard).toContainText("$171.00");

    // Verify read-only invariant after live ICDU search.
    const afterDesk: Workspace = await (await request.get("/api/desk")).json();
    const afterQuote = afterDesk.quotes.find((q) => q.id === quote.id)!;
    expect(afterQuote.rev).toBe(quote.rev);
    expect(afterQuote.confirmed).toBeNull();
    expect(afterQuote.costCents).toBeNull();
    expect(afterQuote.priceCents).toBeNull();
    expect(afterQuote.approved).toBeNull();
  });
});
