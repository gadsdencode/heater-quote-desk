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
import Link from "next/link";
import {
  CopilotChat,
  CopilotChatAssistantMessage,
  CopilotKitProvider,
  useAgent,
  useAgentContext,
  useFrontendTool,
  useRenderTool,
  type CopilotChatViewProps,
} from "@copilotkit/react-core/v2";
import "@copilotkit/react-core/v2/styles.css";
import { z } from "zod";
import {
  AlertTriangle,
  ArrowUp,
  Camera,
  Check,
  ClipboardList,
  ExternalLink,
  FileText,
  HelpCircle,
  Paperclip,
  RefreshCw,
  ShoppingBag,
  Square,
  X,
} from "lucide-react";
import type {
  CustomerDraftPatch,
  CustomerSafeDraft,
  OcrSuggestion,
  PublicCatalogLookupResult,
  TrackedField,
} from "@/lib/customer-rfq";
import { publicCatalogLookupParamsSchema } from "@/lib/customer-rfq";
import {
  extractFirstMessageClues,
  isEarlierOrderRefSupportedByTurn,
  isLengthUpdateSupportedByTurn,
  isManufacturerSupportedByTurn,
  isWatlowCatalogSuggestionAllowed,
  matchExactPartNumberInText,
} from "@/lib/customer-turn-routing";
import {
  formatMeasurement,
  normalizeTrackedMeasurement,
} from "@/lib/domain";
import { Button } from "./ui/button";
import {
  BrandMark,
  ComposerBeamFrame,
  MotionReveal,
  PublicCatalogPlates,
  SuggestionConfirmShell,
} from "./shared/quote-ui";

export const CUSTOMER_AGENT_ID = "customer_rfq";

export type CustomerIntakeTarget =
  | "attachment_picker"
  | "describe_item"
  | "contact_details"
  | "review_summary";

export type CustomerCopilotProps = {
  draft: CustomerSafeDraft;
  busy: boolean;
  hasEarlierMessages?: boolean;
  isAuthenticatedCustomer?: boolean;
  sandboxActive?: boolean;
  onPatchDraft: (patch: CustomerDraftPatch) => Promise<CustomerSafeDraft | null>;
  onRefreshDraft: () => Promise<void>;
  onOpenControl: (target: CustomerIntakeTarget) => void;
  onSendPartPhoto: () => void;
  onAcceptOcrSuggestion: (suggestion: OcrSuggestion) => Promise<void>;
  onDismissOcrSuggestion: (suggestionId: string) => Promise<void>;
};

type CustomerConnectError = {
  kicker: string;
  heading: string;
  message: string;
};

type CustomerChatSessionValue = {
  composerText: string;
  setComposerText: React.Dispatch<React.SetStateAction<string>>;
  historyError: CustomerConnectError | null;
  retryHistory: () => void;
  recordAttemptedSend: (text: string) => void;
  clearAttemptedSend: () => void;
  reportSendBlocked: (message: string) => void;
  sendQuickReply: (text: string) => void;
  registerSubmitHandler: (fn: ((text: string) => void) | null) => void;
};

const CustomerSceneContext = createContext<CustomerCopilotProps | null>(null);
const CustomerSessionContext = createContext<CustomerChatSessionValue | null>(
  null,
);

function useCustomerScene() {
  const ctx = useContext(CustomerSceneContext);
  if (!ctx) throw new Error("Missing customer quote scene context.");
  return ctx;
}

function useCustomerSession() {
  const ctx = useContext(CustomerSessionContext);
  if (!ctx) throw new Error("Missing customer quote session context.");
  return ctx;
}

const trackedInputSchema = z.object({
  value: z.string().trim().max(120),
  certainty: z.enum(["confirmed", "uncertain", "unknown"]),
  note: z.string().trim().max(240).optional(),
});

const updateDraftParamsSchema = z.object({
  description: z.string().max(12000).optional(),
  manufacturer: z.string().trim().max(100).optional(),
  partNumber: z.string().trim().max(120).optional(),
  partNumberUnknown: z.boolean().optional(),
  machine: z.string().trim().max(160).optional(),
  quantity: z.number().int().min(1).max(10000).optional(),
  voltage: trackedInputSchema.optional(),
  wattage: trackedInputSchema.optional(),
  length: trackedInputSchema.optional(),
  diameter: trackedInputSchema.optional(),
  dimensionsUnit: z.enum(["in", "mm"]).optional(),
  earlierOrderRef: z.string().trim().max(240).optional(),
  neededByDate: z.string().trim().max(20).optional(),
  contactName: z.string().trim().max(160).optional(),
  contactEmail: z.string().trim().max(254).optional(),
  company: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(60).optional(),
  multipleItemsFlagged: z.boolean().optional(),
  additionalItemsNote: z.string().trim().max(2000).optional(),
  suggestedCatalogPart: z.string().trim().max(120).nullable().optional(),
  unresolvedItemsToAdd: z.array(z.string().trim().max(200)).max(10).optional(),
});

type UpdateDraftArgs = z.infer<typeof updateDraftParamsSchema>;

function toTrackedField(
  input: z.infer<typeof trackedInputSchema> | undefined,
): TrackedField | undefined {
  if (!input) return undefined;
  const provenance =
    input.certainty === "uncertain"
      ? "customer_uncertain"
      : input.certainty === "unknown"
        ? "unknown"
        : "customer_provided";
  return {
    value:
      input.certainty === "unknown" && !input.value.trim()
        ? "Unknown"
        : input.value.trim(),
    provenance,
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
  };
}

function parseJsonRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parsePublicCatalogResult(
  raw: unknown,
): PublicCatalogLookupResult | null {
  const obj = parseJsonRecord(raw);
  if (!obj || obj.ok !== true || !Array.isArray(obj.candidates)) return null;
  return obj as unknown as PublicCatalogLookupResult;
}

type ClientCustomerHistoryItem = {
  recordKind?: string;
  reference: string;
  date: string;
  status: string;
  title: string;
  description: string;
  quantity: number;
  machine: string;
  manufacturer: string;
  requestedPartNumber: string | null;
  confirmedPartNumber: string | null;
  partNumberUnknown: boolean;
  specs: Array<{
    label: string;
    value: string;
    certainty: "confirmed" | "uncertain" | "unknown";
    note?: string;
  }>;
  url: string;
};

