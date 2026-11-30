"use client";

import React, { useEffect, useId, useRef } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, Compass, X } from "lucide-react";
import { Button } from "./ui/button";

export type DemoTourAction =
  | {
      kind: "link";
      label: string;
      href: string;
    }
  | {
      kind: "button";
      label: string;
      onClick: () => void;
    };

export type DemoTourStep = {
  id: string;
  title: string;
  body: string;
  targetHint?: string;
  unavailableNote?: string;
  action?: DemoTourAction;
};

export function DemoTourTrigger({
  label,
  open,
  controlsId,
  triggerRef,
  tourRole,
  onToggle,
}: {
  label: string;
  open: boolean;
  controlsId: string;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  tourRole: "customer" | "owner";
  onToggle: () => void;
}) {
  return (
    <button
      ref={triggerRef}
      type="button"
      className="demo-tour-trigger"
      aria-expanded={open}
      aria-controls={controlsId}
      data-tour-trigger={tourRole}
      onClick={onToggle}
    >
      <Compass size={15} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

export function DemoTourCard({
  id,
  roleName,
  tourRole,
  open,
  stepIndex,
  steps,
  onStepChange,
  onClose,
}: {
  id?: string;
  roleName: string;
  tourRole: "customer" | "owner";
  open: boolean;
  stepIndex: number;
  steps: DemoTourStep[];
  onStepChange: (nextIndex: number) => void;
  onClose: () => void;
}) {
  const generatedId = useId();
  const regionId = id || generatedId;
  const headingRef = useRef<HTMLHeadingElement>(null);

  const clampedIndex = Math.max(0, Math.min(steps.length - 1, stepIndex));
  const current = steps[clampedIndex];
  const total = steps.length;
  const isFirst = clampedIndex === 0;
  const isLast = clampedIndex === total - 1;

  // Move focus to the step heading without scrolling the page when opened or stepping.
  useEffect(() => {
    if (!open) return;
    headingRef.current?.focus({ preventScroll: true });
  }, [open, clampedIndex]);

  if (!open || !current) return null;

  function handleKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  return (
    <section
      id={regionId}
      className="demo-tour-card"
      role="region"
      aria-label={roleName}
      data-demo-tour={tourRole}
      data-tour-step={String(clampedIndex + 1)}
      onKeyDown={handleKeyDown}
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {`${roleName}, step ${clampedIndex + 1} of ${total}: ${current.title}`}
      </div>

      <div className="demo-tour-head">
        <div className="demo-tour-meta">
          <span className="demo-tour-kicker">{roleName}</span>
          <span className="demo-tour-progress" data-tour-progress="true">
            {clampedIndex + 1} of {total}
          </span>
        </div>
        <button
          type="button"
          className="demo-tour-close"
          aria-label={`Close ${roleName}`}
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
          <span>Close</span>
        </button>
      </div>

      <div className="demo-tour-body">
        <h2 ref={headingRef} tabIndex={-1}>
          {current.title}
        </h2>
        <p>{current.body}</p>

        {current.unavailableNote && (
          <p className="demo-tour-fallback" role="note" data-tour-fallback="true">
            {current.unavailableNote}
          </p>
        )}

        {current.targetHint && (
          <p className="demo-tour-hint">{current.targetHint}</p>
        )}

        {current.action && (
          <div className="demo-tour-action">
            {current.action.kind === "link" ? (
              <Button asChild size="sm" variant="outline" className="demo-tour-action-btn">
                <Link href={current.action.href}>{current.action.label}</Link>
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="demo-tour-action-btn"
                onClick={current.action.onClick}
              >
                {current.action.label}
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="demo-tour-foot">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isFirst}
          onClick={() => onStepChange(Math.max(0, clampedIndex - 1))}
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Back
        </Button>

        {isLast ? (
          <Button type="button" size="sm" onClick={onClose}>
            <Check size={14} aria-hidden="true" />
            Done
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={() => onStepChange(Math.min(total - 1, clampedIndex + 1))}
          >
            Next
            <ArrowRight size={14} aria-hidden="true" />
          </Button>
        )}
      </div>
    </section>
  );
}
