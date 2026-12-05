"use client";

import {
  quoteMeasurementLines,
  type ConfirmationDecision,
  type PartEvidenceItem,
  type Quote,
} from "@/lib/domain";

const PROVENANCE_LABEL: Record<string, string> = {
  customer_provided: "customer provided",
  customer_confirmed: "customer confirmed",
  customer_uncertain: "customer said this was uncertain",
  ocr_suggested: "OCR suggestion",
  unknown: "not known",
};

function evidenceLine(item: PartEvidenceItem): string {
  const superseded =
    item.resolution?.status === "superseded" ? " Earlier detail." : "";
  return `${item.wording} (${item.source}).${superseded}`;
}

/**
 * Owner-only compact split of what the customer said, what OCR suggested,
 * and what still has to be confirmed. It does not confirm, price, or send.
 */
export function IntakeTriageSummary({
  quote,
  decision,
}: {
  quote: Quote;
  decision: ConfirmationDecision;
}) {
  const customer: string[] = [];
  const ocr: string[] = [];

  for (const item of quote.partEvidence ?? []) {
    if (item.resolution?.status === "dismissed") continue;
    if (
      item.kind === "pending_ocr_suggestion" ||
      item.kind === "customer_confirmed_ocr"
    ) {
      const confirmed =
        item.kind === "customer_confirmed_ocr"
          ? " Customer confirmed this reading."
          : " Not confirmed.";
      ocr.push(`${item.wording} (${item.source}).${confirmed}`);
      continue;
    }
    if (item.kind === "catalog_suggestion_seen") continue;
    customer.push(evidenceLine(item));
  }

  for (const line of quoteMeasurementLines(quote)) {
    const label = `${line.label}: ${line.formatted} (${PROVENANCE_LABEL[line.provenance] ?? line.provenance})`;
    if (line.provenance === "ocr_suggested") ocr.push(label);
    else customer.push(label);
  }

  const needs: string[] = [];
  if (!quote.confirmed) {
    if (decision.conflict) {
      needs.push(
        "Customer choice and an OCR reading disagree. Confirm neither part until that is resolved.",
      );
    } else if (decision.resolvedPart) {
      needs.push(
        `${decision.resolvedPart} still needs your confirmation before any price is set.`,
      );
    } else if ((quote.partEvidence ?? []).some((item) => item.kind === "customer_withdrawal" && !item.resolution)) {
      needs.push(
        "The customer could not tell the candidates apart. This stays with you for review.",
      );
    } else {
      needs.push("The part still needs confirmation. Do not guess a match.");
    }
    if (decision.pendingOcrPartItems.length > 0 && !decision.conflict) {
      needs.push("An unread or unconfirmed label is not a confirmed part.");
    }
  } else if (quote.priceCents === null) {
    needs.push(
      "Current selling price is still blank. A historical price is reference only and is not this quote.",
    );
  }

  if (customer.length === 0 && ocr.length === 0 && needs.length === 0) {
    return null;
  }

  return (
    <section className="intake-triage" data-intake-triage="true" aria-label="Intake triage">
      <h3>What to check</h3>
      {customer.length > 0 && (
        <div data-triage-section="customer">
          <b>Customer provided</b>
          <ul>
            {customer.slice(0, 6).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {ocr.length > 0 && (
        <div data-triage-section="ocr">
          <b>OCR suggestions</b>
          <ul>
            {ocr.slice(0, 6).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {needs.length > 0 && (
        <div data-triage-section="needs-confirmation">
          <b>Still needs confirmation</b>
          <ul>
            {needs.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