type ClientCustomerHistoryResult = {
  ok: boolean;
  totalSavedRequests?: number;
  results: ClientCustomerHistoryItem[];
  note?: string;
};

function parseCustomerHistoryResult(
  raw: unknown,
): ClientCustomerHistoryResult | null {
  const obj = parseJsonRecord(raw);
  if (!obj || obj.ok !== true || !Array.isArray(obj.results)) return null;
  return obj as unknown as ClientCustomerHistoryResult;
}

function CustomerHistoryLookupCard({
  status,
  result,
}: {
  status: "inProgress" | "executing" | "complete";
  result?: unknown;
}) {
  const parsed = parseCustomerHistoryResult(result);

  if (status !== "complete" && !parsed) {
    return (
      <div className="inline-card rfq-history-card" role="status">
        Checking your saved quote requests…
      </div>
    );
  }

  if (!parsed || parsed.results.length === 0) {
    return (
      <div className="inline-card rfq-history-card">
        <div className="rfq-history-card-head">
          <ClipboardList size={15} />
          <b>Your saved quote requests</b>
        </div>
        <p className="rfq-muted-line">
          {parsed?.note || "No matching saved quote requests found on your account."}
        </p>
      </div>
    );
  }

  return (
    <div
      className="inline-card rfq-history-card"
      data-customer-history-results="true"
    >
      <div className="rfq-history-card-head">
        <ClipboardList size={15} />
        <b>Your previous quote requests</b>
        <span className="rfq-history-sub">
          Prior requests (not purchase history)
        </span>
      </div>
      <div className="rfq-history-list">
        {parsed.results.map((item) => (
          <div
            key={item.reference}
            className="rfq-history-item"
            data-cited-reference={item.reference}
          >
            <div className="rfq-history-item-top">
              <span className="my-request-ref">{item.reference}</span>
              <span className="chip">{item.status}</span>
              <span className="my-request-date">{item.date}</span>
            </div>
            <div className="rfq-history-item-title">{item.title}</div>
            <div className="rfq-history-item-meta">
              <span>
                Requested qty {item.quantity}
              </span>
              {item.machine && <span>· {item.machine}</span>}
              {item.manufacturer && <span>· {item.manufacturer}</span>}
              {item.confirmedPartNumber && (
                <span>· Verified part: {item.confirmedPartNumber}</span>
              )}
              {!item.confirmedPartNumber && item.requestedPartNumber && (
                <span>· Requested part: {item.requestedPartNumber}</span>
              )}
            </div>
            {Array.isArray(item.specs) && item.specs.length > 0 && (
              <div className="rfq-history-specs">
                {item.specs.map((s) => (
                  <span
                    key={s.label + s.value}
                    className={"rfq-origin-tag " + s.certainty}
                  >
                    {s.label}: {s.value}
                    {s.certainty === "uncertain"
                      ? " (uncertain)"
                      : s.certainty === "unknown"
                        ? " (unknown)"
                        : ""}
                  </span>
                ))}
              </div>
            )}
            <div className="rfq-history-item-links">
              <Link href={item.url} className="rfq-inline-link">
                Open source request {item.reference}
                <ExternalLink
                  size={12}
                  style={{ display: "inline", marginLeft: 4 }}
                />
              </Link>
            </div>
          </div>
        ))}
      </div>
      <p className="rfq-history-footnote">
        Prior requests can suggest details for a new quote. Final part fit and
        current pricing still require your selection and our team’s current-cost
        confirmation.
      </p>
    </div>
  );
}

function classifyCustomerError(
  error: Error | undefined,
  code: string | undefined,
  hasEarlierMessages: boolean,
): {
  isConnectError: boolean;
  kicker?: string;
  heading?: string;
  message: string;
} {
  if (code === "agent_connect_failed" || code === "runtime_info_fetch_failed") {
    if (hasEarlierMessages) {
      return {
        isConnectError: true,
        kicker: "Conversation unavailable",
        heading: "Could not load earlier messages",
        message:
          "We could not restore your earlier chat messages right now. Your saved request details are still here, and you can retry or use Enter details directly.",
      };
    }
    return {
      isConnectError: true,
      kicker: "Quote assistant unavailable",
      heading: "The quote assistant couldn’t connect right now",
      message:
        "You can retry connecting or enter your request details directly — either way your request goes straight to our team.",
    };
  }
  const raw = (error?.message ?? "").toLowerCase();
  if (raw.includes("429") || raw.includes("too quickly")) {
    return {
      isConnectError: false,
      message:
        "You’re sending messages a bit too quickly. Please wait a moment and try again.",
    };
  }
  return {
    isConnectError: false,
    message:
      "The quote assistant could not reply right now. Your message and request details are safe — you can retry or click Enter details directly to finish your request.",
  };
}

function CustomerAgentByline() {
  return (
    <div className="chat-byline">
      <BrandMark small />
      <b>Quote assistant</b>
    </div>
  );
}

