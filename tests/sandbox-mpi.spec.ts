import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";
import { startAppProcess } from "./helpers/app-process";
import {
  assertSandboxHost,
  isHostedSandboxPreview,
  sandboxEnabled,
  sandboxPreviewDatabaseUrl,
} from "../lib/sandbox/access";
import {
  signInAsOwner,
  signInOwnerApi,
  TEST_OWNER_EMAIL,
  TEST_OWNER_PASSWORD,
} from "./helpers/auth";
import {
  SANDBOX_ACCESS_TOKEN,
  SANDBOX_WEBHOOK_SECRET,
  startSandboxServer,
  type SandboxServer,
} from "./helpers/sandbox-server";

const ELIGIBLE = "PT4625-5M-6/18-MPI";
const HELD = "MPI-T402-5M-6/18";
const SHIP = {
  name: "Jordan Example",
  company: "Northline Demo Shop",
  line1: "100 Sandbox Lane",
  city: "Fitchburg",
  region: "MA",
  postalCode: "01453",
  country: "US",
};
const PRIVATE =
  /floor|margin|markup|formula|listCents|costCents|87000|69600|43500|123456|0\.85|0\.80|0\.50/i;
const SUPPLIER_PO_PRIVATE =
  /TEST-PO-|poNumber|purchaseOrder|dropShipInstructions|local_outbox|supplierLabel/i;

test.describe.configure({ mode: "serial" });

let server: SandboxServer;
let guest: APIRequestContext;
let owner: APIRequestContext;

function assertBuyerSafe(value: unknown) {
  expect(JSON.stringify(value)).not.toMatch(PRIVATE);
}

function assertNoSupplierPoLeak(value: unknown) {
  expect(JSON.stringify(value)).not.toMatch(SUPPLIER_PO_PRIVATE);
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: document.documentElement.clientWidth,
  }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner + 1);
}

async function quoteFor(sku: string, quantity = 2) {
  const response = await guest.post(`${server.url}/api/sandbox/quotes`, {
    data: { sku, quantity, shipTo: SHIP },
  });
  return { status: response.status(), body: await response.json() };
}

async function ordersFor(quoteId: string) {
  const response = await owner.get(`${server.url}/api/sandbox/orders`);
  expect(response.ok()).toBe(true);
  const body = await response.json();
  assertBuyerSafe(body);
  return (
    body.orders as Array<{
      quoteId: string;
      orderReference: string;
      poNumber: string;
      test: boolean;
      status: string;
      sentToSupplier: boolean;
      part: string;
      partDescription?: string;
      quantity: number;
      dropShipInstructions: string;
    }>
  ).filter((order) => order.quoteId === quoteId);
}

test.beforeAll(async () => {
  test.setTimeout(120000);
  server = await startSandboxServer({ port: 3211 });
  guest = await request.newContext({
    extraHTTPHeaders: { "x-sandbox-access": SANDBOX_ACCESS_TOKEN },
  });
  owner = await request.newContext({
    extraHTTPHeaders: { "x-sandbox-access": SANDBOX_ACCESS_TOKEN },
  });
  await signInOwnerApi(owner, {
    baseUrl: server.url,
    email: TEST_OWNER_EMAIL,
    password: TEST_OWNER_PASSWORD,
  });
});

test.afterAll(async () => {
  await guest?.dispose();
  await owner?.dispose();
  await server?.stop();
});

test("sandbox routes and UI stay off on the normal app", async ({ request: base, page }) => {
  const response = await base.post("/api/sandbox/quotes", {
    data: { sku: ELIGIBLE, quantity: 1, shipTo: SHIP },
  });
  expect(response.status()).toBe(404);
  const sandboxPage = await base.get("/sandbox");
  expect(sandboxPage.status()).toBe(404);
  const sandboxOrders = await base.get("/sandbox/orders");
  expect(sandboxOrders.status()).toBe(404);

  await page.goto("/");
  await expect(page.locator("[data-demo-mode-banner]")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Browse Parts/i })).toHaveCount(0);
  await expect(page.locator("[data-tour-trigger]")).toHaveCount(0);
  await expect(page.locator("[data-demo-tour]")).toHaveCount(0);

  await signInAsOwner(page);
  await expect(page.locator("[data-demo-mode-banner]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Demo orders" })).toHaveCount(0);
  await expect(page.locator("[data-tour-trigger]")).toHaveCount(0);
  await expect(page.locator("[data-demo-tour]")).toHaveCount(0);
});

test("catalog fixture labels PT4625-5M-6/18-MPI as a melt pressure transmitter, not a thermocouple", async () => {
  const response = await guest.get(`${server.url}/api/sandbox/catalog`);
  expect(response.ok()).toBe(true);
  const body = await response.json();
  assertBuyerSafe(body);
  const eligible = (body.items as Array<{ sku: string; name: string; description: string; eligibility: string }>).find(
    (item) => item.sku === ELIGIBLE,
  );
  const held = (body.items as Array<{ sku: string; eligibility: string; demoCheckoutEligible: boolean }>).find(
    (item) => item.sku === HELD,
  );
  expect(eligible).toBeTruthy();
  expect(eligible!.eligibility).toBe("standard");
  expect(`${eligible!.name} ${eligible!.description}`).toMatch(/melt pressure transmitter/i);
  expect(`${eligible!.name} ${eligible!.description}`).not.toMatch(/thermocouple/i);
  expect(held).toBeTruthy();
  expect(held!.eligibility).toBe("held");
  expect(held!.demoCheckoutEligible).toBe(false);
});

