"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  CheckCircle2,
  ClipboardList,
  LogIn,
  LogOut,
  MessageSquare,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingBag,
  Truck,
  X,
} from "lucide-react";
import { BrandMark } from "./shared/quote-ui";
import { Button } from "./ui/button";
import { signOutAllApi, type ClientAuthUser } from "@/lib/customer-client";
import type { BuyerCatalogItem } from "@/lib/sandbox/catalog";

type ShipTo = {
  name: string;
  company: string;
  line1: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
};

type BuyerOrderSummary = {
  orderId: string;
  orderReference: string;
  quoteId: string;
  status: "paid_sandbox";
  sku: string;
  description: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
  currency: "usd";
  shipTo: ShipTo;
  recordedLocally: true;
  createdAt?: string;
};

type BuyerQuote = {
  quoteId: string;
  status?: "open" | "paid";
  line: {
    sku: string;
    description: string;
    quantity: number;
    unitPriceCents: number;
    subtotalCents: number;
  };
  shipTo: ShipTo;
  tax: { status: string };
  freight: { status: string };
  checkoutAmount: { cents: number; note: string };
  disclaimer: string;
  expiresAt: string;
  order?: BuyerOrderSummary | null;
};

type CheckoutView = {
  checkout: { checkoutId: string; amountCents: number };
  paymentLabel: string;
  quote: BuyerQuote;
};

type SimulateView = {
  payment: { label: string; outcome: string; duplicate: boolean };
  order: BuyerOrderSummary | null;
};

type Step = "catalog" | "details" | "review" | "payment" | "confirmation";

const EMPTY_SHIP: ShipTo = {
  name: "",
  company: "",
  line1: "",
  city: "",
  region: "",
  postalCode: "",
  country: "US",
};

const FICTIONAL_DEMO_SHIP: ShipTo = {
  name: "Jordan Example",
  company: "Northline Demo Shop",
  line1: "100 Sandbox Lane",
  city: "Fitchburg",
  region: "MA",
  postalCode: "01453",
  country: "US",
};

const STEPS: Array<{ id: Step; label: string; short: string }> = [
  { id: "catalog", label: "Part", short: "1. Part" },
  { id: "details", label: "Qty & shipping", short: "2. Details" },
  { id: "review", label: "Review quote", short: "3. Quote" },
  { id: "payment", label: "Simulate payment", short: "4. Payment" },
  { id: "confirmation", label: "Confirmation", short: "5. Done" },
];

function money(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function formatShortDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(parsed));
}

function formatShipToOneLine(ship: ShipTo): string {
  const parts = [
    ship.company || ship.name,
    ship.line1,
    [ship.city, ship.region].filter(Boolean).join(", "),
    ship.postalCode,
  ].filter(Boolean);
  return parts.join(" · ");
}

function buildRfqHandoffHref(
  params: {
    sku?: string;
    qty?: number;
    desc?: string;
    reason?: "held" | "custom" | "unknown";
  },
  basePath = "/",
): string {
  const search = new URLSearchParams({ handoff: "sandbox" });
  if (params.sku?.trim()) search.set("sku", params.sku.trim());
  if (params.qty && params.qty >= 1) search.set("qty", String(params.qty));
  if (params.desc?.trim()) search.set("desc", params.desc.trim());
  if (params.reason) search.set("reason", params.reason);
  return `${basePath}?${search.toString()}`;
}

function shipSignature(sku: string, quantity: number, ship: ShipTo): string {
  return JSON.stringify({
    sku,
    quantity,
    name: ship.name.trim(),
    company: ship.company.trim(),
    line1: ship.line1.trim(),
    city: ship.city.trim(),
    region: ship.region.trim().toUpperCase(),
    postalCode: ship.postalCode.trim(),
    country: ship.country.trim().toUpperCase(),
  });
}

async function postJson(
  url: string,
  body: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(extraHeaders || {}) },
    body: JSON.stringify(body),
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return { status: response.status, body: payload };
}

