"use client";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CopilotChat,
  CopilotChatAssistantMessage,
  CopilotKitProvider,
  useAgent,
  useAgentContext,
  useConfigureSuggestions,
  useFrontendTool,
  useHumanInTheLoop,
  useRenderTool,
  type CopilotChatViewProps,
} from "@copilotkit/react-core/v2";
import "@copilotkit/react-core/v2/styles.css";
import { z } from "zod";
import {
  AlertTriangle,
  ArrowUp,
  BookOpen,
  Check,
  ExternalLink,
  FileCheck2,
  FileSearch,
  FileText,
  MessageSquare,
  PencilLine,
  RefreshCw,
  Search,
  Sparkles,
  Square,
} from "lucide-react";
import { useReducedMotion } from "motion/react";
import {
  confirmationDecision,
  money,
  quoteMeasurementLines,
  resolveQuoteAccount,
  stateName,
  type Match,
  type Quote,
} from "@/lib/domain";
import {
  parseSearchResult,
  searchQuoteSourcesParamsSchema,
  type SearchEvidenceItem,
  type SearchQuoteSourcesInput,
} from "@/lib/search";
import { readableDate } from "@/lib/client";
import { Button } from "./ui/button";
import { BlurFade } from "./ui/blur-fade";
import { BorderBeam } from "./ui/border-beam";
import { ShineBorder } from "./ui/shine-border";

export type CopilotProps = {
  q: Quote;
  matches: Match[];
  busy: boolean;
  modelLabel: string;
  activity: string;
  nextLabel: string;
  nextStep: () => void;
  confirm: (id: string) => Promise<boolean>;
  open: (panel: "pricing" | "clarification" | "sources") => void;
};

type ChatSessionContextValue = {
  draft: string;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  historyError: string;
  setHistoryError: React.Dispatch<React.SetStateAction<string>>;
  retryHistory: () => void;
  recordAttemptedSend: (text: string) => void;
  clearAttemptedSend: () => void;
  reportSendBlocked: (message: string) => void;
};

const SceneContext = createContext<CopilotProps | null>(null);
const ChatSessionContext = createContext<ChatSessionContextValue | null>(null);

function useScene() {
  const scene = useContext(SceneContext);
  if (!scene) throw new Error("Missing Quote Copilot workspace context.");
  return scene;
}

function useChatSession() {
  const session = useContext(ChatSessionContext);
  if (!session) throw new Error("Missing Quote Copilot session context.");
  return session;
}

function HeatMark({ small = false }: { small?: boolean }) {
  return (
    <span className={"heat-mark" + (small ? " small" : "")} aria-hidden="true">
      <img src="/images/hcc-logo.jpg" alt="" />
    </span>
  );
}

