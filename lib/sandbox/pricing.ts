import { SandboxError } from "./errors";

/** Opaque rule id. The factors stay on the server. */
export const PRICING_RULE_VERSION = "mpi-list-v1";
export const QUOTE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type ServerPrice = {
  listCents: number;
  unitSellCents: number;
  floorCents: number;
  costCents: number;
};

export function priceFromListCents(listCents: number): ServerPrice {
  if (!Number.isInteger(listCents) || listCents <= 0 || listCents > 100_000_000) {
    throw new SandboxError(
      "This item needs a person to review the price before checkout.",
      422,
      "pricing_review_required",
    );
  }
  const unitSellCents = Math.round((listCents * 85) / 100);
  const floorCents = Math.round((listCents * 80) / 100);
  const costCents = Math.round((listCents * 50) / 100);
  if (unitSellCents < floorCents || unitSellCents <= 0) {
    throw new SandboxError(
      "This item needs a person to review the price before checkout.",
      422,
      "pricing_review_required",
    );
  }
  return { listCents, unitSellCents, floorCents, costCents };
}

export function lineSubtotalCents(unitSellCents: number, quantity: number): number {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    throw new SandboxError("Enter a quantity from 1 to 99.", 400, "invalid_quantity");
  }
  const subtotal = unitSellCents * quantity;
  if (!Number.isSafeInteger(subtotal) || subtotal <= 0) {
    throw new SandboxError(
      "This item needs a person to review the price before checkout.",
      422,
      "pricing_review_required",
    );
  }
  return subtotal;
}
