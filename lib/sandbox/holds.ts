import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SandboxError } from "./errors";

/** Documented family guard in addition to the exact 26-SKU list. */
const HOLD_PATTERNS: RegExp[] = [
  /^MPI-T/i,
  /^MPI-RD-/i,
  /^MPI-C6-/i,
  /^MPI-MG/i,
  /^MPI-MB-/i,
  /^MPI-TK-/i,
  /^MP-CAB-/i,
];

export type HoldDecision = {
  held: boolean;
  reason: "list" | "pattern" | "runtime" | null;
};

let cached: { path: string; skus: Set<string> } | null = null;

export function holdFilePath(): string {
  const override = process.env.SANDBOX_HOLD_FILE?.trim();
  return override || join(process.cwd(), "data", "sandbox", "held_known_skus.json");
}

/**
 * Loads the approved 26-SKU hold list. A missing, unreadable, or short file
 * fails closed. An empty list is never treated as "nothing is held."
 */
export function loadHoldSkus(): Set<string> {
  const path = holdFilePath();
  if (cached?.path === path) return cached.skus;
  let raw = "";
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "holds_unavailable",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "holds_unavailable",
    );
  }
  const skus = Array.isArray((parsed as { skus?: unknown }).skus)
    ? (parsed as { skus: unknown[] }).skus
    : null;
  if (!skus) {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "holds_unavailable",
    );
  }
  const normalized = skus.map((sku) =>
    typeof sku === "string" ? sku.trim().toUpperCase() : "",
  );
  if (
    normalized.length !== 26 ||
    normalized.some((sku) => !sku) ||
    new Set(normalized).size !== 26
  ) {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "holds_unavailable",
    );
  }
  const set = new Set(normalized);
  cached = { path, skus: set };
  return set;
}

export function holdDecision(sku: string, runtimeSkus: string[] = []): HoldDecision {
  const key = sku.trim().toUpperCase();
  if (!key) return { held: false, reason: null };
  const listed = loadHoldSkus();
  if (listed.has(key)) return { held: true, reason: "list" };
  if (runtimeSkus.some((item) => item.trim().toUpperCase() === key)) {
    return { held: true, reason: "runtime" };
  }
  if (HOLD_PATTERNS.some((pattern) => pattern.test(key))) {
    return { held: true, reason: "pattern" };
  }
  return { held: false, reason: null };
}
