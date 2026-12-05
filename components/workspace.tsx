"use client";
import { useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertTriangle,
  Archive,
  ArrowLeftRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCheck2,
  FileText,
  Globe,
  Image as ImageIcon,
  Inbox,
  Layers2,
  Layers3,
  LogOut,
  Mail,
  MessageSquare,
  PackageCheck,
  Paperclip,
  PencilLine,
  Phone,
  Plus,
  Search,
  Sparkles,
  ZoomIn,
} from "lucide-react";
import { Button } from "./ui/button";
import { DemoTourCard, DemoTourTrigger, type DemoTourStep } from "./demo-tour";
import { Dialog } from "./dialog";
import { Intake } from "./intake";
import { IntakeTriageSummary } from "./intake-triage";
import { RecordImport } from "./records";
import { SandboxOwnerOrders } from "./sandbox-owner-orders";
import { BrandMark } from "./shared/quote-ui";
import type { LocalPurchaseOrder } from "@/lib/sandbox/delivery";
import { api, readableDate, type Workspace } from "@/lib/client";
import { signOutAllApi } from "@/lib/customer-client";
import {
  clarificationText,
  confirmationDecision,
  matchesFor,
  money,
  quoteMeasurementLines,
  quoteNo,
  resolveQuoteAccount,
  stateName,
  type Attachment,
  type ConfirmationDecision,
  type Draft,
  type Match,
  type Quote,
} from "@/lib/domain";

const Chat = dynamic(() => import("./copilot"), {
  ssr: false,
  loading: () => (
    <div className="chat-loading" role="status">
      Opening quote copilot…
    </div>
  ),
});

type Panel =
  | "new"
  | "scan"
  | "context"
  | "request"
  | "photo"
  | "clarification"
  | "pricing"
  | "sources"
  | "draft"
  | "reply"
  | null;

type DossierProps = {
  q: Quote;
  matches: Match[];
  decision: ConfirmationDecision;
  photo: Attachment | null;
  otherFiles: Attachment[];
  phase: number;
  stepLabel: string;
  onOpen: (p: Panel) => void;
  onShowDraft: (d: Draft) => void;
};

function ChannelIcon({
  channel,
  size,
}: {
  channel: Quote["channel"];
  size: number;
}) {
  if (channel === "Outlook") return <Mail size={size} />;
  if (channel === "Web") return <Globe size={size} />;
  return <Phone size={size} />;
}