test("an eligible item quotes, pays once, keeps PO data out of customer responses, and records one local TEST PO", async () => {
  const created = await quoteFor(ELIGIBLE);
  expect(created.status).toBe(201);
  assertBuyerSafe(created.body);
  assertNoSupplierPoLeak(created.body);
  expect(created.body.commercialQuote).toBe(false);
  expect(created.body.line.description).toMatch(/melt pressure transmitter/i);
  expect(created.body.line.description).not.toMatch(/thermocouple/i);
  expect(created.body.line.unitPriceCents).toBe(73950);
  expect(created.body.line.subtotalCents).toBe(147900);
  expect(created.body.tax.status).toBe("pending");
  expect(created.body.freight.status).toBe("pending");
  expect(created.body.checkoutAmount.cents).toBe(147900);
  expect(created.body.checkoutAmount.note).toContain("not treated as zero");

  const priced = await guest.post(`${server.url}/api/sandbox/quotes`, {
    data: { sku: ELIGIBLE, quantity: 2, shipTo: SHIP, unitPriceCents: 1 },
  });
  expect(priced.status()).toBe(400);

  const checkout = await guest.post(
    `${server.url}/api/sandbox/quotes/${created.body.quoteId}/checkout`,
    { data: {} },
  );
  expect(checkout.status()).toBe(200);
  const checkoutBody = await checkout.json();
  assertBuyerSafe(checkoutBody);
  assertNoSupplierPoLeak(checkoutBody);
  expect(checkoutBody.paymentLabel).toBe("Simulated payment");
  const again = await guest.post(
    `${server.url}/api/sandbox/quotes/${created.body.quoteId}/checkout`,
    { data: {} },
  );
  const againBody = await again.json();
  expect(againBody.checkout.checkoutId).toBe(checkoutBody.checkout.checkoutId);
  expect(await ordersFor(created.body.quoteId)).toHaveLength(0);

  const paid = await guest.post(
    `${server.url}/api/sandbox/quotes/${created.body.quoteId}/simulate`,
    { data: { outcome: "paid", checkoutId: checkoutBody.checkout.checkoutId } },
  );
  expect(paid.status()).toBe(200);
  const paidBody = await paid.json();
  assertBuyerSafe(paidBody);
  assertNoSupplierPoLeak(paidBody);
  expect(paidBody.payment.duplicate).toBe(false);
  expect(paidBody.order.orderId.startsWith("SBX-ORD-")).toBe(true);
  expect(paidBody.order.orderReference).toBe(paidBody.order.orderId);
  expect(paidBody.order.recordedLocally).toBe(true);

  const ownerOrders = await ordersFor(created.body.quoteId);
  expect(ownerOrders).toHaveLength(1);
  expect(ownerOrders[0].test).toBe(true);
  expect(ownerOrders[0].status).toBe("recorded_locally");
  expect(ownerOrders[0].sentToSupplier).toBe(false);
  expect(ownerOrders[0].part).toBe(ELIGIBLE);
  expect(ownerOrders[0].quantity).toBe(2);
  expect(ownerOrders[0].orderReference).toBe(paidBody.order.orderReference);
  expect(ownerOrders[0].poNumber.startsWith("TEST-PO-")).toBe(true);
  expect(ownerOrders[0].dropShipInstructions).toContain("TEST");

  const repeat = await guest.post(
    `${server.url}/api/sandbox/quotes/${created.body.quoteId}/simulate`,
    { data: { outcome: "paid", checkoutId: checkoutBody.checkout.checkoutId } },
  );
  const repeatBody = await repeat.json();
  assertNoSupplierPoLeak(repeatBody);
  expect(repeatBody.payment.duplicate).toBe(true);
  expect(repeatBody.order.orderReference).toBe(paidBody.order.orderReference);
  expect(await ordersFor(created.body.quoteId)).toHaveLength(1);
});

