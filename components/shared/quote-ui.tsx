"use client";
import type React from "react";
import { BookOpen, ExternalLink } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { BlurFade } from "@/components/ui/blur-fade";
import { BorderBeam } from "@/components/ui/border-beam";
import { ShineBorder } from "@/components/ui/shine-border";
import type { PublicCatalogCandidate } from "@/lib/customer-rfq";

export const HCC_LOGO_SRC = "/images/hcc-logo.jpg";

export function BrandMark({
  small = false,
  header = false,
}: {
  small?: boolean;
  header?: boolean;
}) {
  return (
    <span
      className={header ? "brandmark" : "heat-mark" + (small ? " small" : "")}
      aria-hidden="true"
    >
      <img src={HCC_LOGO_SRC} alt="" />
    </span>
  );
}

export function MotionReveal({ children }: { children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return reduce ? (
    <div>{children}</div>
  ) : (
    <BlurFade duration={0.22} offset={3} blur="2px">
      {children}
    </BlurFade>
  );
}

/**
 * Customer-safe public catalog candidate cards reusing the Quote Desk caliper
 * and brass/oxblood plate design (without any internal historical pricing).
 */
export function PublicCatalogPlates({
  candidates,
}: {
  candidates: PublicCatalogCandidate[];
}) {
  if (!candidates.length) return null;
  const maxLength = Math.max(...candidates.map((c) => c.lengthIn), 0);

  return (
    <div
      className={"source-pair" + (candidates.length === 1 ? " single" : "")}
      data-public-catalog-cards="true"
    >
      {candidates.map((c) => {
        const barWidth =
          maxLength > 0
            ? Math.max(24, Math.min(96, Math.round((c.lengthIn / maxLength) * 95)))
            : 0;
        return (
          <a
            key={c.part}
            className="source-plate"
            href={c.url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${c.source} for ${c.part}`}
            data-buyer-part={c.part}
            data-buyer-voltage={`${c.voltage} V`}
            data-buyer-watts={`${c.watts} W`}
            data-buyer-length={`${c.lengthIn} in`}
          >
            <div className="plate-top">
              <span className="spec-length">
                {c.lengthIn}
                <small> in</small>
              </span>
              <div className="caliper" aria-hidden>
                <i style={{ width: barWidth + "%" }} />
              </div>
            </div>
            <strong>{c.part}</strong>
            <span className="plate-specs">{c.specs}</span>
            <div className="source-foot">
              <BookOpen size={14} />
              <span>{c.source}</span>
              <ExternalLink size={12} />
            </div>
          </a>
        );
      })}
    </div>
  );
}

/**
 * Wraps an actionable customer suggestion (such as an OCR suggestion or
 * catalog length choice) with the single-pass Shine Border when motion is allowed,
 * and falls back cleanly to a static gold border under reduced motion.
 */
export function SuggestionConfirmShell({
  active,
  className = "",
  children,
}: {
  active: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <div
      className={
        "inline-card review-card suggestion-confirm-card" +
        (className ? " " + className : "")
      }
      data-suggestion-state={active ? "pending" : "resolved"}
    >
      {active && !reduceMotion && (
        <ShineBorder
          aria-hidden="true"
          className="approval-shine"
          duration={5}
          shineColor={["#b08233", "#f2cd67"]}
        />
      )}
      {children}
    </div>
  );
}

/**
 * Shared composer container with Border Beam shown ONLY while the assistant is
 * actively responding (never on idle or history restore, skipped under reduced motion).
 */
export function ComposerBeamFrame({
  responding,
  onSubmit,
  children,
}: {
  responding: boolean;
  onSubmit: (e: React.FormEvent) => void;
  children: React.ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <form
      className="compose-box"
      data-responding={responding}
      onSubmit={onSubmit}
    >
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
      {children}
    </form>
  );
}
