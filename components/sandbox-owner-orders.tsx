"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  PackageCheck,
  RefreshCw,
  Search,
  ShieldAlert,
  Truck,
  X,
} from "lucide-react";
import { Button } from "./ui/button";
import type { LocalPurchaseOrder } from "@/lib/sandbox/delivery";

function money(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function formatDateTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(parsed));
}

function formatShipTo(shipTo: Record<string, string>): string {
  const lineA = [shipTo.name, shipTo.company].filter(Boolean).join(", ");
  const lineB = [
    shipTo.line1,
    [shipTo.city, shipTo.region].filter(Boolean).join(", "),
    shipTo.postalCode,
    shipTo.country,
  ]
    .filter(Boolean)
    .join(" ");
  return [lineA, lineB].filter(Boolean).join(" — ");
}

export function SandboxOwnerOrders({
  initialOrders,
  onOrdersCountChange,
}: {
  initialOrders: LocalPurchaseOrder[];
  onOrdersCountChange?: (count: number) => void;
}) {
  const [orders, setOrders] = useState<LocalPurchaseOrder[]>(initialOrders);
  const [selectedPoNumber, setSelectedPoNumber] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  const refreshOrders = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const res = await fetch("/api/sandbox/orders", { cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setErr(body.error || "Could not load demo orders.");
        return;
      }
      const data = (await res.json()) as { orders?: LocalPurchaseOrder[] };
      if (Array.isArray(data.orders)) {
        setOrders(data.orders);
        onOrdersCountChange?.(data.orders.length);
      }
    } catch {
      setErr("Could not reach the local demo orders store. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [onOrdersCountChange]);

  useEffect(() => {
    void refreshOrders();
  }, [refreshOrders]);

  const filteredOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter((order) => {
      const haystack = [
        order.orderReference,
        order.poNumber,
        order.quoteId,
        order.part,
        order.partDescription || "",
        order.shipTo.name || "",
        order.shipTo.company || "",
        order.shipTo.city || "",
        order.shipTo.postalCode || "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [orders, query]);

  const selectedOrder = useMemo(
    () => orders.find((order) => order.poNumber === selectedPoNumber) ?? null,
    [orders, selectedPoNumber],
  );

  return (
    <section
      className="list-shell sandbox-owner-shell"
      aria-label="Demo orders"
      data-sandbox-owner-orders="true"
    >
      <div className="list-head sandbox-owner-head">
        <div>
          <div className="sandbox-owner-title-row">
            <h1>Demo orders</h1>
            <span className="demo-mode-pill">Demo mode</span>
          </div>
          <p>
            {orders.length} local test {orders.length === 1 ? "order" : "orders"} recorded from the MPI demo catalog.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => void refreshOrders()}
        >
          <RefreshCw size={14} className={loading ? "spin" : ""} />
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      <div className="sandbox-local-status-banner" role="status">
        <ShieldAlert size={16} />
        <span>
          <strong>Recorded locally. Not sent to MPI.</strong> No live supplier messages, emails, or charges are sent from this demo.
        </span>
      </div>

      {err && (
        <div className="demo-error sandbox-alert" role="alert">
          <span>{err}</span>
          <button type="button" onClick={() => setErr("")}>
            Dismiss
          </button>
        </div>
      )}

      {selectedOrder ? (
        <article
          className="card sandbox-order-detail"
          data-sandbox-po-card={selectedOrder.poNumber}
          data-sandbox-order-detail={selectedOrder.orderReference}
        >
          <div className="sandbox-detail-top">
            <button
              type="button"
              className="sandbox-back-link"
              onClick={() => setSelectedPoNumber(null)}
            >
              <ArrowLeft size={15} />
              Back to demo orders
            </button>
            <span className="sandbox-status-pill local" data-po-status={selectedOrder.status}>
              Recorded locally. Not sent to MPI.
            </span>
          </div>

          <div className="sandbox-detail-hero">
            <div>
              <span className="sandbox-context-label">TEST PO number</span>
              <h2>{selectedOrder.poNumber}</h2>
            </div>
            <div>
              <span className="sandbox-context-label">Customer order reference</span>
              <strong data-owner-order-ref={selectedOrder.orderReference}>
                {selectedOrder.orderReference}
              </strong>
            </div>
          </div>

          <dl className="sandbox-dl sandbox-detail-dl">
            <div>
              <dt>Supplier status</dt>
              <dd>
                <strong>Recorded locally. Not sent to MPI.</strong>
              </dd>
            </div>
            <div>
              <dt>Simulated payment status</dt>
              <dd>
                <strong>
                  {selectedOrder.paymentLabel || "Simulated payment"} — Paid (sandbox only, no real charge)
                </strong>
                {typeof selectedOrder.subtotalCents === "number" && (
                  <span>
                    {" "}
                    · {money(selectedOrder.subtotalCents)} merchandise (tax &amp; freight pending)
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt>Part</dt>
              <dd>
                <strong>{selectedOrder.part}</strong>
                {selectedOrder.partDescription ? ` — ${selectedOrder.partDescription}` : ""}
              </dd>
            </div>
            <div>
              <dt>Quantity</dt>
              <dd>
                {selectedOrder.quantity} {selectedOrder.quantity === 1 ? "unit" : "units"}
              </dd>
            </div>
            <div>
              <dt>Quote reference</dt>
              <dd>{selectedOrder.quoteId}</dd>
            </div>
            <div>
              <dt>Fictional ship-to</dt>
              <dd>
                <span className="sandbox-ship-line">
                  <Truck size={14} />
                  <span>{formatShipTo(selectedOrder.shipTo)}</span>
                </span>
              </dd>
            </div>
            <div>
              <dt>Drop-ship instructions</dt>
              <dd className="sandbox-dropship-box">{selectedOrder.dropShipInstructions}</dd>
            </div>
            <div>
              <dt>Recorded</dt>
              <dd>{formatDateTime(selectedOrder.createdAt)}</dd>
            </div>
          </dl>
        </article>
      ) : (
        <div className="card sandbox-owner-list-card">
          <label className="search sandbox-search-field">
            <Search size={16} />
            <input
              type="search"
              placeholder="Find by order reference, TEST PO, quote, or part…"
              aria-label="Search demo orders"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="sandbox-clear-search"
                aria-label="Clear search"
                onClick={() => setQuery("")}
              >
                <X size={15} />
              </button>
            )}
          </label>

          {loading && orders.length === 0 ? (
            <div className="sandbox-owner-empty" role="status">
              Loading demo orders…
            </div>
          ) : orders.length === 0 ? (
            <div className="sandbox-owner-empty" data-sandbox-orders-empty="true">
              <PackageCheck size={24} />
              <h2>No demo orders yet</h2>
              <p>
                Completed simulated payments from the MPI demo catalog will appear here with their local TEST PO number. Failed, canceled, unpaid, and held attempts create no order.
              </p>
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="sandbox-owner-empty">
              <h2>No matching demo order</h2>
              <p>
                No local demo order matched <strong>“{query.trim()}”</strong>.
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => setQuery("")}>
                Clear search
              </Button>
            </div>
          ) : (
            <div className="sandbox-owner-rows">
              {filteredOrders.map((order) => (
                <button
                  type="button"
                  key={order.poNumber}
                  className="listrow sandbox-owner-row"
                  data-sandbox-po-row={order.poNumber}
                  data-sandbox-order-ref-row={order.orderReference}
                  onClick={() => setSelectedPoNumber(order.poNumber)}
                >
                  <span className="sandbox-owner-row-main">
                    <span className="sandbox-owner-row-top">
                      <b>{order.orderReference}</b>
                      <span className="sandbox-sku-badge">{order.poNumber}</span>
                    </span>
                    <small>
                      {order.part} · Qty {order.quantity} · {order.shipTo.company || order.shipTo.name}
                    </small>
                    <span className="sandbox-owner-row-badges">
                      <span className="sandbox-mini-badge paid">Simulated payment · Paid</span>
                      <span className="sandbox-mini-badge local">
                        Recorded locally. Not sent to MPI.
                      </span>
                    </span>
                  </span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
