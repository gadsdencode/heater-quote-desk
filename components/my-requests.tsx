"use client";
import React, { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronRight,
  ClipboardList,
  CopyPlus,
  FileText,
  LogOut,
  Plus,
} from "lucide-react";
import type {
  CustomerSafeRequestDetail,
  CustomerSafeRequestSummary,
} from "@/lib/customer-history";
import {
  reorderCustomerRequestApi,
  signOutAllApi,
  type ClientAuthUser,
} from "@/lib/customer-client";
import { BrandMark } from "./shared/quote-ui";
import { Button } from "./ui/button";

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function clearClientPrivateState() {
  try {
    window.sessionStorage.clear();
  } catch {}
  try {
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith("rfq_")) {
        window.localStorage.removeItem(k);
      }
    }
  } catch {}
}

function CustomerAccountHeader({
  user,
  active,
}: {
  user: ClientAuthUser;
  active: "list" | "detail";
}) {
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      clearClientPrivateState();
      await signOutAllApi();
    } catch {
      // Proceed to root even if network interrupted
    } finally {
      window.location.assign("/");
    }
  }

  return (
    <header className="appbar">
      <Link href="/" className="brand" style={{ textDecoration: "none" }}>
        <BrandMark header />
        <span>
          Heaters &amp; Controls Co.<small>My requests</small>
        </span>
      </Link>
      <nav aria-label="Customer account">
        <Link href="/" className="nav-link-btn">
          <Plus size={15} />
          New request
        </Link>
        <Link
          href="/my-requests"
          className={"nav-link-btn" + (active === "list" ? " selected" : "")}
        >
          <ClipboardList size={15} />
          My requests
        </Link>
      </nav>
      <div className="bar-right">
        <span className="account-email-pill" title={user.email}>
          {user.email}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={signingOut}
          onClick={() => void handleSignOut()}
        >
          <LogOut size={14} />
          {signingOut ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </header>
  );
}