function DraftUpdatedInlineCard({
  status,
  result,
}: {
  status: "inProgress" | "executing" | "complete";
  result?: unknown;
}) {
  const { onOpenControl } = useCustomerScene();
  const parsed = parseJsonRecord(result);
  const applied = Array.isArray(parsed?.applied)
    ? (parsed.applied as string[])
    : [];

  if (status !== "complete" && applied.length === 0) {
    return (
      <div className="inline-card rfq-update-card" role="status">
        Updating Your request…
      </div>
    );
  }
  if (!applied.length) return null;

  return (
    <div className="inline-card rfq-update-card" data-draft-applied="true">
      <div className="rfq-update-head">
        <span className="rfq-update-title">
          <Check size={14} />
          Added to Your request
        </span>
        <button
          type="button"
          className="rfq-inline-link"
          onClick={() => onOpenControl("describe_item")}
        >
          Edit details
        </button>
      </div>
      <ul className="rfq-applied-list">
        {applied.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function PublicCatalogCard({
  status,
  result,
}: {
  status: "inProgress" | "executing" | "complete";
  result?: unknown;
}) {
  const { draft, busy, onPatchDraft } = useCustomerScene();
  const { sendQuickReply } = useCustomerSession();
  const recordedSeenRef = useRef<string>("");

  const parsed = useMemo(
    () => (status === "complete" ? parsePublicCatalogResult(result) : null),
    [status, result],
  );

  // Record catalog candidates that the customer has seen (never makes them eligible on its own).
  useEffect(() => {
    if (!parsed || parsed.candidates.length === 0 || draft.status !== "draft") {
      return;
    }
    const parts = parsed.candidates.map((c) => c.part);
    const key = parts.join(",");
    if (recordedSeenRef.current === key) return;
    const alreadySeen = new Set(draft.seenCatalogParts ?? []);
    if (parts.every((p) => alreadySeen.has(p))) {
      recordedSeenRef.current = key;
      return;
    }
    recordedSeenRef.current = key;
    void onPatchDraft({ seenCatalogParts: parts });
  }, [parsed, draft.status, draft.seenCatalogParts, onPatchDraft]);

  if (status === "inProgress" || status === "executing") {
    return (
      <div className="inline-card" role="status">
        Checking public Watlow catalog…
      </div>
    );
  }

  if (!parsed || parsed.candidates.length === 0) {
    return (
      <div className="inline-card">
        No matching items in our public Watlow catalog preview. Submit your
        request and our team will identify the right replacement.
      </div>
    );
  }

  const activeSelection =
    draft.customerSelection && draft.customerSelection.kind !== "withdrawal"
      ? draft.customerSelection
      : null;
  const activeCatalogPart =
    activeSelection &&
    activeSelection.kind !== "confirmed_ocr" &&
    parsed.candidates.some((c) => c.part === activeSelection.part)
      ? activeSelection.part
      : null;
  const isNotSure =
    draft.lengthValue?.provenance === "unknown" &&
    draft.customerSelection?.kind === "withdrawal";
  const canPickLength =
    parsed.lengthOptions.length === 2 && draft.status === "draft";
  const needsCustomerChoice = canPickLength && !activeCatalogPart && !isNotSure;

  async function pickLength(lengthIn: number | "unknown") {
    if (busy || draft.status !== "draft") return;
    const now = new Date().toISOString();
    if (lengthIn === "unknown") {
      await onPatchDraft({
        lengthValue: {
          value: "Unknown",
          numericValue: null,
          unit: null,
          provenance: "unknown",
          note: "Customer not sure of heater length",
        },
        suggestedCatalogPart: null,
        customerSelection: {
          kind: "withdrawal",
          part: null,
          lengthIn: null,
          wording: "I’m not sure which length it was.",
          source: "Public catalog length selector",
          recordedAt: now,
        },
      });
      sendQuickReply("I’m not sure which length it was.");
      return;
    }
    const matched = parsed?.candidates.find((c) => c.lengthIn === lengthIn);
    const isCorrection = Boolean(
      activeSelection?.part &&
        matched?.part &&
        activeSelection.part !== matched.part,
    );
    // Catalog dimensions are explicitly in inches regardless of the form's unit selector.
    await onPatchDraft({
      lengthValue: {
        value: `${lengthIn} in`,
        numericValue: lengthIn,
        unit: "in",
        provenance: "customer_provided",
      },
      suggestedCatalogPart: matched?.part ?? null,
      customerSelection: {
        kind: isCorrection ? "correction" : "explicit_choice",
        part: matched?.part ?? null,
        lengthIn,
        wording: `Selected ${lengthIn}-inch heater${matched ? ` (${matched.part})` : ""}`,
        source: matched?.source ?? "Public Watlow catalog",
        ...(matched?.url ? { sourceUrl: matched.url } : {}),
        recordedAt: now,
      },
    });
    sendQuickReply(`It was the ${lengthIn}-inch heater.`);
  }

  const formattedRecordedLength = draft.lengthValue
    ? formatMeasurement(draft.lengthValue, {
        fallbackUnit:
          draft.lengthValue.unit === undefined ? draft.dimensionsUnit : null,
      })
    : "";

  return (
    <div className="rfq-catalog-block">
      <PublicCatalogPlates candidates={parsed.candidates} />
      <p className="rfq-catalog-note">{parsed.verificationNotice}</p>

      {parsed.distinguishingQuestion && (
        <SuggestionConfirmShell active={needsCustomerChoice}>
          <div className="review-head">
            <b>{parsed.distinguishingQuestion}</b>
          </div>
          {canPickLength && (
            <div className="dialog-actions">
              {parsed.lengthOptions.map((len) => {
                const candidate = parsed.candidates.find(
                  (c) => c.lengthIn === len,
                );
                const selected = Boolean(
                  candidate && activeCatalogPart === candidate.part,
                );
                return (
                  <Button
                    key={len}
                    size="sm"
                    variant={selected ? "default" : "outline"}
                    disabled={busy}
                    onClick={() => void pickLength(len)}
                  >
                    {len}-inch
                  </Button>
                );
              })}
              <Button
                size="sm"
                variant={isNotSure ? "default" : "ghost"}
                disabled={busy}
                onClick={() => void pickLength("unknown")}
              >
                <HelpCircle size={14} />
                I’m not sure
              </Button>
            </div>
          )}
          {!needsCustomerChoice ? (
            <p className="review-note">
              {isNotSure
                ? "Marked length as unknown — our team will verify this with you."
                : formattedRecordedLength
                  ? `Recorded ${formattedRecordedLength} (customer provided). Our team will verify final part fit.`
                  : "Recorded in Your request."}
            </p>
          ) : (
            formattedRecordedLength && (
              <p className="review-note">
                Recorded length is {formattedRecordedLength}. Select an option
                above to confirm which Watlow heater matches, or choose I’m not
                sure.
              </p>
            )
          )}
        </SuggestionConfirmShell>
      )}
    </div>
  );
}

function UploadInspectionCard({
  status,
  result,
  onComplete,
}: {
  status: "inProgress" | "executing" | "complete";
  result?: unknown;
  onComplete: () => void;
}) {
  const { draft, busy, onAcceptOcrSuggestion, onDismissOcrSuggestion } =
    useCustomerScene();
  const refreshedRef = useRef(false);

  useEffect(() => {
    if (status === "complete" && !refreshedRef.current) {
      refreshedRef.current = true;
      onComplete();
    }
  }, [status, onComplete]);

  if (status === "inProgress" || status === "executing") {
    return (
      <div className="inline-card" role="status">
        Reading attached photo or document…
      </div>
    );
  }

  const parsed = parseJsonRecord(result);
  if (!parsed) return null;

  if (parsed.status === "unreadable" || parsed.status === "no_files") {
    return (
      <div className="inline-card rfq-ocr-unreadable">
        <p>{String(parsed.message || "Original attachment saved for review.")}</p>
      </div>
    );
  }

  const pendingSuggestions = draft.ocrSuggestions.filter(
    (s) => s.status === "pending",
  );
  if (pendingSuggestions.length === 0) {
    return (
      <div className="inline-card">
        <p className="review-note">
          All suggestions from your uploaded document have been reviewed.
        </p>
      </div>
    );
  }

  return (
    <SuggestionConfirmShell active={pendingSuggestions.length > 0}>
      <div className="review-head">
        <b>Suggested details from your attachment</b>
        <span>Confirm beside original</span>
      </div>
      <div className="rfq-ocr-list">
        {pendingSuggestions.map((s) => (
          <div key={s.id} className="rfq-ocr-row">
            <div className="rfq-ocr-preview">
              {s.fileMime.startsWith("image/") ? (
                <img src={s.fileUrl} alt={s.fileName} />
              ) : (
                <a href={s.fileUrl} target="_blank" rel="noreferrer">
                  <FileText size={15} />
                  <span>{s.fileName}</span>
                  <ExternalLink size={12} />
                </a>
              )}
            </div>
            <div className="rfq-ocr-detail">
              <span className="rfq-ocr-label">{s.label}</span>
              <strong>{s.suggestedValue}</strong>
              {s.uncertain && (
                <small>
                  Some characters looked unclear — confirm only if it matches
                  your label.
                </small>
              )}
              <div className="dialog-actions">
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void onAcceptOcrSuggestion(s)}
                >
                  <Check size={14} />
                  Confirm {s.label.toLowerCase()}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void onDismissOcrSuggestion(s.id)}
                >
                  <X size={14} />
                  Dismiss
                </Button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </SuggestionConfirmShell>
  );
}

function CustomerTranscript({
  messages = [],
  isRunning,
  isConnecting,
  onSubmitMessage,
  onStop,
}: CopilotChatViewProps) {
  const {
    draft,
    busy,
    hasEarlierMessages = false,
    sandboxActive = false,
    onPatchDraft,
    onOpenControl,
    onSendPartPhoto,
  } = useCustomerScene();
  const {
    composerText,
    setComposerText,
    historyError,
    retryHistory,
    recordAttemptedSend,
    clearAttemptedSend,
    reportSendBlocked,
    registerSubmitHandler,
  } = useCustomerSession();
  const responding = Boolean(isRunning && !isConnecting);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const followRef = useRef(true);
  const wasRunningRef = useRef(false);
  const sendingRef = useRef(false);

  useEffect(() => {
    if (wasRunningRef.current && !isRunning) {
      clearAttemptedSend();
    }
    wasRunningRef.current = Boolean(isRunning);
  }, [isRunning, clearAttemptedSend]);

  const sendMessage = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      if (
        !trimmed ||
        isRunning ||
        sendingRef.current ||
        draft.status === "submitted"
      ) {
        return;
      }
      if (historyError) {
        reportSendBlocked(
          hasEarlierMessages
            ? "Your earlier messages could not be loaded. Click Retry or use Enter details directly."
            : "The quote assistant couldn’t connect right now. Click Retry or use Enter details directly.",
        );
        return;
      }
      if (!onSubmitMessage) return;
      followRef.current = true;
      recordAttemptedSend(trimmed);
      setComposerText("");
      sendingRef.current = true;
      // Persist baseline first-message clues before launching the run so the server
      // and update_request_draft always see the grounded saved draft.
      const quickClues = extractFirstMessageClues(trimmed, draft);
      const launch = async () => {
        try {
          if (Object.keys(quickClues).length > 0) {
            await onPatchDraft(quickClues).catch(() => null);
          }
          onSubmitMessage(trimmed);
          inputRef.current?.focus();
        } finally {
          sendingRef.current = false;
        }
      };
      void launch();
    },
    [
      isRunning,
      draft,
      historyError,
      hasEarlierMessages,
      onSubmitMessage,
      reportSendBlocked,
      recordAttemptedSend,
      setComposerText,
      onPatchDraft,
    ],
  );

  useEffect(() => {
    registerSubmitHandler(sendMessage);
    return () => registerSubmitHandler(null);
  }, [registerSubmitHandler, sendMessage]);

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
    if (visibleMessages.length && followRef.current && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [visibleMessages.length, latest, latestToolCount, isRunning]);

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
        ref={logRef}
        data-history-state={historyState}
        onScroll={() => {
          if (logRef.current) {
            const el = logRef.current;
            followRef.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }
        }}
      >
        <div className="log-inner">
          {historyState === "error" && historyError ? (
            <div className="empty-stage history-error-stage" role="alert">
              <span className="empty-kicker error-kicker">
                <AlertTriangle size={13} />
                {historyError.kicker}
              </span>
              <h3>{historyError.heading}</h3>
              <p>{historyError.message}</p>
              <div className="dialog-actions">
                <Button size="sm" variant="outline" onClick={retryHistory}>
                  <RefreshCw size={14} />
                  Retry
                </Button>
                <Button
                  size="sm"
                  onClick={() => onOpenControl("describe_item")}
                >
                  Enter details directly
                </Button>
              </div>
            </div>
          ) : historyState === "loading" ? (
            <div className="history-loading" role="status">
              {hasEarlierMessages
                ? "Loading your request conversation…"
                : "Starting quote assistant…"}
            </div>
          ) : turns.length === 0 ? (
            <MotionReveal>
              <div className="empty-stage rfq-welcome">
                <span className="empty-kicker">
                  Heaters &amp; Controls Company · Request for quote
                </span>
                <h3>What can we help you quote?</h3>
                <p>
                  Tell us about the heater or control you need, share a photo of
                  the nameplate or spec sheet, or enter the details directly.
                  Worn-off part numbers and unknown dimensions are completely
                  fine — our team will verify the exact fit.
                </p>
                <div className="rfq-welcome-actions">
                  <Button
                    type="button"
                    size="lg"
                    disabled={busy}
                    onClick={onSendPartPhoto}
                  >
                    <Camera size={18} />
                    Send a part photo
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onOpenControl("attachment_picker")}
                  >
                    <Paperclip size={15} />
                    Add photo or document
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onOpenControl("describe_item")}
                  >
                    <ClipboardList size={15} />
                    Enter details directly
                  </Button>
                  {sandboxActive && (
                    <Button asChild variant="outline">
                      <Link href="/sandbox">
                        <ShoppingBag size={15} />
                        Browse Parts
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            </MotionReveal>
          ) : (
            <>
              <div className="time-divider">
                <span />
                Quote request conversation
                <span />
              </div>
              {turns.map((turn) =>
                turn.kind === "user" ? (
                  <div
                    key={turn.id}
                    className="owner-line"
                    data-role="customer-turn"
                  >
                    <div className="owner-bubble">
                      {typeof turn.message.content === "string"
                        ? turn.message.content
                        : "Quote request"}
                    </div>
                    <span className="owner-avatar" aria-label="You">
                      You
                    </span>
                  </div>
                ) : (
                  <div
                    className="reply-line"
                    key={turn.id}
                    data-role="assistant-turn"
                  >
                    <CustomerAgentByline />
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
              )}
            </>
          )}
        </div>
      </div>

      <div className="compose-wrap">
        <div className="compose-inner">
          <div className="rfq-composer-toolbar">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="quick secondary-quick"
              disabled={busy || draft.status === "submitted"}
              onClick={() => onOpenControl("attachment_picker")}
            >
              <Paperclip size={15} />
              Add photo or document
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="quick secondary-quick"
              disabled={busy || draft.status === "submitted"}
              onClick={() => onOpenControl("describe_item")}
            >
              <ClipboardList size={15} />
              Enter details directly
            </Button>
            <Button
              type="button"
              size="sm"
              variant="default"
              className="quick primary-quick"
              disabled={busy}
              onClick={() => onOpenControl("review_summary")}
            >
              Review &amp; submit
            </Button>
          </div>

          <ComposerBeamFrame
            responding={responding}
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage(composerText);
            }}
          >
            <label className="sr-only" htmlFor="customer-rfq-input">
              Describe what you need quoted
            </label>
            <textarea
              id="customer-rfq-input"
              ref={inputRef}
              rows={1}
              value={composerText}
              onChange={(e) => setComposerText(e.target.value)}
              placeholder="Describe the heater, part number, machine, or quantity you need…"
              disabled={draft.status === "submitted"}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  sendMessage(composerText);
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
                  !composerText.trim() ||
                  draft.status === "submitted" ||
                  Boolean(isConnecting) ||
                  (!historyError && !onSubmitMessage)
                }
                title="Send message"
                aria-label="Send message"
              >
                <ArrowUp size={18} />
              </button>
            )}
          </ComposerBeamFrame>

          <div className="compose-caption">
            <span>
              <i />
              Quote assistant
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