export function SandboxDesk({
  initialItems,
  initialCatalogError = "",
  initialUser = null,
  publicIntakeOnly = false,
}: {
  initialItems: BuyerCatalogItem[];
  initialCatalogError?: string;
  initialUser?: ClientAuthUser | null;
  publicIntakeOnly?: boolean;
}) {
  const [items, setItems] = useState<BuyerCatalogItem[]>(initialItems);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState(initialCatalogError);
  const [searchQuery, setSearchQuery] = useState("");
  const [heldQuantities, setHeldQuantities] = useState<Record<string, number>>({});

  const [step, setStep] = useState<Step>("catalog");
  const [selectedItem, setSelectedItem] = useState<BuyerCatalogItem | null>(null);
  const [quantityText, setQuantityText] = useState("1");
  const [shipTo, setShipTo] = useState<ShipTo>(EMPTY_SHIP);
  const [quote, setQuote] = useState<BuyerQuote | null>(null);
  const [quotedSignature, setQuotedSignature] = useState<string | null>(null);
  const [staleQuoteNotice, setStaleQuoteNotice] = useState(false);
  const [checkout, setCheckout] = useState<CheckoutView | null>(null);
  const [paymentFailed, setPaymentFailed] = useState(false);
  const [confirmedOrder, setConfirmedOrder] = useState<BuyerOrderSummary | null>(null);

  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [handoffHref, setHandoffHref] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [restoringConfirmation, setRestoringConfirmation] = useState(false);

  const submitLockRef = useRef(false);
  const customerHomeHref =
    initialUser?.emailVerified && initialUser.role === "owner"
      ? "/request-quote"
      : "/";

  // Optional search query from tour deep link (?q=PT4625-5M-6/18-MPI) filters catalog safely without starting checkout.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const initialQuery = (params.get("q") || "").trim().slice(0, 120);
    if (initialQuery) {
      setSearchQuery(initialQuery);
    }
  }, []);

  const parsedQuantity = useMemo(() => {
    const n = Number.parseInt(quantityText, 10);
    return Number.isFinite(n) ? n : 0;
  }, [quantityText]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const haystack = [item.sku, item.name, item.description, ...item.specs]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, searchQuery]);

  // Restore a completed confirmation on page reload without re-submitting payment.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const confirmedQuoteId = (params.get("confirmed") || "").trim();
    if (!confirmedQuoteId) return;

    let cancelled = false;
    setRestoringConfirmation(true);
    setErrorMsg("");
    fetch(`/api/sandbox/quotes/${encodeURIComponent(confirmedQuoteId)}`, {
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as BuyerQuote;
      })
      .then((restored) => {
        if (cancelled || !restored?.order) return;
        setQuote(restored);
        setShipTo(restored.shipTo);
        setQuantityText(String(restored.line.quantity));
        const match = items.find((it) => it.sku === restored.line.sku) || null;
        if (match) setSelectedItem(match);
        setConfirmedOrder(restored.order);
        setStep("confirmation");
      })
      .catch(() => {
        // Fall back to catalog view if the quote cannot be restored.
      })
      .finally(() => {
        if (!cancelled) setRestoringConfirmation(false);
      });
    return () => {
      cancelled = true;
    };
  }, [items]);

  const refreshCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError("");
    try {
      const res = await fetch("/api/sandbox/catalog", { cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setCatalogError(body.error || "Could not refresh the demo catalog.");
        return;
      }
      const data = (await res.json()) as { items?: BuyerCatalogItem[] };
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      setCatalogError("Could not reach the demo catalog. Please try again.");
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  function invalidateQuoteIfChanged(nextSku: string, nextQty: number, nextShip: ShipTo) {
    if (!quote || !quotedSignature) return;
    const currentSig = shipSignature(nextSku, nextQty, nextShip);
    if (currentSig !== quotedSignature) {
      setQuote(null);
      setQuotedSignature(null);
      setCheckout(null);
      setPaymentFailed(false);
      setStaleQuoteNotice(true);
    }
  }

  function updateQuantity(nextText: string) {
    setQuantityText(nextText);
    setErrorMsg("");
    const n = Number.parseInt(nextText, 10);
    if (selectedItem) {
      invalidateQuoteIfChanged(selectedItem.sku, Number.isFinite(n) ? n : 0, shipTo);
    }
  }

  function updateShipField<K extends keyof ShipTo>(field: K, value: ShipTo[K]) {
    const next = { ...shipTo, [field]: value };
    setShipTo(next);
    setErrorMsg("");
    if (selectedItem) {
      invalidateQuoteIfChanged(selectedItem.sku, parsedQuantity, next);
    }
  }

  function fillFictionalDemoAddress() {
    setShipTo(FICTIONAL_DEMO_SHIP);
    setErrorMsg("");
    if (selectedItem) {
      invalidateQuoteIfChanged(selectedItem.sku, parsedQuantity, FICTIONAL_DEMO_SHIP);
    }
  }

  function selectPartForCheckout(item: BuyerCatalogItem) {
    setErrorMsg("");
    setHandoffHref(null);
    setStaleQuoteNotice(false);
    setPaymentFailed(false);
    setConfirmedOrder(null);
    if (selectedItem?.sku !== item.sku) {
      setQuote(null);
      setQuotedSignature(null);
      setCheckout(null);
    }
    setSelectedItem(item);
    setStep("details");
  }

  function returnToCatalog() {
    setSelectedItem(null);
    setQuantityText("1");
    setShipTo(EMPTY_SHIP);
    setQuote(null);
    setQuotedSignature(null);
    setStaleQuoteNotice(false);
    setCheckout(null);
    setPaymentFailed(false);
    setConfirmedOrder(null);
    setErrorMsg("");
    setHandoffHref(null);
    setStep("catalog");
    try {
      window.history.replaceState({}, "", "/sandbox");
    } catch {}
  }

  function validateDetails(): string | null {
    if (!selectedItem) return "Choose a part from the demo catalog first.";
    if (!Number.isInteger(parsedQuantity) || parsedQuantity < 1 || parsedQuantity > 99) {
      return "Enter a quantity between 1 and 99.";
    }
    if (!shipTo.name.trim()) return "Enter a fictional recipient name.";
    if (!shipTo.company.trim()) return "Enter a fictional company or shop name.";
    if (!shipTo.line1.trim()) return "Enter a fictional street address.";
    if (!shipTo.city.trim()) return "Enter a city.";
    if (!shipTo.region.trim()) return "Enter a state (for example, MA).";
    if (!shipTo.postalCode.trim()) return "Enter a US ZIP code.";
    return null;
  }

  async function handleReviewDemoQuote(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedItem || busy || submitLockRef.current) return;
    const validationError = validateDetails();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    const normalizedShip: ShipTo = {
      name: shipTo.name.trim(),
      company: shipTo.company.trim(),
      line1: shipTo.line1.trim(),
      city: shipTo.city.trim(),
      region: shipTo.region.trim().toUpperCase(),
      postalCode: shipTo.postalCode.trim(),
      country: "US",
    };
    const nextSig = shipSignature(selectedItem.sku, parsedQuantity, normalizedShip);

    // If the quote already matches current details, return directly to review.
    if (quote && quotedSignature === nextSig) {
      setErrorMsg("");
      setStaleQuoteNotice(false);
      setStep("review");
      return;
    }

    submitLockRef.current = true;
    setBusy(true);
    setBusyLabel("Preparing demo quote…");
    setErrorMsg("");
    setHandoffHref(null);
    setStaleQuoteNotice(false);
    try {
      const result = await postJson("/api/sandbox/quotes", {
        kind: "catalog",
        sku: selectedItem.sku,
        description: selectedItem.description,
        quantity: parsedQuantity,
        shipTo: normalizedShip,
      });
      if (result.status === 409 || result.status === 422) {
        setErrorMsg(
          String(
            result.body.error ||
              "This part requires quoting desk review before it can be priced.",
          ),
        );
        setHandoffHref(
          buildRfqHandoffHref({
            sku: selectedItem.sku,
            qty: parsedQuantity,
            desc: selectedItem.name,
            reason: result.status === 409 ? "held" : "custom",
          }),
        );
        return;
      }
      if (!result.status || result.status >= 400) {
        setErrorMsg(String(result.body.error || "Could not create a demo quote."));
        return;
      }
      const nextQuote = result.body as unknown as BuyerQuote;
      setShipTo(normalizedShip);
      setQuote(nextQuote);
      setQuotedSignature(nextSig);
      setCheckout(null);
      setPaymentFailed(false);
      setStep("review");
    } catch {
      setErrorMsg(
        "Could not create a demo quote right now. Your entered quantity and address are still here.",
      );
    } finally {
      setBusy(false);
      setBusyLabel("");
      submitLockRef.current = false;
    }
  }

  async function handleContinueToPayment() {
    if (!quote || busy || submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    setBusyLabel("Opening simulated checkout…");
    setErrorMsg("");
    setHandoffHref(null);
    try {
      const result = await postJson(`/api/sandbox/quotes/${quote.quoteId}/checkout`, {});
      if (result.status === 409) {
        setErrorMsg(
          String(
            result.body.error ||
              "This part is now held for manual review and cannot proceed to checkout.",
          ),
        );
        setHandoffHref(
          buildRfqHandoffHref({
            sku: quote.line.sku,
            qty: quote.line.quantity,
            desc: quote.line.description,
            reason: "held",
          }),
        );
        return;
      }
      if (result.status >= 400) {
        setErrorMsg(String(result.body.error || "Could not open simulated payment."));
        return;
      }
      setCheckout(result.body as unknown as CheckoutView);
      setPaymentFailed(false);
      setStep("payment");
    } catch {
      setErrorMsg("Could not open simulated payment. Please try again.");
    } finally {
      setBusy(false);
      setBusyLabel("");
      submitLockRef.current = false;
    }
  }

  async function handleSimulateOutcome(outcome: "paid" | "failed") {
    if (!quote || !checkout || busy || submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    setBusyLabel(
      outcome === "paid"
        ? "Recording simulated payment…"
        : "Simulating failed payment…",
    );
    setErrorMsg("");
    setHandoffHref(null);
    try {
      let activeCheckoutId = checkout.checkout.checkoutId;
      // When retrying after a failed attempt, open a fresh checkout session for the same stored quote.
      if (outcome === "paid" && paymentFailed) {
        const reopened = await postJson(`/api/sandbox/quotes/${quote.quoteId}/checkout`, {});
        if (reopened.status >= 400) {
          setErrorMsg(
            String(reopened.body.error || "Could not start a fresh payment attempt."),
          );
          return;
        }
        const reopenedView = reopened.body as unknown as CheckoutView;
        setCheckout(reopenedView);
        activeCheckoutId = reopenedView.checkout.checkoutId;
      }

      const result = await postJson(`/api/sandbox/quotes/${quote.quoteId}/simulate`, {
        outcome,
        checkoutId: activeCheckoutId,
      });
      if (result.status === 409) {
        setErrorMsg(
          String(
            result.body.error ||
              "This part was placed on hold before payment completed.",
          ),
        );
        setHandoffHref(
          buildRfqHandoffHref({
            sku: quote.line.sku,
            qty: quote.line.quantity,
            desc: quote.line.description,
            reason: "held",
          }),
        );
        return;
      }
      if (result.status >= 400) {
        setErrorMsg(
          String(result.body.error || "The simulated payment could not be recorded."),
        );
        return;
      }
      const view = result.body as unknown as SimulateView;
      if (outcome === "paid" && view.order) {
        setPaymentFailed(false);
        setConfirmedOrder(view.order);
        setStep("confirmation");
        try {
          window.history.replaceState(
            {},
            "",
            `/sandbox?confirmed=${encodeURIComponent(quote.quoteId)}`,
          );
        } catch {}
      } else {
        setPaymentFailed(true);
        setErrorMsg(
          "Simulated payment did not go through. No order was placed, and your demo quote and shipping details are unchanged.",
        );
      }
    } catch {
      setErrorMsg("Could not record the simulated payment. Please try again.");
    } finally {
      setBusy(false);
      setBusyLabel("");
      submitLockRef.current = false;
    }
  }

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOutAllApi();
    } catch {}
    window.location.assign("/");
  }

  const currentStepIndex = STEPS.findIndex((s) => s.id === step);

  return (
    <div className="app">
      <header className="appbar">
        <Link href={customerHomeHref} className="brand" style={{ textDecoration: "none" }}>
          <BrandMark header />
          <span>
            Heaters &amp; Controls Co.<small>Browse Parts</small>
          </span>
        </Link>

        <nav aria-label="Customer navigation">
          <Link href={customerHomeHref} className="appbar-nav-link">
            <MessageSquare size={15} />
            Request a quote
          </Link>
          <Link
            href="/sandbox"
            className="appbar-nav-link selected"
            aria-current="page"
          >
            <ShoppingBag size={15} />
            Browse Parts
          </Link>
        </nav>

        <div className="bar-right">
          {initialUser && initialUser.emailVerified ? (
            <>
              {initialUser.role === "owner" && !publicIntakeOnly ? (
                <Button asChild size="sm" variant="outline" className="view-switch">
                  <Link href="/owner">
                    <ArrowLeftRight size={14} />
                    Owner Desk
                  </Link>
                </Button>
              ) : (
                <Button asChild size="sm" variant="outline" className="account-nav-btn">
                  <Link href="/my-requests">
                    <ClipboardList size={14} />
                    My requests
                  </Link>
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
                className="account-nav-btn"
              >
                <LogOut size={14} />
                {signingOut ? "Signing out…" : "Sign out"}
              </Button>
            </>
          ) : (
            <>
              {!publicIntakeOnly && (
                <Button asChild size="sm" variant="outline" className="view-switch">
                  <Link href="/owner">
                    <ArrowLeftRight size={14} />
                    Owner Desk
                  </Link>
                </Button>
              )}
              <Button asChild size="sm" variant="outline" className="signin-header-btn">
                <Link href="/sign-in">
                  <LogIn size={14} />
                  Sign in
                </Link>
              </Button>
            </>
          )}
        </div>
      </header>

      <div className="demo-mode-strip" data-demo-mode-banner="true" role="status">
        <span className="demo-mode-pill">Demo mode</span>
        <span>
          Local sandbox only — demo pricing is not a commercial offer, no card data is collected, and nothing is sent to MPI.
        </span>
      </div>

      <main className="shell sandbox-page-shell">
        <div className="sandbox-flow-wrap">
          {step !== "catalog" && (
            <ol className="sandbox-stepper" aria-label="Demo checkout progress">
              {STEPS.map((s, idx) => {
                const state =
                  idx < currentStepIndex
                    ? "done"
                    : idx === currentStepIndex
                      ? "current"
                      : "upcoming";
                return (
                  <li key={s.id} className={`sandbox-step-item ${state}`}>
                    <span className="sandbox-step-label">{s.short}</span>
                  </li>
                );
              })}
            </ol>
          )}

          {/* Persistent visible summary as the buyer advances through steps 2–4 */}
          {selectedItem &&
            (step === "details" || step === "review" || step === "payment") && (
              <aside
                className="sandbox-context-bar"
                aria-label="Current demo order summary"
                data-sandbox-summary="true"
              >
                <div className="sandbox-context-grid">
                  <div>
                    <span className="sandbox-context-label">Part</span>
                    <strong>{selectedItem.sku}</strong>
                    <small>{selectedItem.name}</small>
                  </div>
                  <div>
                    <span className="sandbox-context-label">Quantity</span>
                    <strong>
                      {parsedQuantity > 0
                        ? `${parsedQuantity} ${parsedQuantity === 1 ? "unit" : "units"}`
                        : "—"}
                    </strong>
                  </div>
                  <div>
                    <span className="sandbox-context-label">Destination</span>
                    <strong>
                      {shipTo.city.trim() || shipTo.postalCode.trim()
                        ? formatShipToOneLine(shipTo)
                        : "Enter fictional US address"}
                    </strong>
                  </div>
                  <div>
                    <span className="sandbox-context-label">Demo quote</span>
                    <strong>
                      {quote
                        ? `${money(quote.line.subtotalCents)} merch · ${quote.quoteId}`
                        : "Pending review"}
                    </strong>
                    {quote && <small>Tax &amp; freight pending</small>}
                  </div>
                </div>
              </aside>
            )}

          {restoringConfirmation && (
            <div className="card sandbox-state-card" role="status">
              Loading your saved demo order confirmation…
            </div>
          )}

          {errorMsg && (
            <div className="demo-error sandbox-alert" role="alert" data-sandbox-error="true">
              <AlertTriangle size={16} />
              <div className="sandbox-alert-body">
                <span>{errorMsg}</span>
                {handoffHref && (
                  <div className="sandbox-alert-actions">
                    <Button asChild size="sm">
                      <Link href={handoffHref}>Request a quote instead</Link>
                    </Button>
                  </div>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => {
                  setErrorMsg("");
                  setHandoffHref(null);
                }}
              >
                Dismiss
              </button>
            </div>
          )}

          {/* STEP 1: MPI DEMO CATALOG */}
          {step === "catalog" && !restoringConfirmation && (
            <section className="sandbox-stage" aria-label="MPI demo catalog">
              <div className="sandbox-stage-head">
                <div>
                  <h1>MPI demo catalog</h1>
                  <p>
                    Search authorized demo fixtures by part number or name. Eligible parts can run through a local demo quote and simulated payment; held or custom parts go straight to the quoting desk.
                  </p>
                </div>
              </div>

              <div className="card sandbox-search-card">
                <label className="search sandbox-search-field">
                  <Search size={16} />
                  <input
                    type="search"
                    aria-label="Search by part number or name"
                    placeholder="Search by part number or name…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="sandbox-clear-search"
                      aria-label="Clear search"
                      onClick={() => setSearchQuery("")}
                    >
                      <X size={15} />
                    </button>
                  )}
                </label>
              </div>

              {catalogLoading && (
                <div className="card sandbox-state-card" role="status">
                  Loading MPI demo catalog…
                </div>
              )}

              {catalogError && !catalogLoading && (
                <div className="card sandbox-state-card" role="alert">
                  <p>{catalogError}</p>
                  <div className="sandbox-card-actions">
                    <Button type="button" variant="outline" onClick={() => void refreshCatalog()}>
                      <RefreshCw size={15} />
                      Try again
                    </Button>
                    <Button asChild>
                      <Link href="/">Request a quote</Link>
                    </Button>
                  </div>
                </div>
              )}

              {!catalogLoading && !catalogError && filteredItems.length === 0 && (
                <div className="card sandbox-state-card" data-sandbox-empty="true">
                  <h2>No matching demo catalog part</h2>
                  <p>
                    We didn’t find a standard demo catalog item matching{" "}
                    <strong>“{searchQuery.trim()}”</strong>. Send it to our quoting desk so a person can identify the exact part and confirm current pricing.
                  </p>
                  <div className="sandbox-card-actions">
                    <Button asChild>
                      <Link
                        href={buildRfqHandoffHref(
                          {
                            desc: searchQuery.trim(),
                            qty: 1,
                            reason: "unknown",
                          },
                          customerHomeHref,
                        )}
                      >
                        Request a quote for “{searchQuery.trim()}”
                      </Link>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setSearchQuery("")}
                    >
                      Clear search
                    </Button>
                  </div>
                </div>
              )}

              {!catalogLoading && !catalogError && filteredItems.length > 0 && (
                <div className="sandbox-catalog-list" data-sandbox-catalog="true">
                  {filteredItems.map((item) => {
                    const heldQty = heldQuantities[item.sku] ?? 1;
                    return (
                      <article
                        key={item.sku}
                        className="card sandbox-catalog-item"
                        data-sandbox-part={item.sku}
                        data-sandbox-eligibility={item.eligibility}
                      >
                        <div className="sandbox-item-top">
                          <span className="sandbox-sku-badge">{item.sku}</span>
                          {item.demoCheckoutEligible ? (
                            <span className="sandbox-status-pill eligible">
                              Eligible for demo checkout
                            </span>
                          ) : (
                            <span className="sandbox-status-pill held">
                              Quote review required
                            </span>
                          )}
                        </div>

                        <h2>{item.name}</h2>
                        <p className="sandbox-item-desc">{item.description}</p>

                        {item.specs.length > 0 && (
                          <ul className="sandbox-spec-list" aria-label="Part specifications">
                            {item.specs.map((spec) => (
                              <li key={spec}>{spec}</li>
                            ))}
                          </ul>
                        )}

                        {item.demoCheckoutEligible ? (
                          <div className="sandbox-item-footer">
                            <p className="sandbox-item-note">
                              Demo pricing is calculated on the server after you enter quantity and fictional US shipping details.
                            </p>
                            <Button
                              type="button"
                              size="lg"
                              className="sandbox-primary-cta"
                              onClick={() => selectPartForCheckout(item)}
                            >
                              <Package size={16} />
                              Select for demo checkout
                            </Button>
                          </div>
                        ) : (
                          <div className="sandbox-item-footer">
                            <p className="sandbox-item-note">
                              This part needs a person to verify details before quoting. No online price or payment is offered.
                            </p>
                            <div className="sandbox-held-controls">
                              <label className="sandbox-inline-qty">
                                <span>Qty</span>
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  min={1}
                                  max={99}
                                  aria-label={`Quantity for ${item.sku}`}
                                  value={heldQty}
                                  onChange={(e) => {
                                    const n = Number.parseInt(e.target.value, 10);
                                    setHeldQuantities((prev) => ({
                                      ...prev,
                                      [item.sku]: Number.isFinite(n) && n >= 1 ? Math.min(99, n) : 1,
                                    }));
                                  }}
                                />
                              </label>
                              <Button asChild size="lg" variant="outline" className="sandbox-primary-cta">
                                <Link
                                  href={buildRfqHandoffHref(
                                    {
                                      sku: item.sku,
                                      qty: heldQty,
                                      desc: item.name,
                                      reason: "held",
                                    },
                                    customerHomeHref,
                                  )}
                                >
                                  Request a quote
                                </Link>
                              </Button>
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}

              <section className="card sandbox-shopfloor-card">
                <h2>Standing at a machine with a worn label or custom part?</h2>
                <p>
                  Snap a nameplate photo or describe what you have. Your request stays isolated in local demo mode.
                </p>
                <div className="sandbox-card-actions">
                  <Button asChild variant="outline">
                    <Link href={customerHomeHref}>Request a quote or send a photo</Link>
                  </Button>
                </div>
              </section>
            </section>
          )}

          {/* STEP 2: QUANTITY AND SHIPPING */}
          {step === "details" && selectedItem && (
            <section className="sandbox-stage" aria-label="Quantity and shipping">
              <div className="sandbox-stage-head">
                <button
                  type="button"
                  className="sandbox-back-link"
                  onClick={() => {
                    setErrorMsg("");
                    setStep("catalog");
                  }}
                >
                  <ArrowLeft size={15} />
                  Back to catalog
                </button>
                <h1>Quantity &amp; fictional shipping</h1>
                <p>
                  Enter the quantity and a fictional US shipping destination to calculate your demo quote on the server.
                </p>
              </div>

              {staleQuoteNotice && (
                <div className="rfq-notice sandbox-inline-banner" role="status">
                  <span>
                    You changed the quantity or shipping details. Review a fresh demo quote before continuing to simulated payment.
                  </span>
                </div>
              )}

              <form className="card sandbox-form-card" onSubmit={handleReviewDemoQuote} noValidate>
                <div className="sandbox-selected-part-strip">
                  <span className="sandbox-sku-badge">{selectedItem.sku}</span>
                  <strong>{selectedItem.name}</strong>
                  <span>{selectedItem.description}</span>
                </div>

                <div className="sandbox-qty-group">
                  <label htmlFor="sandbox-qty-input">Quantity (1–99)</label>
                  <div className="sandbox-qty-stepper">
                    <button
                      type="button"
                      aria-label="Decrease quantity"
                      disabled={busy || parsedQuantity <= 1}
                      onClick={() => updateQuantity(String(Math.max(1, (parsedQuantity || 1) - 1)))}
                    >
                      −
                    </button>
                    <input
                      id="sandbox-qty-input"
                      aria-label="Quantity"
                      inputMode="numeric"
                      min={1}
                      max={99}
                      type="number"
                      value={quantityText}
                      onChange={(e) => updateQuantity(e.target.value)}
                    />
                    <button
                      type="button"
                      aria-label="Increase quantity"
                      disabled={busy || parsedQuantity >= 99}
                      onClick={() => updateQuantity(String(Math.min(99, (parsedQuantity || 0) + 1)))}
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="sandbox-ship-head">
                  <h2>
                    <Truck size={16} /> Fictional US ship-to address
                  </h2>
                  <button
                    type="button"
                    className="rfq-inline-link sandbox-fill-sample"
                    onClick={fillFictionalDemoAddress}
                  >
                    Use fictional demo address
                  </button>
                </div>

                <div className="sandbox-form-grid">
                  <label className="sandbox-field">
                    Recipient name *
                    <input
                      type="text"
                      required
                      placeholder="e.g. Jordan Example"
                      value={shipTo.name}
                      onChange={(e) => updateShipField("name", e.target.value)}
                    />
                  </label>
                  <label className="sandbox-field">
                    Company or shop *
                    <input
                      type="text"
                      required
                      placeholder="e.g. Northline Demo Shop"
                      value={shipTo.company}
                      onChange={(e) => updateShipField("company", e.target.value)}
                    />
                  </label>
                  <label className="sandbox-field sandbox-field-full">
                    Street address *
                    <input
                      type="text"
                      required
                      placeholder="e.g. 100 Sandbox Lane"
                      value={shipTo.line1}
                      onChange={(e) => updateShipField("line1", e.target.value)}
                    />
                  </label>
                  <label className="sandbox-field">
                    City *
                    <input
                      type="text"
                      required
                      placeholder="e.g. Fitchburg"
                      value={shipTo.city}
                      onChange={(e) => updateShipField("city", e.target.value)}
                    />
                  </label>
                  <div className="sandbox-state-zip">
                    <label className="sandbox-field">
                      State *
                      <input
                        type="text"
                        required
                        maxLength={24}
                        placeholder="MA"
                        value={shipTo.region}
                        onChange={(e) => updateShipField("region", e.target.value)}
                      />
                    </label>
                    <label className="sandbox-field">
                      ZIP code *
                      <input
                        type="text"
                        required
                        inputMode="numeric"
                        placeholder="01453"
                        value={shipTo.postalCode}
                        onChange={(e) => updateShipField("postalCode", e.target.value)}
                      />
                    </label>
                  </div>
                </div>

                <p className="sandbox-item-note">
                  US demo addresses only. Use fictional contact and address details.
                </p>

                <div className="sandbox-card-actions">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setErrorMsg("");
                      setStep("catalog");
                    }}
                  >
                    Back to catalog
                  </Button>
                  <Button type="submit" size="lg" disabled={busy}>
                    {busy ? busyLabel || "Preparing demo quote…" : "Review demo quote"}
                  </Button>
                </div>
              </form>
            </section>
          )}

          {/* STEP 3: REVIEW DEMO QUOTE */}
          {step === "review" && quote && (
            <section
              className="sandbox-stage"
              aria-label="Review demo quote"
              data-sandbox-quote={quote.quoteId}
            >
              <div className="sandbox-stage-head">
                <button
                  type="button"
                  className="sandbox-back-link"
                  onClick={() => {
                    setErrorMsg("");
                    setStep("details");
                  }}
                >
                  <ArrowLeft size={15} />
                  Edit quantity or shipping
                </button>
                <h1>Review demo quote</h1>
                <p>
                  Confirm the part, quantity, shipping destination, and demo merchandise subtotal before continuing.
                </p>
              </div>

              <div className="card sandbox-review-card">
                <div className="sandbox-review-meta">
                  <div>
                    <span className="sandbox-context-label">Demo quote reference</span>
                    <strong>{quote.quoteId}</strong>
                  </div>
                  <div>
                    <span className="sandbox-context-label">Demo validity</span>
                    <strong>Until {formatShortDate(quote.expiresAt)}</strong>
                  </div>
                </div>

                <dl className="sandbox-dl sandbox-summary-dl">
                  <div>
                    <dt>Part</dt>
                    <dd>
                      <strong>{quote.line.sku}</strong> — {quote.line.description}
                    </dd>
                  </div>
                  <div>
                    <dt>Quantity</dt>
                    <dd>{quote.line.quantity}</dd>
                  </div>
                  <div>
                    <dt>Fictional ship-to</dt>
                    <dd>
                      {quote.shipTo.name}, {quote.shipTo.company}
                      <br />
                      {quote.shipTo.line1}, {quote.shipTo.city}, {quote.shipTo.region}{" "}
                      {quote.shipTo.postalCode}
                    </dd>
                  </div>
                </dl>

                <div className="sandbox-price-box" data-sandbox-price="true">
                  <div className="sandbox-price-row">
                    <span>Unit price (demo)</span>
                    <strong>{money(quote.line.unitPriceCents)}</strong>
                  </div>
                  <div className="sandbox-price-row subtotal">
                    <span>Merchandise subtotal ({quote.line.quantity} × {money(quote.line.unitPriceCents)})</span>
                    <strong>{money(quote.line.subtotalCents)}</strong>
                  </div>
                  <div className="sandbox-price-row pending" data-sandbox-tax="true">
                    <span>Tax</span>
                    <span>Pending (not included)</span>
                  </div>
                  <div className="sandbox-price-row pending" data-sandbox-freight="true">
                    <span>Freight</span>
                    <span>Pending (not included)</span>
                  </div>
                </div>

                <p className="sandbox-disclaimer">{quote.disclaimer} {quote.checkoutAmount.note}</p>

                <div className="sandbox-card-actions">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setErrorMsg("");
                      setStep("details");
                    }}
                  >
                    Edit quantity or shipping
                  </Button>
                  <Button
                    type="button"
                    size="lg"
                    disabled={busy}
                    onClick={() => void handleContinueToPayment()}
                  >
                    {busy ? busyLabel || "Opening checkout…" : "Continue to simulated payment"}
                  </Button>
                </div>
              </div>
            </section>
          )}

          {/* STEP 4: SIMULATE PAYMENT */}
          {step === "payment" && quote && checkout && (
            <section
              className="sandbox-stage"
              aria-label="Simulate payment"
              data-sandbox-checkout="true"
            >
              <div className="sandbox-stage-head">
                <button
                  type="button"
                  className="sandbox-back-link"
                  onClick={() => {
                    setErrorMsg("");
                    setStep("review");
                  }}
                >
                  <ArrowLeft size={15} />
                  Back to quote review
                </button>
                <h1>Simulated payment</h1>
                <p>
                  Complete this demo step using the server-stored merchandise amount. No card number is collected and no real charge is made.
                </p>
              </div>

              <div className="card sandbox-review-card">
                <div className="sandbox-payment-notice">
                  <ShieldCheck size={18} />
                  <div>
                    <strong>No card details collected</strong>
                    <p>
                      This demo confirms the server-stored amount locally. Tax and freight remain pending and are not treated as zero.
                    </p>
                  </div>
                </div>

                <div className="sandbox-price-box">
                  <div className="sandbox-price-row">
                    <span>Part</span>
                    <strong>
                      {quote.line.sku} × {quote.line.quantity}
                    </strong>
                  </div>
                  <div className="sandbox-price-row subtotal">
                    <span>Server-stored merchandise subtotal</span>
                    <strong>{money(checkout.checkout.amountCents)}</strong>
                  </div>
                  <div className="sandbox-price-row pending">
                    <span>Tax &amp; freight</span>
                    <span>Pending (not included)</span>
                  </div>
                </div>

                <div className="sandbox-card-actions">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setErrorMsg("");
                      setStep("review");
                    }}
                  >
                    Back to quote review
                  </Button>
                  <Button
                    type="button"
                    size="lg"
                    disabled={busy}
                    onClick={() => void handleSimulateOutcome("paid")}
                  >
                    {busy
                      ? busyLabel || "Recording…"
                      : paymentFailed
                        ? "Try simulated payment again"
                        : "Complete simulated payment"}
                  </Button>
                </div>
              </div>

              {/* Collapsed testing disclosure keeps test controls out of the main buyer flow */}
              <details className="sandbox-test-disclosure">
                <summary>Demo testing options</summary>
                <div className="sandbox-test-disclosure-body">
                  <p>
                    Need to verify failure handling? Simulate a declined payment below to confirm no order is recorded and that retrying still works.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleSimulateOutcome("failed")}
                  >
                    Simulate failed payment
                  </Button>
                </div>
              </details>
            </section>
          )}

          {/* STEP 5: CONFIRMATION (CUSTOMER-SAFE — NO SUPPLIER PO DETAILS) */}
          {step === "confirmation" && confirmedOrder && (
            <section
              className="sandbox-stage"
              aria-label="Demo order confirmation"
              data-sandbox-confirmation={confirmedOrder.orderReference}
            >
              <div className="rfq-receipt-hero sandbox-confirm-hero">
                <div className="rfq-receipt-badge">
                  <CheckCircle2 size={18} />
                  <span>Demo order recorded locally</span>
                </div>
                <h1>Reference {confirmedOrder.orderReference}</h1>
                <p>
                  Your simulated demo payment was recorded locally in this sandbox. No real payment was charged, no outbound email was sent, and no live supplier order was placed.
                </p>
              </div>

              <div className="card sandbox-review-card">
                <h2>What was recorded</h2>
                <dl className="sandbox-dl sandbox-summary-dl">
                  <div>
                    <dt>Order reference</dt>
                    <dd>
                      <strong data-sandbox-order-ref="true">
                        {confirmedOrder.orderReference}
                      </strong>
                    </dd>
                  </div>
                  <div>
                    <dt>Demo quote reference</dt>
                    <dd>{confirmedOrder.quoteId}</dd>
                  </div>
                  <div>
                    <dt>Part</dt>
                    <dd>
                      <strong>{confirmedOrder.sku}</strong> — {confirmedOrder.description}
                    </dd>
                  </div>
                  <div>
                    <dt>Quantity</dt>
                    <dd>{confirmedOrder.quantity}</dd>
                  </div>
                  <div>
                    <dt>Fictional ship-to</dt>
                    <dd>
                      {confirmedOrder.shipTo.name}, {confirmedOrder.shipTo.company}
                      <br />
                      {confirmedOrder.shipTo.line1}, {confirmedOrder.shipTo.city},{" "}
                      {confirmedOrder.shipTo.region} {confirmedOrder.shipTo.postalCode}
                    </dd>
                  </div>
                </dl>

                <div className="sandbox-price-box">
                  <div className="sandbox-price-row">
                    <span>Unit price (demo)</span>
                    <strong>{money(confirmedOrder.unitPriceCents)}</strong>
                  </div>
                  <div className="sandbox-price-row subtotal">
                    <span>Simulated merchandise payment</span>
                    <strong>{money(confirmedOrder.subtotalCents)}</strong>
                  </div>
                  <div className="sandbox-price-row pending">
                    <span>Tax &amp; freight</span>
                    <span>Pending (not included)</span>
                  </div>
                </div>

                <div className="sandbox-card-actions">
                  <Button type="button" size="lg" onClick={returnToCatalog}>
                    <ShoppingBag size={16} />
                    Back to Browse Parts
                  </Button>
                  <Button asChild variant="outline">
                    <Link href={customerHomeHref}>Request a quote for another part</Link>
                  </Button>
                </div>
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
