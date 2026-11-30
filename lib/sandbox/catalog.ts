import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SandboxError } from "./errors";
import { holdDecision } from "./holds";

export const DEMO_ELIGIBLE_SKU = "PT4625-5M-6/18-MPI";
export const DEMO_HELD_SKU = "MPI-T402-5M-6/18";

export type CatalogItem = {
  sku: string;
  name?: string;
  description: string;
  specs?: string[];
  listCents: number;
  currency: "usd";
  eligibility: "standard" | "held";
};

export type BuyerCatalogItem = {
  sku: string;
  name: string;
  description: string;
  specs: string[];
  eligibility: "standard" | "held";
  demoCheckoutEligible: boolean;
  priceOnQuote: boolean;
};

type CatalogFile = { items?: CatalogItem[] };

let cached: CatalogItem[] | null = null;

export function loadSandboxCatalog(): CatalogItem[] {
  if (cached) return cached;
  const path = join(process.cwd(), "data", "sandbox", "mpi-demo-catalog.json");
  let parsed: CatalogFile;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as CatalogFile;
  } catch {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "catalog_unavailable",
    );
  }
  const items = Array.isArray(parsed.items) ? parsed.items : [];
  if (items.length < 2) {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "catalog_unavailable",
    );
  }
  const eligible = items.find((item) => item.sku === DEMO_ELIGIBLE_SKU);
  const held = items.find((item) => item.sku === DEMO_HELD_SKU);
  if (!eligible || eligible.eligibility !== "standard" || eligible.currency !== "usd") {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "catalog_unavailable",
    );
  }
  if (!held || held.eligibility !== "held") {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "catalog_unavailable",
    );
  }
  if (holdDecision(eligible.sku).held || !holdDecision(held.sku).held) {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "catalog_unavailable",
    );
  }
  cached = items;
  return items;
}

export function findCatalogItem(sku: string): CatalogItem | null {
  const key = sku.trim().toUpperCase();
  return (
    loadSandboxCatalog().find((item) => item.sku.toUpperCase() === key) ?? null
  );
}

/** Buyer-facing catalog. Prices and the hold file stay on the server. */
export function buyerCatalogView(runtimeHolds: string[] = []) {
  const catalog = loadSandboxCatalog();
  const eligible = catalog.find((item) => item.sku === DEMO_ELIGIBLE_SKU);
  if (!eligible) {
    throw new SandboxError(
      "Catalog verification is unavailable.",
      503,
      "catalog_unavailable",
    );
  }
  const items: BuyerCatalogItem[] = catalog.map((item) => {
    const isHeld =
      item.eligibility !== "standard" || holdDecision(item.sku, runtimeHolds).held;
    return {
      sku: item.sku,
      name: item.name?.trim() || item.description,
      description: item.description,
      specs: Array.isArray(item.specs) ? item.specs : [],
      eligibility: isHeld ? "held" : "standard",
      demoCheckoutEligible: !isHeld,
      priceOnQuote: !isHeld,
    };
  });
  return {
    demo: true,
    commercialQuote: false,
    items,
    examples: {
      heldSku: DEMO_HELD_SKU,
      customLabel: "A custom or unknown part",
    },
  };
}