function CustomerAgentSurface({
  composerText,
  setComposerText,
  retryHistory,
}: {
  composerText: string;
  setComposerText: React.Dispatch<React.SetStateAction<string>>;
  retryHistory: () => void;
}) {
  const {
    draft,
    hasEarlierMessages = false,
    isAuthenticatedCustomer = false,
    sandboxActive = false,
    onPatchDraft,
    onRefreshDraft,
    onOpenControl,
  } = useCustomerScene();
  const { agent } = useAgent({ agentId: CUSTOMER_AGENT_ID });
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState<CustomerConnectError | null>(
    null,
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const submitHandlerRef = useRef<((text: string) => void) | null>(null);
  const lastCustomerMessageRef = useRef<string>("");
  const pendingSendRef = useRef<{ text: string; savedCount: number } | null>(
    null,
  );

  const registerSubmitHandler = useCallback(
    (fn: ((text: string) => void) | null) => {
      submitHandlerRef.current = fn;
    },
    [],
  );

  const sendQuickReply = useCallback((text: string) => {
    submitHandlerRef.current?.(text);
  }, []);

  const recordAttemptedSend = useCallback(
    (text: string) => {
      setError("");
      lastCustomerMessageRef.current = text;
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

  // Pass ONLY customer-safe current draft state & visible UI controls to the customer model.
  const customerContext = useMemo(
    () => ({
      currentDraft: {
        draftId: draft.id,
        status: draft.status,
        title: draft.title,
        description: draft.description,
        originalMessage: draft.originalMessage,
        manufacturer: draft.manufacturer,
        partNumber: draft.partNumber,
        partNumberUnknown: draft.partNumberUnknown,
        machine: draft.machine,
        quantity: draft.quantity,
        voltage: draft.voltage,
        wattage: draft.wattage,
        lengthValue: draft.lengthValue,
        diameterValue: draft.diameterValue,
        dimensionsUnit: draft.dimensionsUnit,
        earlierOrderRef: draft.earlierOrderRef,
        neededByDate: draft.neededByDate,
        multipleItemsFlagged: draft.multipleItemsFlagged,
        additionalItemsNote: draft.additionalItemsNote,
        contactName: draft.contactName,
        contactEmail: draft.contactEmail,
        company: draft.company,
        phone: draft.phone,
        attachments: draft.attachments.map((a) => ({
          id: a.id,
          name: a.name,
          mime: a.mime,
          ocrStatus: a.ocrStatus ?? "none",
        })),
        pendingOcrSuggestions: draft.ocrSuggestions
          .filter((s) => s.status === "pending")
          .map((s) => ({
            label: s.label,
            suggestedValue: s.suggestedValue,
            fileName: s.fileName,
          })),
        unresolvedItems: draft.unresolvedItems,
      },
      visibleControls: [
        "Add photo or document",
        "Enter details directly",
        "Review & submit",
        "Submit quote request",
        "Your request",
        "Details",
        ...(sandboxActive ? ["Browse Parts"] : []),
      ],
    }),
    [draft, sandboxActive],
  );

  useAgentContext({
    description: isAuthenticatedCustomer
      ? "Customer quote request draft for a verified signed-in customer. Always use the latest quantity and fields from currentDraft — the customer may have edited the form directly. Stay grounded in the current request; phrases like 'my draft', 'order two', and 'Browse Parts' are NOT requests to look up history. Only use lookup_customer_requests when the customer explicitly asks about a prior saved quote request. Never quote prices or submit on behalf of the customer."
      : "Customer quote request draft (guest session — not signed in). Always use the latest quantity and fields from currentDraft — the customer may have edited the form directly. Stay grounded in the current product and brand the customer named. Phrases like 'my draft', 'order two', and 'Browse Parts' are NOT prior-order references. Never claim to have found prior orders or pricing, and never submit on behalf of the customer.",
    value: customerContext,
  });

  const getCurrentTurnHistoryItems = useCallback((): ClientCustomerHistoryItem[] => {
    const msgs = Array.isArray(agent.messages) ? agent.messages : [];
    let lastUserIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    const turnMsgs = lastUserIdx >= 0 ? msgs.slice(lastUserIdx + 1) : [];
    const historyToolCallIds = new Set<string>();
    for (const m of turnMsgs) {
      if (m.role === "assistant" && Array.isArray(m.toolCalls)) {
        for (const tc of m.toolCalls) {
          if (tc.id && tc.function?.name === "lookup_customer_requests") {
            historyToolCallIds.add(tc.id);
          }
        }
      }
    }
    const items: ClientCustomerHistoryItem[] = [];
    for (const m of turnMsgs) {
      if (
        m.role === "tool" &&
        typeof m.toolCallId === "string" &&
        historyToolCallIds.has(m.toolCallId)
      ) {
        const parsed = parseCustomerHistoryResult(m.content);
        if (parsed?.results?.length) {
          items.push(...parsed.results);
        }
      }
    }
    return items;
  }, [agent]);

  useFrontendTool(
    {
      agentId: CUSTOMER_AGENT_ID,
      name: "update_request_draft",
      description:
        "Save details the customer explicitly supplied (or confirmed from their own saved request) into the shared quote request draft so 'Your request' and the form stay in sync. Preserve uncertain clues with certainty='uncertain' (for example 'I think they were 240V' or an uncertain spec carried from a prior saved request), and certainty='unknown' when the customer says 'I’m not sure'. Omit any field not stated — NEVER invent placeholder contactName, contactEmail, or company values, NEVER change manufacturer to a brand the customer did not name, and NEVER set earlierOrderRef from phrases like 'my draft', 'order two', or 'Browse Parts'.",
      parameters: updateDraftParamsSchema,
      handler: async (args: UpdateDraftArgs) => {
        const patch: CustomerDraftPatch = {};
        const applied: string[] = [];
        const rejected: string[] = [];

        const isPlaceholder = (val: string) =>
          /^(?:customer|unknown|n\/a|none|tbd|your name|customer company|company name|customer@example\.com|user@example\.com|email@example\.com|you@company\.com)$/i.test(
            val.trim(),
          );

        const cur = draftRef.current;
        const latestMsg = lastCustomerMessageRef.current;
        const historyItems = getCurrentTurnHistoryItems();
        const historyManufacturers = historyItems
          .map((item) => item.manufacturer)
          .filter(Boolean);
        const historyReferences = historyItems
          .map((item) => item.reference)
          .filter(Boolean);
        const historyParts = historyItems
          .flatMap((item) => [
            item.confirmedPartNumber ?? "",
            item.requestedPartNumber ?? "",
          ])
          .filter(Boolean);
        const hasHistoryLength = historyItems.some((item) =>
          item.specs?.some((s) => s.label.toLowerCase() === "length"),
        );

        if (args.description !== undefined && args.description.trim()) {
          const incomingDesc = args.description.trim();
          const existingDesc = cur.description.trim();
          // Preserve a richer existing description rather than overwriting it with a short follow-up answer.
          if (
            (!existingDesc || incomingDesc.length > existingDesc.length) &&
            incomingDesc !== existingDesc
          ) {
            patch.description = incomingDesc;
            applied.push(`Description updated`);
          }
        }
        if (
          args.manufacturer !== undefined &&
          args.manufacturer.trim() &&
          args.manufacturer.trim().toLowerCase() !==
            cur.manufacturer.trim().toLowerCase()
        ) {
          if (
            isManufacturerSupportedByTurn({
              proposedManufacturer: args.manufacturer.trim(),
              latestUserText: latestMsg,
              historyManufacturers,
            })
          ) {
            patch.manufacturer = args.manufacturer.trim();
            applied.push(`Manufacturer: ${args.manufacturer.trim()}`);
          } else {
            rejected.push(
              `manufacturer (${args.manufacturer.trim()} was not stated by the customer)`,
            );
          }
        }
        if (
          args.partNumber !== undefined &&
          args.partNumber.trim() &&
          args.partNumber.trim() !== cur.partNumber.trim()
        ) {
          // Only save a model-extracted partNumber when the customer actually stated it in their message,
          // preserving the exact SKU punctuation (including slashes and hyphens).
          const exactMatch = matchExactPartNumberInText(
            latestMsg,
            args.partNumber.trim(),
          );
          if (exactMatch && exactMatch !== cur.partNumber.trim()) {
            patch.partNumber = exactMatch;
            applied.push(`Part number: ${exactMatch}`);
          }
        }
        if (
          args.partNumberUnknown !== undefined &&
          args.partNumberUnknown !== cur.partNumberUnknown
        ) {
          patch.partNumberUnknown = args.partNumberUnknown;
          if (args.partNumberUnknown) {
            applied.push("Part number marked unknown / worn off");
          }
        }
        if (
          args.machine !== undefined &&
          args.machine.trim() &&
          args.machine.trim().toLowerCase() !== cur.machine.trim().toLowerCase()
        ) {
          patch.machine = args.machine.trim();
          applied.push(`Machine / application: ${args.machine.trim()}`);
        }
        if (args.quantity !== undefined) {
          // Guard against the model re-sending an older quantity from an earlier turn
          // and reverting a manual edit the customer made in the form.
          const strippedSpecs = latestMsg
            .replace(
              /\b\d+(?:\.\d+)?\s*(?:v(?:ac|dc)?|volts?|w|watts?|kw|-?inch(?:es)?|-?in\b|mm|cm)\b/gi,
              "",
            )
            .replace(
              /(?<![A-Za-z0-9/.-])(?=[A-Za-z0-9/.-]*[A-Za-z])(?=[A-Za-z0-9/.-]*\d)[A-Za-z0-9]+(?:[-/][A-Za-z0-9]+)+(?![A-Za-z0-9/.-])/g,
              "",
            )
            .replace(/\b[A-Z]{1,6}\d[A-Z0-9-]{2,}\b/g, "");
          const mentionsQuantityInLatestTurn =
            /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen)\b/i.test(
              strippedSpecs,
            );
          const fromHistoryLookup =
            historyItems.length > 0 && cur.quantity === 1;
          if (
            (mentionsQuantityInLatestTurn || fromHistoryLookup) &&
            args.quantity !== cur.quantity
          ) {
            patch.quantity = args.quantity;
            applied.push(`Quantity: ${args.quantity}`);
          }
        }
        const customerStatedUnknown =
          /\b(?:not\s+sure|unsure|don['’]?t\s+know|unknown|no\s+idea|can['’]?t\s+tell)\b/i.test(
            latestMsg,
          );
        const volt = toTrackedField(args.voltage);
        if (
          volt &&
          (volt.provenance !== "unknown" ||
            customerStatedUnknown ||
            historyItems.length > 0) &&
          (volt.value !== cur.voltage?.value ||
            volt.provenance !== cur.voltage?.provenance)
        ) {
          patch.voltage = volt;
          applied.push(
            `Voltage: ${volt.value}${volt.provenance === "customer_uncertain" ? " (uncertain clue)" : volt.provenance === "unknown" ? " (unknown)" : ""}`,
          );
        }
        const watt = toTrackedField(args.wattage);
        if (
          watt &&
          (watt.provenance !== "unknown" ||
            customerStatedUnknown ||
            historyItems.length > 0)
        ) {
          patch.wattage = watt;
          applied.push(
            `Wattage: ${watt.value}${watt.provenance === "customer_uncertain" ? " (uncertain clue)" : ""}`,
          );
        }
        const lenRaw = toTrackedField(args.length);
        const unitForPatch = args.dimensionsUnit ?? cur.dimensionsUnit;
        if (lenRaw) {
          if (
            isLengthUpdateSupportedByTurn({
              latestUserText: latestMsg,
              currentDraft: cur,
              hasHistoryLength,
            })
          ) {
            const normalizedLen = normalizeTrackedMeasurement(
              lenRaw,
              unitForPatch,
            );
            patch.lengthValue = normalizedLen;
            applied.push(
              normalizedLen.provenance === "unknown"
                ? "Length: Unknown (team to verify)"
                : `Length: ${formatMeasurement(normalizedLen)}${normalizedLen.provenance === "customer_uncertain" ? " (uncertain clue)" : ""}`,
            );
            if (normalizedLen.provenance === "unknown") {
              patch.suggestedCatalogPart = null;
              patch.customerSelection = {
                kind: "withdrawal",
                part: null,
                lengthIn: null,
                wording:
                  lastCustomerMessageRef.current.trim() ||
                  normalizedLen.note ||
                  "Customer not sure of heater length",
                source: "Customer chat",
                recordedAt: new Date().toISOString(),
              };
            }
          } else {
            rejected.push("length (not stated for this non-Watlow item)");
          }
          // Rule A: never convert a model-supplied suggestedCatalogPart + length
          // into a customerSelection. Explicit customer choice must come from a real
          // customer action (catalog button click, accepted OCR, or manual part entry).
        }
        const diaRaw = toTrackedField(args.diameter);
        if (
          diaRaw &&
          (diaRaw.provenance !== "unknown" ||
            customerStatedUnknown ||
            historyItems.length > 0)
        ) {
          const normalizedDia = normalizeTrackedMeasurement(
            diaRaw,
            unitForPatch,
          );
          patch.diameterValue = normalizedDia;
          applied.push(`Diameter: ${formatMeasurement(normalizedDia)}`);
        }
        if (args.dimensionsUnit) {
          patch.dimensionsUnit = args.dimensionsUnit;
        }
        if (
          args.earlierOrderRef !== undefined &&
          args.earlierOrderRef.trim() &&
          args.earlierOrderRef.trim() !== cur.earlierOrderRef.trim()
        ) {
          if (
            isEarlierOrderRefSupportedByTurn({
              proposedRef: args.earlierOrderRef.trim(),
              latestUserText: latestMsg,
              historyReferences,
            })
          ) {
            patch.earlierOrderRef = args.earlierOrderRef.trim();
            applied.push(`Earlier order reference noted for team`);
          } else {
            rejected.push(
              `earlierOrderRef (${args.earlierOrderRef.trim()} is not a customer-supplied prior order reference)`,
            );
          }
        }
        if (args.neededByDate !== undefined && args.neededByDate.trim()) {
          if (/^\d{4}-\d{2}-\d{2}$/.test(args.neededByDate.trim())) {
            patch.neededByDate = args.neededByDate.trim();
            applied.push(`Needed by: ${args.neededByDate.trim()}`);
          }
        }
        if (
          args.contactName !== undefined &&
          args.contactName.trim() &&
          !isPlaceholder(args.contactName)
        ) {
          patch.contactName = args.contactName.trim();
          applied.push(`Contact name: ${args.contactName.trim()}`);
        }
        if (
          args.contactEmail !== undefined &&
          args.contactEmail.trim() &&
          !isPlaceholder(args.contactEmail)
        ) {
          patch.contactEmail = args.contactEmail.trim();
          applied.push(`Reply email: ${args.contactEmail.trim()}`);
        }
        if (
          args.company !== undefined &&
          args.company.trim() &&
          !isPlaceholder(args.company)
        ) {
          patch.company = args.company.trim();
          applied.push(`Company: ${args.company.trim()}`);
        }
        if (args.phone !== undefined && args.phone.trim()) {
          patch.phone = args.phone.trim();
          applied.push(`Phone: ${args.phone.trim()}`);
        }
        if (args.multipleItemsFlagged !== undefined) {
          patch.multipleItemsFlagged = args.multipleItemsFlagged;
          if (args.multipleItemsFlagged) {
            applied.push("Flagged multiple products for team review");
          }
        }
        if (
          args.additionalItemsNote !== undefined &&
          args.additionalItemsNote.trim()
        ) {
          patch.additionalItemsNote = args.additionalItemsNote.trim();
        }
        if (args.suggestedCatalogPart !== undefined) {
          if (
            isWatlowCatalogSuggestionAllowed({
              latestUserText: latestMsg,
              currentDraft: cur,
              historyParts,
              proposedPart: args.suggestedCatalogPart,
            })
          ) {
            patch.suggestedCatalogPart = args.suggestedCatalogPart;
          } else {
            rejected.push(
              `suggestedCatalogPart (${args.suggestedCatalogPart} does not apply to this request)`,
            );
          }
        }
        if (args.unresolvedItemsToAdd?.length) {
          patch.unresolvedItems = [
            ...new Set([
              ...draftRef.current.unresolvedItems,
              ...args.unresolvedItemsToAdd.filter(Boolean),
            ]),
          ];
        }

        if (Object.keys(patch).length === 0) {
          return {
            saved: true,
            applied: [],
            ...(rejected.length > 0 ? { rejected } : {}),
            currentQuantity: draftRef.current.quantity,
            currentManufacturer: draftRef.current.manufacturer,
            currentPartNumber: draftRef.current.partNumber,
            note:
              rejected.length > 0
                ? `Ignored unsupported field(s): ${rejected.join("; ")}. Authoritative draft has manufacturer=${draftRef.current.manufacturer || "none"}, partNumber=${draftRef.current.partNumber || "none"}, quantity=${draftRef.current.quantity}.`
                : `No fields changed. Authoritative quantity is ${draftRef.current.quantity}.`,
          };
        }

        const updated = await onPatchDraft(patch);
        return {
          saved: Boolean(updated),
          applied,
          ...(rejected.length > 0 ? { rejected } : {}),
          currentQuantity: updated?.quantity ?? draftRef.current.quantity,
          currentManufacturer:
            updated?.manufacturer ?? draftRef.current.manufacturer,
          currentPartNumber: updated?.partNumber ?? draftRef.current.partNumber,
        };
      },
      render: ({ status, result }) => (
        <DraftUpdatedInlineCard status={status} result={result} />
      ),
    },
    [onPatchDraft, getCurrentTurnHistoryItems],
  );

  useFrontendTool(
    {
      agentId: CUSTOMER_AGENT_ID,
      name: "open_intake_control",
      description:
        "Open a real control on the customer's screen: 'attachment_picker' (Add photo or document), 'describe_item' (item details form), 'contact_details' (contact info form), or 'review_summary' (Review & submit). Never submits the quote request.",
      parameters: z.object({
        target: z.enum([
          "attachment_picker",
          "describe_item",
          "contact_details",
          "review_summary",
        ]),
      }),
      handler: async ({ target }) => {
        onOpenControl(target);
        const labels: Record<CustomerIntakeTarget, string> = {
          attachment_picker: "Add photo or document",
          describe_item: "Enter details directly (Describe item)",
          contact_details: "Contact details",
          review_summary: "Review & submit",
        };
        return {
          opened: true,
          control: labels[target],
          customerMustClickSubmit: true,
        };
      },
    },
    [onOpenControl],
  );

  useRenderTool(
    {
      agentId: CUSTOMER_AGENT_ID,
      name: "lookup_public_catalog",
      parameters: publicCatalogLookupParamsSchema,
      render: ({ status, result }) => (
        <PublicCatalogCard status={status} result={result} />
      ),
    },
    [],
  );

  useRenderTool(
    {
      agentId: CUSTOMER_AGENT_ID,
      name: "lookup_customer_requests",
      parameters: z.object({
        query: z.string().trim().max(240).optional(),
        machine: z.string().trim().max(120).optional(),
        manufacturer: z.string().trim().max(80).optional(),
        reference: z.string().trim().max(40).optional(),
        limit: z.number().int().min(1).max(10).optional(),
      }),
      render: ({ status, result }) => (
        <CustomerHistoryLookupCard status={status} result={result} />
      ),
    },
    [],
  );

  useRenderTool(
    {
      agentId: CUSTOMER_AGENT_ID,
      name: "inspect_customer_uploads",
      parameters: z.object({
        fileIds: z.array(z.string().uuid()).max(4).optional(),
      }),
      render: ({ status, result }) => (
        <UploadInspectionCard
          status={status}
          result={result}
          onComplete={() => {
            void onRefreshDraft();
          }}
        />
      ),
    },
    [onRefreshDraft],
  );

  const sessionValue = useMemo<CustomerChatSessionValue>(
    () => ({
      composerText,
      setComposerText,
      historyError,
      retryHistory,
      recordAttemptedSend,
      clearAttemptedSend,
      reportSendBlocked,
      sendQuickReply,
      registerSubmitHandler,
    }),
    [
      composerText,
      setComposerText,
      historyError,
      retryHistory,
      recordAttemptedSend,
      clearAttemptedSend,
      reportSendBlocked,
      sendQuickReply,
      registerSubmitHandler,
    ],
  );

  return (
    <CustomerSessionContext.Provider value={sessionValue}>
      {error && !historyError && (
        <div role="alert" className="demo-error">
          <span>{error}</span>
          <div className="demo-error-actions">
            <button type="button" onClick={() => setError("")}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <CopilotChat
        agentId={CUSTOMER_AGENT_ID}
        threadId={draft.id}
        chatView={CustomerTranscript}
        onError={(event) => {
          const errObj =
            event && typeof event === "object" && "error" in event
              ? (event.error as Error | undefined)
              : undefined;
          const codeStr =
            event && typeof event === "object" && "code" in event
              ? String(event.code ?? "")
              : undefined;
          const classified = classifyCustomerError(
            errObj,
            codeStr,
            hasEarlierMessages || agent.messages.length > 0,
          );
          if (classified.isConnectError) {
            setHistoryError({
              kicker: classified.kicker || "Quote assistant unavailable",
              heading:
                classified.heading ||
                "The quote assistant couldn’t connect right now",
              message: classified.message,
            });
            setError("");
            return;
          }
          const pending = pendingSendRef.current;
          if (pending) {
            pendingSendRef.current = null;
            if (agent.messages.length > pending.savedCount) {
              agent.setMessages(agent.messages.slice(0, pending.savedCount));
            }
            setComposerText((prev) => (prev.trim() ? prev : pending.text));
          }
          setError(classified.message);
        }}
      />
    </CustomerSessionContext.Provider>
  );
}

export default function CustomerCopilot(props: CustomerCopilotProps) {
  const { onRefreshDraft } = props;
  const [connectAttempt, setConnectAttempt] = useState(0);
  const [composerText, setComposerText] = useState("");
  const retryHistory = useCallback(() => {
    void onRefreshDraft().finally(() => {
      setConnectAttempt((n) => n + 1);
    });
  }, [onRefreshDraft]);

  return (
    <CustomerSceneContext.Provider value={props}>
      <CopilotKitProvider
        key={`${props.draft.id}:${connectAttempt}`}
        runtimeUrl="/api/public/rfq/copilot"
        enableInspector={false}
      >
        <CustomerAgentSurface
          composerText={composerText}
          setComposerText={setComposerText}
          retryHistory={retryHistory}
        />
      </CopilotKitProvider>
    </CustomerSceneContext.Provider>
  );
}
