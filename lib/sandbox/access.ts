import { timingSafeEqual } from "node:crypto";
import { SandboxError } from "./errors";

export const SANDBOX_COOKIE = "hcc_sandbox_access";

function normalizePgIdentity(raw: string | undefined): { raw: string; target: string } | null {
  const value = (raw || "").trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase().replace(/-pooler\./, ".");
    const db = parsed.pathname.replace(/^\/+/, "").toLowerCase();
    return { raw: value, target: `${host}/${db}` };
  } catch {
    return { raw: value, target: value };
  }
}

/**
 * Returns the dedicated Preview-only Postgres URL when hosted preview sandbox
 * mode is explicitly enabled and verified not to collide with production DB vars.
 * Fails closed (returns null) in production or when misconfigured.
 */
export function sandboxPreviewDatabaseUrl(): string | null {
  if ((process.env.VERCEL || "").trim() !== "1") return null;
  if ((process.env.VERCEL_ENV || "").trim() !== "preview") return null;
  if ((process.env.SANDBOX_MODE || "").trim() !== "1") return null;
  if ((process.env.SANDBOX_PREVIEW_MODE || "").trim() !== "1") return null;

  const preview = normalizePgIdentity(process.env.SANDBOX_PREVIEW_DATABASE_URL);
  if (!preview || !/^postgres(?:ql)?:\/\//i.test(preview.raw)) return null;

  const prodCandidates = [
    normalizePgIdentity(process.env.DATABASE_URL),
    normalizePgIdentity(process.env.POSTGRES_URL),
    normalizePgIdentity(process.env.POSTGRES_URL_NON_POOLING),
    normalizePgIdentity(process.env.DATABASE_URL_UNPOOLED),
  ].filter((item): item is { raw: string; target: string } => Boolean(item));

  for (const prod of prodCandidates) {
    if (prod.raw === preview.raw || prod.target === preview.target) {
      return null;
    }
  }
  return preview.raw;
}

/**
 * True ONLY on a Vercel Preview deployment where hosted sandbox preview mode
 * is explicitly enabled with a dedicated preview-only database and access token.
 * Always false on Vercel Production and locally.
 */
export function isHostedSandboxPreview(): boolean {
  if ((process.env.VERCEL || "").trim() !== "1") return false;
  if ((process.env.VERCEL_ENV || "").trim() !== "preview") return false;
  if ((process.env.SANDBOX_MODE || "").trim() !== "1") return false;
  if ((process.env.SANDBOX_PREVIEW_MODE || "").trim() !== "1") return false;
  if (!sandboxTokenConfigured()) return false;
  if ((process.env.QUOTE_LIVE_AI_TEST || "").trim() === "1") return false;
  return Boolean(sandboxPreviewDatabaseUrl());
}

export function sandboxEnabled(): boolean {
  if ((process.env.VERCEL || "").trim() === "1") {
    return isHostedSandboxPreview();
  }
  return process.env.SANDBOX_MODE?.trim() === "1";
}

export function assertSandboxIsolated(): void {
  if ((process.env.VERCEL || "").trim() === "1") {
    if (!isHostedSandboxPreview()) {
      throw new SandboxError("Not found", 404, "not_found");
    }
    return;
  }
  const configured = [
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.QUOTE_TEST_DATABASE_URL,
  ].some((value) => Boolean((value || "").trim()));
  if (configured || (process.env.QUOTE_LIVE_AI_TEST || "").trim() === "1") {
    throw new SandboxError(
      "Sandbox storage is unavailable.",
      503,
      "storage_not_isolated",
    );
  }
}

export function sandboxTokenConfigured(): boolean {
  return Boolean(process.env.SANDBOX_ACCESS_TOKEN?.trim());
}

export function sandboxTokenOk(presented: string | null | undefined): boolean {
  const expected = process.env.SANDBOX_ACCESS_TOKEN ?? "";
  const given = presented ?? "";
  if (!expected || !given) return false;
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function isPrivateHostname(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  const match = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(hostname);
  if (!match) return false;
  const second = Number(match[1]);
  return second >= 16 && second <= 31;
}

export function assertSandboxHost(hostHeader: string | null): void {
  const host = (hostHeader || "").trim().toLowerCase();
  if (!host) {
    throw new SandboxError("Request host header is missing.", 400, "host_missing");
  }
  const hostname = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");

  if (isHostedSandboxPreview()) {
    const prodHost = (process.env.VERCEL_PROJECT_PRODUCTION_URL || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    if (prodHost && (host === prodHost || hostname === prodHost)) {
      throw new SandboxError("Not found", 404, "not_found");
    }
    if (!hostname.endsWith(".vercel.app")) {
      throw new SandboxError(
        "Sandbox preview is only available on its Vercel Preview address.",
        403,
        "sandbox_host_rejected",
      );
    }
    return;
  }

  const local =
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  if (!local && !isPrivateHostname(hostname)) {
    throw new SandboxError(
      "Sandbox is only available on the local network.",
      403,
      "sandbox_host_rejected",
    );
  }
  const origin = process.env.APP_ORIGIN?.trim() || "";
  if (!local && origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = "";
    }
    if (originHost && originHost !== host) {
      throw new SandboxError(
        "Open the sandbox from its own address.",
        403,
        "sandbox_host_rejected",
      );
    }
  }
}

export function presentedSandboxToken(req: Request): string {
  const header = req.headers.get("x-sandbox-access")?.trim();
  if (header) return header;
  const cookie = req.headers.get("cookie") || "";
  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === SANDBOX_COOKIE) {
      return decodeURIComponent(part.slice(index + 1).trim());
    }
  }
  return "";
}

export function requireSandboxRequest(req: Request): void {
  if (!sandboxEnabled()) {
    throw new SandboxError("Not found", 404, "not_found");
  }
  assertSandboxIsolated();
  if (!sandboxTokenConfigured()) {
    throw new SandboxError(
      "Sandbox access is not configured.",
      503,
      "sandbox_not_configured",
    );
  }
  assertSandboxHost(req.headers.get("host"));
  if (!sandboxTokenOk(presentedSandboxToken(req))) {
    throw new SandboxError(
      "Sandbox access required.",
      401,
      "sandbox_access_required",
    );
  }
}

/**
 * Non-throwing server check for whether the current page request is inside an
 * active, isolated, unlocked sandbox session. Returns false whenever sandbox
 * mode is off, misconfigured, on an unsafe host, or missing the private key.
 */
export function isSandboxUnlockedSession(
  cookieValue: string | null | undefined,
  hostHeader: string | null,
): boolean {
  if (!sandboxEnabled() || !sandboxTokenConfigured()) return false;
  try {
    assertSandboxIsolated();
    assertSandboxHost(hostHeader);
  } catch {
    return false;
  }
  return sandboxTokenOk(cookieValue);
}
