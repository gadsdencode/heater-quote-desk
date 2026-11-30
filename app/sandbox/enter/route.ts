import { NextResponse } from "next/server";
import {
  SANDBOX_COOKIE,
  assertSandboxHost,
  assertSandboxIsolated,
  isHostedSandboxPreview,
  sandboxEnabled,
  sandboxTokenConfigured,
  sandboxTokenOk,
} from "@/lib/sandbox/access";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!sandboxEnabled()) {
    return new Response("Not found", { status: 404 });
  }
  try {
    assertSandboxIsolated();
    assertSandboxHost(req.headers.get("host"));
  } catch {
    return new Response("Sandbox is unavailable on this host.", { status: 403 });
  }
  if (!sandboxTokenConfigured()) {
    return new Response("Sandbox access is not configured.", { status: 503 });
  }
  const key = new URL(req.url).searchParams.get("k") || "";
  if (!sandboxTokenOk(key)) {
    return new Response("Sandbox access required.", { status: 401 });
  }
  const host = req.headers.get("host") || new URL(req.url).host;
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const urlProto = new URL(req.url).protocol.replace(/:$/, "").toLowerCase();
  const proto =
    forwardedProto === "https" || isHostedSandboxPreview()
      ? "https"
      : urlProto || "http";
  const isHttps = proto === "https";
  const destination = new URL("/", `${proto}://${host}`);
  const response = NextResponse.redirect(destination);
  response.headers.set("Cache-Control", "private, no-store");
  response.cookies.set({
    name: SANDBOX_COOKIE,
    value: key,
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    maxAge: 60 * 60 * 12,
  });
  return response;
}