test("Stripe test events are local, signed, and idempotent", async () => {
  const created = await quoteFor(ELIGIBLE, 1);
  expect(created.status).toBe(201);
  const stripe = await guest.post(
    `${server.url}/api/sandbox/quotes/${created.body.quoteId}/stripe`,
    { data: {} },
  );
  expect(stripe.status()).toBe(200);
  const stripeBody = await stripe.json();
  expect(stripeBody.networkCall).toBe(false);
  expect(stripeBody.url).toBeUndefined();
  expect(stripeBody.code).toBe("stripe_test_local_only");
  assertBuyerSafe(stripeBody);

  const payloadFor = (amount: number, eventId: string, livemode = false, status = "paid") =>
    JSON.stringify({
      id: eventId,
      livemode,
      type: "checkout.session.completed",
      data: {
        object: {
          amount_total: amount,
          currency: "usd",
          payment_status: status,
          metadata: {
            quoteId: created.body.quoteId,
            checkoutId: stripeBody.checkout.checkoutId,
          },
        },
      },
    });
  const sign = (payload: string) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", SANDBOX_WEBHOOK_SECRET)
      .update(`${timestamp}.${payload}`)
      .digest("hex");
    return `t=${timestamp},v1=${signature}`;
  };
  const postEvent = async (payload: string, signature?: string) => {
    const response = await fetch(`${server.url}/api/sandbox/stripe/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(signature ? { "stripe-signature": signature } : {}),
      },
      body: payload,
    });
    return {
      status: () => response.status,
      json: () => response.json(),
    };
  };

  const unpaid = payloadFor(created.body.line.subtotalCents, "evt_unpaid", false, "unpaid");
  expect((await postEvent(unpaid, sign(unpaid))).status()).toBe(200);
  expect(await ordersFor(created.body.quoteId)).toHaveLength(0);

  const wrong = payloadFor(1, "evt_wrong");
  expect((await postEvent(wrong, sign(wrong))).status()).toBe(400);
  expect(await ordersFor(created.body.quoteId)).toHaveLength(0);

  const live = payloadFor(created.body.line.subtotalCents, "evt_live", true);
  expect((await postEvent(live, sign(live))).status()).toBe(403);
  expect(await ordersFor(created.body.quoteId)).toHaveLength(0);

  expect((await postEvent(payloadFor(created.body.line.subtotalCents, "evt_unsigned"))).status()).toBe(401);

  const paid = payloadFor(created.body.line.subtotalCents, "evt_paid_once");
  const first = await postEvent(paid, sign(paid));
  expect(first.status()).toBe(200);
  expect((await first.json()).duplicate).toBe(false);
  const second = await postEvent(paid, sign(paid));
  expect((await second.json()).duplicate).toBe(true);
  const orders = await ordersFor(created.body.quoteId);
  expect(orders).toHaveLength(1);
  expect(orders[0].sentToSupplier).toBe(false);
  expect(server.logs.join("")).not.toContain("api.stripe.com");
});

test("canceled, failed, and unpaid simulator checkouts create no purchase order", async () => {
  for (const outcome of ["canceled", "failed", "unpaid"] as const) {
    const created = await quoteFor(ELIGIBLE, 1);
    expect(created.status).toBe(201);
    const checkout = await guest.post(
      `${server.url}/api/sandbox/quotes/${created.body.quoteId}/checkout`,
      { data: {} },
    );
    const checkoutBody = await checkout.json();
    const response = await guest.post(
      `${server.url}/api/sandbox/quotes/${created.body.quoteId}/simulate`,
      { data: { outcome, checkoutId: checkoutBody.checkout.checkoutId } },
    );
    expect(response.status()).toBe(200);
    const body = await response.json();
    assertNoSupplierPoLeak(body);
    expect(body.order).toBeNull();
    expect(await ordersFor(created.body.quoteId)).toHaveLength(0);
  }
});

test("an expired quote cannot be checked out", async () => {
  const created = await quoteFor(ELIGIBLE, 1);
  const database = new DatabaseSync(join(server.dataDir, "sandbox.sqlite"));
  database
    .prepare("UPDATE sandbox_quotes SET expires_at = ? WHERE quote_id = ?")
    .run(new Date(Date.now() - 60_000).toISOString(), created.body.quoteId);
  database.close();
  const checkout = await guest.post(
    `${server.url}/api/sandbox/quotes/${created.body.quoteId}/checkout`,
    { data: {} },
  );
  expect(checkout.status()).toBe(410);
  expect(await ordersFor(created.body.quoteId)).toHaveLength(0);
});

test("held, unknown, and custom parts do not reach checkout", async () => {
  const held = await quoteFor(HELD, 1);
  expect(held.status).toBe(409);
  expect(held.body.code).toBe("sku_held");
  assertBuyerSafe(held.body);
  expect(held.body.handoff.href).toBe("/");

  const pattern = await quoteFor("MPI-T999-DEMO", 1);
  expect(pattern.status).toBe(409);
  expect(pattern.body.code).toBe("sku_held");

  const unknown = await quoteFor("ZZ-NOT-A-CATALOG-ITEM", 1);
  expect(unknown.status).toBe(422);
  expect(unknown.body.code).toBe("custom_or_unknown");
  expect(unknown.body.handoff.endpoint).toBe("/api/public/rfq/draft");
  assertBuyerSafe(unknown.body);

  const custom = await guest.post(`${server.url}/api/sandbox/quotes`, {
    data: { kind: "custom", description: "Custom blanket heater", shipTo: SHIP },
  });
  expect(custom.status()).toBe(422);
  const holds = JSON.parse(
    readFileSync(join(process.cwd(), "data", "sandbox", "held_known_skus.json"), "utf8"),
  ).skus as string[];
  expect(holds).toHaveLength(26);
  for (const sku of holds) {
    const response = await quoteFor(sku, 1);
    expect(response.status, sku).toBe(409);
    assertBuyerSafe(response.body);
  }
});

test("hold data fails closed when the file is missing or empty", async () => {
  test.setTimeout(120000);
  const empty = join(tmpdir(), "sandbox-holds-empty.json");
  const missing = join(tmpdir(), "sandbox-holds-missing.json");
  writeFileSync(empty, JSON.stringify({ skus: [] }));
  for (const [file, port] of [
    [empty, 3213],
    [missing, 3214],
  ] as const) {
    const closed = await startSandboxServer({
      port,
      extraEnv: { SANDBOX_HOLD_FILE: file },
    });
    try {
      const response = await guest.post(`${closed.url}/api/sandbox/quotes`, {
        data: { sku: ELIGIBLE, quantity: 1, shipTo: SHIP },
      });
      expect(response.status()).toBe(503);
      const body = await response.json();
      expect(body.code).toBe("holds_unavailable");
      assertBuyerSafe(body);
    } finally {
      await closed.stop();
    }
  }
});

test("sandbox access and direct owner routes stay protected for unauthorized users", async ({ browser }) => {
  const anonymous = await request.newContext();
  const denied = await anonymous.post(`${server.url}/api/sandbox/quotes`, {
    data: { sku: ELIGIBLE, quantity: 1, shipTo: SHIP },
  });
  expect(denied.status()).toBe(401);
  const wrong = await request.newContext({
    extraHTTPHeaders: { "x-sandbox-access": "wrong-token" },
  });
  expect((await wrong.get(`${server.url}/api/sandbox/orders`)).status()).toBe(401);
  const buyerOrders = await guest.get(`${server.url}/api/sandbox/orders`);
  expect(buyerOrders.status()).toBe(401);
  const locked = await anonymous.get(`${server.url}/sandbox/orders`);
  expect(await locked.text()).not.toContain("TEST-PO-");
  await anonymous.dispose();
  await wrong.dispose();

  // Direct route checks in a clean browser without sandbox cookie
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${server.url}/sandbox`);
    await expect(page.getByText("Sandbox locked")).toBeVisible();
    await expect(page.locator("body")).not.toContainText(ELIGIBLE);

    await page.goto(`${server.url}/sandbox/orders`);
    await expect(page.getByText("Sandbox locked")).toBeVisible();
    await expect(page.locator("body")).not.toContainText("TEST-PO-");

    // Unlocked sandbox cookie but not signed in as owner: /sandbox/orders denies access
    await page.goto(`${server.url}/sandbox/enter?k=${SANDBOX_ACCESS_TOKEN}`);
    await page.waitForURL((url) => url.pathname === "/");
    await page.goto(`${server.url}/sandbox/orders`);
    await expect(page.getByText("Owner access required")).toBeVisible();
    await expect(page.locator("body")).not.toContainText("TEST-PO-");
  } finally {
    await ctx.close();
  }

  // Signed in as owner WITHOUT sandbox cookie: /owner hides Demo orders
  const ownerOnlyCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await ownerOnlyCtx.newPage();
    await page.goto(`${server.url}/sign-in`);
    await page.getByLabel("Email address").fill(TEST_OWNER_EMAIL);
    await page.getByLabel("Password").fill(TEST_OWNER_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/owner");
    await expect(page.getByRole("button", { name: "Demo orders" })).toHaveCount(0);
    await expect(page.locator("[data-demo-mode-banner]")).toHaveCount(0);
  } finally {
    await ownerOnlyCtx.close();
  }
});