export function MyRequestsListView({
  user,
  requests,
}: {
  user: ClientAuthUser;
  requests: CustomerSafeRequestSummary[];
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState("");

  async function handleStartNewFrom(quoteId: string) {
    if (busyId) return;
    setBusyId(quoteId);
    setErr("");
    try {
      await reorderCustomerRequestApi(quoteId);
      window.location.assign("/");
    } catch (e) {
      setErr(
        e instanceof Error
          ? e.message
          : "Could not start a new request from this saved request.",
      );
      setBusyId(null);
    }
  }

  return (
    <div className="app">
      <CustomerAccountHeader user={user} active="list" />
      <main className="shell">
        <section className="list-shell">
          <div className="list-head my-requests-head">
            <div>
              <h1>My requests</h1>
              <p>
                {requests.length === 0
                  ? "Requests submitted while signed in or saved from a receipt will appear here."
                  : `${requests.length} saved quote ${requests.length === 1 ? "request" : "requests"} for ${user.email}`}
              </p>
            </div>
            <Button asChild size="sm">
              <Link href="/">
                <Plus size={15} />
                New quote request
              </Link>
            </Button>
          </div>

          {err && (
            <p className="error" role="alert" style={{ marginBottom: "12px" }}>
              {err}
            </p>
          )}

          {requests.length === 0 ? (
            <div className="card my-requests-empty">
              <h2>No saved requests yet</h2>
              <p>
                Submit a quote request while signed in — or save a guest receipt
                after submitting — to keep a personal history you can reference
                in future quotes.
              </p>
              <Button asChild>
                <Link href="/">Start a quote request</Link>
              </Button>
            </div>
          ) : (
            <div className="card my-requests-list">
              {requests.map((req) => (
                <article
                  key={req.quoteId}
                  className="my-request-row"
                  data-request-reference={req.reference}
                >
                  <Link href={req.url} className="my-request-main">
                    <div className="my-request-top">
                      <span className="my-request-ref">{req.reference}</span>
                      <span className="chip">{req.status}</span>
                      <span className="my-request-date">
                        {formatShortDate(req.submittedAt)}
                      </span>
                    </div>
                    <h2>{req.title}</h2>
                    <p className="my-request-desc">
                      {req.description.length > 180
                        ? req.description.slice(0, 177) + "…"
                        : req.description}
                    </p>
                    <div className="my-request-meta">
                      <span>
                        Qty {req.quantity}{" "}
                        {req.quantity === 1 ? "unit" : "units"}
                      </span>
                      {req.machine && <span>· {req.machine}</span>}
                      {req.manufacturer && <span>· {req.manufacturer}</span>}
                    </div>
                  </Link>
                  <div className="my-request-actions">
                    <Button asChild size="sm" variant="outline">
                      <Link href={req.url}>
                        Open
                        <ChevronRight size={14} />
                      </Link>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyId === req.quoteId}
                      onClick={() => void handleStartNewFrom(req.quoteId)}
                    >
                      <CopyPlus size={14} />
                      {busyId === req.quoteId
                        ? "Preparing…"
                        : "Start new request"}
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

export function MyRequestDetailView({
  user,
  request,
}: {
  user: ClientAuthUser;
  request: CustomerSafeRequestDetail;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function handleStartNewFrom() {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await reorderCustomerRequestApi(request.quoteId);
      window.location.assign("/");
    } catch (e) {
      setErr(
        e instanceof Error
          ? e.message
          : "Could not start a new request from this saved request.",
      );
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <CustomerAccountHeader user={user} active="detail" />
      <main className="shell">
        <section
          className="list-shell"
          data-saved-request-reference={request.reference}
        >
          <div className="my-requests-back">
            <Link className="rfq-inline-link" href="/my-requests">
              <ArrowLeft size={14} style={{ display: "inline", marginRight: 4 }} />
              Back to My requests
            </Link>
          </div>

          <div className="rfq-receipt-hero" style={{ marginBottom: "16px" }}>
            <div className="rfq-receipt-badge">
              <ClipboardList size={16} />
              <span>Previous quote request · {request.status}</span>
            </div>
            <h1>
              {request.reference} — {request.title}
            </h1>
            <p>
              Submitted on {formatShortDate(request.submittedAt)}.{" "}
              {request.statusNote}
            </p>
          </div>

          {err && (
            <p className="error" role="alert" style={{ marginBottom: "12px" }}>
              {err}
            </p>
          )}

          <div className="rfq-review-highlights" style={{ marginBottom: "16px" }}>
            <div className="rfq-highlight-tile">
              <span>Reference</span>
              <strong>{request.reference}</strong>
            </div>
            <div className="rfq-highlight-tile">
              <span>Status</span>
              <strong>{request.status}</strong>
            </div>
            <div className="rfq-highlight-tile">
              <span>Quantity requested</span>
              <strong>
                {request.quantity} {request.quantity === 1 ? "unit" : "units"}
              </strong>
            </div>
          </div>

          <div className="rfq-section-card" style={{ marginBottom: "14px" }}>
            <h4>Requested item</h4>
            <p className="preserve">{request.description}</p>
            <dl className="rfq-review-dl">
              {request.manufacturer && (
                <div>
                  <dt>Manufacturer</dt>
                  <dd>{request.manufacturer}</dd>
                </div>
              )}
              {request.machine && (
                <div>
                  <dt>Machine / application</dt>
                  <dd>{request.machine}</dd>
                </div>
              )}
              <div>
                <dt>Requested part number</dt>
                <dd>
                  {request.requestedPartNumber ||
                    (request.partNumberUnknown
                      ? "Unknown / worn off"
                      : "Not specified")}
                </dd>
              </div>
              {request.confirmedPartNumber && (
                <div>
                  <dt>Verified part on this request</dt>
                  <dd>{request.confirmedPartNumber}</dd>
                </div>
              )}
              {request.earlierOrderRef && (
                <div>
                  <dt>Earlier order reference</dt>
                  <dd>{request.earlierOrderRef}</dd>
                </div>
              )}
              {request.neededByDate && (
                <div>
                  <dt>Needed by</dt>
                  <dd>{request.neededByDate}</dd>
                </div>
              )}
            </dl>
          </div>

          {request.specs.length > 0 && (
            <div className="rfq-section-card" style={{ marginBottom: "14px" }}>
              <h4>Recorded specifications</h4>
              <ul className="rfq-detail-list">
                {request.specs.map((spec) => (
                  <li key={spec.label + spec.value}>
                    <b>{spec.label}:</b> {spec.value}{" "}
                    <span
                      className={
                        "rfq-origin-tag " +
                        (spec.certainty === "confirmed"
                          ? "confirmed"
                          : spec.certainty === "uncertain"
                            ? "uncertain"
                            : "unknown")
                      }
                    >
                      {spec.certainty === "confirmed"
                        ? "Customer provided"
                        : spec.certainty === "uncertain"
                          ? "Uncertain clue"
                          : "Not sure"}
                    </span>
                    {spec.note ? <span className="rfq-muted-line"> {spec.note}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {request.attachments.length > 0 && (
            <div className="rfq-section-card" style={{ marginBottom: "14px" }}>
              <h4>Attached files ({request.attachments.length})</h4>
              <ul className="rfq-detail-list">
                {request.attachments.map((att, idx) => (
                  <li key={att.name + idx}>
                    <FileText
                      size={14}
                      style={{ display: "inline", marginRight: 6 }}
                    />
                    {att.name}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="rfq-step-footer">
            <Button
              type="button"
              disabled={busy}
              onClick={() => void handleStartNewFrom()}
            >
              <CopyPlus size={15} />
              {busy
                ? "Preparing new request…"
                : "Start new request from these details"}
            </Button>
          </div>
          <p className="rfq-muted-line" style={{ marginTop: "8px" }}>
            Starting a new request leaves {request.reference} intact. Current
            pricing and part fit are always confirmed by our team before
            quoting.
          </p>
        </section>
      </main>
    </div>
  );
}
