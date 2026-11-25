import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import type { Workspace } from "../lib/client";
import {
  confirmationDecision,
  matchesFor,
  type Quote,
} from "../lib/domain";
import { fetchThreadReplies } from "../lib/outlook-replies";
import { signInAsOwner, signInOwnerApi } from "./helpers/auth";

test.beforeEach(async ({ request }) => {
  await signInOwnerApi(request);
});

test("Outlook sample to approved PDF draft, with clarification and explicit price review", async ({
  page,
  request,
}, info) => {
  await signInAsOwner(page);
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
  await signInAsOwner(page);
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
  await signInAsOwner(page);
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

  // Direct API request to confirm the wrong candidate (G4A87-L12) with the
  // latest revision must return 409 and leave the quote and revision untouched.
  const wrongConfirm = await request.post("/api/desk", {
    data: {
      id: selected.id,
      rev: selected.rev,
      action: "confirm",
      match: "history-NLM-1041",
    },
  });
  expect(wrongConfirm.status()).toBe(409);
  const wrongPayload = await wrongConfirm.json();
  expect(wrongPayload.error).toContain("G6A92-L12");
  expect(wrongPayload.error).toContain("G4A87-L12");
  const reloaded: Workspace = await (await request.get("/api/desk")).json();
  const unchanged = reloaded.quotes.find((q) => q.id === selected.id)!;
  expect(unchanged.rev).toBe(selected.rev);
  expect(unchanged.confirmed).toBeNull();
  expect(unchanged.priceCents).toBeNull();

  // Manual source review shows both original orders, disables G4A87-L12, and
  // enables only G6A92-L12.
  await signInAsOwner(page);
  await expect(
    page
      .getByRole("complementary", { name: "Quote context" })
      .getByText("It was the 6-inch heater", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("complementary", { name: "Quote context" })
    .getByRole("button", { name: "Review", exact: true })
    .click();
  const reviewDialog = page.getByRole("dialog", {
    name: "Review product matches",
  });
  await expect(
    reviewDialog.getByRole("link", { name: /NLM-1041/ }),
  ).toHaveAttribute("href", "/samples/NLM-1041.pdf");
  await expect(
    reviewDialog.getByRole("link", { name: /NLM-1086/ }),
  ).toHaveAttribute("href", "/samples/NLM-1086.pdf");
  await expect(
    reviewDialog.getByRole("button", { name: "Confirm G4A87-L12" }),
  ).toBeDisabled();
  await expect(
    reviewDialog.getByRole("button", { name: "Confirm G6A92-L12" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Close dialog" }).click();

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

test("later corrections override earlier replies for both lengths and explicit part numbers", async ({
  page,
  request,
}) => {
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
  async function sendReply(quote: Quote, text: string) {
    const res = await request.post("/api/desk", {
      data: { id: quote.id, rev: quote.rev, action: "reply", text },
    });
    expect(res.ok()).toBeTruthy();
    return (await res.json()) as Quote;
  }

  for (const [firstReply, correctionReply] of [
    ["The 4-inch heater", "Correction, the 6-inch heater"],
    ["G4A87-L12", "Correction, G6A92-L12"],
  ] as const) {
    let q = await clarifiedSample();
    q = await sendReply(q, firstReply);
    q = await sendReply(q, correctionReply);
    expect(q.confirmed).toBeNull();

    // Wrong candidate must be rejected with 409 without mutating rev.
    const denied = await request.post("/api/desk", {
      data: {
        id: q.id,
        rev: q.rev,
        action: "confirm",
        match: "history-NLM-1041",
      },
    });
    expect(denied.status()).toBe(409);
    const desk: Workspace = await (await request.get("/api/desk")).json();
    const fresh = desk.quotes.find((v) => v.id === q.id)!;
    expect(fresh.rev).toBe(q.rev);
    expect(fresh.confirmed).toBeNull();

    // Manual source review keeps both original orders inspectable and enables only G6A92-L12.
    await signInAsOwner(page);
    await page
      .getByRole("complementary", { name: "Quote context" })
      .getByRole("button", { name: "Review", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Review product matches" });
    await expect(dialog).toContainText(firstReply);
    await expect(dialog).toContainText(correctionReply);
    await expect(
      dialog.getByRole("link", { name: /NLM-1041/ }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("link", { name: /NLM-1086/ }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Confirm G4A87-L12" }),
    ).toBeDisabled();
    await expect(
      dialog.getByRole("button", { name: "Confirm G6A92-L12" }),
    ).toBeEnabled();
    await dialog.getByRole("button", { name: "Confirm G6A92-L12" }).click();
    await expect(page.locator(".lineitem")).toContainText("G6A92-L12");
    await expect(page.locator(".lineitem")).toContainText("Qty 2");
    await expect(page.locator(".lineitem")).toContainText("Unit price —");
  }

  // Phone intake with no prior customer orders uses the exact same resolution rules,
  // including a later explicit correction overriding an earlier reply or tentative intake.
  const phoneQuote: Quote = await (
    await request.post("/api/desk", {
      data: {
        action: "create",
        channel: "Phone",
        title: "Press 3 heaters",
        customer: "Acme Plastics",
        email: "buyer@acmeplastics.example",
        notes: "Need two 240V Watlow cartridge heaters for press 3.",
        quantity: 2,
        files: [],
      },
    })
  ).json();
  const phoneDesk: Workspace = await (await request.get("/api/desk")).json();
  const phoneWithCorrection: Quote = {
    ...phoneQuote,
    replies: [
      { id: "p1", text: "The 4-inch heater" },
      { id: "p2", text: "Correction, the 6-inch heater" },
    ],
  };
  const phoneMatches = matchesFor(phoneWithCorrection, phoneDesk.records);
  expect(phoneMatches.map((m) => m.part).sort()).toEqual([
    "G4A87-L12",
    "G6A92-L12",
  ]);
  const phoneDecision = confirmationDecision(phoneWithCorrection, phoneMatches);
  expect(phoneDecision.needsClarification).toBe(false);
  expect(phoneDecision.resolvedPart).toBe("G6A92-L12");
  expect(phoneDecision.eligibleMatchIds).toEqual(["catalog-G6A92-L12"]);

  // A tentative intake mention of G4A87-L12 is overridden by a later correction to G6A92-L12.
  const tentativeNorthline: Quote = {
    ...phoneDesk.quotes.find((v) => v.sample)!,
    notes: "I think we bought G4A87-L12 for the molding press last year.",
    replies: [{ id: "r-corr", text: "Correction, it was the 6-inch heater" }],
  };
  const tentativeMatches = matchesFor(tentativeNorthline, phoneDesk.records);
  expect(tentativeMatches.map((m) => m.part).sort()).toEqual([
    "G4A87-L12",
    "G6A92-L12",
  ]);
  const tentativeDecision = confirmationDecision(
    tentativeNorthline,
    tentativeMatches,
  );
  expect(tentativeDecision.resolvedPart).toBe("G6A92-L12");
  expect(tentativeDecision.eligibleMatchIds).toEqual(["history-NLM-1086"]);
});

test("Graph uniqueBody, quoted-text fallbacks, acknowledgments, withdrawals, and legacy replies", async ({
  page,
  request,
}) => {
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

  // 1. Mocked Microsoft Graph threadReplies: requests uniqueBody, preserves
  //    chronological ordering, filters out sender/timestamp/draft noise, retains
  //    full body, and uses authored uniqueBody for resolution.
  const fullBodyWithQuote =
    "The 6-inch one.\n\nOn Tue, Nov 24, 2026, Heaters & Controls Company wrote:\n> Was it the 4-inch or the 6-inch heater?";
  const requestedPaths: string[] = [];
  const mockedReplies = await fetchThreadReplies(
    {
      sourceId: "orig-1",
      conversationId: "conv-1",
      email: "purchasing@northline.example",
    },
    async (path) => {
      requestedPaths.push(path);
      if (path.startsWith("messages/orig-1")) {
        return { receivedDateTime: "2026-11-24T10:00:00Z" };
      }
      return {
        value: [
          {
            id: "orig-1",
            receivedDateTime: "2026-11-24T10:00:00Z",
            from: {
              emailAddress: { address: "purchasing@northline.example" },
            },
            body: { content: "Original request" },
          },
          {
            id: "our-clarification",
            receivedDateTime: "2026-11-24T10:05:00Z",
            from: { emailAddress: { address: "sales@heaters.example" } },
            body: { content: "Was it the 4-inch or the 6-inch heater?" },
          },
          {
            id: "reply-later-ack",
            receivedDateTime: "2026-11-24T10:20:00Z",
            from: {
              emailAddress: { address: "purchasing@northline.example" },
            },
            body: { content: "Thanks" },
            uniqueBody: { content: "Thanks" },
          },
          {
            id: "reply-choice",
            receivedDateTime: "2026-11-24T10:15:00Z",
            from: {
              emailAddress: { address: "purchasing@northline.example" },
            },
            body: { content: fullBodyWithQuote },
            uniqueBody: { content: "The 6-inch one" },
          },
          {
            id: "draft-ignore",
            isDraft: true,
            receivedDateTime: "2026-11-24T10:25:00Z",
            from: {
              emailAddress: { address: "purchasing@northline.example" },
            },
            body: { content: "4-inch draft" },
          },
        ],
      };
    },
  );
  expect(requestedPaths.some((p) => p.includes("uniqueBody"))).toBe(true);
  expect(mockedReplies).toHaveLength(2);
  expect(mockedReplies[0].id).toBe("reply-choice");
  expect(mockedReplies[0].text).toBe(fullBodyWithQuote);
  expect(mockedReplies[0].authoredText).toBe("The 6-inch one");
  expect(mockedReplies[1].id).toBe("reply-later-ack");

  // Push the mocked Graph reply + later "Thanks" acknowledgment through the real API & UI.
  let graphQuote = await clarifiedSample();
  graphQuote = await (
    await request.post("/api/desk", {
      data: {
        id: graphQuote.id,
        rev: graphQuote.rev,
        action: "reply",
        text: mockedReplies[0].text,
        authoredText: mockedReplies[0].authoredText,
      },
    })
  ).json();
  graphQuote = await (
    await request.post("/api/desk", {
      data: {
        id: graphQuote.id,
        rev: graphQuote.rev,
        action: "reply",
        text: mockedReplies[1].text,
        authoredText: mockedReplies[1].authoredText,
      },
    })
  ).json();

  // Wrong part is rejected with 409; full original body is preserved for owner inspection.
  expect(
    (
      await request.post("/api/desk", {
        data: {
          id: graphQuote.id,
          rev: graphQuote.rev,
          action: "confirm",
          match: "history-NLM-1041",
        },
      })
    ).status(),
  ).toBe(409);

  await signInAsOwner(page);
  await page
    .getByRole("complementary", { name: "Quote context" })
    .getByRole("button", { name: "Customer request" })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Was it the 4-inch or the 6-inch heater?",
  );
  await page.getByRole("button", { name: "Close dialog" }).click();

  await page
    .getByRole("complementary", { name: "Quote context" })
    .getByRole("button", { name: "Review", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Confirm G4A87-L12" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Confirm G6A92-L12" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Confirm G6A92-L12" }).click();
  await expect(page.locator(".lineitem")).toContainText("G6A92-L12");

  // 2. Recognizable quoted-text fallback when uniqueBody is absent (legacy {id, text}).
  let fallbackQuote = await clarifiedSample();
  fallbackQuote = await (
    await request.post("/api/desk", {
      data: {
        id: fallbackQuote.id,
        rev: fallbackQuote.rev,
        action: "reply",
        text: fullBodyWithQuote,
      },
    })
  ).json();
  expect(
    (
      await request.post("/api/desk", {
        data: {
          id: fallbackQuote.id,
          rev: fallbackQuote.rev,
          action: "confirm",
          match: "history-NLM-1041",
        },
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await request.post("/api/desk", {
        data: {
          id: fallbackQuote.id,
          rev: fallbackQuote.rev,
          action: "confirm",
          match: "history-NLM-1086",
        },
      })
    ).ok(),
  ).toBeTruthy();

  // 3. Quoted part number inside quoted history must NOT make that candidate confirmable.
  let quotedPartQuote = await clarifiedSample();
  quotedPartQuote = await (
    await request.post("/api/desk", {
      data: {
        id: quotedPartQuote.id,
        rev: quotedPartQuote.rev,
        action: "reply",
        text: "Yes, 240 V\n\nOn Tue, Nov 24, 2026, Heaters & Controls wrote:\n> Did you mean G4A87-L12?",
      },
    })
  ).json();
  for (const match of ["history-NLM-1041", "history-NLM-1086"]) {
    expect(
      (
        await request.post("/api/desk", {
          data: {
            id: quotedPartQuote.id,
            rev: quotedPartQuote.rev,
            action: "confirm",
            match,
          },
        })
      ).status(),
    ).toBe(409);
  }

  // 4. Ambiguous fallback (unmarked quoted question without recognizable quote markers) stays pending.
  let ambiguousFallback = await clarifiedSample();
  ambiguousFallback = await (
    await request.post("/api/desk", {
      data: {
        id: ambiguousFallback.id,
        rev: ambiguousFallback.rev,
        action: "reply",
        text: "The 6-inch one. Was it the 4-inch or the 6-inch heater?",
      },
    })
  ).json();
  for (const match of ["history-NLM-1041", "history-NLM-1086"]) {
    expect(
      (
        await request.post("/api/desk", {
          data: {
            id: ambiguousFallback.id,
            rev: ambiguousFallback.rev,
            action: "confirm",
            match,
          },
        })
      ).status(),
    ).toBe(409);
  }

  // 5. Reply mentioning both lengths without choosing stays pending.
  let bothLengths = await clarifiedSample();
  bothLengths = await (
    await request.post("/api/desk", {
      data: {
        id: bothLengths.id,
        rev: bothLengths.rev,
        action: "reply",
        text: "We use both the 4-inch and 6-inch heaters on that press.",
      },
    })
  ).json();
  for (const match of ["history-NLM-1041", "history-NLM-1086"]) {
    expect(
      (
        await request.post("/api/desk", {
          data: {
            id: bothLengths.id,
            rev: bothLengths.rev,
            action: "confirm",
            match,
          },
        })
      ).status(),
    ).toBe(409);
  }

  // 6. Later withdrawal ("Actually, I’m not sure which length") reopens ambiguity
  //    while preserving all original correspondence.
  let withdrawn = await clarifiedSample();
  withdrawn = await (
    await request.post("/api/desk", {
      data: {
        id: withdrawn.id,
        rev: withdrawn.rev,
        action: "reply",
        text: "It was the 6-inch heater",
      },
    })
  ).json();
  withdrawn = await (
    await request.post("/api/desk", {
      data: {
        id: withdrawn.id,
        rev: withdrawn.rev,
        action: "reply",
        text: "Actually, I’m not sure which length",
      },
    })
  ).json();
  for (const match of ["history-NLM-1041", "history-NLM-1086"]) {
    expect(
      (
        await request.post("/api/desk", {
          data: {
            id: withdrawn.id,
            rev: withdrawn.rev,
            action: "confirm",
            match,
          },
        })
      ).status(),
    ).toBe(409);
  }
  await signInAsOwner(page);
  await page
    .getByRole("complementary", { name: "Quote context" })
    .getByRole("button", { name: "Review", exact: true })
    .click();
  const withdrawnDialog = page.getByRole("dialog", {
    name: "Review product matches",
  });
  await expect(withdrawnDialog).toContainText("It was the 6-inch heater");
  await expect(withdrawnDialog).toContainText(
    "Actually, I’m not sure which length",
  );
  await expect(
    withdrawnDialog.getByRole("button", { name: "Confirm G4A87-L12" }),
  ).toBeDisabled();
  await expect(
    withdrawnDialog.getByRole("button", { name: "Confirm G6A92-L12" }),
  ).toBeDisabled();

  // 7. Legacy stored {id, text} reply object (no authoredText) + domain parity check.
  const desk: Workspace = await (await request.get("/api/desk")).json();
  const legacyQuote: Quote = {
    ...withdrawn,
    replies: [
      {
        id: "legacy-1",
        text: "It was the 6-inch heater\n\n-----Original Message-----\nWas it the 4-inch or the 6-inch heater?",
      },
    ],
  };
  const legacyMatches = matchesFor(legacyQuote, desk.records);
  expect(legacyMatches.map((m) => m.part).sort()).toEqual([
    "G4A87-L12",
    "G6A92-L12",
  ]);
  const legacyDecision = confirmationDecision(legacyQuote, legacyMatches);
  expect(legacyDecision.needsClarification).toBe(false);
  expect(legacyDecision.resolvedPart).toBe("G6A92-L12");
  expect(legacyDecision.eligibleMatchIds).toEqual(["history-NLM-1086"]);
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
  await signInAsOwner(page);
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

  // Scroll transcript via real mousewheel over the chat pane and confirm
  // the transcript scrolls internally while desktop sidebar stays in viewport.
  await page.locator(".log-inner").evaluate((el) => {
    const spacer = document.createElement("div");
    spacer.setAttribute("data-test-spacer", "1");
    spacer.style.height = "1200px";
    el.appendChild(spacer);
  });
  const logBox = await page.locator(".studio-log").boundingBox();
  expect(logBox).not.toBeNull();
  await page.locator(".studio-log").evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.mouse.move(
    logBox!.x + logBox!.width / 2,
    logBox!.y + logBox!.height / 2,
  );
  await page.mouse.wheel(0, 1800);
  await expect
    .poll(() => page.locator(".studio-log").evaluate((el) => el.scrollTop))
    .toBeGreaterThan(200);
  const docOverflowY = await page.evaluate(
    () => document.documentElement.scrollHeight - window.innerHeight,
  );
  expect(docOverflowY).toBeLessThanOrEqual(1);
  await page.locator('[data-test-spacer="1"]').evaluate((el) => el.remove());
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
