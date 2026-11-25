import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { guard } from "./http";
import { Problem } from "./store";

export const OWNER_SESSION_COOKIE = "quote_owner_session";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function isPublicIntakeOnly(): boolean {
  return process.env.PUBLIC_INTAKE_ONLY?.trim() === "1";
}

export function configuredOwnerToken(): string {
  return process.env.OWNER_ACCESS_TOKEN?.trim() || "";
}

function expectedOwnerCookieValue(token: string): string {
  return createHash("sha256")
    .update("quote-desk-owner-session:" + token, "utf8")
    .digest("hex");
}

export function parseCookieHeader(
  header: string | null,
  name: string,
): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function isOwnerTokenValid(candidate: string | null | undefined): boolean {
  const token = configuredOwnerToken();
  if (!token || !candidate) return false;
  return safeEqual(candidate.trim(), token);
}

export function isOwnerCookieValid(cookieValue: string | null | undefined): boolean {
  const token = configuredOwnerToken();
  if (!token || !cookieValue) return false;
  return safeEqual(cookieValue.trim(), expectedOwnerCookieValue(token));
}

export function makeOwnerCookieValue(): string {
  const token = configuredOwnerToken();
  if (!token) {
    throw new Problem("Owner access token is not configured.", 503);
  }
  return expectedOwnerCookieValue(token);
}

export type OwnerAccessStatus =
  | { allowed: true; mode: "open" | "token" }
  | { allowed: false; reason: "public_only" | "sign_in_required" };

/**
 * Checks whether the current Next.js server render has owner access.
 * - PUBLIC_INTAKE_ONLY=1 isolates a public-only deployment (blocks owner UI).
 * - OWNER_ACCESS_TOKEN requires verified owner sign-in when configured.
 * - Otherwise both Owner and Customer views are accessible for local/demo use.
 */
export async function checkOwnerPageAccess(): Promise<OwnerAccessStatus> {
  if (isPublicIntakeOnly()) {
    return { allowed: false, reason: "public_only" };
  }
  const token = configuredOwnerToken();
  if (!token) {
    return { allowed: true, mode: "open" };
  }
  const cookieVal = (await cookies()).get(OWNER_SESSION_COOKIE)?.value;
  if (isOwnerCookieValid(cookieVal)) {
    return { allowed: true, mode: "token" };
  }
  return { allowed: false, reason: "sign_in_required" };
}

/**
 * Enforces owner access for private owner API routes
 * (/api/desk, /api/files/[id], /api/quotes/[id]/pdf, /api/outlook/*, /api/copilotkit/*).
 */
export function ownerGuard(req: Request): void {
  if (isPublicIntakeOnly()) {
    throw new Problem(
      "Owner workspace routes are disabled on public intake deployments.",
      403,
    );
  }
  guard(req);
  const token = configuredOwnerToken();
  if (!token) {
    return;
  }
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : null;
  const headerToken = req.headers.get("x-owner-token")?.trim() || null;
  if (isOwnerTokenValid(bearer) || isOwnerTokenValid(headerToken)) {
    return;
  }
  const cookieVal = parseCookieHeader(
    req.headers.get("cookie"),
    OWNER_SESSION_COOKIE,
  );
  if (isOwnerCookieValid(cookieVal)) {
    return;
  }
  throw new Problem("Owner authentication required.", 401);
}
