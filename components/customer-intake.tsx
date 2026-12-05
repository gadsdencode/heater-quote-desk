"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  FileText,
  HelpCircle,
  Camera,
  Image as ImageIcon,
  Layers2,
  LogIn,
  LogOut,
  Mail,
  MessageSquare,
  Paperclip,
  PencilLine,
  Plus,
  ScanText,
  Send,
  ShoppingBag,
  Sparkles,
  Trash2,
  User,
  X,
  ZoomIn,
} from "lucide-react";
import { Button } from "./ui/button";
import { DemoTourCard, DemoTourTrigger, type DemoTourStep } from "./demo-tour";
import { Dialog } from "./dialog";
import { ReceiptAccountOffer } from "./receipt-account-offer";
import { BrandMark, SuggestionConfirmShell } from "./shared/quote-ui";
import type { CustomerIntakeTarget } from "./customer-copilot";
import {
  extractCustomerFilesApi,
  fetchCustomerDraft,
  patchCustomerDraftApi,
  removeCustomerFileApi,
  signOutAllApi,
  startNewCustomerDraftApi,
  submitCustomerDraftApi,
  uploadCustomerFileApi,
  type ClientAuthUser,
} from "@/lib/customer-client";
import {
  validateDraftForSubmission,
  type CustomerAttachment,
  type CustomerDraftPatch,
  type CustomerSafeDraft,
  type OcrSuggestion,
  type TrackedField,
  type ValueProvenance,
} from "@/lib/customer-rfq";
import {
  formatMeasurement,
  normalizeTrackedMeasurement,
} from "@/lib/domain";

const CustomerCopilot = dynamic(() => import("./customer-copilot"), {
  ssr: false,
  loading: () => (
    <div className="chat-loading" role="status">
      Opening quote assistant…
    </div>
  ),
});

type ActiveView = "assistant" | "details" | "review";

function provenanceBadge(p: ValueProvenance): {
  label: string;
  tone: "confirmed" | "uncertain" | "unknown" | "ocr";
} {
  switch (p) {
    case "customer_confirmed":
      return { label: "Confirmed", tone: "confirmed" };
    case "customer_provided":
      return { label: "Customer provided", tone: "confirmed" };
    case "customer_uncertain":
      return { label: "Uncertain", tone: "uncertain" };
    case "ocr_suggested":
      return { label: "Suggested from file", tone: "ocr" };
    case "unknown":
      return { label: "Not sure", tone: "unknown" };
  }
}

function certaintyFromTracked(
  field: TrackedField | null,
): "customer_provided" | "customer_uncertain" | "unknown" {
  if (!field) return "customer_provided";
  if (field.provenance === "customer_uncertain") return "customer_uncertain";
  if (field.provenance === "unknown") return "unknown";
  return "customer_provided";
}

