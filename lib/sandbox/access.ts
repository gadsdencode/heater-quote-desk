import { timingSafeEqual } from "node:crypto";
import { SandboxError } from "./errors";

export const SANDBOX_COOKIE = "hcc_sandbox_access";

export function sandboxEnabled(): boolean {
  return process.env.SANDBOX_MODE?.trim() === "1";
}

export function assertSandboxIsolated(): void {
  if ((process.env.VERCEL || "").trim() === "1") {
    throw new SandboxError("Not found", 404, "not_found");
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