function Dossier({
  q,
  matches,
  decision,
  photo,
  otherFiles,
  phase,
  stepLabel,
  onOpen,
  onShowDraft,
}: DossierProps) {
  const historyCount = matches.filter(
    (m) => !m.id.startsWith("catalog-"),
  ).length;
  const catalogCount = matches.length - historyCount;
  const sourcesTitle =
    historyCount && catalogCount
      ? "Source records"
      : historyCount
        ? "Prior orders"
        : catalogCount
          ? "Catalog matches"
          : "Source records";
  const latestReply = q.replies.at(-1);
  const measurementLines = quoteMeasurementLines(q);

  return (
    <>
      <div className="dossier-body">
        <div className="folio">
          <Layers2 size={15} />
          <span>{quoteNo(q)}</span>
          {q.sample && <span className="folio-tag">Sample</span>}
        </div>
        <h1>{q.title}</h1>
        <div className="customer">{q.customer}</div>

        {photo && (
          <button
            type="button"
            className="request-photo"
            onClick={() => onOpen("photo")}
            aria-label={"Enlarge attachment " + photo.name}
          >
            <img
              src={photo.url}
              alt={photo.name + " from " + q.customer}
            />
            <span className="photo-label">
              <ImageIcon size={13} />
              Customer photo
            </span>
            <span className="zoom" aria-hidden>
              <ZoomIn size={15} />
            </span>
          </button>
        )}

        {otherFiles.length > 0 && (
          <div className="dossier-files">
            {otherFiles.map((f) => (
              <a
                key={f.url}
                href={f.url}
                target="_blank"
                rel="noreferrer"
                className="dossier-file"
              >
                <FileText size={14} />
                <span>{f.name}</span>
                <ExternalLink size={12} />
              </a>
            ))}
          </div>
        )}

        <dl className="metadata">
          <div>
            <dt>Requested</dt>
            <dd>
              {q.quantity} {q.quantity === 1 ? "unit" : "units"}
            </dd>
          </div>
          <div>
            <dt>Intake</dt>
            <dd>
              <ChannelIcon channel={q.channel} size={13} />
              {q.channel}
            </dd>
          </div>
          <div>
            <dt>Unit price</dt>
            <dd>
              {q.priceCents === null
                ? q.confirmed
                  ? "Pending cost"
                  : "Pending part"
                : money(q.priceCents)}
            </dd>
          </div>
          {q.priceCents !== null && (
            <div>
              <dt>Quote total</dt>
              <dd>{money(q.priceCents * q.quantity)}</dd>
            </div>
          )}
          {measurementLines.map((m) => (
            <div key={m.label}>
              <dt>{m.label}</dt>
              <dd>{m.formatted}</dd>
            </div>
          ))}
        </dl>

        <IntakeTriageSummary quote={q} decision={decision} />

        {!q.confirmed && decision.conflict && (
          <div className="dossier-conflict" role="alert">
            <AlertTriangle size={14} />
            <span>
              Conflicting evidence: customer choice vs. unconfirmed OCR reading.
            </span>
          </div>
        )}

        {q.confirmed && (
          <div className="dossier-line">
            <div className="dossier-line-head">
              <h3>Quote line</h3>
              <span className="dossier-badge">
                <Check size={12} />
                Confirmed
              </span>
            </div>
            <div className="lineitem">
              <b>{q.confirmed.part}</b>
              <span>Qty {q.quantity}</span>
              <span>
                Unit price{" "}
                <strong>
                  {q.priceCents === null ? "—" : money(q.priceCents)}
                </strong>
              </span>
            </div>
            <p className="dossier-ref">
              Last quoted ·{" "}
              {q.confirmed.lastCents === null
                ? "Unavailable"
                : money(q.confirmed.lastCents)}{" "}
              (reference)
            </p>
            {q.approved && (
              <a
                className="dossier-pdf"
                href={"/api/quotes/" + q.id + "/pdf"}
                target="_blank"
                rel="noreferrer"
              >
                <Paperclip size={13} />
                Open branded quote PDF
                <ExternalLink size={12} />
              </a>
            )}
          </div>
        )}

        <button
          type="button"
          className="read-request"
          onClick={() => onOpen("request")}
        >
          <ChannelIcon channel={q.channel} size={15} />
          Customer request
          <ChevronRight size={15} />
        </button>

        {latestReply && (
          <div className="dossier-reply">
            <span>Latest reply</span>
            <p>{latestReply.text}</p>
          </div>
        )}

        <div className="dossier-sources">
          <div className="dossier-sources-head">
            <h3>
              {sourcesTitle} <span>{matches.length}</span>
            </h3>
            {matches.length > 0 && (
              <button
                type="button"
                className="dossier-action"
                onClick={() => onOpen("sources")}
              >
                Review
              </button>
            )}
          </div>
          {matches.length > 0 ? (
            matches.map((m) => {
              const isCatalog = m.id.startsWith("catalog-");
              return (
                <a
                  key={m.id}
                  href={m.url}
                  target="_blank"
                  rel="noreferrer"
                  className="dossier-source-link"
                >
                  {isCatalog ? <BookOpen size={15} /> : <FileText size={15} />}
                  <span className="dossier-source-text">
                    <b>{m.source}</b>
                    <small>{m.part}</small>
                  </span>
                  <ExternalLink size={13} />
                </a>
              );
            })
          ) : (
            <p className="dossier-empty">
              No prior order or catalog match yet.
            </p>
          )}
          <div className="dossier-links">
            {q.clarification && (
              <button
                type="button"
                className="dossier-link"
                onClick={() => onShowDraft(q.clarification!)}
              >
                View clarification draft
              </button>
            )}
            {q.delivery && (
              <button
                type="button"
                className="dossier-link"
                onClick={() => onShowDraft(q.delivery!)}
              >
                View prepared draft
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="dossier-foot">
        <BookOpen size={15} />
        <span>Quote context</span>
        <span className="dossier-step">
          {phase + 1}/4 · {stepLabel}
        </span>
      </div>
    </>
  );
}

export function WorkspaceView({
  initial,
  ownerEmail,
  sandboxActive = false,
  initialSandboxOrders = [],
}: {
  initial: Workspace;
  ownerEmail?: string;
  sandboxActive?: boolean;
  initialSandboxOrders?: LocalPurchaseOrder[];
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [ownerTourOpen, setOwnerTourOpen] = useState(false);
  const [ownerTourStep, setOwnerTourStep] = useState(0);
  const [sandboxOrderCount, setSandboxOrderCount] = useState(
    initialSandboxOrders.length,
  );
  const ownerTourTriggerRef = useRef<HTMLButtonElement>(null);
  const [data, setData] = useState(initial),
    [id, setId] = useState(initial.quotes[0].id),
    [tab, setTab] = useState<
      "Workbench" | "Quote queue" | "Source library" | "Demo orders"
    >("Workbench");
  const [minimized, setMinimized] = useState(false),
    [panel, setPanel] = useState<Panel>(null),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [activity, setActivity] = useState(""),
    [note, setNote] = useState("");
  const [query, setQuery] = useState(""),
    [cost, setCost] = useState(""),
    [markup, setMarkup] = useState("25"),
    [price, setPrice] = useState(""),
    [draft, setDraft] = useState<Draft | null>(null),
    [correctionNote, setCorrectionNote] = useState("");

  const q = data.quotes.find((x) => x.id === id) ?? data.quotes[0];
  const matches = useMemo(
    () =>
      matchesFor(q, data.records).sort((a, b) =>
        a.source.localeCompare(b.source),
      ),
    [q, data.records],
  );
  const decision = useMemo(
    () => confirmationDecision(q, matches),
    [q, matches],
  );
  const hasEligiblePart =
    !q.confirmed &&
    !decision.conflict &&
    !decision.needsClarification &&
    decision.eligibleMatchIds.length > 0;
  const unresolved =
    Boolean(decision.conflict) ||
    decision.needsClarification ||
    (q.replies.length > 0 && !decision.eligibleMatchIds.length);
  const state = stateName(q);
  const photo = q.files.find((f) => f.mime.startsWith("image/")) ?? null;
  const otherFiles = q.files.filter((f) => f !== photo);
  const requestMeasurements = useMemo(() => quoteMeasurementLines(q), [q]);
  const requestAccount = useMemo(() => resolveQuoteAccount(q), [q]);

  function changeQuote(next: Quote) {
    setData((d) => ({
      ...d,
      quotes: [next, ...d.quotes.filter((v) => v.id !== next.id)],
    }));
    setId(next.id);
  }
  function switchQuote(next: Quote) {
    setId(next.id);
    setTab("Workbench");
    setErr("");
    setActivity("");
    setPanel(null);
    setMinimized(false);
  }
  function open(p: Panel) {
    setErr("");
    setPanel(p);
    if (p === "clarification")
      setNote(q.clarification?.body || clarificationText(q, matches));
    if (p === "pricing") {
      setCost(q.costCents === null ? "" : (q.costCents / 100).toFixed(2));
      setPrice(q.priceCents === null ? "" : (q.priceCents / 100).toFixed(2));
      setMarkup(String(q.markup));
    }
    if (p === "reply") setNote("");
  }
  async function act(
    action: string,
    body: Record<string, unknown> = {},
  ): Promise<Quote | null> {
    if (busy) return null;
    setBusy(true);
    setErr("");
    try {
      const result = await api<Quote>({
        action,
        id: q.id,
        rev: q.rev,
        ...body,
      });
      changeQuote(result);
      if (action === "approve") setData(await api<Workspace>());
      return result;
    } catch (e) {
      setErr((e as Error).message);
      try {
        setData(await api<Workspace>());
      } catch {}
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function confirm(match: string) {
    const result = await act("confirm", { match });
    if (result) {
      setPanel(null);
      if (result.confirmed) {
        setActivity(
          result.confirmed.part +
            " confirmed · Qty " +
            result.quantity +
            " · Awaiting current cost",
        );
      }
    }
    return !!result;
  }
  function showDraft(d: Draft) {
    setDraft(d);
    setPanel("draft");
  }
  async function deliver() {
    const r = await act("deliver");
    if (r?.delivery) {
      setActivity(
        r.delivery.sample
          ? "Quote draft prepared in the sample mailbox."
          : "Editable Outlook quote draft prepared.",
      );
      showDraft(r.delivery);
    }
  }

  const phase = q.confirmed
    ? q.costCents === null
      ? 1
      : q.approved
        ? 3
        : 2
    : 0;
  const stepLabels = [
    "Identify part",
    "Confirm cost",
    "Review price",
    "Prepare draft",
  ];

  const nextLabel = q.delivery
    ? "View prepared draft"
    : q.approved
      ? "Prepare Outlook draft"
      : q.confirmed
        ? q.costCents === null
          ? "Confirm current cost"
          : "Review quote price"
        : decision.conflict
          ? "Resolve evidence conflict"
          : hasEligiblePart
            ? decision.resolvedOrigin === "customer_selection" ||
              decision.resolvedOrigin === "customer_reply"
              ? "Review matching parts"
              : "Review suggested part"
            : q.clarification && (!q.replies.length || unresolved)
              ? "Check customer reply"
              : matches.length > 0
                ? "Draft clarification"
                : "Request more details";

  function nextStep() {
    if (q.delivery) return showDraft(q.delivery);
    if (q.approved) {
      void deliver();
      return;
    }
    if (q.confirmed) return open("pricing");
    if (decision.conflict || hasEligiblePart) return open("sources");
    if (q.clarification && (!q.replies.length || unresolved))
      return open("reply");
    open("clarification");
  }

  const dossierProps: DossierProps = {
    q,
    matches,
    decision,
    photo,
    otherFiles,
    phase,
    stepLabel: stepLabels[phase],
    onOpen: open,
    onShowDraft: showDraft,
  };

  const ownerTourId = "owner-demo-tour";
  const closeOwnerTour = () => {
    setOwnerTourOpen(false);
    requestAnimationFrame(() => {
      ownerTourTriggerRef.current?.focus({ preventScroll: true });
    });
  };

  const ownerTourSteps: DemoTourStep[] = [
    {
      id: "quote-queue",
      title: "Review a quote request.",
      body: "Open Quote queue to see what the customer sent and what needs checking.",
      ...(tab === "Quote queue"
        ? {
            targetHint:
              "You’re on Quote queue now. Tap any quote below to open it in Workbench.",
          }
        : {
            targetHint: "Look for Quote queue in the top tabs.",
            action: {
              kind: "button",
              label: "Open Quote queue",
              onClick: () => {
                setTab("Quote queue");
                setQuery("");
                setErr("");
              },
            },
          }),
    },
    {
      id: "demo-orders",
      title: "Find a demo order.",
      body: "Open Demo orders and search using the reference on the customer’s receipt.",
      ...(tab === "Demo orders"
        ? {
            targetHint:
              "You’re on Demo orders now. Use the search box below to find a customer reference.",
          }
        : {
            targetHint: "Look for Demo orders in the top tabs.",
            action: {
              kind: "button",
              label: "Open Demo orders",
              onClick: () => {
                setTab("Demo orders");
                setQuery("");
                setErr("");
              },
            },
          }),
    },
    {
      id: "check-po",
      title: "Check the purchase order.",
      body: "Open the order to see the part, shipping details, and test purchase order. Nothing is sent to MPI.",
      ...(sandboxOrderCount === 0
        ? {
            unavailableNote:
              "There are no demo orders yet. Go back to the customer site, open Browse Parts, and run a simulated payment to create one.",
            action: {
              kind: "link",
              label: "Back to Customer Site",
              href: "/request-quote",
            },
          }
        : tab === "Demo orders"
          ? {
              targetHint:
                "Tap any demo order below to inspect its part, shipping address, and TEST PO.",
            }
          : {
              action: {
                kind: "button",
                label: "Open Demo orders",
                onClick: () => {
                  setTab("Demo orders");
                  setQuery("");
                  setErr("");
                },
              },
            }),
    },
  ];

  return (
    <div className="app">
      <header className="appbar">
        <div className="brand">
          <BrandMark header />
          <span>
            Quote Desk<small>Heaters &amp; Controls Co.</small>
          </span>
        </div>
        <nav aria-label="Workspace">
          {(
            sandboxActive
              ? (["Workbench", "Quote queue", "Source library", "Demo orders"] as const)
              : (["Workbench", "Quote queue", "Source library"] as const)
          ).map((t) => {
            const Icon =
              t === "Workbench"
                ? Layers3
                : t === "Quote queue"
                  ? Inbox
                  : t === "Source library"
                    ? Archive
                    : PackageCheck;
            const tourHighlighted =
              sandboxActive &&
              ownerTourOpen &&
              ((ownerTourStep === 0 && t === "Quote queue") ||
                (ownerTourStep === 1 && t === "Demo orders"));
            return (
              <button
                type="button"
                className={t === tab ? "selected" : ""}
                data-tour-highlighted={tourHighlighted ? "true" : undefined}
                key={t}
                onClick={() => {
                  setTab(t);
                  setQuery("");
                  setErr("");
                }}
              >
                <Icon size={16} />
                {t}
              </button>
            );
          })}
        </nav>
        <div className="bar-right">
          <Button
            size="sm"
            onClick={() => open(tab === "Source library" ? "scan" : "new")}
          >
            <Plus />
            {tab === "Source library" ? "Import records" : "New quote"}
          </Button>
          <Button
            asChild
            size="sm"
            variant="outline"
            className="view-switch"
          >
            <Link href="/request-quote">
              <ArrowLeftRight size={14} />
              {sandboxActive ? "Back to Customer Site" : "Customer view"}
            </Link>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={signingOut}
            title={ownerEmail ? `Signed in as ${ownerEmail}` : "Sign out"}
            onClick={async () => {
              if (signingOut) return;
              setSigningOut(true);
              try {
                await signOutAllApi();
              } catch {}
              window.location.assign("/");
            }}
          >
            <LogOut size={14} />
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </header>

      {sandboxActive && (
        <div className="demo-mode-strip" data-demo-mode-banner="true" role="status">
          <div className="demo-mode-copy">
            <span className="demo-mode-pill">Demo mode</span>
            <span>
              Local sandbox active — Demo orders are recorded locally and never sent to MPI.
            </span>
          </div>
          <DemoTourTrigger
            label="Owner tour"
            open={ownerTourOpen}
            controlsId={ownerTourId}
            triggerRef={ownerTourTriggerRef}
            tourRole="owner"
            onToggle={() => {
              if (ownerTourOpen) {
                closeOwnerTour();
              } else {
                setOwnerTourStep(0);
                setOwnerTourOpen(true);
              }
            }}
          />
        </div>
      )}

      {sandboxActive && ownerTourOpen && (
        <div className="demo-tour-slot">
          <DemoTourCard
            id={ownerTourId}
            roleName="Owner tour"
            tourRole="owner"
            open={ownerTourOpen}
            stepIndex={ownerTourStep}
            steps={ownerTourSteps}
            onStepChange={setOwnerTourStep}
            onClose={closeOwnerTour}
          />
        </div>
      )}

      <main className="shell">
        {err && !panel && (
          <p className="error" role="alert">
            {err}
          </p>
        )}

        {tab === "Demo orders" && sandboxActive ? (
          <SandboxOwnerOrders
            initialOrders={initialSandboxOrders}
            onOrdersCountChange={setSandboxOrderCount}
          />
        ) : tab === "Workbench" ? (
          <div className="workbench-wrap">
            <div
              className={"workbench-board" + (minimized ? " minimized" : "")}
            >
              <aside className="dossier" aria-label="Quote context">
                <Dossier {...dossierProps} />
              </aside>

              <aside
                className="context-strip"
                aria-label="Quote context summary"
              >
                <div className="context-strip-copy">
                  <strong>{q.title}</strong>
                  <span>
                    {q.customer} · {quoteNo(q)} · Qty {q.quantity}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Open quote context"
                  onClick={() => open("context")}
                >
                  <BookOpen size={16} />
                  Details
                </button>
              </aside>

              <section className="chat-window" aria-label="Quote conversation">
                <header className="chat-head">
                  <div className="identity">
                    <span className="assistant-icon" aria-hidden>
                      <Sparkles size={21} />
                    </span>
                    <div>
                      <h2>Quote copilot</h2>
                      <span>Heaters &amp; Controls Co.</span>
                    </div>
                  </div>
                  <div className="head-utils">
                    <span className="state-chip">
                      <i />
                      {state}
                    </span>
                    <button
                      type="button"
                      className="mini-button"
                      onClick={() => setMinimized((v) => !v)}
                      aria-expanded={!minimized}
                      aria-label={
                        minimized
                          ? "Expand conversation"
                          : "Minimize conversation"
                      }
                      title={minimized ? "Expand" : "Minimize"}
                    >
                      <ChevronDown
                        size={18}
                        className={minimized ? "" : "turn"}
                      />
                    </button>
                  </div>
                </header>

                <div className="conversation-body" hidden={minimized}>
                  {data.ai ? (
                    <Chat
                      key={q.id}
                      q={q}
                      matches={matches}
                      busy={busy}
                      modelLabel={data.modelLabel || "Model server"}
                      activity={activity}
                      nextLabel={nextLabel}
                      nextStep={nextStep}
                      confirm={confirm}
                      open={open}
                    />
                  ) : (
                    <>
                      <div className="studio-log">
                        <div className="log-inner">
                          <div className="empty-stage">
                            <span className="empty-kicker">
                              <Sparkles size={13} />
                              Manual review mode
                            </span>
                            <h3>Inference server is not configured.</h3>
                            <p>
                              Set QUOTE_LLM_BASE_URL and QUOTE_MODEL in
                              .env.local and restart Quote Desk to enable
                              Copilot chat. All manual review, pricing, and
                              drafting controls remain available below.
                            </p>
                          </div>
                        </div>
                      </div>
                      <div className="compose-wrap">
                        <div className="compose-inner">
                          {activity && (
                            <div role="status" className="activity">
                              <Check size={14} />
                              {activity}
                            </div>
                          )}
                          <div className="quick-actions">
                            <Button
                              size="sm"
                              variant="outline"
                              className="quick primary-quick"
                              disabled={busy}
                              onClick={nextStep}
                            >
                              {q.confirmed ? (
                                <FileCheck2 size={14} />
                              ) : (
                                <PencilLine size={14} />
                              )}
                              {nextLabel}
                            </Button>
                            {matches.length > 0 && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="quick"
                                onClick={() => open("sources")}
                              >
                                <BookOpen size={14} />
                                Review matches
                              </Button>
                            )}
                          </div>
                          <div className="compose-caption">
                            <span>
                              <i />
                              Manual review only
                            </span>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {minimized && (
                  <button
                    type="button"
                    className="reopen"
                    onClick={() => setMinimized(false)}
                  >
                    <MessageSquare size={16} />
                    Resume conversation
                  </button>
                )}
              </section>
            </div>
          </div>
        ) : (
          <section className="list-shell">
            <div className="list-head">
              <div>
                <h1>{tab}</h1>
                <p>
                  {tab === "Quote queue"
                    ? data.quotes.length + " quotes in workspace"
                    : data.records.length + " verified source records"}
                </p>
              </div>
            </div>
            <div className="card">
              <label className="search">
                <Search />
                <input
                  placeholder={
                    tab === "Quote queue"
                      ? "Search quotes…"
                      : "Search verified records…"
                  }
                  aria-label="Search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              {tab === "Quote queue"
                ? data.quotes
                    .filter((v) =>
                      (v.title + " " + v.customer + " " + quoteNo(v))
                        .toLowerCase()
                        .includes(query.toLowerCase()),
                    )
                    .map((v) => (
                      <button
                        type="button"
                        key={v.id}
                        className="listrow"
                        onClick={() => switchQuote(v)}
                      >
                        <span>
                          <b>{v.title}</b>
                          <small>
                            {quoteNo(v)} · {v.customer}
                            {v.channel === "Web" ? " · Web" : ""}
                            {v.sample ? " · Sample" : ""}
                          </small>
                        </span>
                        <span className="chip">{stateName(v)}</span>
                        <ChevronRight />
                      </button>
                    ))
                : data.records
                    .filter((r) =>
                      (
                        r.customer +
                        " " +
                        r.reference +
                        " " +
                        r.part +
                        " " +
                        r.specs
                      )
                        .toLowerCase()
                        .includes(query.toLowerCase()),
                    )
                    .map((r) => (
                      <a
                        className="listrow"
                        href={r.original.url}
                        key={r.id}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <FileText />
                        <span>
                          <b>
                            {r.reference} · {r.part}
                          </b>
                          <small>
                            {r.customer} · {readableDate(r.date)}
                            {r.sample ? " · Sample" : ""}
                          </small>
                        </span>
                        <ArrowUpRight />
                      </a>
                    ))}
            </div>
          </section>
        )}
      </main>

      {panel && (
        <Dialog
          key={panel}
          wide={panel === "scan"}
          className={panel === "context" ? "context-sheet" : ""}
          title={
            {
              new: "Start a quote",
              scan: "Review paper records",
              context: "Quote context",
              request: "Customer request",
              photo: "Customer photo",
              clarification: "Clarification draft",
              pricing: "Quote pricing",
              sources: "Review product matches",
              draft: "Prepared email",
              reply: "Customer clarification",
            }[panel]
          }
          close={() => {
            if (!busy) setPanel(null);
          }}
        >
          {panel === "new" && (
            <Intake
              data={data}
              done={(r) => {
                changeQuote(r);
                switchQuote(r);
              }}
            />
          )}
          {panel === "scan" && (
            <RecordImport
              ai={data.ai}
              saved={(r) =>
                setData((d) => ({
                  ...d,
                  records: [r, ...d.records.filter((v) => v.id !== r.id)],
                }))
              }
            />
          )}
          {panel === "context" && <Dossier {...dossierProps} />}
          {panel === "request" && (
            <div className="form">
              <div className="source-meta">
                <ChannelIcon channel={q.channel} size={16} />
                <span>
                  {requestAccount.company && requestAccount.contactName
                    ? `${requestAccount.company} · Contact: ${requestAccount.contactName} · ${q.email} · ${q.channel}`
                    : `${q.customer} · ${q.email} · ${q.channel}`}
                </span>
              </div>
              <p className="request">{q.notes}</p>
              {requestMeasurements.length > 0 && (
                <div className="reply" data-owner-measurements="true">
                  <b>Recorded measurements</b>
                  <p className="preserve">
                    {requestMeasurements
                      .map((m) => `${m.label}: ${m.formatted} (${m.provenance.replace(/_/g, " ")})`)
                      .join("\n")}
                  </p>
                </div>
              )}
              {q.evidence && (
                <div className="reply">
                  <b>
                    {q.channel === "Web"
                      ? "Web request details & verification notes"
                      : "Reviewed product details"}
                  </b>
                  <p className="preserve">{q.evidence}</p>
                </div>
              )}
              {photo && (
                <button
                  type="button"
                  className="read-request light"
                  onClick={() => open("photo")}
                >
                  <ImageIcon size={15} />
                  View attached photo ({photo.name})
                </button>
              )}
              {otherFiles.length > 0 && (
                <div className="attachments">
                  {otherFiles.map((f) => (
                    <a
                      className="attachment"
                      key={f.url}
                      href={f.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <FileText size={16} />
                      <span>
                        {f.name}
                        <small>View original attachment</small>
                      </span>
                      <ArrowUpRight size={15} />
                    </a>
                  ))}
                </div>
              )}
              {q.replies.map((r) => (
                <div className="reply" key={r.id}>
                  <b>Customer reply</b>
                  <p>{r.text}</p>
                </div>
              ))}
            </div>
          )}
          {panel === "photo" && photo && (
            <div className="form">
              <img
                className="large-photo"
                src={photo.url}
                alt={photo.name + " from " + q.customer}
              />
              <p className="source-meta">
                <ImageIcon size={15} />
                <span>
                  {photo.name} · {q.customer}
                </span>
              </p>
            </div>
          )}
          {panel === "sources" && (
            <div className="stack">
              {!q.confirmed && decision.conflict && (
                <div
                  className="evidence-conflict"
                  role="alert"
                  data-evidence-conflict="true"
                >
                  <div className="evidence-conflict-head">
                    <AlertTriangle size={16} />
                    <b>Conflicting evidence — confirmation blocked</b>
                  </div>
                  <p>{decision.conflict.summary}</p>
                  <ul className="evidence-compare-list">
                    <li>
                      <b>Customer selection:</b> {decision.conflict.customerWording}{" "}
                      <span className="evidence-origin">
                        ({decision.conflict.customerSource})
                      </span>
                    </li>
                    {decision.conflict.conflictingItems.map((item) => (
                      <li key={item.id}>
                        <b>Unconfirmed OCR reading:</b> {item.wording}{" "}
                        <span className="evidence-origin">({item.source})</span>
                        <div className="evidence-item-actions">
                          {item.sourceUrl && (
                            <a
                              href={item.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Inspect original ↗
                            </a>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={async () => {
                              const r = await act("resolve-evidence", {
                                resolution: "dismiss_ocr",
                                evidenceId: item.id,
                              });
                              if (r) {
                                setActivity(
                                  "Dismissed misread OCR suggestion after review.",
                                );
                              }
                            }}
                          >
                            Dismiss OCR reading
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <div className="evidence-correction-form">
                    <label>
                      Or record a customer correction
                      <textarea
                        rows={2}
                        value={correctionNote}
                        placeholder="e.g. Customer confirmed by phone it is the 4-inch heater G4A87-L12."
                        onChange={(e) => setCorrectionNote(e.target.value)}
                      />
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy || !correctionNote.trim()}
                      onClick={async () => {
                        const text = correctionNote.trim();
                        const r = await act("resolve-evidence", {
                          resolution: "customer_correction",
                          text,
                        });
                        if (r) {
                          setCorrectionNote("");
                          setActivity("Recorded customer correction: “" + text + "”");
                        }
                      }}
                    >
                      Record customer correction
                    </Button>
                  </div>
                </div>
              )}
              {!q.confirmed &&
                !decision.conflict &&
                decision.resolvedOrigin === "customer_selection" &&
                decision.resolvedPart && (
                  <div
                    className="evidence-selection"
                    data-customer-selection="true"
                  >
                    <b>
                      Customer selected {decision.resolvedPart}
                    </b>
                    <p>
                      {decision.resolvedWording}
                      {decision.resolvedSource
                        ? ` · ${decision.resolvedSource}`
                        : ""}
                    </p>
                    <small>
                      Unconfirmed until you click Confirm below.
                    </small>
                  </div>
                )}
              {!q.confirmed && decision.priorEvidenceItems.length > 0 && (
                <div
                  className="evidence-pending-ocr"
                  data-prior-evidence="true"
                >
                  <b>Prior evidence (superseded)</b>
                  <ul className="evidence-compare-list">
                    {decision.priorEvidenceItems.map((item) => (
                      <li key={item.id}>
                        {item.wording}{" "}
                        <span className="evidence-origin">({item.source})</span>
                        {item.sourceUrl && (
                          <div className="evidence-item-actions">
                            <a
                              href={item.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Inspect original ↗
                            </a>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {!q.confirmed &&
                !decision.conflict &&
                decision.pendingOcrPartItems.length > 0 && (
                  <div
                    className="evidence-pending-ocr"
                    data-pending-ocr="true"
                  >
                    <b>Unconfirmed OCR reading (not eligible on its own)</b>
                    <ul className="evidence-compare-list">
                      {decision.pendingOcrPartItems.map((item) => (
                        <li key={item.id}>
                          {item.wording}{" "}
                          <span className="evidence-origin">({item.source})</span>
                          <div className="evidence-item-actions">
                            {item.sourceUrl && (
                              <a
                                href={item.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Inspect original ↗
                              </a>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void act("resolve-evidence", {
                                  resolution: "dismiss_ocr",
                                  evidenceId: item.id,
                                })
                              }
                            >
                              Dismiss OCR reading
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              {q.replies.map((r) => (
                <div className="reply" key={r.id}>
                  <b>Customer reply</b>
                  <p className="preserve">{r.text}</p>
                </div>
              ))}
              {matches.map((m) => {
                const eligible =
                  !q.confirmed && decision.eligibleMatchIds.includes(m.id);
                return (
                  <div className="sourcecard" key={m.id}>
                    <b>{m.part}</b>
                    <p>{m.specs}</p>
                    <div className="actions">
                      <a href={m.url} target="_blank" rel="noreferrer">
                        {m.source} ↗
                      </a>
                      {m.catalogUrl !== m.url && m.catalogUrl && (
                        <a href={m.catalogUrl} target="_blank" rel="noreferrer">
                          Watlow catalog ↗
                        </a>
                      )}
                    </div>
                    <Button
                      disabled={busy || !eligible}
                      onClick={() => confirm(m.id)}
                    >
                      {q.confirmed?.id === m.id
                        ? "Confirmed"
                        : "Confirm " + m.part}
                    </Button>
                  </div>
                );
              })}
              {!matches.length && (
                <p>
                  No matching source found. Import an original order or request
                  specifications.
                </p>
              )}
              {!q.confirmed &&
                !q.clarification &&
                (unresolved || !matches.length) && (
                  <Button onClick={() => open("clarification")}>
                    Draft clarification
                  </Button>
                )}
            </div>
          )}
          {panel === "clarification" && (
            <div className="form">
              <p className="source-meta">
                <Mail size={15} />
                <span>
                  To <b>{q.email}</b>
                </span>
              </p>
              <label>
                Reply text
                <textarea
                  rows={7}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <Button
                disabled={busy || !note.trim()}
                onClick={async () => {
                  const r = await act("clarify", { body: note });
                  if (r?.clarification) {
                    setActivity(
                      r.clarification.sample
                        ? "Clarification saved to the sample mailbox."
                        : r.clarification.url
                          ? "Outlook clarification draft created."
                          : "Clarification draft saved for " + r.email + ".",
                    );
                    showDraft(r.clarification);
                  }
                }}
              >
                {q.sample
                  ? "Save sample clarification draft"
                  : !data.outlook && q.channel === "Web"
                    ? "Save clarification draft"
                    : "Create Outlook clarification draft"}
              </Button>
            </div>
          )}
          {panel === "reply" && (
            <div className="form">
              {q.sample ? (
                <>
                  <p>
                    Load the sample customer’s 6-inch clarification to continue
                    the walkthrough, or try an ambiguous reply.
                  </p>
                  <Button
                    disabled={busy}
                    onClick={async () => {
                      const r = await act("reply", { text: "" });
                      if (r?.replies.length) {
                        setActivity(
                          "Customer replied: “" +
                            r.replies.at(-1)?.text +
                            "”",
                        );
                        setPanel("sources");
                      }
                    }}
                  >
                    Load sample reply
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={async () => {
                      const r = await act("reply", { text: "Yes, 240 V" });
                      if (r?.replies.length) {
                        setActivity("Customer replied: “Yes, 240 V”");
                        setPanel(null);
                      }
                    }}
                  >
                    Try ambiguous reply (“Yes, 240 V”)
                  </Button>
                </>
              ) : (
                <>
                  {q.conversationId ? (
                    <p>
                      Check this Outlook conversation for a reply from {q.email}
                      .
                    </p>
                  ) : (
                    <label>
                      Customer’s reply
                      <textarea
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </label>
                  )}
                  <Button
                    disabled={busy || (!q.conversationId && !note.trim())}
                    onClick={async () => {
                      const r = await act("reply", { text: note });
                      if (r?.replies.length) {
                        setActivity(
                          "Customer replied: “" +
                            r.replies.at(-1)?.text +
                            "”",
                        );
                        setPanel("sources");
                      } else if (r)
                        setErr("No customer reply in this conversation yet.");
                    }}
                  >
                    {q.conversationId ? "Check Outlook thread" : "Record reply"}
                  </Button>
                </>
              )}
            </div>
          )}
          {panel === "pricing" &&
            (q.confirmed ? (
              <div className="form">
                <p>
                  {q.confirmed.part} · Quantity {q.quantity}
                </p>
                <p>
                  Last quoted price (reference){" "}
                  <b>
                    {q.confirmed.lastCents === null
                      ? "Unavailable"
                      : money(q.confirmed.lastCents)}
                  </b>
                </p>
                {!q.approved && (
                  <form
                    className="form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const r = await act("cost", {
                        costCents: Math.round(Number(cost) * 100),
                        markup: Number(markup),
                      });
                      if (r) {
                        setPrice((r.priceCents! / 100).toFixed(2));
                        setActivity(
                          "Cost confirmed · Suggested unit price " +
                            money(r.priceCents!),
                        );
                      }
                    }}
                  >
                    <div className="two">
                      <label>
                        Current supplier unit cost ($)
                        <input
                          required
                          type="number"
                          min=".01"
                          step=".01"
                          value={cost}
                          onChange={(e) => setCost(e.target.value)}
                        />
                      </label>
                      <label>
                        Markup (%)
                        <input
                          required
                          type="number"
                          min="0"
                          max="1000"
                          step=".01"
                          value={markup}
                          onChange={(e) => setMarkup(e.target.value)}
                        />
                      </label>
                    </div>
                    <Button variant="outline" disabled={busy}>
                      Confirm cost and suggest price
                    </Button>
                  </form>
                )}
                {q.costCents !== null && !q.approved && (
                  <form
                    className="form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const r = await act("approve", {
                        priceCents: Math.round(Number(price) * 100),
                      });
                      if (r) {
                        setActivity(
                          "Quote approved · " +
                            money(r.priceCents! * r.quantity) +
                            " total",
                        );
                        setPanel(null);
                      }
                    }}
                  >
                    <label>
                      Quoted unit price ($)
                      <input
                        required
                        type="number"
                        min=".01"
                        step=".01"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                      />
                    </label>
                    <p>
                      Quote total{" "}
                      <b>
                        {money(Math.round(Number(price) * 100) * q.quantity)}
                      </b>
                    </p>
                    <Button
                      disabled={
                        busy ||
                        Math.round(Number(cost) * 100) !== q.costCents ||
                        Number(markup) !== q.markup
                      }
                    >
                      Approve quote
                    </Button>
                  </form>
                )}
              </div>
            ) : (
              <p>Confirm the part before setting a price.</p>
            ))}
          {panel === "draft" && draft && (
            <div className="form">
              <span className="chip">
                {draft.sample
                  ? "Sample mailbox draft"
                  : draft.url
                    ? "Outlook draft"
                    : "Workspace draft"}
              </span>
              <p>
                To <b>{q.email}</b>
              </p>
              <p className="preserve">{draft.body}</p>
              {draft.kind === "quote" && (
                <a
                  href={"/api/quotes/" + q.id + "/pdf"}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Paperclip size={14} /> {quoteNo(q)}.pdf
                </a>
              )}
              {draft.url && (
                <a
                  className="primarylink"
                  href={draft.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Edit in Outlook
                </a>
              )}
              {draft.sample && (
                <small>
                  The sample is stored in this workspace. Live drafts open in
                  the owner’s Outlook mailbox for editing and sending.
                </small>
              )}
            </div>
          )}

          {busy && <p role="status">Saving…</p>}
          {err && (
            <p role="alert" className="error">
              {err}
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}
