"use client";
import React, {
  createContext,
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
  useAgentContext,
  useComponent,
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
  Search,
  Sparkles,
  Square,
  Waves,
} from "lucide-react";
import { useReducedMotion } from "motion/react";
import {
  confirmationDecision,
  money,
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

const SceneContext = createContext<CopilotProps | null>(null);
function useScene() {
  const scene = useContext(SceneContext);
  if (!scene) throw new Error("Missing Quote Copilot workspace context.");
  return scene;
}

function HeatMark({ small = false }: { small?: boolean }) {
  return (
    <span className={"heat-mark" + (small ? " small" : "")} aria-hidden>
      <Waves />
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
}: {
  matchId: string;
  respond?: (args: unknown) => Promise<void> | void;
  status?: unknown;
}) {
  const { q, matches, busy, confirm } = useScene();
  const [declined, setDeclined] = useState(false);
  const m = matches.find((v) => v.id === matchId);
  const decision = confirmationDecision(q, matches);

  if (!m || decision.needsClarification || !decision.eligibleMatchIds.length) {
    return (
      <div className="inline-card">
        Clarify which part the customer needs before confirming a match.
      </div>
    );
  }
  if (!decision.eligibleMatchIds.includes(m.id)) {
    return (
      <div className="inline-card">
        Customer evidence identifies <b>{decision.resolvedPart}</b>, not{" "}
        <b>{m.part}</b>. Check the customer’s latest reply before confirming.
      </div>
    );
  }

  const length = lengthOf(m);
  const isCatalog = m.id.startsWith("catalog-");

  return (
    <div className="inline-card review-card">
      <div className="review-head">
        <b>{m.part}</b>
        <span>
          {length ? length + " in · " : ""}Qty {q.quantity}
        </span>
      </div>
      {m.specs && <span className="review-specs">{m.specs}</span>}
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
      {q.confirmed ? (
        <p className="review-note">Owner confirmed {q.confirmed.part}.</p>
      ) : declined ? (
        <p className="review-note">Review declined.</p>
      ) : respond ? (
        <div className="dialog-actions">
          <Button
            size="sm"
            disabled={busy}
            onClick={async () => {
              if (await confirm(m.id)) await respond({ confirmed: m.part });
            }}
          >
            Confirm this part
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setDeclined(true);
              await respond({ cancelled: true });
            }}
          >
            Decline
          </Button>
        </div>
      ) : (
        status != null && <small>{String(status)}</small>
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
  if (
    q.replies.length > 0 &&
    !decision.needsClarification &&
    decision.resolvedPart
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
  if (
    q.replies.length > 0 &&
    !decision.needsClarification &&
    decision.eligibleMatchIds.length > 0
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
  suggestions = [],
  onSelectSuggestion,
  onSubmitMessage,
  onStop,
}: CopilotChatViewProps) {
  const { q, matches, busy, modelLabel, activity, nextLabel, nextStep } =
    useScene();
  const [text, setText] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);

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
    if (!value.trim() || isRunning || !onSubmitMessage) return;
    follow.current = true;
    onSubmitMessage(value.trim());
    setText("");
    box.current?.focus();
  }

  function runSuggestion(
    suggestion: (typeof suggestions)[number],
    index: number,
  ) {
    if (isRunning) return;
    follow.current = true;
    if (onSelectSuggestion) onSelectSuggestion(suggestion, index);
    else send(suggestion.message);
  }

  return (
    <>
      <div
        className="studio-log"
        ref={log}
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
          {turns.length === 0 ? (
            <Reveal>
              <div className="empty-stage">
                <span className="empty-kicker">
                  <Sparkles size={13} />
                  Ready for {q.customer}
                </span>
                <h3>{emptyHeadline(q, matches)}</h3>
                <p>{emptySummary(q, matches)}</p>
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
                    isRunning || (!onSelectSuggestion && !onSubmitMessage)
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
            onSubmit={(e) => {
              e.preventDefault();
              send(text);
            }}
          >
            <label className="sr-only" htmlFor="copilot-input">
              Message Quote Copilot
            </label>
            <textarea
              id="copilot-input"
              ref={box}
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Or ask Quote Copilot anything about this quote…"
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  send(text);
                }
              }}
            />
            {isRunning ? (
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
                disabled={!text.trim() || !onSubmitMessage}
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
            </span>
            <span>Shift + Enter for a new line</span>
          </div>
        </div>
      </div>
    </>
  );
}

function Agent() {
  const { q, matches, open } = useScene();
  const [error, setError] = useState("");
  const decision = useMemo(
    () => confirmationDecision(q, matches),
    [q, matches],
  );
  const context = useMemo(
    () => ({
      quoteId: q.id,
      customer: q.customer,
      request: q.notes,
      reviewedIntakeDetails: q.evidence ?? null,
      quantity: q.quantity,
      state: stateName(q),
      replies: q.replies,
      confirmed: q.confirmed,
      confirmedCostCents: q.costCents,
      quotedUnitCents: q.priceCents,
      markupPercent: q.markup,
      candidates: matches,
      needsClarification: decision.needsClarification,
      resolvedPart: decision.resolvedPart,
      eligibleMatchIds: decision.eligibleMatchIds,
    }),
    [q, matches, decision],
  );
  useAgentContext({
    description:
      "Owner-reviewed quoting workspace. Prices use integer USD cents. Candidates are unconfirmed.",
    value: context,
  });
  useComponent(
    {
      name: "compare_parts",
      description:
        "Display the current evidence-backed product candidates and their original order or catalog sources.",
      parameters: z.object({}),
      render: () => <SourceCards matches={matches} />,
    },
    [matches],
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
      description: "Open the owner's requested quote review surface.",
      parameters: z.object({
        panel: z.enum(["pricing", "clarification", "sources"]),
      }),
      handler: async ({ panel }) => {
        open(panel);
        return { opened: panel };
      },
    },
    [open],
  );
  useHumanInTheLoop(
    {
      name: "review_part",
      description:
        "Ask the owner to confirm the one source-backed candidate identified by the latest reply. Use that candidate's exact matchId.",
      parameters: z.object({ matchId: z.string() }),
      render: ({ args, respond, status }) => (
        <ReviewPart
          matchId={args.matchId ?? ""}
          respond={respond}
          status={status}
        />
      ),
    },
    [matches, q],
  );

  const replyNamesOnePart =
    q.replies.length > 0 &&
    !q.confirmed &&
    !decision.needsClarification &&
    decision.eligibleMatchIds.length > 0;
  const hasMatches = matches.length > 0;

  useConfigureSuggestions(
    {
      suggestions: [
        ...(replyNamesOnePart
          ? [
              {
                title: "Review the customer’s choice",
                message:
                  "Use review_part to show the owner a confirmation for the exact candidate supported by the customer’s latest reply.",
              },
            ]
          : []),
        ...(hasMatches
          ? [
              {
                title: "Compare the matches",
                message:
                  "Compare the candidate parts using their original sources.",
              },
            ]
          : []),
        {
          title: "What is missing?",
          message: q.confirmed
            ? "What current pricing or delivery information is still needed before this quote can be sent?"
            : "What information is still needed before this quote can be approved?",
        },
      ],
      available: "always",
    },
    [replyNamesOnePart, hasMatches, q.confirmed],
  );

  return (
    <>
      {error && (
        <div role="alert" className="demo-error">
          <span>{error}</span>
          <button type="button" onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}
      <CopilotChat
        threadId={q.id}
        chatView={Transcript}
        onError={() =>
          setError(
            "The model server could not complete this request. Check its connection, loaded model and tool-calling support, then retry.",
          )
        }
      />
    </>
  );
}

export default function Copilot(props: CopilotProps) {
  return (
    <SceneContext.Provider value={props}>
      <CopilotKitProvider
        key={props.q.id}
        runtimeUrl="/api/copilotkit"
        enableInspector={false}
      >
        <Agent />
      </CopilotKitProvider>
    </SceneContext.Provider>
  );
}