test("phone 390px end-to-end: entry URL -> HCC home -> catalog -> checkout -> failed retry -> refresh -> owner Demo orders TEST PO", async ({
  browser,
}) => {
  test.setTimeout(180000);
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  try {
    const page = await ctx.newPage();

    // 1. Entry link unlocks sandbox and lands on real HCC customer home
    await page.goto(`${server.url}/sandbox/enter?k=${SANDBOX_ACCESS_TOKEN}`);
    await page.waitForURL((url) => url.pathname === "/");
    await expect(page.locator("[data-demo-mode-banner]")).toContainText("Demo mode");
    await expect(
      page.locator("[data-part-photo-bar='true']").getByRole("button", { name: "Send a part photo" }),
    ).toBeVisible();
    const browseBtn = page
      .locator("[data-part-photo-bar='true']")
      .getByRole("link", { name: "Browse Parts" });
    await expect(browseBtn).toBeVisible();
    const browseBox = await browseBtn.boundingBox();
    expect(browseBox && browseBox.height).toBeGreaterThanOrEqual(43);
    await expect(
      page.locator("[data-part-photo-bar='true']").getByRole("link", { name: "Owner Desk" }),
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // 2. Customer browses MPI demo catalog (no prefilled item)
    await browseBtn.click();
    await page.waitForURL((url) => url.pathname === "/sandbox");
    await expect(page.locator("[data-demo-mode-banner]")).toContainText("Demo mode");
    await assertNoHorizontalOverflow(page);

    // Check mobile nav tap targets on customer catalog
    const catalogNavLink = page.getByRole("navigation", { name: "Customer navigation" }).getByRole("link", { name: "Browse Parts" });
    const quoteNavLink = page.getByRole("navigation", { name: "Customer navigation" }).getByRole("link", { name: "Request a quote" });
    expect((await catalogNavLink.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43);
    expect((await quoteNavLink.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43);

    const eligibleCard = page.locator(`[data-sandbox-part="${ELIGIBLE}"]`);
    const heldCard = page.locator(`[data-sandbox-part="${HELD}"]`);
    await expect(eligibleCard).toBeVisible();
    await expect(eligibleCard).toContainText(/Melt Pressure Transmitter/i);
    await expect(eligibleCard).not.toContainText(/Thermocouple/i);
    await expect(eligibleCard).toContainText("Eligible for demo checkout");

    await expect(heldCard).toBeVisible();
    await expect(heldCard).toContainText("Quote review required");
    await expect(heldCard).not.toContainText("$");
    await expect(heldCard.getByRole("link", { name: "Request a quote" })).toBeVisible();

    // Search filters catalog and shows helpful empty state
    const searchInput = page.getByLabel("Search by part number or name");
    await searchInput.fill("ZZ-UNKNOWN-999");
    await expect(page.locator("[data-sandbox-empty]")).toBeVisible();
    await expect(page.getByRole("link", { name: /Request a quote for/i })).toBeVisible();
    await page.locator("[data-sandbox-empty]").getByRole("button", { name: "Clear search" }).click();

    await searchInput.fill("transmitter");
    await expect(eligibleCard).toBeVisible();
    await expect(heldCard).toHaveCount(0);

    // 3. Part -> Quantity and shipping
    await eligibleCard.getByRole("button", { name: "Select for demo checkout" }).click();
    await expect(page.getByRole("heading", { name: /Quantity & fictional shipping/i })).toBeVisible();
    await expect(page.locator("[data-sandbox-summary]")).toContainText(ELIGIBLE);
    await assertNoHorizontalOverflow(page);

    await page.getByLabel("Quantity", { exact: true }).fill("2");
    await page.getByRole("button", { name: "Use fictional demo address" }).click();
    await page.getByRole("button", { name: "Review demo quote" }).click();

    // 4. Review demo quote
    const quoteSection = page.locator("[data-sandbox-quote]");
    await expect(quoteSection).toBeVisible();
    const quoteId = (await quoteSection.getAttribute("data-sandbox-quote")) || "";
    expect(quoteId.startsWith("SBX-Q-")).toBe(true);
    await expect(page.locator("[data-sandbox-price]")).toContainText("$739.50");
    await expect(page.locator("[data-sandbox-price]")).toContainText("$1,479.00");
    await expect(page.locator("[data-sandbox-tax]")).toContainText(/pending/i);
    await expect(page.locator("[data-sandbox-freight]")).toContainText(/pending/i);
    await assertNoHorizontalOverflow(page);

    // Going back preserves input; editing quantity invalidates stale quote & requires fresh review
    await page.getByRole("button", { name: "Edit quantity or shipping" }).first().click();
    await expect(page.getByLabel("Quantity", { exact: true })).toHaveValue("2");
    await expect(page.getByLabel("Company or shop *")).toHaveValue("Northline Demo Shop");
    await page.getByLabel("Quantity", { exact: true }).fill("3");
    await expect(page.getByText(/Review a fresh demo quote/i)).toBeVisible();
    await page.getByLabel("Quantity", { exact: true }).fill("2");
    await page.getByRole("button", { name: "Review demo quote" }).click();
    const freshQuoteId = (await page.locator("[data-sandbox-quote]").getAttribute("data-sandbox-quote")) || "";
    expect(freshQuoteId.startsWith("SBX-Q-")).toBe(true);

    // 5. Simulate payment -> failed attempt -> retry -> success
    await page.getByRole("button", { name: "Continue to simulated payment" }).click();
    await expect(page.getByRole("heading", { name: "Simulated payment" })).toBeVisible();
    await expect(page.locator('input[name="cardNumber"], input[autocomplete="cc-number"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Simulate failed payment" })).toBeHidden();
    await assertNoHorizontalOverflow(page);

    // Expand collapsed demo testing disclosure to simulate failure
    await page.getByText("Demo testing options").click();
    await page.getByRole("button", { name: "Simulate failed payment" }).click();
    await expect(page.locator("[data-sandbox-error]")).toContainText(/No order was placed/i);
    expect(await ordersFor(freshQuoteId)).toHaveLength(0);

    // Clear retry action (even if double-clicked) completes payment once
    const retryBtn = page.getByRole("button", { name: "Try simulated payment again" });
    expect((await retryBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43);
    await retryBtn.dblclick();
    const confirmation = page.locator("[data-sandbox-confirmation]");
    await expect(confirmation).toBeVisible();
    const orderRef = (await confirmation.getAttribute("data-sandbox-confirmation")) || "";
    expect(orderRef.startsWith("SBX-ORD-")).toBe(true);
    const confirmText = await page.locator("body").innerText();
    expect(confirmText).toContain(orderRef);
    expect(confirmText).not.toContain("TEST-PO-");
    expect(confirmText).not.toMatch(/drop-ship to the fictional address/i);
    expect(confirmText).not.toMatch(PRIVATE);
    await assertNoHorizontalOverflow(page);

    // Refreshing confirmation preserves same reference and never creates a second PO
    await page.reload();
    await expect(page.locator(`[data-sandbox-confirmation="${orderRef}"]`)).toBeVisible();
    expect(await ordersFor(freshQuoteId)).toHaveLength(1);

    // Way back to catalog works
    await page.getByRole("button", { name: "Back to Browse Parts" }).click();
    await expect(page.locator(`[data-sandbox-part="${ELIGIBLE}"]`)).toBeVisible();

    // 6. Held item -> existing RFQ handoff carries over SKU & quantity and stays isolated
    const heldCardAgain = page.locator(`[data-sandbox-part="${HELD}"]`);
    await heldCardAgain.getByLabel(`Quantity for ${HELD}`).fill("3");
    await heldCardAgain.getByRole("link", { name: "Request a quote" }).click();
    await page.waitForURL((url) => url.pathname === "/");
    await expect(page.locator("[data-demo-mode-banner]")).toContainText("Demo mode");
    await expect(page.getByLabel("Part number (if readable)")).toHaveValue(HELD, { timeout: 15000 });
    await expect(page.getByRole("spinbutton", { name: "Quantity *" })).toHaveValue("3");
    await expect(
      page.locator("[data-part-photo-bar='true']").getByRole("button", { name: "Send a part photo" }),
    ).toBeVisible();
    await page.getByLabel("Contact name *").fill("Jordan Demo");
    await page.getByLabel("Reply email *").fill("jordan.demo@sandbox.example");
    await page.getByLabel("Reply email *").blur();
    await page.waitForTimeout(250);
    await page
      .getByRole("navigation", { name: "Quote request steps" })
      .getByRole("button", { name: "Review & submit" })
      .click();
    await page.getByRole("button", { name: "Submit quote request" }).click();
    await expect(page.locator(".rfq-receipt-hero")).toBeVisible({ timeout: 20000 });
    await expect(page.locator("[data-sandbox-rfq-receipt-note]")).toContainText(/local/i);

    // 7. Owner signs in from the real HCC header -> /owner -> Demo orders -> finds matching TEST PO
    await page.getByRole("link", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/sign-in");
    await page.getByLabel("Email address").fill(TEST_OWNER_EMAIL);
    await page.getByLabel("Password").fill(TEST_OWNER_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/owner");
    await expect(page.locator("[data-demo-mode-banner]")).toContainText("Demo mode");
    await assertNoHorizontalOverflow(page);

    const demoOrdersTab = page.getByRole("button", { name: "Demo orders" });
    await expect(demoOrdersTab).toBeVisible();
    expect((await demoOrdersTab.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43);
    await demoOrdersTab.click();
    await expect(page.locator("[data-sandbox-owner-orders]")).toBeVisible();

    // Verify existing owner quote tools remain reachable on mobile
    await page.getByRole("button", { name: "Quote queue" }).click();
    await expect(page.getByRole("heading", { name: "Quote queue" })).toBeVisible();
    await demoOrdersTab.click();
    await expect(page.locator("[data-sandbox-owner-orders]")).toBeVisible();

    await page.getByLabel("Search demo orders").fill(orderRef);
    const matchingRow = page.locator(`[data-sandbox-order-ref-row="${orderRef}"]`);
    await expect(matchingRow).toBeVisible();
    await matchingRow.click();

    const detail = page.locator(`[data-sandbox-order-detail="${orderRef}"]`);
    await expect(detail).toBeVisible();
    const poNumber = (await detail.getAttribute("data-sandbox-po-card")) || "";
    expect(poNumber.startsWith("TEST-PO-")).toBe(true);
    const ownerDetailText = await detail.innerText();
    expect(ownerDetailText).toContain(orderRef);
    expect(ownerDetailText).toContain(freshQuoteId);
    expect(ownerDetailText).toContain(ELIGIBLE);
    expect(ownerDetailText).toContain("Recorded locally. Not sent to MPI.");
    expect(ownerDetailText).toContain("Simulated payment");
    expect(ownerDetailText).toContain("Northline Demo Shop");
    expect(ownerDetailText).toContain("Drop-ship");
    expect(ownerDetailText).not.toMatch(/Send to MPI/i);
    await assertNoHorizontalOverflow(page);
  } finally {
    await ctx.close();
  }
});

test("a hold added after the quote blocks checkout and creates no purchase order", async () => {
  const created = await quoteFor(ELIGIBLE, 1);
  expect(created.status).toBe(201);
  const hold = await owner.post(`${server.url}/api/sandbox/holds`, {
    data: { sku: ELIGIBLE },
  });
  expect(hold.ok()).toBe(true);
  const checkout = await guest.post(
    `${server.url}/api/sandbox/quotes/${created.body.quoteId}/checkout`,
    { data: {} },
  );
  expect(checkout.status()).toBe(409);
  expect((await checkout.json()).code).toBe("sku_held");
  expect(await ordersFor(created.body.quoteId)).toHaveLength(0);
});

test("a live Stripe key is rejected and does not call Stripe", async () => {
  test.setTimeout(120000);
  const live = await startSandboxServer({
    port: 3212,
    extraEnv: { STRIPE_SECRET_KEY: "sk_live_not_a_real_key" },
  });
  try {
    const response = await guest.post(`${live.url}/api/sandbox/quotes/SBX-Q-none/stripe`, {
      data: {},
    });
    expect(response.status()).toBe(403);
    expect((await response.json()).code).toBe("stripe_live_rejected");
    expect(live.logs.join("")).not.toContain("api.stripe.com");
  } finally {
    await live.stop();
  }
});

test("sandbox:phone launcher refuses unsafe configurations", async () => {
  const script = join(process.cwd(), "scripts", "sandbox-phone.mjs");
  const cases: Array<{ name: string; env: Record<string, string>; expected: RegExp }> = [
    {
      name: "hosted Vercel env",
      env: { VERCEL: "1" },
      expected: /hosted Vercel/i,
    },
    {
      name: "live Stripe key",
      env: { STRIPE_SECRET_KEY: "sk_live_unsafe_key" },
      expected: /live Stripe key/i,
    },
    {
      name: "public non-private host",
      env: { SANDBOX_PHONE_HOST: "8.8.8.8" },
      expected: /private LAN IPv4/i,
    },
  ];
  for (const c of cases) {
    const res = spawnSync(process.execPath, [script], {
      cwd: process.cwd(),
      env: { ...process.env, ...c.env },
      encoding: "utf8",
    });
    expect(res.status, c.name).not.toBe(0);
    expect(`${res.stdout}\n${res.stderr}`, c.name).toMatch(c.expected);
  }
});

test("quick tours, one-link customer/owner navigation, accessibility, narrow viewport (320px & 390px), and sign-out isolation", async ({
  browser,
}) => {
  test.setTimeout(180000);
  // Dedicated fresh sandbox server with zero pre-existing orders so Owner tour step 3 empty-state is verified genuinely.
  const fresh = await startSandboxServer({ port: 3215 });
  const freshOwnerApi = await request.newContext({
    extraHTTPHeaders: { "x-sandbox-access": SANDBOX_ACCESS_TOKEN },
  });
  await signInOwnerApi(freshOwnerApi, {
    baseUrl: fresh.url,
    email: TEST_OWNER_EMAIL,
    password: TEST_OWNER_PASSWORD,
  });

  async function freshOrderCount() {
    const res = await freshOwnerApi.get(`${fresh.url}/api/sandbox/orders`);
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as { orders: unknown[] };
    return body.orders.length;
  }

  async function assertNoOverlap(a: { x: number; y: number; width: number; height: number } | null, b: { x: number; y: number; width: number; height: number } | null) {
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    if (!a || !b) return;
    const separated =
      a.y + a.height <= b.y + 1 ||
      b.y + b.height <= a.y + 1 ||
      a.x + a.width <= b.x + 1 ||
      b.x + b.width <= a.x + 1;
    expect(separated).toBe(true);
  }

  try {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    try {
      const page = await ctx.newPage();

      // 1. Fresh browser with one private link -> lands on regular HCC customer home; tours NEVER auto-start
      await page.goto(`${fresh.url}/sandbox/enter?k=${SANDBOX_ACCESS_TOKEN}`);
      await page.waitForURL((url) => url.pathname === "/");
      await expect(page.locator("[data-demo-tour]")).toHaveCount(0);

      const photoBtn = page
        .locator("[data-part-photo-bar='true']")
        .getByRole("button", { name: "Send a part photo" });
      const browseLink = page
        .locator("[data-part-photo-bar='true']")
        .getByRole("link", { name: "Browse Parts" });
      const ownerDeskLink = page
        .locator("[data-part-photo-bar='true']")
        .getByRole("link", { name: "Owner Desk" });

      await expect(photoBtn).toBeVisible();
      await expect(browseLink).toBeVisible();
      await expect(ownerDeskLink).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // 2. Confirm tasks work with tours closed: guest tapping Owner Desk goes through sign-in (never grants owner access)
      await ownerDeskLink.click();
      await page.waitForURL((url) => url.pathname === "/sign-in");
      expect(await freshOrderCount()).toBe(0);

      // Sign in as owner -> Owner Desk works with Owner tour closed -> Back to Customer Site -> Sign out protects owner data
      await page.getByLabel("Email address").fill(TEST_OWNER_EMAIL);
      await page.getByLabel("Password").fill(TEST_OWNER_PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL((url) => url.pathname === "/owner");
      await expect(page.locator("[data-demo-tour]")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Back to Customer Site" })).toBeVisible();
      await assertNoHorizontalOverflow(page);

      await page.getByRole("link", { name: "Back to Customer Site" }).click();
      await page.waitForURL((url) => url.pathname === "/request-quote");
      await expect(photoBtn).toBeVisible();
      await expect(browseLink).toBeVisible();

      // Return to Owner Desk via visible header control, then Sign out
      await page.getByRole("link", { name: "Owner Desk" }).first().click();
      await page.waitForURL((url) => url.pathname === "/owner");
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL((url) => url.pathname === "/");

      // After sign-out: customer demo stays unlocked, owner routes & APIs are protected again
      await expect(page.locator("[data-demo-mode-banner]")).toBeVisible();
      await expect(browseLink).toBeVisible();
      const unauthOrdersRes = await page.request.get(`${fresh.url}/api/sandbox/orders`);
      expect(unauthOrdersRes.status()).toBe(401);
      await page.goto(`${fresh.url}/owner`);
      await page.waitForURL((url) => url.pathname === "/sign-in");
      await page.getByRole("link", { name: "Request a quote" }).click();
      await page.waitForURL((url) => url.pathname === "/");

      // 3. Test Customer Quick tour at 320px (narrower screen) and 390px:
      //    tap targets, keyboard Escape, focus return, screen-reader region/live announcement, no overlap, replay
      await page.setViewportSize({ width: 320, height: 668 });
      const quickTourTrigger = page.locator('[data-tour-trigger="customer"]');
      await expect(quickTourTrigger).toBeVisible();
      await expect(quickTourTrigger).toHaveAttribute("aria-expanded", "false");
      expect((await quickTourTrigger.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43);
      await assertNoHorizontalOverflow(page);

      await quickTourTrigger.click();
      const customerTour = page.locator('[data-demo-tour="customer"]');
      await expect(customerTour).toBeVisible();
      await expect(quickTourTrigger).toHaveAttribute("aria-expanded", "true");
      await expect(customerTour.locator("[data-tour-progress]")).toHaveText("1 of 3");
      await expect(customerTour).toContainText("Not sure which part?");
      await expect(customerTour).toContainText(
        "Take a photo of the part or its label. HCC can help identify it.",
      );
      await expect(customerTour.locator('[aria-live="polite"]')).toContainText("step 1 of 3");
      await expect(customerTour.getByRole("button", { name: "Back" })).toBeDisabled();
      await expect(photoBtn).toHaveAttribute("data-tour-highlighted", "true");
      await assertNoOverlap(await photoBtn.boundingBox(), await customerTour.boundingBox());
      await assertNoHorizontalOverflow(page);

      // Keyboard Escape closes tour and returns focus to trigger; replay restarts at 1 of 3
      await page.keyboard.press("Escape");
      await expect(customerTour).toHaveCount(0);
      await expect(quickTourTrigger).toBeFocused();

      // Switch to 390px and replay full 3-step Customer tour
      await page.setViewportSize({ width: 390, height: 844 });
      await quickTourTrigger.click();
      await expect(customerTour.locator("[data-tour-progress]")).toHaveText("1 of 3");
      const nextBtn = customerTour.getByRole("button", { name: "Next" });
      const closeBtn = customerTour.getByRole("button", { name: /Close/i });
      expect((await nextBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43);
      expect((await closeBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43);

      await nextBtn.click();
      await expect(customerTour.locator("[data-tour-progress]")).toHaveText("2 of 3");
      await expect(customerTour).toContainText("Know the part number?");
      await expect(customerTour).toContainText(
        "Browse parts and search by part number. If it needs a closer look, request a quote.",
      );
      await expect(browseLink).toHaveAttribute("data-tour-highlighted", "true");
      await assertNoOverlap(await browseLink.boundingBox(), await customerTour.boundingBox());

      await customerTour.getByRole("button", { name: "Next" }).click();
      await expect(customerTour.locator("[data-tour-progress]")).toHaveText("3 of 3");
      await expect(customerTour).toContainText("Try a demo order.");
      await expect(customerTour).toContainText(
        "Review the quote, simulate payment, and save your order reference. No card needed.",
      );
      await expect(customerTour.getByRole("button", { name: "Done" })).toBeVisible();
      await expect(customerTour.getByRole("button", { name: "Next" })).toHaveCount(0);

      // Verify Customer tour itself mutated zero data
      expect(await freshOrderCount()).toBe(0);

      // Step 3 link leads directly to eligible sample in Browse Parts (without placing an order)
      await customerTour.getByRole("link", { name: /Open PT4625-5M-6\/18-MPI/i }).click();
      await page.waitForURL((url) => url.pathname === "/sandbox");
      await expect(page.locator(`[data-sandbox-part="${ELIGIBLE}"]`)).toBeVisible();
      expect(await freshOrderCount()).toBe(0);

      // 4. Sign in via visible Owner Desk link and run Owner tour while 0 orders exist (safe empty fallback, no seeding)
      await page.getByRole("link", { name: "Owner Desk" }).click();
      await page.waitForURL((url) => url.pathname === "/sign-in");
      await page.getByLabel("Email address").fill(TEST_OWNER_EMAIL);
      await page.getByLabel("Password").fill(TEST_OWNER_PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL((url) => url.pathname === "/owner");

      await page.setViewportSize({ width: 320, height: 668 });
      const ownerTourTrigger = page.locator('[data-tour-trigger="owner"]');
      await expect(ownerTourTrigger).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await ownerTourTrigger.click();

      const ownerTour = page.locator('[data-demo-tour="owner"]');
      await expect(ownerTour).toBeVisible();
      await expect(ownerTour.locator("[data-tour-progress]")).toHaveText("1 of 3");
      await expect(ownerTour).toContainText("Review a quote request.");
      const quoteQueueTab = page.getByRole("button", { name: "Quote queue", exact: true });
      await expect(quoteQueueTab).toHaveAttribute("data-tour-highlighted", "true");
      await assertNoOverlap(await quoteQueueTab.boundingBox(), await ownerTour.boundingBox());
      await ownerTour.getByRole("button", { name: "Open Quote queue" }).click();
      await expect(page.getByRole("heading", { name: "Quote queue" })).toBeVisible();
      await assertNoHorizontalOverflow(page);

      await ownerTour.getByRole("button", { name: "Next" }).click();
      await expect(ownerTour.locator("[data-tour-progress]")).toHaveText("2 of 3");
      await expect(ownerTour).toContainText("Find a demo order.");
      const demoOrdersTab = page.getByRole("button", { name: "Demo orders", exact: true });
      await expect(demoOrdersTab).toHaveAttribute("data-tour-highlighted", "true");
      await assertNoOverlap(await demoOrdersTab.boundingBox(), await ownerTour.boundingBox());
      await ownerTour.getByRole("button", { name: "Open Demo orders" }).click();
      await expect(page.locator("[data-sandbox-owner-orders]")).toBeVisible();

      await ownerTour.getByRole("button", { name: "Next" }).click();
      await expect(ownerTour.locator("[data-tour-progress]")).toHaveText("3 of 3");
      await expect(ownerTour).toContainText("Check the purchase order.");
      await expect(ownerTour.locator("[data-tour-fallback]")).toContainText(/no demo orders yet/i);
      await expect(ownerTour.getByRole("button", { name: "Done" })).toBeVisible();
      expect(await freshOrderCount()).toBe(0);

      // Replay check: Done closes, clicking Owner tour restarts at 1 of 3
      await ownerTour.getByRole("button", { name: "Done" }).click();
      await expect(ownerTour).toHaveCount(0);
      await expect(ownerTourTrigger).toBeFocused();
      await ownerTourTrigger.click();
      await expect(ownerTour.locator("[data-tour-progress]")).toHaveText("1 of 3");
      await ownerTour.getByRole("button", { name: "Next" }).click();
      await ownerTour.getByRole("button", { name: "Next" }).click();

      // 5. Follow Owner tour's Back to Customer Site link -> complete simulated purchase -> find TEST PO -> return to customer home using visible controls only
      await page.setViewportSize({ width: 390, height: 844 });
      await ownerTour.getByRole("link", { name: "Back to Customer Site" }).click();
      await page.waitForURL((url) => url.pathname === "/request-quote");

      await page.locator("[data-part-photo-bar='true']").getByRole("link", { name: "Browse Parts" }).click();
      await page.waitForURL((url) => url.pathname === "/sandbox");
      await page.locator(`[data-sandbox-part="${ELIGIBLE}"]`).getByRole("button", { name: "Select for demo checkout" }).click();
      await page.getByLabel("Quantity", { exact: true }).fill("2");
      await page.getByRole("button", { name: "Use fictional demo address" }).click();
      await page.getByRole("button", { name: "Review demo quote" }).click();
      await page.getByRole("button", { name: "Continue to simulated payment" }).click();
      await page.getByRole("button", { name: "Complete simulated payment" }).click();

      const confirm = page.locator("[data-sandbox-confirmation]");
      await expect(confirm).toBeVisible();
      const orderRef = (await confirm.getAttribute("data-sandbox-confirmation")) || "";
      expect(orderRef.startsWith("SBX-ORD-")).toBe(true);

      // Navigate to Owner Desk via visible header link -> Demo orders -> find TEST PO -> Back to Customer Site
      await page.getByRole("link", { name: "Owner Desk" }).click();
      await page.waitForURL((url) => url.pathname === "/owner");
      await page.getByRole("button", { name: "Demo orders" }).click();
      await page.getByLabel("Search demo orders").fill(orderRef);
      await page.locator(`[data-sandbox-order-ref-row="${orderRef}"]`).click();
      const detail = page.locator(`[data-sandbox-order-detail="${orderRef}"]`);
      await expect(detail).toBeVisible();
      expect((await detail.getAttribute("data-sandbox-po-card"))?.startsWith("TEST-PO-")).toBe(true);
      await expect(detail).toContainText("Recorded locally. Not sent to MPI.");

      await page.getByRole("link", { name: "Back to Customer Site" }).click();
      await page.waitForURL((url) => url.pathname === "/request-quote");
      await expect(
        page.locator("[data-part-photo-bar='true']").getByRole("button", { name: "Send a part photo" }),
      ).toBeVisible();
    } finally {
      await ctx.close();
    }
  } finally {
    await freshOwnerApi.dispose();
    await fresh.stop();
  }
});

test("hosted sandbox offers quote chat only for the configured Mac mini", async ({ request: client }) => {
  const previewEnv = {
    VERCEL: "1",
    VERCEL_ENV: "preview",
    SANDBOX_MODE: "1",
    SANDBOX_PREVIEW_MODE: "1",
    SANDBOX_ACCESS_TOKEN: SANDBOX_ACCESS_TOKEN,
    SANDBOX_PREVIEW_DATABASE_URL: "postgresql://localhost:1/demo1",
    QUOTE_MODEL: "icdu",
    QUOTE_LLM_API_KEY: "server-only-test-value",
  };
  for (const [baseURL, enabled] of [
    ["https://icdu-api.uterpi.com/v1/", true],
    ["https://another-provider.invalid/v1", false],
  ] as const) {
    const app = await startAppProcess({
      port: 3246,
      extraEnv: { ...previewEnv, QUOTE_LLM_BASE_URL: baseURL },
      healthPath: "/request-quote",
    });
    try {
      // Discover the real runtime without starting a chat or a database session.
      const response = await client.get(app.url + "/api/public/rfq/copilot/info");
      expect(response.status()).toBe(enabled ? 200 : 503);
      const body = await response.text();
      if (enabled) expect(body).toContain("customer_rfq");
      expect(body).not.toContain(previewEnv.QUOTE_LLM_API_KEY);
    } finally {
      await app.stop();
    }
  }
});

test("hosted sandbox preview fails closed in production and when preview DB is missing or matches production", async () => {
  const keys = [
    "VERCEL",
    "VERCEL_ENV",
    "VERCEL_PROJECT_PRODUCTION_URL",
    "SANDBOX_MODE",
    "SANDBOX_PREVIEW_MODE",
    "SANDBOX_ACCESS_TOKEN",
    "DATABASE_URL",
    "POSTGRES_URL",
    "SANDBOX_PREVIEW_DATABASE_URL",
  ] as const;
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) saved[k] = process.env[k];

  const withEnv = <T,>(overrides: Partial<Record<(typeof keys)[number], string>>, fn: () => T): T => {
    for (const k of keys) {
      if (k in overrides) process.env[k] = overrides[k];
      else delete process.env[k];
    }
    try {
      return fn();
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  };

  // Production must ALWAYS keep sandbox off even if preview flags are set
  withEnv(
    {
      VERCEL: "1",
      VERCEL_ENV: "production",
      SANDBOX_MODE: "1",
      SANDBOX_PREVIEW_MODE: "1",
      SANDBOX_ACCESS_TOKEN: "test-token-0123456789abcdef",
      DATABASE_URL: "postgresql://user:pass@prod.neon.tech/neondb",
      SANDBOX_PREVIEW_DATABASE_URL: "postgresql://user:pass@preview.neon.tech/hcc_demo1_preview",
    },
    () => {
      expect(sandboxEnabled()).toBe(false);
      expect(isHostedSandboxPreview()).toBe(false);
      expect(sandboxPreviewDatabaseUrl()).toBeNull();
    },
  );

  // Preview without SANDBOX_PREVIEW_DATABASE_URL must fail closed
  withEnv(
    {
      VERCEL: "1",
      VERCEL_ENV: "preview",
      SANDBOX_MODE: "1",
      SANDBOX_PREVIEW_MODE: "1",
      SANDBOX_ACCESS_TOKEN: "test-token-0123456789abcdef",
      DATABASE_URL: "postgresql://user:pass@prod.neon.tech/neondb",
      SANDBOX_PREVIEW_DATABASE_URL: "",
    },
    () => {
      expect(sandboxEnabled()).toBe(false);
      expect(isHostedSandboxPreview()).toBe(false);
    },
  );

  // Preview whose DB collides with DATABASE_URL (even pooled vs unpooled) must fail closed
  withEnv(
    {
      VERCEL: "1",
      VERCEL_ENV: "preview",
      SANDBOX_MODE: "1",
      SANDBOX_PREVIEW_MODE: "1",
      SANDBOX_ACCESS_TOKEN: "test-token-0123456789abcdef",
      DATABASE_URL: "postgresql://user:pass@ep-prod-pooler.us-east-1.aws.neon.tech/neondb",
      SANDBOX_PREVIEW_DATABASE_URL: "postgresql://user:pass@ep-prod.us-east-1.aws.neon.tech/neondb",
    },
    () => {
      expect(sandboxEnabled()).toBe(false);
      expect(isHostedSandboxPreview()).toBe(false);
    },
  );

  // Preview with distinct DB and explicit preview flags enables hosted preview mode and rejects production host
  withEnv(
    {
      VERCEL: "1",
      VERCEL_ENV: "preview",
      VERCEL_PROJECT_PRODUCTION_URL: "heater-quote-desk.vercel.app",
      SANDBOX_MODE: "1",
      SANDBOX_PREVIEW_MODE: "1",
      SANDBOX_ACCESS_TOKEN: "test-token-0123456789abcdef",
      DATABASE_URL: "postgresql://user:pass@ep-prod-pooler.us-east-1.aws.neon.tech/neondb",
      SANDBOX_PREVIEW_DATABASE_URL: "postgresql://user:pass@ep-preview-pooler.us-east-1.aws.neon.tech/hcc_demo1_preview",
    },
    () => {
      expect(sandboxEnabled()).toBe(true);
      expect(isHostedSandboxPreview()).toBe(true);
      expect(sandboxPreviewDatabaseUrl()).toContain("hcc_demo1_preview");
      expect(() => assertSandboxHost("heater-quote-desk-abc123-kainbridge.vercel.app")).not.toThrow();
      expect(() => assertSandboxHost("heater-quote-desk.vercel.app")).toThrow();
      expect(() => assertSandboxHost("example.com")).toThrow();
    },
  );
});