function Reveal({ children }: { children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return reduce ? (
    <div>{children}</div>
  ) : (
    <BlurFade duration={0.22} offset={3} blur="2px">
      {children}
    </BlurFade>
  );
}

function lengthOf(m: Match): string | null {
  return m.specs.match(/(\d+(?:\.\d+)?)\s*in long/i)?.[1] ?? null;
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function parseCompareSnapshot(raw: unknown): Match[] | null {
  const obj = parseJsonObject(raw);
  if (!obj || !Array.isArray(obj.matches)) return null;
  const items: Match[] = [];
  for (const candidate of obj.matches) {
    if (!candidate || typeof candidate !== "object") continue;
    const rec = candidate as Record<string, unknown>;
    if (
      typeof rec.id !== "string" ||
      typeof rec.part !== "string" ||
      typeof rec.source !== "string" ||
      typeof rec.url !== "string"
    ) {
      continue;
    }
    items.push({
      id: rec.id,
      part: rec.part,
      manufacturer: typeof rec.manufacturer === "string" ? rec.manufacturer : "",
      description: typeof rec.description === "string" ? rec.description : "",
      specs: typeof rec.specs === "string" ? rec.specs : "",
      source: rec.source,
      url: rec.url,
      lastCents: typeof rec.lastCents === "number" ? rec.lastCents : null,
    });
  }
  return items;
}

type ReviewPartSnapshot = {
  outcome: "confirmed" | "declined";
  matchId?: string;
  part?: string;
  specs?: string;
  source?: string;
  url?: string;
  lastCents?: number | null;
  quantity?: number;
};

function parseReviewPartResult(raw: unknown): ReviewPartSnapshot | null {
  const obj = parseJsonObject(raw);
  if (!obj) return null;
  const outcome =
    obj.outcome === "confirmed" || typeof obj.confirmed === "string"
      ? "confirmed"
      : obj.outcome === "declined" || obj.cancelled === true
        ? "declined"
        : null;
  if (!outcome) return null;
  return {
    outcome,
    matchId: typeof obj.matchId === "string" ? obj.matchId : undefined,
    part:
      typeof obj.part === "string"
        ? obj.part
        : typeof obj.confirmed === "string"
          ? obj.confirmed
          : undefined,
    specs: typeof obj.specs === "string" ? obj.specs : undefined,
    source: typeof obj.source === "string" ? obj.source : undefined,
    url: typeof obj.url === "string" ? obj.url : undefined,
    lastCents:
      typeof obj.lastCents === "number"
        ? obj.lastCents
        : obj.lastCents === null
          ? null
          : undefined,
    quantity: typeof obj.quantity === "number" ? obj.quantity : undefined,
  };
}

function classifyErrorMessage(
  error: Error | undefined,
  code: string | undefined,
): { isConnectError: boolean; isStorageError: boolean; message: string } {
  const raw = (error?.message ?? "").trim();
  const lower = raw.toLowerCase();
  const isConnectError =
    code === "agent_connect_failed" || code === "runtime_info_fetch_failed";
  const isStorageError =
    lower.includes("503") ||
    lower.includes("persistence") ||
    lower.includes("database_url") ||
    lower.includes("postgres_url") ||
    lower.includes("hosted storage") ||
    lower.includes("conversation storage") ||
    lower.includes("could not be saved") ||
    lower.includes("storage is unavailable");

  if (isConnectError) {
    return {
      isConnectError: true,
      isStorageError: true,
      message:
        "Could not load saved conversation history from storage. Any unsent message is preserved below — retry once storage is available.",
    };
  }
  if (isStorageError) {
    return {
      isConnectError: false,
      isStorageError: true,
      message:
        "Could not save this conversation turn to storage. Your unsent message is preserved below so you can retry safely.",
    };
  }
  return {
    isConnectError: false,
    isStorageError: false,
    message:
      "The model server could not complete this request. Check its connection, loaded model and tool-calling support, then retry.",
  };
}

export function SourceCards({ matches }: { matches: Match[] }) {
  if (!matches.length) {
    return (
      <div className="inline-card">
        No verified candidates found yet. Import an original order in Source
        library or request a clearer nameplate photo and specifications.
      </div>
    );
  }
  const numericLengths = matches
    .map((m) => Number(lengthOf(m)))
    .filter((n) => Number.isFinite(n) && n > 0);
  const maxLength = numericLengths.length ? Math.max(...numericLengths) : 0;

  return (
    <div className={"source-pair" + (matches.length === 1 ? " single" : "")}>
      {matches.map((m) => {
        const length = lengthOf(m);
        const numeric = length ? Number(length) : 0;
        const barWidth =
          maxLength > 0 && numeric > 0
            ? Math.max(24, Math.min(96, Math.round((numeric / maxLength) * 95)))
            : 0;
        const isCatalog = m.id.startsWith("catalog-");
        return (
          <a
            className="source-plate"
            href={m.url}
            target="_blank"
            rel="noreferrer"
            key={m.id}
            aria-label={
              (isCatalog ? "Open catalog source " : "Open prior order ") +
              m.source +
              " for " +
              m.part
            }
          >
            <div className="plate-top">
              {length ? (
                <>
                  <span className="spec-length">
                    {length}
                    <small> in</small>
                  </span>
                  <div className="caliper" aria-hidden>
                    <i style={{ width: barWidth + "%" }} />
                  </div>
                </>
              ) : (
                <span className="spec-badge">
                  {m.manufacturer || (isCatalog ? "Catalog" : "Prior order")}
                </span>
              )}
            </div>
            <strong>{m.part}</strong>
            <span className="plate-specs">{m.specs || m.description}</span>
            {m.lastCents !== null && (
              <span className="plate-ref">
                Historical price {money(m.lastCents)} (ref)
              </span>
            )}
            <div className="source-foot">
              {isCatalog ? <BookOpen size={14} /> : <FileText size={14} />}
              <span>{m.source}</span>
              <ExternalLink size={12} />
            </div>
          </a>
        );
      })}
    </div>
  );
}

function ComparePartsCard({
  status,
  result,
}: {
  status: "inProgress" | "executing" | "complete";
  result?: unknown;
}) {
  const { matches } = useScene();
  const snapshot = parseCompareSnapshot(result);
  const displayed =
    snapshot !== null
      ? snapshot
      : status === "complete"
        ? matches
        : matches;
  return (
    <div data-compare-snapshot={snapshot !== null ? "true" : "false"}>
      <SourceCards matches={displayed} />
    </div>
  );
}

function AgentLabel() {
  return (
    <div className="chat-byline">
      <HeatMark small />
      <b>Quote copilot</b>
    </div>
  );
}

function sourceTypeLabel(type: SearchEvidenceItem["sourceType"]): string {
  if (type === "approved_quote") return "Approved quote";
  if (type === "catalog") return "Watlow catalog";
  return "Prior order";
}

function matchQualityBadge(
  quality: SearchEvidenceItem["matchQuality"],
): { label: string; tone: "warn" | "info" | "good" } | null {
  switch (quality) {
    case "conflict":
      return { label: "Spec conflict", tone: "warn" };
    case "clue_mismatch":
      return { label: "Differs from clue", tone: "warn" };
    case "incomplete_record":
      return { label: "Incomplete record", tone: "info" };
    case "exact_part":
      return { label: "Exact part", tone: "good" };
    default:
      return null;
  }
}

function SearchSourcesResultCard({
  status,
  parameters,
  result,
}: {
  status: "inProgress" | "executing" | "complete";
  parameters: Partial<SearchQuoteSourcesInput>;
  result: string | undefined;
}) {
  const { open } = useScene();

  if (status === "inProgress" || status === "executing") {
    const label =
      parameters.partNumber ||
      parameters.query ||
      parameters.description ||
      "customer history and catalog";
    return (
      <div
        className="inline-card search-results search-loading"
        role="status"
        data-search-status="searching"
      >
        <div className="search-head">
          <span className="search-title">
            <Search size={14} />
            Searching sources for “{label}”…
          </span>
        </div>
      </div>
    );
  }

  const parsed = parseSearchResult(result);
  if (!parsed || !parsed.ok) {
    return (
      <div
        className="inline-card search-results search-error"
        role="alert"
        data-search-status="error"
      >
        <div className="search-head">
          <span className="search-title">
            <AlertTriangle size={15} />
            Source search failed
          </span>
        </div>
        <p className="search-message">
          {parsed && !parsed.ok
            ? parsed.error
            : "Could not complete the source search. Retry or check Source library."}
        </p>
      </div>
    );
  }

  const scopeBadge = parsed.fallbackUsed
    ? "Catalog fallback"
    : parsed.scopeRequested === "catalog"
      ? "Watlow catalog"
      : parsed.searchedSources.includes("catalog")
        ? "History + catalog"
        : "Customer history";

  if (parsed.status === "no_matches" || parsed.results.length === 0) {
    return (
      <div
        className="inline-card search-results search-empty"
        data-search-status="no_matches"
        data-customer={parsed.customer}
        data-dataset={parsed.dataset}
      >
        <div className="search-head">
          <span className="search-title">
            <FileSearch size={15} />
            No matching sources found
          </span>
          <span className="search-scope-pill">
            {parsed.customer} · {parsed.dataset === "sample" ? "Sample" : "Live"}
          </span>
        </div>
        <p className="search-message">{parsed.note}</p>
        <p className="search-subnote">
          Try broader clues (machine, heater type, or approximate voltage), or
          import a scanned order in Source library.
        </p>
      </div>
    );
  }

  return (
    <div
      className="inline-card search-results"
      data-search-status="matches"
      data-customer={parsed.customer}
      data-dataset={parsed.dataset}
      data-fallback={parsed.fallbackUsed ? "true" : "false"}
    >
      <div className="search-head">
        <span className="search-title">
          <FileSearch size={15} />
          Source search · {scopeBadge}
        </span>
        <span className="search-scope-pill">
          {parsed.customer} · {parsed.dataset === "sample" ? "Sample" : "Live"}{" "}
          ·{" "}
          {parsed.truncated
            ? `Top ${parsed.results.length} of ${parsed.totalMatches}`
            : `${parsed.results.length} ${parsed.results.length === 1 ? "source" : "sources"}`}
        </span>
      </div>

      <div className="search-hit-list">
        {parsed.results.map((item) => {
          const badge = matchQualityBadge(item.matchQuality);
          const isCatalog = item.sourceType === "catalog";
          return (
            <article
              key={item.sourceId}
              className={
                "search-hit" +
                (item.matchQuality === "conflict" ? " is-conflict" : "")
              }
              data-source-id={item.sourceId}
              data-source-type={item.sourceType}
              data-match-quality={item.matchQuality}
            >
              <div className="search-hit-top">
                <span className="search-type-pill">
                  {isCatalog ? <BookOpen size={12} /> : <FileText size={12} />}
                  {sourceTypeLabel(item.sourceType)}
                </span>
                {badge && (
                  <span className={"search-quality-pill " + badge.tone}>
                    {badge.tone === "warn" && <AlertTriangle size={11} />}
                    {badge.label}
                  </span>
                )}
                {item.date && (
                  <span className="search-date">
                    {readableDate(item.date)}
                  </span>
                )}
              </div>

              <div className="search-hit-main">
                <strong>
                  {item.part ? item.part : "Part number unlisted"}
                </strong>
                <span className="search-hit-mfg">
                  {item.manufacturer}
                  {item.machine ? ` · ${item.machine}` : ""}
                </span>
              </div>

              <p className="search-hit-specs">
                {item.specs || item.description}
              </p>
              <p className="search-hit-explain">{item.explanation}</p>

              {item.conflicts.length > 0 && (
                <div className="search-callout conflict">
                  <AlertTriangle size={13} />
                  <span>{item.conflicts.join(" · ")}</span>
                </div>
              )}

              {item.missingSpecs.length > 0 && (
                <p className="search-missing">
                  Unknown / missing: {item.missingSpecs.join(", ")}
                </p>
              )}

              <div className="search-hit-foot">
                <a
                  className="search-original-link"
                  href={item.originalUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={
                    (isCatalog
                      ? "Open catalog source "
                      : "Open original source ") + item.originalLabel
                  }
                >
                  {isCatalog ? <BookOpen size={13} /> : <FileText size={13} />}
                  <span>{item.originalLabel}</span>
                  <ExternalLink size={12} />
                </a>

                {!isCatalog &&
                  item.manufacturerUrl &&
                  item.catalogPage !== null && (
                    <a
                      className="search-secondary-link"
                      href={item.manufacturerUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <BookOpen size={12} />
                      <span>Watlow catalog · p. {item.catalogPage}</span>
                      <ExternalLink size={11} />
                    </a>
                  )}

                {item.historicalUnitPriceCents !== null && (
                  <span className="search-price-ref">
                    Historical price {money(item.historicalUnitPriceCents)} (ref
                    only)
                  </span>
                )}

                {item.inCurrentShortlist && (
                  <button
                    type="button"
                    className="search-review-btn"
                    onClick={() => open("sources")}
                  >
                    Open in match review
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <p className="search-subnote">{parsed.note}</p>
    </div>
  );
}

function ReviewPart({
  matchId,
  respond,
  status,
  result,
}: {
  matchId: string;
  respond?: (args: unknown) => Promise<void> | void;
  status?: unknown;
  result?: unknown;
}) {
  const { q, matches, busy, confirm } = useScene();
  const reduceMotion = useReducedMotion();
  const [localOutcome, setLocalOutcome] = useState<ReviewPartSnapshot | null>(
    null,
  );
  const [staleNotice, setStaleNotice] = useState("");
  const parsedResult = useMemo(() => parseReviewPartResult(result), [result]);
  const recorded = parsedResult ?? localOutcome;
  const m = matches.find((v) => v.id === matchId);
  const decision = confirmationDecision(q, matches);

  // Completed or declined historical outcomes always render read-only from recorded evidence.
  if (recorded) {
    const part = recorded.part || m?.part || matchId;
    const specs = recorded.specs ?? m?.specs ?? "";
    const source = recorded.source ?? m?.source ?? "";
    const url = recorded.url ?? m?.url ?? "";
    const lastCents =
      recorded.lastCents !== undefined
        ? recorded.lastCents
        : (m?.lastCents ?? null);
    const quantity = recorded.quantity ?? q.quantity;
    const isCatalog = (recorded.matchId ?? matchId).startsWith("catalog-");
    const length = specs
      ? (specs.match(/(\d+(?:\.\d+)?)\s*in long/i)?.[1] ?? null)
      : null;

    return (
      <div
        className="inline-card review-card"
        data-approval-state={recorded.outcome}
      >
        <div className="review-head">
          <b>{part}</b>
          <span>
            {length ? length + " in · " : ""}Qty {quantity}
          </span>
        </div>
        {specs && <span className="review-specs">{specs}</span>}
        {(source || lastCents !== null) && (
          <div className="review-meta">
            {source && url ? (
              <a href={url} target="_blank" rel="noreferrer">
                {isCatalog ? <BookOpen size={13} /> : <FileText size={13} />}
                <span>{source}</span>
                <ExternalLink size={12} />
              </a>
            ) : (
              source && <span>{source}</span>
            )}
            {lastCents !== null && (
              <span className="review-ref">
                Last quoted {money(lastCents)} (ref)
              </span>
            )}
          </div>
        )}
        <p
          className={
            "review-note" + (recorded.outcome === "declined" ? " declined" : "")
          }
        >
          {recorded.outcome === "confirmed"
            ? `Owner confirmed ${part}.`
            : `Review declined for ${part}.`}
        </p>
      </div>
    );
  }

  // Revalidate pending approvals against current quote state before allowing any action.
  if (q.confirmed) {
    return (
      <div className="inline-card review-card" data-approval-state="stale">
        <p className="review-note stale">
          This earlier approval prompt is out of date. Quote already confirmed{" "}
          <b>{q.confirmed.part}</b>.
        </p>
      </div>
    );
  }

  if (
    !m ||
    decision.conflict ||
    decision.needsClarification ||
    !decision.eligibleMatchIds.length
  ) {
    return (
      <div className="inline-card review-card" data-approval-state="stale">
        <p className="review-note stale">
          {decision.conflict
            ? decision.conflict.summary
            : "Clarify which part the customer needs before confirming a match."}
        </p>
      </div>
    );
  }

  if (!decision.eligibleMatchIds.includes(m.id)) {
    return (
      <div className="inline-card review-card" data-approval-state="stale">
        <div className="review-head">
          <b>{m.part}</b>
          <span>Qty {q.quantity}</span>
        </div>
        <p className="review-note stale">
          Pending approval is out of date — customer evidence identifies{" "}
          <b>{decision.resolvedPart}</b>, not <b>{m.part}</b>. Check the
          customer’s latest reply before confirming.
        </p>
      </div>
    );
  }

  const length = lengthOf(m);
  const isCatalog = m.id.startsWith("catalog-");

  return (
    <div
      className="inline-card review-card"
      data-approval-state={respond ? "pending" : "stale"}
    >
      {respond && !reduceMotion && (
        <ShineBorder
          aria-hidden="true"
          className="approval-shine"
          duration={5}
          shineColor={["#b08233", "#f2cd67"]}
        />
      )}
      <div className="review-head">
        <b>{m.part}</b>
        <span>
          {length ? length + " in · " : ""}Qty {q.quantity}
        </span>
      </div>
      {m.specs && <span className="review-specs">{m.specs}</span>}
      {decision.resolvedOrigin === "customer_selection" &&
        decision.resolvedWording && (
          <span className="review-specs">
            Customer selection: {decision.resolvedWording}
            {decision.resolvedSource ? ` (${decision.resolvedSource})` : ""}
          </span>
        )}
      <div className="review-meta">
        <a href={m.url} target="_blank" rel="noreferrer">
          {isCatalog ? <BookOpen size={13} /> : <FileText size={13} />}
          <span>{m.source}</span>
          <ExternalLink size={12} />
        </a>
        {m.lastCents !== null && (
          <span className="review-ref">
            Last quoted {money(m.lastCents)} (ref)
          </span>
        )}
      </div>
      {staleNotice && <p className="review-note stale">{staleNotice}</p>}
      {respond ? (
        <div className="dialog-actions">
          <Button
            size="sm"
            disabled={busy}
            onClick={async () => {
              setStaleNotice("");
              const freshDecision = confirmationDecision(q, matches);
              if (
                q.confirmed ||
                freshDecision.conflict ||
                freshDecision.needsClarification ||
                !freshDecision.eligibleMatchIds.includes(m.id)
              ) {
                setStaleNotice(
                  "This approval is no longer current for the latest quote state.",
                );
                return;
              }
              if (await confirm(m.id)) {
                const payload: ReviewPartSnapshot = {
                  outcome: "confirmed",
                  matchId: m.id,
                  part: m.part,
                  specs: m.specs,
                  source: m.source,
                  url: m.url,
                  lastCents: m.lastCents,
                  quantity: q.quantity,
                };
                setLocalOutcome(payload);
                await respond({
                  ...payload,
                  confirmed: m.part,
                });
              } else {
                setStaleNotice(
                  "Quote changed before confirmation completed. Reload and verify the current match.",
                );
              }
            }}
          >
            Confirm this part
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setStaleNotice("");
              const payload: ReviewPartSnapshot = {
                outcome: "declined",
                matchId: m.id,
                part: m.part,
                specs: m.specs,
                source: m.source,
                url: m.url,
                lastCents: m.lastCents,
                quantity: q.quantity,
              };
              setLocalOutcome(payload);
              await respond({
                ...payload,
                cancelled: true,
              });
            }}
          >
            Decline
          </Button>
        </div>
      ) : (
        <p className="review-note stale">
          {status === "inProgress"
            ? "Preparing approval prompt…"
            : "This earlier approval prompt is no longer active."}
        </p>
      )}
    </div>
  );
}

function emptyHeadline(q: Quote, matches: Match[]) {
  const uniqueParts = [...new Set(matches.map((m) => m.part))];
  const decision = confirmationDecision(q, matches);
  if (q.delivery) return "Quote draft ready for Outlook review.";
  if (q.approved) return "Approved at " + money(q.priceCents ?? 0) + " each.";
  if (q.confirmed) {
    return q.costCents === null
      ? q.confirmed.part + " confirmed — current cost needed."
      : q.confirmed.part + " priced — ready for owner review.";
  }
  if (decision.conflict) {
    return "Conflicting evidence — resolve before confirming.";
  }
  if (
    !decision.needsClarification &&
    decision.resolvedPart &&
    decision.resolvedOrigin === "customer_selection"
  ) {
    return "Customer selected " + decision.resolvedPart + ".";
  }
  if (
    !decision.needsClarification &&
    decision.resolvedPart &&
    decision.resolvedOrigin === "customer_reply"
  ) {
    return "Customer reply points to " + decision.resolvedPart + ".";
  }
  if (decision.needsClarification) {
    return uniqueParts.length + " matching parts. One detail to confirm.";
  }
  if (uniqueParts.length === 1) {
    return uniqueParts[0] + " matches this request.";
  }
  return "No verified source match yet.";
}

function emptySummary(q: Quote, matches: Match[]) {
  const uniqueParts = [...new Set(matches.map((m) => m.part))];
  const decision = confirmationDecision(q, matches);
  if (q.delivery) {
    return "Open the prepared draft or ask Copilot to double-check any quote detail.";
  }
  if (q.approved) {
    return "Prepare the editable Outlook draft with the branded quote PDF attached.";
  }
  if (q.confirmed) {
    return q.costCents === null
      ? "Verify today’s supplier cost to calculate a suggested selling price."
      : "Review the suggested unit price, adjust if needed, and approve the quote.";
  }
  if (decision.conflict) {
    return decision.conflict.summary;
  }
  if (
    !decision.needsClarification &&
    decision.eligibleMatchIds.length > 0 &&
    (decision.resolvedOrigin === "customer_selection" ||
      decision.resolvedOrigin === "customer_reply")
  ) {
    return "Review the customer’s choice with its source before adding a quote line.";
  }
  if (q.clarification && (decision.needsClarification || !q.replies.length)) {
    return q.replies.length
      ? "The latest reply still leaves multiple candidates open. Check for another customer reply or follow up."
      : "Clarification drafted. Check for the customer’s reply when it arrives.";
  }
  if (decision.needsClarification) {
    return "Compare the source-backed matches, check what is missing, or draft a clarification.";
  }
  if (uniqueParts.length === 1) {
    const onlyCatalog = matches.every((m) => m.id.startsWith("catalog-"));
    return onlyCatalog
      ? "Matched from the manufacturer catalog with no prior customer order. Review the source before confirming."
      : "Review the prior order source or ask Copilot to verify missing details.";
  }
  return "Ask Copilot what specifications to request, or import an original order in Source library.";
}

function Transcript({
  messages = [],
  isRunning,
  isConnecting,
  suggestions = [],
  onSelectSuggestion,
  onSubmitMessage,
  onStop,
}: CopilotChatViewProps) {
  const { q, matches, busy, modelLabel, activity, nextLabel, nextStep } =
    useScene();
  const reduceMotion = useReducedMotion();
  const responding = Boolean(isRunning && !isConnecting);
  const {
    draft,
    setDraft,
    historyError,
    retryHistory,
    recordAttemptedSend,
    clearAttemptedSend,
    reportSendBlocked,
  } = useChatSession();
  const log = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const wasRunningRef = useRef(false);

  useEffect(() => {
    if (wasRunningRef.current && !isRunning) {
      clearAttemptedSend();
    }
    wasRunningRef.current = Boolean(isRunning);
  }, [isRunning, clearAttemptedSend]);

  type VisibleMessage = (typeof messages)[number];
  type UserMsg = Extract<VisibleMessage, { role: "user" }>;
  type AssistantMsg = Extract<VisibleMessage, { role: "assistant" }>;
  const visibleMessages = messages.filter(
    (m): m is UserMsg | AssistantMsg =>
      m.role === "user" || m.role === "assistant",
  );
  const turns: Array<
    | { kind: "user"; id: string; message: UserMsg }
    | { kind: "assistant"; id: string; messages: AssistantMsg[] }
  > = [];
  for (const m of visibleMessages) {
    if (m.role === "user") {
      turns.push({ kind: "user", id: m.id, message: m });
    } else {
      const prev = turns.at(-1);
      if (prev && prev.kind === "assistant") prev.messages.push(m);
      else turns.push({ kind: "assistant", id: m.id, messages: [m] });
    }
  }
  const last = visibleMessages.at(-1);
  const latest = last?.role === "assistant" ? last.content : undefined;
  const latestToolCount =
    last?.role === "assistant" && Array.isArray(last.toolCalls)
      ? last.toolCalls.length
      : 0;

  useEffect(() => {
    if (visibleMessages.length && follow.current && log.current) {
      log.current.scrollTop = log.current.scrollHeight;
    }
  }, [visibleMessages.length, latest, latestToolCount, isRunning]);

  function send(value: string) {
    const trimmed = value.trim();
    if (!trimmed || isRunning) return;
    if (historyError) {
      reportSendBlocked(
        "Conversation history could not be loaded. Retry loading history before sending — your message has been kept below.",
      );
      return;
    }
    if (!onSubmitMessage) return;
    follow.current = true;
    recordAttemptedSend(trimmed);
    setDraft("");
    onSubmitMessage(trimmed);
    box.current?.focus();
  }

  function runSuggestion(
    suggestion: (typeof suggestions)[number],
    index: number,
  ) {
    if (isRunning) return;
    if (historyError) {
      reportSendBlocked(
        "Conversation history could not be loaded. Retry loading history before sending.",
      );
      return;
    }
    follow.current = true;
    recordAttemptedSend(suggestion.message);
    if (onSelectSuggestion) onSelectSuggestion(suggestion, index);
    else send(suggestion.message);
  }

  const historyState = historyError
    ? "error"
    : isConnecting && turns.length === 0
      ? "loading"
      : turns.length === 0
        ? "empty"
        : "loaded";

  return (
    <>
      <div
        className="studio-log"
        ref={log}
        data-history-state={historyState}
        onScroll={() => {
          if (log.current) {
            const el = log.current;
            follow.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }
        }}
      >
        <div className="log-inner">
          <div className="time-divider">
            <span />
            Quote conversation
            <span />
          </div>
          {historyState === "error" ? (
            <div className="empty-stage history-error-stage" role="alert">
              <span className="empty-kicker error-kicker">
                <AlertTriangle size={13} />
                History unavailable
              </span>
              <h3>Conversation history could not be loaded</h3>
              <p>{historyError}</p>
              <div className="dialog-actions">
                <Button size="sm" variant="outline" onClick={retryHistory}>
                  <RefreshCw size={14} />
                  Retry loading history
                </Button>
              </div>
            </div>
          ) : historyState === "loading" ? (
            <div className="history-loading" role="status">
              Restoring quote conversation…
            </div>
          ) : turns.length === 0 ? (
            <Reveal>
              <div className="empty-stage">
                <span className="empty-kicker">
                  <Sparkles size={13} />
                  Ready for {q.customer}
                </span>
                <h3>{emptyHeadline(q, matches)}</h3>
                <p>{emptySummary(q, matches)}</p>
                {!q.confirmed && matches.length > 0 && matches.length <= 2 && (
                  <SourceCards matches={matches} />
                )}
              </div>
            </Reveal>
          ) : (
            turns.map((turn) =>
              turn.kind === "user" ? (
                <div
                  key={turn.id}
                  className="owner-line"
                  data-role="owner-turn"
                >
                  <div className="owner-bubble">
                    {typeof turn.message.content === "string"
                      ? turn.message.content
                      : "Quote request"}
                  </div>
                  <span className="owner-avatar" aria-label="Owner">
                    You
                  </span>
                </div>
              ) : (
                <div
                  className="reply-line"
                  key={turn.id}
                  data-role="assistant-turn"
                >
                  <AgentLabel />
                  {turn.messages.map((m) => (
                    <CopilotChatAssistantMessage
                      key={m.id}
                      message={m}
                      messages={messages}
                      isRunning={isRunning}
                      toolbarVisible={false}
                    >
                      {({ markdownRenderer, toolCallsView }) => (
                        <div className="studio-markdown">
                          {markdownRenderer}
                          {toolCallsView}
                        </div>
                      )}
                    </CopilotChatAssistantMessage>
                  ))}
                </div>
              ),
            )
          )}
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
          <div className="quick-bar" aria-label="Suggested next steps">
            <span className="quick-label">Next steps</span>
            <div className="quick-actions">
              <Button
                size="sm"
                variant="default"
                className="quick primary-quick"
                disabled={busy}
                onClick={nextStep}
              >
                {q.confirmed ? (
                  <FileCheck2 size={15} />
                ) : q.clarification && !q.replies.length ? (
                  <MessageSquare size={15} />
                ) : (
                  <PencilLine size={15} />
                )}
                {nextLabel}
              </Button>
              {suggestions.map((s, i) => (
                <Button
                  key={s.title}
                  size="sm"
                  variant="outline"
                  className="quick secondary-quick"
                  disabled={
                    isRunning ||
                    Boolean(historyError) ||
                    (!onSelectSuggestion && !onSubmitMessage)
                  }
                  onClick={() => runSuggestion(s, i)}
                >
                  {s.title.toLowerCase().includes("missing") ? (
                    <FileSearch size={15} />
                  ) : (
                    <Sparkles size={15} />
                  )}
                  {s.title}
                </Button>
              ))}
            </div>
          </div>
          <form
            className="compose-box"
            data-responding={responding}
            onSubmit={(e) => {
              e.preventDefault();
              send(draft);
            }}
          >
            <label className="sr-only" htmlFor="copilot-input">
              Message Quote Copilot
            </label>
            {responding && !reduceMotion && (
              <span className="response-beam" aria-hidden="true">
                <BorderBeam
                  size={100}
                  duration={7}
                  colorFrom="#a33138"
                  colorTo="#e2b851"
                />
              </span>
            )}
            <textarea
              id="copilot-input"
              ref={box}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Or ask Quote Copilot anything about this quote…"
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  send(draft);
                }
              }}
            />
            {responding ? (
              <button
                type="button"
                className="send-control"
                title="Stop response"
                aria-label="Stop response"
                onClick={onStop}
              >
                <Square size={15} />
              </button>
            ) : (
              <button
                type="submit"
                className="send-control"
                disabled={
                  !draft.trim() ||
                  Boolean(isConnecting) ||
                  (!historyError && !onSubmitMessage)
                }
                title="Send message"
                aria-label="Send message"
              >
                <ArrowUp size={18} />
              </button>
            )}
          </form>
          <div className="compose-caption">
            <span>
              <i />
              {modelLabel}
              <span role="status" aria-live="polite">
                {responding ? " · Responding…" : ""}
              </span>
            </span>
            <span>Shift + Enter for a new line</span>
          </div>
        </div>
      </div>
    </>
  );
}

function Agent({
  draft,
  setDraft,
  retryHistory,
}: {
  draft: string;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  retryHistory: () => void;
}) {
  const { q, matches, open, nextLabel } = useScene();
  const { agent } = useAgent();
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const matchesRef = useRef(matches);
  matchesRef.current = matches;

  const pendingSendRef = useRef<{ text: string; savedCount: number } | null>(
    null,
  );

  const recordAttemptedSend = useCallback(
    (text: string) => {
      setError("");
      pendingSendRef.current = {
        text,
        savedCount: agent.messages.length,
      };
    },
    [agent],
  );

  const clearAttemptedSend = useCallback(() => {
    pendingSendRef.current = null;
  }, []);

  const reportSendBlocked = useCallback((message: string) => {
    setError(message);
  }, []);

  const decision = useMemo(
    () => confirmationDecision(q, matches),
    [q, matches],
  );
  const unresolved =
    Boolean(decision.conflict) ||
    decision.needsClarification ||
    (q.replies.length > 0 && !decision.eligibleMatchIds.length);
  const awaitingCustomerReply = Boolean(
    !q.confirmed &&
      !decision.conflict &&
      q.clarification &&
      (!q.replies.length || unresolved),
  );
  const hasEligibleCustomerChoice =
    !q.confirmed &&
    !decision.conflict &&
    !decision.needsClarification &&
    decision.eligibleMatchIds.length > 0 &&
    (decision.resolvedOrigin === "customer_selection" ||
      decision.resolvedOrigin === "customer_reply");
  const hasMatches = matches.length > 0;
  const account = useMemo(() => resolveQuoteAccount(q), [q]);
  const measurements = useMemo(() => quoteMeasurementLines(q), [q]);

  const suggestions = useMemo(
    () => [
      ...(hasEligibleCustomerChoice
        ? [
            {
              title: "Review the customer’s choice",
              message:
                "Show me the part the customer chose so I can confirm it.",
            },
          ]
        : []),
      ...(hasMatches
        ? [
            {
              title: "Compare the matches",
              message:
                matches.length === 1
                  ? "Show me the matching part and its original source."
                  : "Show me the matching parts and their original orders so I can compare them.",
            },
          ]
        : []),
      {
        title: "What is missing?",
        message: q.confirmed
          ? "What pricing or delivery details are still needed before I can send this quote?"
          : "What information is still needed before I can confirm the part and quote this?",
      },
    ],
    [hasEligibleCustomerChoice, hasMatches, matches.length, q.confirmed],
  );

  const visibleContextControls = useMemo(
    () => [
      "Customer request",
      ...(matches.length > 0 ? ["Review"] : []),
      ...(q.clarification ? ["View clarification draft"] : []),
      ...(q.delivery ? ["View prepared draft"] : []),
      ...(q.confirmed && q.approved ? ["Open branded quote PDF"] : []),
    ],
    [matches.length, q.clarification, q.delivery, q.confirmed, q.approved],
  );

  const screenGuidance = useMemo(() => {
    if (q.delivery) {
      return `Prepared quote draft is ready. Point the owner to "${nextLabel}".`;
    }
    if (q.approved) {
      return `Quote is approved. Point the owner to "${nextLabel}".`;
    }
    if (q.confirmed) {
      return q.costCents === null
        ? `${q.confirmed.part} (Qty ${q.quantity}) is confirmed and unit price is blank. Point the owner to "${nextLabel}".`
        : `${q.confirmed.part} has a suggested unit price. Point the owner to "${nextLabel}".`;
    }
    if (decision.conflict) {
      return `${decision.conflict.summary} Point the owner to "${nextLabel}" so they can inspect the original document, dismiss the misread OCR reading, or record a customer correction.`;
    }
    if (hasEligibleCustomerChoice && decision.resolvedPart) {
      const resolvedMatch = matches.find(
        (m) => m.part === decision.resolvedPart,
      );
      const sourceText = resolvedMatch ? ` (${resolvedMatch.source})` : "";
      const originPhrase =
        decision.resolvedOrigin === "customer_selection"
          ? `The customer explicitly selected ${decision.resolvedPart}${sourceText} during Web intake`
          : `The customer's reply points to ${decision.resolvedPart}${sourceText}`;
      return `${originPhrase}. Point the owner to "Review the customer’s choice" or "${nextLabel}" to confirm this part (confirming adds Qty ${q.quantity} and leaves the selling price blank until current cost is confirmed).`;
    }
    if (awaitingCustomerReply) {
      return q.replies.length > 0
        ? `A clarification was already drafted, and the customer's latest reply still leaves multiple parts open. Point the owner to "${nextLabel}" (and "View clarification draft" if they want to inspect the saved draft).`
        : `A clarification draft is already saved and we are waiting for the customer's reply. Point the owner to "${nextLabel}" (and "View clarification draft" if they want to inspect the saved draft).`;
    }
    if (decision.needsClarification) {
      return `No clarification has been drafted yet and multiple parts match. Point the owner to "${nextLabel}" (or offer to open the editable clarification draft, which leaves the owner in control of editing, creating the Outlook draft, and sending it).`;
    }
    return `Point the owner to "${nextLabel}".`;
  }, [
    q.delivery,
    q.approved,
    q.confirmed,
    q.costCents,
    q.quantity,
    q.replies.length,
    nextLabel,
    hasEligibleCustomerChoice,
    decision.conflict,
    decision.resolvedPart,
    decision.resolvedOrigin,
    decision.needsClarification,
    matches,
    awaitingCustomerReply,
  ]);

  const context = useMemo(
    () => ({
      quoteId: q.id,
      customer: q.customer,
      company: account.company,
      contactName: account.contactName,
      request: q.notes,
      reviewedIntakeDetails: q.evidence ?? null,
      measurements,
      quantity: q.quantity,
      state: stateName(q),
      primaryNextStepButton: nextLabel,
      visibleSuggestionButtons: suggestions.map((s) => s.title),
      visibleContextControls,
      screenGuidance,
      clarificationDrafted: Boolean(q.clarification),
      awaitingCustomerReply,
      approved: Boolean(q.approved),
      deliveryDraftPrepared: Boolean(q.delivery),
      replies: q.replies,
      confirmed: q.confirmed,
      confirmedCostCents: q.costCents,
      quotedUnitCents: q.priceCents,
      markupPercent: q.markup,
      candidates: matches,
      needsClarification: decision.needsClarification,
      resolvedPart: decision.resolvedPart,
      resolvedOrigin: decision.resolvedOrigin,
      resolvedWording: decision.resolvedWording,
      resolvedSource: decision.resolvedSource,
      conflict: decision.conflict,
      pendingOcrPartItems: decision.pendingOcrPartItems,
      eligibleMatchIds: decision.eligibleMatchIds,
      clarificationDraftControls: {
        editableField: "Reply text",
        saveButton: q.sample
          ? "Save sample clarification draft"
          : "Create Outlook clarification draft",
        sendsAutomatically: false,
      },
    }),
    [
      q,
      account,
      measurements,
      matches,
      decision,
      awaitingCustomerReply,
      nextLabel,
      suggestions,
      visibleContextControls,
      screenGuidance,
    ],
  );
  useAgentContext({
    description:
      "Owner-reviewed quoting workspace. Prices use integer USD cents. Candidates are unconfirmed. Suggest only actions visible in primaryNextStepButton, visibleSuggestionButtons, and visibleContextControls, and never expose tool names, panel keys, or internal IDs in owner-facing replies.",
    value: context,
  });
  useFrontendTool(
    {
      name: "compare_parts",
      description:
        "Display side-by-side comparison cards for the current source-backed matching parts and their original orders or catalog pages. Call this whenever the owner asks to see or compare the matching parts or prior orders (for example, 'Show me both orders' or 'Compare the matches').",
      parameters: z.object({}),
      handler: async () => ({
        matches: matchesRef.current,
      }),
      render: ({ status, result }) => (
        <ComparePartsCard status={status} result={result} />
      ),
    },
    [],
  );
  useRenderTool(
    {
      name: "search_quote_sources",
      parameters: searchQuoteSourcesParamsSchema,
      render: ({ status, parameters, result }) => (
        <SearchSourcesResultCard
          status={status}
          parameters={parameters}
          result={result}
        />
      ),
    },
    [],
  );
  useFrontendTool(
    {
      name: "open_review",
      description:
        "Open an editable review dialog on the owner's screen. Use panel='clarification' when the owner asks to draft or open the clarification question/email (for example, 'Draft that question' or 'Draft clarification'), leaving the owner in control of editing, creating the Outlook draft, and sending it; panel='pricing' to confirm current supplier cost or review quote pricing; panel='sources' to open product match review.",
      parameters: z.object({
        panel: z.enum(["pricing", "clarification", "sources"]),
      }),
      handler: async ({ panel }) => {
        open(panel);
        if (panel === "clarification") {
          return {
            opened: true,
            dialog: "Clarification draft",
            ownerAction: q.sample
              ? "Edit Reply text if needed, then click Save sample clarification draft. Emails are never sent automatically."
              : "Edit Reply text if needed, then click Create Outlook clarification draft so you can review and send it in Outlook.",
          };
        }
        if (panel === "pricing") {
          return {
            opened: true,
            dialog: "Quote pricing",
            ownerAction:
              "Confirm current supplier unit cost, review the suggested unit price, and approve the quote when ready.",
          };
        }
        return {
          opened: true,
          dialog: "Review product matches",
          ownerAction:
            "Inspect the original orders and confirm the eligible part when ready.",
        };
      },
    },
    [open, q.sample],
  );
  useHumanInTheLoop(
    {
      name: "review_part",
      description:
        "Show an interactive confirmation card with 'Confirm this part' and 'Decline' buttons so the owner can confirm the single eligible part identified by the customer's reply. Call this when the owner asks to review or confirm the customer's chosen part (for example, 'Show me the part the customer chose so I can confirm it'), passing that candidate's exact id from eligibleMatchIds as matchId. Wait for the owner's click.",
      parameters: z.object({ matchId: z.string() }),
      render: ({ args, respond, status, result }) => (
        <ReviewPart
          matchId={args.matchId ?? ""}
          respond={respond}
          status={status}
          result={result}
        />
      ),
    },
    [],
  );

  useConfigureSuggestions(
    {
      suggestions,
      available: "always",
    },
    [suggestions],
  );

  const sessionValue = useMemo<ChatSessionContextValue>(
    () => ({
      draft,
      setDraft,
      historyError,
      setHistoryError,
      retryHistory,
      recordAttemptedSend,
      clearAttemptedSend,
      reportSendBlocked,
    }),
    [
      draft,
      setDraft,
      historyError,
      retryHistory,
      recordAttemptedSend,
      clearAttemptedSend,
      reportSendBlocked,
    ],
  );

  return (
    <ChatSessionContext.Provider value={sessionValue}>
      {error && (
        <div role="alert" className="demo-error">
          <span>{error}</span>
          <div className="demo-error-actions">
            {historyError && (
              <button type="button" onClick={retryHistory}>
                Retry
              </button>
            )}
            <button type="button" onClick={() => setError("")}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <CopilotChat
        threadId={q.id}
        chatView={Transcript}
        onError={(event) => {
          const errObj =
            event && typeof event === "object" && "error" in event
              ? (event.error as Error | undefined)
              : undefined;
          const codeStr =
            event && typeof event === "object" && "code" in event
              ? String(event.code ?? "")
              : undefined;
          const classified = classifyErrorMessage(errObj, codeStr);
          if (classified.isConnectError) {
            setHistoryError(classified.message);
            setError(classified.message);
            return;
          }
          // Roll back any unpersisted optimistic turn and preserve the unsent draft.
          const pending = pendingSendRef.current;
          if (pending) {
            pendingSendRef.current = null;
            if (agent.messages.length > pending.savedCount) {
              agent.setMessages(agent.messages.slice(0, pending.savedCount));
            }
            setDraft((prev) => (prev.trim() ? prev : pending.text));
          }
          setError((prev) =>
            prev && !classified.isStorageError ? prev : classified.message,
          );
        }}
      />
    </ChatSessionContext.Provider>
  );
}

export default function Copilot(props: CopilotProps) {
  const [connectAttempt, setConnectAttempt] = useState(0);
  const [draftsByQuote, setDraftsByQuote] = useState<Record<string, string>>(
    {},
  );
  const quoteId = props.q.id;
  const draft = draftsByQuote[quoteId] ?? "";

  const setDraft: React.Dispatch<React.SetStateAction<string>> = useCallback(
    (action) => {
      setDraftsByQuote((prev) => {
        const current = prev[quoteId] ?? "";
        const next = typeof action === "function" ? action(current) : action;
        if (next === current) return prev;
        return { ...prev, [quoteId]: next };
      });
    },
    [quoteId],
  );

  const retryHistory = useCallback(() => {
    setConnectAttempt((n) => n + 1);
  }, []);

  return (
    <SceneContext.Provider value={props}>
      <CopilotKitProvider
        key={`${quoteId}:${connectAttempt}`}
        runtimeUrl="/api/copilotkit"
        enableInspector={false}
      >
        <Agent
          draft={draft}
          setDraft={setDraft}
          retryHistory={retryHistory}
        />
      </CopilotKitProvider>
    </SceneContext.Provider>
  );
}