function RequestSummaryRail({
  draft,
  photo,
  otherFiles,
  busy,
  onAttach,
  onEditDetails,
  onOpenReview,
  onEnlargePhoto,
  onQuickQuantity,
}: {
  draft: CustomerSafeDraft;
  photo: CustomerAttachment | null;
  otherFiles: CustomerAttachment[];
  busy: boolean;
  onAttach: () => void;
  onEditDetails: (focus?: "item" | "contact") => void;
  onOpenReview: () => void;
  onEnlargePhoto: (att: CustomerAttachment) => void;
  onQuickQuantity: (qty: number) => void;
}) {
  const pendingOcrCount = draft.ocrSuggestions.filter(
    (s) => s.status === "pending",
  ).length;
  const submitted = draft.status === "submitted" && Boolean(draft.receipt);

  return (
    <>
      <div className="dossier-body">
        <div className="folio">
          <Layers2 size={15} />
          <span>YOUR REQUEST</span>
          <span className="folio-tag">
            {submitted
              ? draft.receipt?.reference
              : draft.contactEmail.trim() && draft.contactName.trim()
                ? "Ready to review"
                : "Draft"}
          </span>
        </div>

        <h1>{draft.title.trim() || "New quote request"}</h1>
        <div className="customer">
          {draft.manufacturer.trim() || draft.machine.trim()
            ? [draft.manufacturer.trim(), draft.machine.trim()]
                .filter(Boolean)
                .join(" · ")
            : "Tell us what you need quoted"}
        </div>

        {photo && (
          <button
            type="button"
            className="request-photo"
            onClick={() => onEnlargePhoto(photo)}
            aria-label={"Enlarge attachment " + photo.name}
          >
            <img src={photo.url} alt={"Attached photo " + photo.name} />
            <span className="photo-label">
              <ImageIcon size={13} />
              {photo.name}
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
                key={f.id}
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
            <dt>Quantity</dt>
            <dd className="rfq-qty-dd">
              {!submitted && (
                <button
                  type="button"
                  className="rfq-qty-step"
                  aria-label="Decrease quantity"
                  disabled={busy || draft.quantity <= 1}
                  onClick={() => onQuickQuantity(Math.max(1, draft.quantity - 1))}
                >
                  −
                </button>
              )}
              <span data-summary-quantity={draft.quantity}>
                {draft.quantity} {draft.quantity === 1 ? "unit" : "units"}
              </span>
              {!submitted && (
                <button
                  type="button"
                  className="rfq-qty-step"
                  aria-label="Increase quantity"
                  disabled={busy}
                  onClick={() => onQuickQuantity(draft.quantity + 1)}
                >
                  +
                </button>
              )}
            </dd>
          </div>

          {draft.partNumber.trim() ? (
            <div>
              <dt>Part number</dt>
              <dd>{draft.partNumber}</dd>
            </div>
          ) : draft.partNumberUnknown ? (
            <div>
              <dt>Part number</dt>
              <dd className="rfq-rail-warn">Unknown / worn off</dd>
            </div>
          ) : null}

          {draft.voltage && (
            <div>
              <dt>Voltage</dt>
              <dd>
                <span>{draft.voltage.value}</span>
                {draft.voltage.provenance === "customer_uncertain" && (
                  <span className="rfq-rail-pill uncertain">Uncertain</span>
                )}
              </dd>
            </div>
          )}

          {draft.wattage && (
            <div>
              <dt>Wattage</dt>
              <dd>
                <span>{draft.wattage.value}</span>
                {draft.wattage.provenance === "customer_uncertain" && (
                  <span className="rfq-rail-pill uncertain">Uncertain</span>
                )}
              </dd>
            </div>
          )}

          {draft.lengthValue && (
            <div>
              <dt>Length</dt>
              <dd>
                <span>
                  {formatMeasurement(draft.lengthValue, {
                    fallbackUnit:
                      draft.lengthValue.unit === undefined
                        ? draft.dimensionsUnit
                        : null,
                    unknownLabel: "Not sure",
                  })}
                </span>
                {draft.lengthValue.provenance === "customer_uncertain" && (
                  <span className="rfq-rail-pill uncertain">Uncertain</span>
                )}
              </dd>
            </div>
          )}

          {draft.diameterValue && (
            <div>
              <dt>Diameter</dt>
              <dd>
                <span>
                  {formatMeasurement(draft.diameterValue, {
                    fallbackUnit:
                      draft.diameterValue.unit === undefined
                        ? draft.dimensionsUnit
                        : null,
                    unknownLabel: "Not sure",
                  })}
                </span>
                {draft.diameterValue.provenance === "customer_uncertain" && (
                  <span className="rfq-rail-pill uncertain">Uncertain</span>
                )}
              </dd>
            </div>
          )}

          {draft.earlierOrderRef.trim() && (
            <div>
              <dt>Prior order clue</dt>
              <dd className="rfq-rail-clue">{draft.earlierOrderRef}</dd>
            </div>
          )}

          <div>
            <dt>Reply email</dt>
            <dd>{draft.contactEmail.trim() || "Not added yet"}</dd>
          </div>
        </dl>

        {pendingOcrCount > 0 && (
          <div className="rfq-rail-callout">
            <ScanText size={14} />
            <span>
              {pendingOcrCount} suggested detail{pendingOcrCount === 1 ? "" : "s"}{" "}
              from attachment to confirm
            </span>
          </div>
        )}

        {draft.multipleItemsFlagged && (
          <div className="rfq-rail-callout">
            <AlertTriangle size={14} />
            <span>Multiple products flagged for team review</span>
          </div>
        )}

        {draft.unresolvedItems.length > 0 && (
          <div className="dossier-sources">
            <div className="dossier-sources-head">
              <h3>
                Team will verify <span>{draft.unresolvedItems.length}</span>
              </h3>
            </div>
            <ul className="rfq-verify-list">
              {draft.unresolvedItems.slice(0, 5).map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}

        {!submitted && (
          <div className="rfq-rail-actions">
            <button
              type="button"
              className="dossier-action rfq-rail-btn"
              disabled={busy}
              onClick={onAttach}
            >
              <Paperclip size={14} />
              Add photo or document
            </button>
            <button
              type="button"
              className="dossier-action rfq-rail-btn"
              disabled={busy}
              onClick={() => onEditDetails("item")}
            >
              <PencilLine size={14} />
              Edit details
            </button>
            <button
              type="button"
              className="dossier-action rfq-rail-btn primary"
              disabled={busy}
              onClick={onOpenReview}
            >
              <CheckCircle2 size={14} />
              Review &amp; submit
            </button>
          </div>
        )}
      </div>

      <div className="dossier-foot">
        <BookOpen size={15} />
        <span>Your request</span>
        <span className="dossier-step">
          {submitted ? "Submitted" : "Saved automatically"}
        </span>
      </div>
    </>
  );
}

export function CustomerIntake({
  initialDraft,
  initialAiAvailable,
  initialUser = null,
  initialLinkedRequestId = null,
  initialHasEarlierMessages = false,
  publicIntakeOnly = false,
  sandboxActive = false,
}: {
  initialDraft: CustomerSafeDraft | null;
  initialAiAvailable: boolean;
  initialUser?: ClientAuthUser | null;
  initialLinkedRequestId?: string | null;
  initialHasEarlierMessages?: boolean;
  publicIntakeOnly?: boolean;
  sandboxActive?: boolean;
}) {
  const [draft, setDraft] = useState<CustomerSafeDraft | null>(initialDraft);
  const [aiAvailable, setAiAvailable] = useState<boolean>(initialAiAvailable);
  const [hasEarlierMessages, setHasEarlierMessages] = useState<boolean>(
    initialHasEarlierMessages,
  );
  const [user, setUser] = useState<ClientAuthUser | null>(initialUser);
  const [linkedRequestId, setLinkedRequestId] = useState<string | null>(
    initialLinkedRequestId,
  );
  const [signingOut, setSigningOut] = useState(false);
  const [loading, setLoading] = useState<boolean>(!initialDraft);
  const [view, setView] = useState<ActiveView>(() => {
    if (initialDraft?.status === "submitted") return "review";
    return initialAiAvailable ? "assistant" : "details";
  });
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingRetryFiles, setPendingRetryFiles] = useState<File[]>([]);
  const [detailsSheetOpen, setDetailsSheetOpen] = useState(false);
  const [enlargedPhoto, setEnlargedPhoto] =
    useState<CustomerAttachment | null>(null);
  const [specsExpanded, setSpecsExpanded] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourStep, setTourStep] = useState(0);

  // Local text state for responsive typing synced smoothly to server draft.
  const [qtyText, setQtyText] = useState(String(initialDraft?.quantity ?? 1));
  const [voltageText, setVoltageText] = useState(
    initialDraft?.voltage?.value ?? "",
  );
  const [wattageText, setWattageText] = useState(
    initialDraft?.wattage?.value ?? "",
  );
  const [lengthText, setLengthText] = useState(
    initialDraft?.lengthValue?.provenance === "unknown"
      ? ""
      : initialDraft?.lengthValue
        ? formatMeasurement(initialDraft.lengthValue, {
            fallbackUnit:
              initialDraft.lengthValue.unit === undefined
                ? initialDraft.dimensionsUnit
                : null,
          })
        : "",
  );
  const [diameterText, setDiameterText] = useState(
    initialDraft?.diameterValue
      ? formatMeasurement(initialDraft.diameterValue, {
          fallbackUnit:
            initialDraft.diameterValue.unit === undefined
              ? initialDraft.dimensionsUnit
              : null,
        })
      : "",
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoCaptureRef = useRef<HTMLInputElement>(null);
  const sendPhotoBtnRef = useRef<HTMLButtonElement>(null);
  const tourTriggerRef = useRef<HTMLButtonElement>(null);
  const itemSectionRef = useRef<HTMLElement>(null);
  const contactSectionRef = useRef<HTMLElement>(null);
  const lengthInputFocusedRef = useRef(false);
  const diameterInputFocusedRef = useRef(false);
  const latestDraftRef = useRef<CustomerSafeDraft | null>(initialDraft);
  latestDraftRef.current = draft;
  const handoffAppliedRef = useRef(false);
  const patchSeqRef = useRef(0);
  const patchQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingPatchRef = useRef<CustomerDraftPatch>({});
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep derived spec inputs synced whenever server draft updates (e.g. from chat tool or refresh).
  const syncLocalSpecInputs = useCallback((d: CustomerSafeDraft) => {
    setQtyText(String(d.quantity));
    setVoltageText(d.voltage?.value ?? "");
    setWattageText(d.wattage?.value ?? "");
    if (!lengthInputFocusedRef.current) {
      setLengthText(
        d.lengthValue?.provenance === "unknown"
          ? ""
          : d.lengthValue
            ? formatMeasurement(d.lengthValue, {
                fallbackUnit:
                  d.lengthValue.unit === undefined ? d.dimensionsUnit : null,
              })
            : "",
      );
    }
    if (!diameterInputFocusedRef.current) {
      setDiameterText(
        d.diameterValue
          ? formatMeasurement(d.diameterValue, {
              fallbackUnit:
                d.diameterValue.unit === undefined ? d.dimensionsUnit : null,
            })
          : "",
      );
    }
    if (
      d.voltage ||
      d.wattage ||
      d.lengthValue ||
      d.diameterValue ||
      d.earlierOrderRef ||
      d.neededByDate ||
      d.multipleItemsFlagged
    ) {
      setSpecsExpanded(true);
    }
  }, []);

  const refreshDraft = useCallback(async () => {
    try {
      const res = await fetchCustomerDraft();
      setDraft(res.draft);
      setAiAvailable(res.aiAvailable);
      if (typeof res.hasEarlierMessages === "boolean") {
        setHasEarlierMessages(res.hasEarlierMessages);
      }
      if (res.linkedRequestId !== undefined) {
        setLinkedRequestId(res.linkedRequestId ?? null);
      }
      syncLocalSpecInputs(res.draft);
      if (res.draft.status === "submitted") {
        setView("review");
      } else if (!res.aiAvailable) {
        setView((prev) => (prev === "assistant" ? "details" : prev));
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [syncLocalSpecInputs]);

  useEffect(() => {
    if (!initialDraft) {
      void refreshDraft();
    } else {
      syncLocalSpecInputs(initialDraft);
    }
  }, [initialDraft, refreshDraft, syncLocalSpecInputs]);

  // Carry over held/custom/unknown part details from the unlocked MPI demo catalog.
  useEffect(() => {
    if (!sandboxActive || loading || !draft || handoffAppliedRef.current) return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("handoff") !== "sandbox") return;
    handoffAppliedRef.current = true;

    const sku = (params.get("sku") || "").trim().slice(0, 120);
    const rawQty = Number.parseInt(params.get("qty") || "", 10);
    const qty = Number.isFinite(rawQty) && rawQty >= 1 && rawQty <= 9999 ? rawQty : 1;
    const descParam = (params.get("desc") || "").trim().slice(0, 400);
    const reason = (params.get("reason") || "").trim();

    const applyHandoff = async () => {
      setBusy(true);
      setErr("");
      try {
        let targetDraft = draft;
        if (targetDraft.status === "submitted") {
          const fresh = await startNewCustomerDraftApi();
          targetDraft = fresh.draft;
          setDraft(fresh.draft);
          setLinkedRequestId(null);
          setHasEarlierMessages(false);
        }
        const description = sku
          ? `Requesting a quote for ${sku}${descParam ? ` (${descParam})` : ""}, quantity ${qty}.${reason === "held" ? " This part requires quoting desk review." : ""}`
          : descParam
            ? `Requesting a quote for: ${descParam} (Qty ${qty}).`
            : `Requesting a quote for a custom or unlisted part (Qty ${qty}).`;
        const patch: CustomerDraftPatch = {
          quantity: qty,
          description,
          ...(sku
            ? {
                partNumber: sku,
                partNumberUnknown: false,
                manufacturer: /^MPI|^PT4625|^MP-CAB/i.test(sku) ? "MPI" : targetDraft.manufacturer,
              }
            : {
                partNumberUnknown: true,
              }),
        };
        const res = await patchCustomerDraftApi(patch);
        latestDraftRef.current = res.draft;
        setDraft(res.draft);
        syncLocalSpecInputs(res.draft);
        setView("details");
        setNotice(
          sku
            ? `Carried over ${sku} (Qty ${qty}) from the MPI demo catalog. Add a photo or details below — demo requests stay local only.`
            : `Carried over your part search (Qty ${qty}) from the MPI demo catalog. Add a photo or details below — demo requests stay local only.`,
        );
      } catch (e) {
        setErr((e as Error).message || "Could not prefill details from the catalog.");
      } finally {
        setBusy(false);
        try {
          window.history.replaceState({}, "", window.location.pathname);
        } catch {}
      }
    };
    void applyHandoff();
  }, [sandboxActive, loading, draft, syncLocalSpecInputs]);

  const patchDraft = useCallback(
    (patch: CustomerDraftPatch): Promise<CustomerSafeDraft | null> => {
      const seq = ++patchSeqRef.current;
      const run = async (): Promise<CustomerSafeDraft | null> => {
        setErr("");
        try {
          const res = await patchCustomerDraftApi(patch);
          // Only apply server response to React state if no newer patch has been queued,
          // preventing an older in-flight PATCH from clobbering newer edits under latency.
          if (seq === patchSeqRef.current) {
            const remaining = pendingPatchRef.current;
            const mergedDraft: CustomerSafeDraft =
              Object.keys(remaining).length > 0
                ? { ...res.draft, ...(remaining as Partial<CustomerSafeDraft>) }
                : res.draft;
            latestDraftRef.current = mergedDraft;
            setDraft(mergedDraft);
            if (Object.keys(remaining).length === 0) {
              syncLocalSpecInputs(res.draft);
            }
            return mergedDraft;
          }
          return res.draft;
        } catch (e) {
          setErr((e as Error).message);
          return null;
        }
      };
      const chained = patchQueueRef.current.then(run, run);
      patchQueueRef.current = chained;
      return chained;
    },
    [syncLocalSpecInputs],
  );

  const flushPendingPatch = useCallback((): Promise<CustomerSafeDraft | null> => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const toSend = pendingPatchRef.current;
    if (Object.keys(toSend).length === 0) {
      return patchQueueRef.current.then(() => null, () => null);
    }
    pendingPatchRef.current = {};
    return patchDraft(toSend);
  }, [patchDraft]);

  useEffect(() => {
    const onPageHide = () => {
      const toSend = pendingPatchRef.current;
      if (Object.keys(toSend).length > 0) {
        pendingPatchRef.current = {};
        void fetch("/api/public/rfq/draft", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(toSend),
          keepalive: true,
        }).catch(() => {});
      }
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    };
  }, []);

  const scheduleFieldPatch = useCallback(
    (_key: string, patch: CustomerDraftPatch, delayMs = 80) => {
      pendingPatchRef.current = {
        ...pendingPatchRef.current,
        ...patch,
      };
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      flushTimerRef.current = setTimeout(() => {
        flushTimerRef.current = null;
        void flushPendingPatch();
      }, delayMs);
    },
    [flushPendingPatch],
  );

  const updateLocalAndSchedule = useCallback(
    <K extends keyof CustomerSafeDraft>(
      key: K,
      value: CustomerSafeDraft[K],
      patch: CustomerDraftPatch,
    ) => {
      setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
      scheduleFieldPatch(String(key), patch);
    },
    [scheduleFieldPatch],
  );

  const openAttachmentPicker = useCallback(() => {
    setDetailsSheetOpen(false);
    fileInputRef.current?.click();
  }, []);

  const openPartPhoto = useCallback(() => {
    setDetailsSheetOpen(false);
    photoCaptureRef.current?.click();
  }, []);

  const openFormSection = useCallback((section: "item" | "contact" = "item") => {
    setDetailsSheetOpen(false);
    setView("details");
    requestAnimationFrame(() => {
      const target =
        section === "contact"
          ? contactSectionRef.current
          : itemSectionRef.current;
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      const firstFocusable = target?.querySelector<HTMLElement>(
        "input:not([disabled]), textarea:not([disabled])",
      );
      firstFocusable?.focus();
    });
  }, []);

  const openControl = useCallback(
    (target: CustomerIntakeTarget) => {
      setDetailsSheetOpen(false);
      if (target === "attachment_picker") {
        openAttachmentPicker();
        return;
      }
      if (target === "describe_item") {
        openFormSection("item");
        return;
      }
      if (target === "contact_details") {
        openFormSection("contact");
        return;
      }
      setView("review");
    },
    [openAttachmentPicker, openFormSection],
  );

  async function uploadSelectedFiles(files: File[]) {
    if (!files.length) return;
    setBusy(true);
    setErr("");
    setNotice("");
    const failed: File[] = [];
    let firstError = "";
    try {
      await flushPendingPatch();
      for (const f of files) {
        try {
          const res = await uploadCustomerFileApi(f);
          setDraft(res.draft);
          syncLocalSpecInputs(res.draft);
        } catch (uploadErr) {
          failed.push(f);
          if (!firstError) {
            firstError =
              uploadErr instanceof Error && uploadErr.message.trim()
                ? uploadErr.message
                : "The photo did not upload.";
          }
        }
      }
      if (failed.length > 0) {
        setPendingRetryFiles(failed);
        setErr(
          `${firstError} Your entered details are still on this request.`,
        );
      } else {
        setPendingRetryFiles([]);
        setNotice(
          files.length === 1
            ? `Attached ${files[0].name}.`
            : `Attached ${files.length} files.`,
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleFilesSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    await uploadSelectedFiles(files);
  }

  async function handleRemoveAttachment(fileId: string) {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await removeCustomerFileApi(fileId);
      setDraft(res.draft);
      syncLocalSpecInputs(res.draft);
    } catch (removeErr) {
      setErr((removeErr as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleExtractAttachments() {
    if (extracting || busy || !draft?.attachments.length) return;
    setExtracting(true);
    setErr("");
    setNotice("");
    try {
      const res = await extractCustomerFilesApi(
        draft.attachments.map((a) => a.id),
      );
      setDraft(res.draft);
      syncLocalSpecInputs(res.draft);
      if (res.suggestions.length > 0) {
        setNotice(
          `Found ${res.suggestions.length} suggested detail${res.suggestions.length === 1 ? "" : "s"} below to confirm beside your original attachment.`,
        );
      } else {
        setNotice(
          res.fileResults[0]?.note ||
            "No clearly readable text was found. Our team will inspect your original attachment directly.",
        );
      }
    } catch (extractErr) {
      setErr((extractErr as Error).message);
    } finally {
      setExtracting(false);
    }
  }

  const acceptOcrSuggestion = useCallback(
    async (suggestion: OcrSuggestion) => {
      if (!draft) return;
      await flushPendingPatch();
      const updatedSuggestions = draft.ocrSuggestions.map((s) =>
        s.id === suggestion.id ? { ...s, status: "accepted" as const } : s,
      );
      const patch: CustomerDraftPatch = { ocrSuggestions: updatedSuggestions };
      switch (suggestion.field) {
        case "manufacturer":
          patch.manufacturer = suggestion.suggestedValue;
          break;
        case "partNumber":
          patch.partNumber = suggestion.suggestedValue;
          patch.partNumberUnknown = false;
          break;
        case "description":
          patch.description = draft.description.trim()
            ? draft.description
            : suggestion.suggestedValue;
          break;
        case "machine":
          patch.machine = suggestion.suggestedValue;
          break;
        case "voltage":
          patch.voltage = {
            value: suggestion.suggestedValue,
            provenance: "customer_confirmed",
            note: `Confirmed from ${suggestion.fileName}`,
          };
          break;
        case "wattage":
          patch.wattage = {
            value: suggestion.suggestedValue,
            provenance: "customer_confirmed",
            note: `Confirmed from ${suggestion.fileName}`,
          };
          break;
        case "length":
          patch.lengthValue = normalizeTrackedMeasurement(
            {
              value: suggestion.suggestedValue,
              provenance: "customer_confirmed",
              note: `Confirmed from ${suggestion.fileName}`,
            },
            null,
          );
          break;
        case "diameter":
          patch.diameterValue = normalizeTrackedMeasurement(
            {
              value: suggestion.suggestedValue,
              provenance: "customer_confirmed",
              note: `Confirmed from ${suggestion.fileName}`,
            },
            null,
          );
          break;
        case "earlierOrderRef":
          patch.earlierOrderRef = suggestion.suggestedValue;
          break;
        case "quantity": {
          const parsedQty = Number.parseInt(suggestion.suggestedValue, 10);
          if (Number.isFinite(parsedQty) && parsedQty >= 1) {
            patch.quantity = parsedQty;
          }
          break;
        }
      }
      await patchDraft(patch);
      setNotice(`Confirmed ${suggestion.label.toLowerCase()}: ${suggestion.suggestedValue}.`);
    },
    [draft, flushPendingPatch, patchDraft],
  );

  const dismissOcrSuggestion = useCallback(
    async (suggestionId: string) => {
      if (!draft) return;
      const updatedSuggestions = draft.ocrSuggestions.map((s) =>
        s.id === suggestionId ? { ...s, status: "dismissed" as const } : s,
      );
      await patchDraft({ ocrSuggestions: updatedSuggestions });
    },
    [draft, patchDraft],
  );

  async function handleSubmitRequest() {
    if (!latestDraftRef.current || submitting) return;
    await flushPendingPatch();
    await patchQueueRef.current;
    const current = latestDraftRef.current;
    if (!current) return;

    setSubmitting(true);
    setErr("");
    setNotice("");
    try {
      // Push latest local contact/item fields before final submit in case a debounce was cleared.
      await patchCustomerDraftApi({
        title: current.title,
        titleManuallyEdited: current.titleManuallyEdited,
        description: current.description,
        manufacturer: current.manufacturer,
        partNumber: current.partNumber,
        partNumberUnknown: current.partNumberUnknown,
        machine: current.machine,
        voltage: current.voltage,
        wattage: current.wattage,
        lengthValue: current.lengthValue,
        diameterValue: current.diameterValue,
        dimensionsUnit: current.dimensionsUnit,
        earlierOrderRef: current.earlierOrderRef,
        neededByDate: current.neededByDate,
        multipleItemsFlagged: current.multipleItemsFlagged,
        additionalItemsNote: current.additionalItemsNote,
        contactName: current.contactName,
        contactEmail: current.contactEmail,
        company: current.company,
        phone: current.phone,
        quantity: current.quantity,
      });
      const res = await submitCustomerDraftApi();
      latestDraftRef.current = res.draft;
      setDraft(res.draft);
      setLinkedRequestId(res.linkedRequestId ?? null);
      syncLocalSpecInputs(res.draft);
      setView("review");
    } catch (submitErr) {
      setErr((submitErr as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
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
      await signOutAllApi();
    } catch {
      // Proceed to root even if network interrupted
    } finally {
      window.location.assign("/");
    }
  }

  async function handleStartNewRequest() {
    if (busy) return;
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const res = await startNewCustomerDraftApi();
      setDraft(res.draft);
      setAiAvailable(res.aiAvailable);
      setHasEarlierMessages(false);
      setLinkedRequestId(null);
      syncLocalSpecInputs(res.draft);
      setSpecsExpanded(false);
      setView(res.aiAvailable ? "assistant" : "details");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const photo = useMemo(
    () => draft?.attachments.find((a) => a.mime.startsWith("image/")) ?? null,
    [draft],
  );
  const otherFiles = useMemo(
    () => draft?.attachments.filter((a) => a !== photo) ?? [],
    [draft, photo],
  );

  const pendingOcrSuggestions = useMemo(
    () => draft?.ocrSuggestions.filter((s) => s.status === "pending") ?? [],
    [draft],
  );

  const submissionBlockers = useMemo(() => {
    if (!draft) return [];
    return validateDraftForSubmission({
      ...draft,
      submittedQuoteId: null,
      submittedReference: draft.receipt?.reference ?? null,
      submittedAt: draft.receipt?.submittedAt ?? null,
    });
  }, [draft]);

  if (loading || !draft) {
    return (
      <div className="app">
        <header className="appbar">
          <div className="brand">
            <BrandMark header />
            <span>
              Heaters &amp; Controls Co.<small>Request a quote</small>
            </span>
          </div>
        </header>
        <main className="shell">
          <div className="card" role="status">
            {err ? (
              <p className="error" role="alert">
                {err}
              </p>
            ) : (
              "Loading your quote request…"
            )}
          </div>
        </main>
      </div>
    );
  }

  const receipt = draft.status === "submitted" ? draft.receipt : null;
  const customerTourId = "customer-demo-tour";

  const closeCustomerTour = () => {
    setTourOpen(false);
    requestAnimationFrame(() => {
      tourTriggerRef.current?.focus({ preventScroll: true });
    });
  };

  const customerTourSteps: DemoTourStep[] = [
    {
      id: "photo",
      title: "Not sure which part?",
      body: "Take a photo of the part or its label. HCC can help identify it.",
      ...(receipt
        ? {
            unavailableNote:
              "You’re viewing a submitted receipt right now. Tap New request anytime to attach a photo, or continue the tour.",
          }
        : {
            targetHint: "Look for Send a part photo above.",
            action: {
              kind: "button",
              label: "Focus Send a part photo",
              onClick: () => {
                sendPhotoBtnRef.current?.focus({ preventScroll: true });
              },
            },
          }),
    },
    {
      id: "browse",
      title: "Know the part number?",
      body: "Browse parts and search by part number. If it needs a closer look, request a quote.",
      targetHint:
        "Use Browse Parts to search the MPI demo list, or choose Request a quote on held and unlisted parts.",
      action: {
        kind: "link",
        label: "Open Browse Parts",
        href: "/sandbox",
      },
    },
    {
      id: "demo-order",
      title: "Try a demo order.",
      body: "Review the quote, simulate payment, and save your order reference. No card needed.",
      targetHint:
        "Starts with the eligible demo sample PT4625-5M-6/18-MPI in Browse Parts.",
      action: {
        kind: "link",
        label: "Open PT4625-5M-6/18-MPI",
        href: "/sandbox?q=PT4625-5M-6%2F18-MPI",
      },
    },
  ];

  return (
    <div className="app">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,application/pdf"
        className="sr-only"
        aria-label="Add photo or document"
        onChange={handleFilesSelected}
      />
      <input
        ref={photoCaptureRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        capture="environment"
        className="sr-only"
        aria-label="Take a part photo"
        onChange={handleFilesSelected}
      />

      <header className="appbar">
        <div className="brand">
          <BrandMark header />
          <span>
            Heaters &amp; Controls Co.<small>Request a quote</small>
          </span>
        </div>

        {!receipt && (
          <nav aria-label="Quote request steps">
            {aiAvailable && (
              <button
                type="button"
                className={view === "assistant" ? "selected" : ""}
                onClick={() => {
                  void flushPendingPatch();
                  setView("assistant");
                }}
              >
                <MessageSquare size={16} />
                Quote assistant
              </button>
            )}
            <button
              type="button"
              className={view === "details" ? "selected" : ""}
              onClick={() => {
                void flushPendingPatch();
                setView("details");
              }}
            >
              <ClipboardList size={16} />
              Enter details directly
            </button>
            <button
              type="button"
              className={view === "review" ? "selected" : ""}
              onClick={() => {
                void flushPendingPatch();
                setView("review");
              }}
            >
              <CheckCircle2 size={16} />
              Review &amp; submit
            </button>
          </nav>
        )}

        <div className="bar-right">
          {!receipt ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={openAttachmentPicker}
              className="rfq-attach-bar-btn"
            >
              <Paperclip size={15} />
              <span>Add photo or document</span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={handleStartNewRequest}
            >
              <Plus size={15} />
              New request
            </Button>
          )}
          {user && user.emailVerified ? (
            <>
              {user.role === "owner" && !publicIntakeOnly ? (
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
            <Button
              asChild
              size="sm"
              variant="outline"
              className="signin-header-btn"
            >
              <Link href="/sign-in">
                <LogIn size={14} />
                Sign in
              </Link>
            </Button>
          )}
        </div>
      </header>

      {sandboxActive && (
        <div className="demo-mode-strip" data-demo-mode-banner="true" role="status">
          <div className="demo-mode-copy">
            <span className="demo-mode-pill">Demo mode</span>
            <span>
              Local sandbox only — no real charges, live supplier orders, or outbound email.
            </span>
          </div>
          <DemoTourTrigger
            label="Quick tour"
            open={tourOpen}
            controlsId={customerTourId}
            triggerRef={tourTriggerRef}
            tourRole="customer"
            onToggle={() => {
              if (tourOpen) {
                closeCustomerTour();
              } else {
                setTourStep(0);
                setTourOpen(true);
              }
            }}
          />
        </div>
      )}

      {!receipt && (
        <div className="part-photo-bar" data-part-photo-bar="true">
          <Button
            ref={sendPhotoBtnRef}
            type="button"
            size="lg"
            className="send-part-photo-btn"
            data-tour-highlighted={sandboxActive && tourOpen && tourStep === 0 ? "true" : undefined}
            disabled={busy}
            onClick={openPartPhoto}
          >
            <Camera size={18} />
            Send a part photo
          </Button>
          {sandboxActive && (
            <Button
              asChild
              size="lg"
              variant="outline"
              className="browse-catalog-bar-btn"
              data-tour-highlighted={tourOpen && tourStep === 1 ? "true" : undefined}
            >
              <Link href="/sandbox">
                <ShoppingBag size={17} />
                Browse Parts
              </Link>
            </Button>
          )}
          {sandboxActive && !publicIntakeOnly && (!user || user.role !== "owner") && (
            <Button
              asChild
              size="lg"
              variant="outline"
              className="owner-desk-bar-btn"
            >
              <Link href="/owner">
                <ArrowLeftRight size={16} />
                Owner Desk
              </Link>
            </Button>
          )}
          <button
            type="button"
            className="part-photo-contact"
            onClick={() => openFormSection("contact")}
          >
            Enter contact details
          </button>
          <p className="part-photo-note">
            The photo uploads with this request when the page can reach
            Heaters &amp; Controls.
          </p>
        </div>
      )}

      {sandboxActive && tourOpen && (
        <div className="demo-tour-slot">
          <DemoTourCard
            id={customerTourId}
            roleName="Quick tour"
            tourRole="customer"
            open={tourOpen}
            stepIndex={tourStep}
            steps={customerTourSteps}
            onStepChange={setTourStep}
            onClose={closeCustomerTour}
          />
        </div>
      )}

      <main className="shell">
        <div className="workbench-wrap">
          <div className="workbench-board">
            {/* Desktop persistent "Your request" sidebar */}
            <aside className="dossier" aria-label="Your request">
              <RequestSummaryRail
                draft={draft}
                photo={photo}
                otherFiles={otherFiles}
                busy={busy}
                onAttach={openAttachmentPicker}
                onEditDetails={openFormSection}
                onOpenReview={() => setView("review")}
                onEnlargePhoto={(att) => setEnlargedPhoto(att)}
                onQuickQuantity={(nextQty) => {
                  setQtyText(String(nextQty));
                  void patchDraft({ quantity: nextQty });
                }}
              />
            </aside>

            {/* Mobile pinned compact summary strip */}
            <aside
              className="context-strip"
              aria-label="Your request summary"
            >
              <div className="context-strip-copy">
                <strong>{draft.title.trim() || "New quote request"}</strong>
                <span>
                  Qty {draft.quantity}
                  {draft.voltage
                    ? ` · ${draft.voltage.value}${draft.voltage.provenance === "customer_uncertain" ? " (uncertain)" : ""}`
                    : ""}
                  {draft.attachments.length > 0
                    ? ` · ${draft.attachments.length} file${draft.attachments.length === 1 ? "" : "s"}`
                    : ""}
                </span>
              </div>
              <button
                type="button"
                aria-label="Open your request details"
                onClick={() => setDetailsSheetOpen(true)}
              >
                <BookOpen size={16} />
                Details
              </button>
            </aside>

            {/* Main content pane */}
            <section
              className="chat-window"
              aria-label={
                receipt
                  ? "Quote request receipt"
                  : view === "assistant"
                    ? "Quote request conversation"
                    : view === "details"
                      ? "Quote request details form"
                      : "Review and submit quote request"
              }
            >
              <header className="chat-head">
                <div className="identity">
                  <span className="assistant-icon" aria-hidden>
                    {receipt ? (
                      <CheckCircle2 size={20} />
                    ) : view === "assistant" ? (
                      <Sparkles size={20} />
                    ) : view === "details" ? (
                      <ClipboardList size={20} />
                    ) : (
                      <CheckCircle2 size={20} />
                    )}
                  </span>
                  <div>
                    <h2>
                      {receipt
                        ? "Quote request received"
                        : view === "assistant"
                          ? "Quote assistant"
                          : view === "details"
                            ? "Request details"
                            : "Review & submit"}
                    </h2>
                    <span>Heaters &amp; Controls Company</span>
                  </div>
                </div>
                <div className="head-utils">
                  <span className="state-chip">
                    <i />
                    {receipt
                      ? receipt.reference
                      : draft.contactEmail.trim() && draft.contactName.trim()
                        ? "Ready to review"
                        : "Draft saved"}
                  </span>
                </div>
              </header>

              {err && (
                <div
                  className="demo-error"
                  role="alert"
                  data-upload-retry={pendingRetryFiles.length > 0 ? "true" : "false"}
                >
                  <span>{err}</span>
                  {pendingRetryFiles.length > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void uploadSelectedFiles(pendingRetryFiles)}
                    >
                      Retry upload
                    </button>
                  )}
                  <button type="button" onClick={() => setErr("")}>
                    Dismiss
                  </button>
                </div>
              )}
              {notice && !err && (
                <div className="rfq-notice" role="status">
                  <Check size={14} />
                  <span>{notice}</span>
                  <button type="button" onClick={() => setNotice("")}>
                    Dismiss
                  </button>
                </div>
              )}

              {!receipt && aiAvailable && (
                <div
                  className="conversation-body"
                  hidden={view !== "assistant"}
                >
                  <CustomerCopilot
                    key={draft.id}
                    draft={draft}
                    busy={busy}
                    hasEarlierMessages={hasEarlierMessages}
                    isAuthenticatedCustomer={Boolean(
                      user && user.role === "customer" && user.emailVerified,
                    )}
                    sandboxActive={sandboxActive}
                    onPatchDraft={patchDraft}
                    onRefreshDraft={refreshDraft}
                    onOpenControl={openControl}
                    onSendPartPhoto={openPartPhoto}
                    onAcceptOcrSuggestion={acceptOcrSuggestion}
                    onDismissOcrSuggestion={dismissOcrSuggestion}
                  />
                </div>
              )}

              {receipt ? (
                /* ---------- SAVED RECEIPT VIEW ---------- */
                <div className="studio-log">
                  <div className="log-inner rfq-flow-inner">
                    <div
                      className="rfq-receipt-hero"
                      data-receipt-reference={receipt.reference}
                    >
                      <div className="rfq-receipt-badge">
                        <CheckCircle2 size={18} />
                        <span>Quote request received</span>
                      </div>
                      <h3>Reference {receipt.reference}</h3>
                      <p>
                        Thank you, {receipt.contactName}. Our team at Heaters
                        &amp; Controls Company will review your request, check
                        any prior order references, verify exact part fit and
                        current pricing, and follow up at{" "}
                        <strong>{receipt.contactEmail}</strong>.
                      </p>
                      {sandboxActive && (
                        <p className="demo-inline-note" data-sandbox-rfq-receipt-note="true">
                          Demo mode: saved locally in this sandbox only. No live submission or outbound email was sent.
                        </p>
                      )}
                    </div>

                    <ReceiptAccountOffer
                      draftId={draft.id}
                      receipt={receipt}
                      user={user}
                      linkedRequestId={linkedRequestId}
                      onClaimed={({ linkedRequestId: nextLinkedId, user: nextUser }) => {
                        setLinkedRequestId(nextLinkedId);
                        if (nextUser) setUser(nextUser);
                      }}
                      onUserUpdated={(nextUser) => {
                        setUser(nextUser);
                      }}
                    />

                    <div className="rfq-review-highlights">
                      <div className="rfq-highlight-tile">
                        <span>Reference</span>
                        <strong>{receipt.reference}</strong>
                      </div>
                      <div className="rfq-highlight-tile">
                        <span>Quantity</span>
                        <strong>
                          {receipt.quantity}{" "}
                          {receipt.quantity === 1 ? "unit" : "units"}
                        </strong>
                      </div>
                      <div className="rfq-highlight-tile">
                        <span>Follow-up email</span>
                        <strong>{receipt.contactEmail}</strong>
                      </div>
                    </div>

                    <div className="rfq-section-card">
                      <h4>Requested item</h4>
                      <p className="rfq-summary-title">{receipt.title}</p>
                      {receipt.description && (
                        <p className="preserve">{receipt.description}</p>
                      )}
                      {receipt.earlierOrderRef && (
                        <p className="rfq-muted-line">
                          Earlier order reference: {receipt.earlierOrderRef}{" "}
                          (our team will check our records)
                        </p>
                      )}
                      {receipt.multipleItemsFlagged && (
                        <p className="rfq-warn-line">
                          Additional products flagged for our team to review
                          together.
                        </p>
                      )}
                    </div>

                    {(receipt.confirmedDetails.length > 0 ||
                      receipt.uncertainClues.length > 0 ||
                      receipt.unresolvedItems.length > 0) && (
                      <div className="rfq-section-card">
                        <h4>Details &amp; items our team will verify</h4>
                        {receipt.confirmedDetails.length > 0 && (
                          <ul className="rfq-detail-list">
                            {receipt.confirmedDetails.map((d) => (
                              <li key={d.label + d.value}>
                                <b>{d.label}:</b> {d.value}{" "}
                                <span className="rfq-origin-tag confirmed">
                                  {d.origin}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {receipt.uncertainClues.length > 0 && (
                          <ul className="rfq-detail-list">
                            {receipt.uncertainClues.map((c) => (
                              <li key={c.label + c.value}>
                                <b>{c.label}:</b> {c.value}{" "}
                                <span className="rfq-origin-tag uncertain">
                                  Uncertain clue
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {receipt.unresolvedItems.length > 0 && (
                          <div className="rfq-verify-box">
                            <b>Still to verify with our team</b>
                            <ul>
                              {receipt.unresolvedItems.map((u) => (
                                <li key={u}>{u}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}

                    {receipt.attachments.length > 0 && (
                      <div className="rfq-section-card">
                        <h4>Attachments ({receipt.attachments.length})</h4>
                        <div className="attachments">
                          {receipt.attachments.map((att) => (
                            <a
                              key={att.id}
                              href={att.url}
                              target="_blank"
                              rel="noreferrer"
                              className="attachment"
                            >
                              {att.mime.startsWith("image/") ? (
                                <ImageIcon size={16} />
                              ) : (
                                <FileText size={16} />
                              )}
                              <span>{att.name}</span>
                              <ExternalLink size={14} />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="rfq-step-footer">
                      {sandboxActive && (
                        <Button asChild variant="outline">
                          <Link href="/sandbox">
                            <ShoppingBag size={15} />
                            Browse Parts
                          </Link>
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={handleStartNewRequest}
                      >
                        <Plus size={15} />
                        Start another quote request
                      </Button>
                    </div>
                  </div>
                </div>
              ) : view === "assistant" && aiAvailable ? null : view === "details" ? (
                /* ---------- DIRECT STRUCTURED INTAKE FORM (TASKS 1 & 2) ---------- */
                <div className="studio-log">
                  <div className="log-inner rfq-flow-inner">
                    {!aiAvailable && (
                      <div className="rfq-manual-banner" role="status">
                        <div className="rfq-manual-banner-head">
                          <h3>What can we help you quote?</h3>
                          <p>
                            {sandboxActive
                              ? "Standing at a machine with an unknown part? Send a photo or enter details below. Looking for a standard MPI part? Open Browse Parts."
                              : "Our quote assistant is temporarily unavailable, so you can enter your details and attach photos or PDFs directly below. Your draft is saved automatically."}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* TASK 1: Describe the item */}
                    <section
                      ref={itemSectionRef}
                      className="rfq-section-card"
                      aria-labelledby="rfq-task-1"
                      onBlur={() => void flushPendingPatch()}
                    >
                      <div className="rfq-section-head">
                        <span className="rfq-step-num">1</span>
                        <div>
                          <h3 id="rfq-task-1">Describe the item</h3>
                          <p>
                            Share what you know. A worn-off part number or
                            unknown dimension is completely fine.
                          </p>
                        </div>
                      </div>

                      <div className="form">
                        <label>
                          What do you need quoted?
                          <textarea
                            rows={4}
                            value={draft.description}
                            placeholder="Example: Two Watlow cartridge heaters for our molding press, probably 240 V. Part number is worn off."
                            onChange={(e) =>
                              updateLocalAndSchedule(
                                "description",
                                e.target.value,
                                { description: e.target.value },
                              )
                            }
                          />
                        </label>

                        <div className="two">
                          <label>
                            Manufacturer (optional)
                            <input
                              value={draft.manufacturer}
                              placeholder="e.g. Watlow"
                              onChange={(e) =>
                                updateLocalAndSchedule(
                                  "manufacturer",
                                  e.target.value,
                                  { manufacturer: e.target.value },
                                )
                              }
                            />
                          </label>

                          <label>
                            Part number (if readable)
                            <input
                              value={draft.partNumber}
                              placeholder="Leave blank if worn off"
                              onChange={(e) =>
                                updateLocalAndSchedule(
                                  "partNumber",
                                  e.target.value,
                                  {
                                    partNumber: e.target.value,
                                    ...(e.target.value.trim()
                                      ? { partNumberUnknown: false }
                                      : {}),
                                  },
                                )
                              }
                            />
                          </label>
                        </div>

                        <label className="rfq-checkbox-row">
                          <input
                            type="checkbox"
                            checked={draft.partNumberUnknown}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      partNumberUnknown: checked,
                                      ...(checked ? { partNumber: "" } : {}),
                                    }
                                  : prev,
                              );
                              void patchDraft({
                                partNumberUnknown: checked,
                                ...(checked ? { partNumber: "" } : {}),
                              });
                            }}
                          />
                          <span>
                            Part number is worn off, unreadable, or unknown
                          </span>
                        </label>

                        <label>
                          Machine or application (optional)
                          <input
                            value={draft.machine}
                            placeholder="e.g. Molding press, extruder barrel, die block"
                            onChange={(e) =>
                              updateLocalAndSchedule(
                                "machine",
                                e.target.value,
                                { machine: e.target.value },
                              )
                            }
                          />
                        </label>

                        {/* Attachments & side-by-side OCR */}
                        <div className="rfq-attach-area">
                          <div className="rfq-attach-head">
                            <span>Photos or documents (JPG, PNG, WebP, PDF)</span>
                            <div className="dialog-actions">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={openAttachmentPicker}
                              >
                                <Paperclip size={14} />
                                Add photo or document
                              </Button>
                              {draft.attachments.length > 0 && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={extracting || busy}
                                  onClick={handleExtractAttachments}
                                >
                                  <ScanText size={14} />
                                  {extracting
                                    ? "Reading attachment…"
                                    : "Read details from attachment"}
                                </Button>
                              )}
                            </div>
                          </div>

                          {draft.attachments.length > 0 && (
                            <div className="rfq-attachment-grid">
                              {draft.attachments.map((att) => (
                                <div key={att.id} className="rfq-attachment-item">
                                  {att.mime.startsWith("image/") ? (
                                    <button
                                      type="button"
                                      className="rfq-thumb-btn"
                                      onClick={() => setEnlargedPhoto(att)}
                                      aria-label={"View " + att.name}
                                    >
                                      <img src={att.url} alt={att.name} />
                                    </button>
                                  ) : (
                                    <a
                                      href={att.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="rfq-pdf-thumb"
                                    >
                                      <FileText size={20} />
                                    </a>
                                  )}
                                  <div className="rfq-attachment-meta">
                                    <a
                                      href={att.url}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      {att.name}
                                    </a>
                                    {att.ocrNote && <small>{att.ocrNote}</small>}
                                  </div>
                                  <button
                                    type="button"
                                    className="iconbtn"
                                    aria-label={"Remove " + att.name}
                                    disabled={busy}
                                    onClick={() =>
                                      void handleRemoveAttachment(att.id)
                                    }
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          {pendingOcrSuggestions.length > 0 && (
                            <SuggestionConfirmShell active>
                              <div className="review-head">
                                <b>Confirm details read from your attachment</b>
                                <span>Check beside original</span>
                              </div>
                              <div className="rfq-ocr-list">
                                {pendingOcrSuggestions.map((s) => (
                                  <div key={s.id} className="rfq-ocr-row">
                                    <div className="rfq-ocr-preview">
                                      {s.fileMime.startsWith("image/") ? (
                                        <img src={s.fileUrl} alt={s.fileName} />
                                      ) : (
                                        <a
                                          href={s.fileUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                        >
                                          <FileText size={15} />
                                          <span>{s.fileName}</span>
                                          <ExternalLink size={12} />
                                        </a>
                                      )}
                                    </div>
                                    <div className="rfq-ocr-detail">
                                      <span className="rfq-ocr-label">
                                        {s.label}
                                      </span>
                                      <strong>{s.suggestedValue}</strong>
                                      <div className="dialog-actions">
                                        <Button
                                          type="button"
                                          size="sm"
                                          disabled={busy}
                                          onClick={() =>
                                            void acceptOcrSuggestion(s)
                                          }
                                        >
                                          <Check size={14} />
                                          Confirm
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          disabled={busy}
                                          onClick={() =>
                                            void dismissOcrSuggestion(s.id)
                                          }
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
                          )}
                        </div>

                        {/* Progressive optional technical specs */}
                        <details
                          className="rfq-optional-specs"
                          open={specsExpanded}
                          onToggle={(e) =>
                            setSpecsExpanded(
                              (e.currentTarget as HTMLDetailsElement).open,
                            )
                          }
                        >
                          <summary>
                            Technical specs, earlier order reference &amp;
                            needed-by date (optional)
                          </summary>
                          <div className="form rfq-optional-body">
                            <div className="two">
                              <label>
                                Voltage
                                <input
                                  value={voltageText}
                                  placeholder="e.g. 240 V"
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setVoltageText(val);
                                    const prov = certaintyFromTracked(
                                      draft.voltage,
                                    );
                                    scheduleFieldPatch("voltage", {
                                      voltage: val.trim()
                                        ? {
                                            value: val.trim(),
                                            provenance:
                                              prov === "unknown"
                                                ? "customer_provided"
                                                : prov,
                                          }
                                        : null,
                                    });
                                  }}
                                />
                              </label>
                              <label>
                                Voltage certainty
                                <select
                                  value={certaintyFromTracked(draft.voltage)}
                                  onChange={(e) => {
                                    const prov = e.target.value as
                                      | "customer_provided"
                                      | "customer_uncertain"
                                      | "unknown";
                                    delete pendingPatchRef.current.voltage;
                                    if (prov === "unknown") {
                                      const nextVoltage: TrackedField = {
                                        value: "Unknown",
                                        provenance: "unknown",
                                      };
                                      setVoltageText("Unknown");
                                      setDraft((prev) =>
                                        prev
                                          ? { ...prev, voltage: nextVoltage }
                                          : prev,
                                      );
                                      void patchDraft({
                                        voltage: nextVoltage,
                                      });
                                    } else if (voltageText.trim()) {
                                      const nextVoltage: TrackedField = {
                                        value: voltageText.trim(),
                                        provenance: prov,
                                      };
                                      setDraft((prev) =>
                                        prev
                                          ? { ...prev, voltage: nextVoltage }
                                          : prev,
                                      );
                                      void patchDraft({
                                        voltage: nextVoltage,
                                      });
                                    }
                                  }}
                                >
                                  <option value="customer_provided">
                                    Confirmed / certain
                                  </option>
                                  <option value="customer_uncertain">
                                    Uncertain clue (“I think…”)
                                  </option>
                                  <option value="unknown">I’m not sure</option>
                                </select>
                              </label>
                            </div>

                            <div className="two">
                              <label>
                                Wattage
                                <input
                                  value={wattageText}
                                  placeholder="e.g. 250 W"
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setWattageText(val);
                                    const prov = certaintyFromTracked(
                                      draft.wattage,
                                    );
                                    scheduleFieldPatch("wattage", {
                                      wattage: val.trim()
                                        ? {
                                            value: val.trim(),
                                            provenance:
                                              prov === "unknown"
                                                ? "customer_provided"
                                                : prov,
                                          }
                                        : null,
                                    });
                                  }}
                                />
                              </label>
                              <label>
                                Dimension units
                                <select
                                  value={draft.dimensionsUnit}
                                  onChange={(e) => {
                                    const unit = e.target.value as "in" | "mm";
                                    setDraft((prev) =>
                                      prev
                                        ? { ...prev, dimensionsUnit: unit }
                                        : prev,
                                    );
                                    void patchDraft({ dimensionsUnit: unit });
                                  }}
                                >
                                  <option value="in">Inches (in)</option>
                                  <option value="mm">Millimeters (mm)</option>
                                </select>
                              </label>
                            </div>

                            <div className="two">
                              <label>
                                Heater length ({draft.dimensionsUnit})
                                <div className="rfq-inline-input-row">
                                  <input
                                    value={lengthText}
                                    placeholder={
                                      draft.lengthValue?.provenance === "unknown"
                                        ? "Marked as I’m not sure"
                                        : draft.dimensionsUnit === "mm"
                                          ? "e.g. 152.4 mm"
                                          : "e.g. 6 in"
                                    }
                                    onFocus={() => {
                                      lengthInputFocusedRef.current = true;
                                    }}
                                    onBlur={() => {
                                      lengthInputFocusedRef.current = false;
                                      if (
                                        draft.lengthValue &&
                                        draft.lengthValue.provenance !== "unknown"
                                      ) {
                                        setLengthText(
                                          formatMeasurement(draft.lengthValue, {
                                            fallbackUnit:
                                              draft.lengthValue.unit === undefined
                                                ? draft.dimensionsUnit
                                                : null,
                                          }),
                                        );
                                      }
                                    }}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setLengthText(val);
                                      const parsed = val.trim()
                                        ? normalizeTrackedMeasurement(
                                            {
                                              value: val.trim(),
                                              provenance: "customer_provided",
                                            },
                                            draft.dimensionsUnit,
                                          )
                                        : null;
                                      setDraft((prev) =>
                                        prev
                                          ? { ...prev, lengthValue: parsed }
                                          : prev,
                                      );
                                      scheduleFieldPatch("lengthValue", {
                                        lengthValue: parsed,
                                      });
                                    }}
                                  />
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant={
                                      draft.lengthValue?.provenance === "unknown"
                                        ? "default"
                                        : "outline"
                                    }
                                    onClick={() => {
                                      setLengthText("");
                                      void patchDraft({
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
                                          wording:
                                            "Customer not sure of heater length",
                                          source: "Customer intake form",
                                          recordedAt: new Date().toISOString(),
                                        },
                                      });
                                    }}
                                  >
                                    <HelpCircle size={13} />
                                    I’m not sure
                                  </Button>
                                </div>
                              </label>

                              <label>
                                Diameter ({draft.dimensionsUnit})
                                <input
                                  value={diameterText}
                                  placeholder={
                                    draft.dimensionsUnit === "mm"
                                      ? "e.g. 9.525 mm"
                                      : "e.g. 0.375 in"
                                  }
                                  onFocus={() => {
                                    diameterInputFocusedRef.current = true;
                                  }}
                                  onBlur={() => {
                                    diameterInputFocusedRef.current = false;
                                    if (
                                      draft.diameterValue &&
                                      draft.diameterValue.provenance !== "unknown"
                                    ) {
                                      setDiameterText(
                                        formatMeasurement(draft.diameterValue, {
                                          fallbackUnit:
                                            draft.diameterValue.unit === undefined
                                              ? draft.dimensionsUnit
                                              : null,
                                        }),
                                      );
                                    }
                                  }}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setDiameterText(val);
                                    const parsed = val.trim()
                                      ? normalizeTrackedMeasurement(
                                          {
                                            value: val.trim(),
                                            provenance: "customer_provided",
                                          },
                                          draft.dimensionsUnit,
                                        )
                                      : null;
                                    setDraft((prev) =>
                                      prev
                                        ? { ...prev, diameterValue: parsed }
                                        : prev,
                                    );
                                    scheduleFieldPatch("diameterValue", {
                                      diameterValue: parsed,
                                    });
                                  }}
                                />
                              </label>
                            </div>

                            <div className="two">
                              <label>
                                Earlier order or quote reference (optional)
                                <input
                                  value={draft.earlierOrderRef}
                                  placeholder="e.g. Bought last year for molding press"
                                  onChange={(e) =>
                                    updateLocalAndSchedule(
                                      "earlierOrderRef",
                                      e.target.value,
                                      { earlierOrderRef: e.target.value },
                                    )
                                  }
                                />
                                <small className="rfq-helper-text">
                                  Our team will check prior order records after
                                  you submit.
                                </small>
                              </label>

                              <label>
                                Needed-by date (optional)
                                <input
                                  type="date"
                                  value={draft.neededByDate}
                                  onChange={(e) =>
                                    updateLocalAndSchedule(
                                      "neededByDate",
                                      e.target.value,
                                      { neededByDate: e.target.value },
                                    )
                                  }
                                />
                              </label>
                            </div>

                            <label className="rfq-checkbox-row">
                              <input
                                type="checkbox"
                                checked={draft.multipleItemsFlagged}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setDraft((prev) =>
                                    prev
                                      ? { ...prev, multipleItemsFlagged: checked }
                                      : prev,
                                  );
                                  void patchDraft({
                                    multipleItemsFlagged: checked,
                                  });
                                }}
                              />
                              <span>
                                I’m requesting multiple different products
                                (flag additional items for team review)
                              </span>
                            </label>

                            {draft.multipleItemsFlagged && (
                              <label>
                                Additional items to include for review
                                <textarea
                                  rows={2}
                                  value={draft.additionalItemsNote}
                                  placeholder="List the extra heaters, thermocouples, or controls you want quoted."
                                  onChange={(e) =>
                                    updateLocalAndSchedule(
                                      "additionalItemsNote",
                                      e.target.value,
                                      { additionalItemsNote: e.target.value },
                                    )
                                  }
                                />
                              </label>
                            )}
                          </div>
                        </details>
                      </div>
                    </section>

                    {/* TASK 2: Contact details */}
                    <section
                      ref={contactSectionRef}
                      className="rfq-section-card"
                      aria-labelledby="rfq-task-2"
                      onBlur={() => void flushPendingPatch()}
                    >
                      <div className="rfq-section-head">
                        <span className="rfq-step-num">2</span>
                        <div>
                          <h3 id="rfq-task-2">Contact details</h3>
                          <p>
                            Tell us where to send your quote and how many units
                            you need.
                          </p>
                        </div>
                      </div>

                      <div className="form">
                        <div className="two">
                          <label>
                            Contact name *
                            <input
                              required
                              value={draft.contactName}
                              placeholder="Your full name"
                              onChange={(e) =>
                                updateLocalAndSchedule(
                                  "contactName",
                                  e.target.value,
                                  { contactName: e.target.value },
                                )
                              }
                            />
                          </label>

                          <label>
                            Reply email *
                            <input
                              required
                              type="email"
                              value={draft.contactEmail}
                              placeholder="you@company.com"
                              onChange={(e) =>
                                updateLocalAndSchedule(
                                  "contactEmail",
                                  e.target.value,
                                  { contactEmail: e.target.value },
                                )
                              }
                            />
                          </label>
                        </div>

                        <div className="two">
                          <label>
                            Quantity *
                            <input
                              required
                              type="number"
                              min={1}
                              max={10000}
                              value={qtyText}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setQtyText(raw);
                                const parsed = Number.parseInt(raw, 10);
                                if (
                                  Number.isFinite(parsed) &&
                                  parsed >= 1 &&
                                  parsed <= 10000
                                ) {
                                  setDraft((prev) =>
                                    prev ? { ...prev, quantity: parsed } : prev,
                                  );
                                  void patchDraft({ quantity: parsed });
                                }
                              }}
                            />
                          </label>

                          <label>
                            Company (optional)
                            <input
                              value={draft.company}
                              placeholder="Company name"
                              onChange={(e) =>
                                updateLocalAndSchedule(
                                  "company",
                                  e.target.value,
                                  { company: e.target.value },
                                )
                              }
                            />
                          </label>
                        </div>

                        <div className="two">
                          <label>
                            Phone (optional)
                            <input
                              type="tel"
                              value={draft.phone}
                              placeholder="(555) 555-0140"
                              onChange={(e) =>
                                updateLocalAndSchedule("phone", e.target.value, {
                                  phone: e.target.value,
                                })
                              }
                            />
                          </label>

                          <label>
                            Request title (auto-generated, editable)
                            <input
                              value={draft.title}
                              placeholder="e.g. Watlow cartridge heaters — Molding press"
                              onChange={(e) =>
                                updateLocalAndSchedule("title", e.target.value, {
                                  title: e.target.value,
                                  titleManuallyEdited: true,
                                })
                              }
                            />
                          </label>
                        </div>
                      </div>
                    </section>

                    <div className="rfq-step-footer">
                      {aiAvailable && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setView("assistant")}
                        >
                          <MessageSquare size={15} />
                          Back to Quote assistant
                        </Button>
                      )}
                      <Button
                        type="button"
                        onClick={() => setView("review")}
                      >
                        <CheckCircle2 size={15} />
                        Review &amp; submit
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                /* ---------- TASK 3: REVIEW & SUBMIT ---------- */
                <div className="studio-log">
                  <div className="log-inner rfq-flow-inner">
                    <div className="rfq-review-highlights">
                      <div className="rfq-highlight-tile">
                        <span>Quantity</span>
                        <strong data-review-quantity={draft.quantity}>
                          {draft.quantity}{" "}
                          {draft.quantity === 1 ? "unit" : "units"}
                        </strong>
                        <button
                          type="button"
                          className="rfq-inline-link"
                          onClick={() => openFormSection("contact")}
                        >
                          Edit quantity
                        </button>
                      </div>

                      <div className="rfq-highlight-tile">
                        <span>Follow-up email</span>
                        <strong data-review-email={draft.contactEmail}>
                          {draft.contactEmail.trim() || "Missing reply email"}
                        </strong>
                        <button
                          type="button"
                          className="rfq-inline-link"
                          onClick={() => openFormSection("contact")}
                        >
                          Edit contact
                        </button>
                      </div>

                      <div
                        className={
                          "rfq-highlight-tile" +
                          (draft.unresolvedItems.length > 0 ? " warn" : "")
                        }
                      >
                        <span>Still to verify</span>
                        <strong>
                          {draft.unresolvedItems.length === 0
                            ? "None flagged"
                            : `${draft.unresolvedItems.length} item${draft.unresolvedItems.length === 1 ? "" : "s"}`}
                        </strong>
                        <small>
                          Unknown specs are okay — our team verifies fit.
                        </small>
                      </div>
                    </div>

                    {submissionBlockers.length > 0 && (
                      <div className="rfq-blocker-box" role="alert">
                        <AlertTriangle size={16} />
                        <div>
                          <b>Before you submit:</b>
                          <ul>
                            {submissionBlockers.map((msg) => (
                              <li key={msg}>{msg}</li>
                            ))}
                          </ul>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            openFormSection(
                              !draft.contactName.trim() ||
                                !draft.contactEmail.trim()
                                ? "contact"
                                : "item",
                            )
                          }
                        >
                          Complete missing info
                        </Button>
                      </div>
                    )}

                    {/* Contact card */}
                    <div className="rfq-section-card">
                      <div className="rfq-review-card-head">
                        <h4>
                          <User size={15} /> Contact &amp; quantity
                        </h4>
                        <button
                          type="button"
                          className="rfq-inline-link"
                          onClick={() => openFormSection("contact")}
                        >
                          Edit contact
                        </button>
                      </div>
                      <dl className="rfq-review-dl">
                        <div>
                          <dt>Contact name</dt>
                          <dd>{draft.contactName.trim() || "—"}</dd>
                        </div>
                        <div>
                          <dt>Reply email</dt>
                          <dd>{draft.contactEmail.trim() || "—"}</dd>
                        </div>
                        <div>
                          <dt>Quantity</dt>
                          <dd>{draft.quantity}</dd>
                        </div>
                        {draft.company.trim() && (
                          <div>
                            <dt>Company</dt>
                            <dd>{draft.company}</dd>
                          </div>
                        )}
                        {draft.phone.trim() && (
                          <div>
                            <dt>Phone</dt>
                            <dd>{draft.phone}</dd>
                          </div>
                        )}
                      </dl>
                    </div>

                    {/* Item card */}
                    <div className="rfq-section-card">
                      <div className="rfq-review-card-head">
                        <h4>
                          <ClipboardList size={15} /> Requested item
                        </h4>
                        <button
                          type="button"
                          className="rfq-inline-link"
                          onClick={() => openFormSection("item")}
                        >
                          Edit item
                        </button>
                      </div>
                      <p className="rfq-summary-title">
                        {draft.title.trim() || "Heater quote request"}
                      </p>
                      <p className="preserve">
                        {draft.description.trim() ||
                          draft.originalMessage.trim() ||
                          "No written description provided."}
                      </p>
                      <dl className="rfq-review-dl">
                        {draft.manufacturer.trim() && (
                          <div>
                            <dt>Manufacturer</dt>
                            <dd>{draft.manufacturer}</dd>
                          </div>
                        )}
                        <div>
                          <dt>Part number</dt>
                          <dd>
                            {draft.partNumber.trim()
                              ? draft.partNumber
                              : "Unknown / worn off — team to verify"}
                          </dd>
                        </div>
                        {draft.machine.trim() && (
                          <div>
                            <dt>Machine / application</dt>
                            <dd>{draft.machine}</dd>
                          </div>
                        )}
                        {draft.earlierOrderRef.trim() && (
                          <div>
                            <dt>Earlier order reference</dt>
                            <dd>{draft.earlierOrderRef}</dd>
                          </div>
                        )}
                        {draft.neededByDate.trim() && (
                          <div>
                            <dt>Needed by</dt>
                            <dd>{draft.neededByDate}</dd>
                          </div>
                        )}
                      </dl>
                      {draft.multipleItemsFlagged && (
                        <div className="rfq-verify-box">
                          <b>Multiple products requested</b>
                          <p>
                            {draft.additionalItemsNote.trim() ||
                              "Additional items from your description are flagged for our team to review separately."}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Specs & verification card */}
                    <div className="rfq-section-card">
                      <div className="rfq-review-card-head">
                        <h4>
                          <Sparkles size={15} /> Specifications &amp; items to
                          verify
                        </h4>
                        <button
                          type="button"
                          className="rfq-inline-link"
                          onClick={() => {
                            setSpecsExpanded(true);
                            openFormSection("item");
                          }}
                        >
                          Edit specs
                        </button>
                      </div>

                      <ul className="rfq-detail-list">
                        {[
                          { label: "Voltage", field: draft.voltage, isMeasurement: false },
                          { label: "Wattage", field: draft.wattage, isMeasurement: false },
                          { label: "Length", field: draft.lengthValue, isMeasurement: true },
                          { label: "Diameter", field: draft.diameterValue, isMeasurement: true },
                        ]
                          .filter((x) => x.field !== null)
                          .map(({ label, field, isMeasurement }) => {
                            const badge = provenanceBadge(field!.provenance);
                            const displayVal = isMeasurement
                              ? formatMeasurement(field!, {
                                  fallbackUnit:
                                    field!.unit === undefined
                                      ? draft.dimensionsUnit
                                      : null,
                                  unknownLabel: "I’m not sure",
                                })
                              : field!.provenance === "unknown"
                                ? "I’m not sure"
                                : field!.value;
                            return (
                              <li key={label}>
                                <b>{label}:</b> {displayVal}{" "}
                                <span
                                  className={"rfq-origin-tag " + badge.tone}
                                >
                                  {badge.label}
                                </span>
                              </li>
                            );
                          })}
                      </ul>

                      {draft.unresolvedItems.length > 0 && (
                        <div
                          className="rfq-verify-box"
                          data-review-unresolved="true"
                        >
                          <b>Our team will verify before quoting</b>
                          <ul>
                            {draft.unresolvedItems.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>

                    {/* Attachments card */}
                    <div className="rfq-section-card">
                      <div className="rfq-review-card-head">
                        <h4>
                          <Paperclip size={15} /> Attachments (
                          {draft.attachments.length})
                        </h4>
                        <button
                          type="button"
                          className="rfq-inline-link"
                          onClick={openAttachmentPicker}
                        >
                          Add photo or document
                        </button>
                      </div>
                      {draft.attachments.length > 0 ? (
                        <div className="attachments">
                          {draft.attachments.map((att) => (
                            <a
                              key={att.id}
                              href={att.url}
                              target="_blank"
                              rel="noreferrer"
                              className="attachment"
                            >
                              {att.mime.startsWith("image/") ? (
                                <ImageIcon size={16} />
                              ) : (
                                <FileText size={16} />
                              )}
                              <span>{att.name}</span>
                              <ExternalLink size={14} />
                            </a>
                          ))}
                        </div>
                      ) : (
                        <p className="rfq-muted-line">No files attached.</p>
                      )}
                    </div>

                    <div className="rfq-submit-bar">
                      <div className="rfq-submit-copy">
                        <Mail size={16} />
                        <span>
                          {sandboxActive
                            ? "Demo mode: your request stays in this local sandbox only. No live submission, payment, or email is sent."
                            : "Your request will go directly to our quoting desk. No payment is collected here."}
                        </span>
                      </div>
                      <div className="dialog-actions">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={submitting}
                          onClick={() => setView("details")}
                        >
                          Edit details
                        </Button>
                        <Button
                          type="button"
                          disabled={submitting || submissionBlockers.length > 0}
                          onClick={() => void handleSubmitRequest()}
                        >
                          <Send size={15} />
                          {submitting
                            ? "Submitting request…"
                            : "Submit quote request"}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      </main>

      {detailsSheetOpen && (
        <Dialog
          title="Your request"
          className="context-sheet"
          close={() => setDetailsSheetOpen(false)}
        >
          <RequestSummaryRail
            draft={draft}
            photo={photo}
            otherFiles={otherFiles}
            busy={busy}
            onAttach={openAttachmentPicker}
            onEditDetails={openFormSection}
            onOpenReview={() => {
              setDetailsSheetOpen(false);
              setView("review");
            }}
            onEnlargePhoto={(att) => {
              setDetailsSheetOpen(false);
              setEnlargedPhoto(att);
            }}
            onQuickQuantity={(nextQty) => {
              setQtyText(String(nextQty));
              void patchDraft({ quantity: nextQty });
            }}
          />
        </Dialog>
      )}

      {enlargedPhoto && (
        <Dialog
          title={enlargedPhoto.name}
          close={() => setEnlargedPhoto(null)}
        >
          <div className="form">
            <img
              className="large-photo"
              src={enlargedPhoto.url}
              alt={enlargedPhoto.name}
            />
          </div>
        </Dialog>
      )}
    </div>
  );
}
