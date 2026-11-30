import { NextResponse } from "next/server";
import {
  SANDBOX_COOKIE,
  assertSandboxHost,
  assertSandboxIsolated,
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
    return new Response("Sandbox is only available on the local network.", { status: 403 });
  }
  if (!sandboxTokenConfigured()) {
    return new Response("Sandbox access is not configured.", { status: 503 });
  }
  const key = new URL(req.url).searchParams.get("k") || "";
  if (!sandboxTokenOk(key)) {
    return new Response("Sandbox access required.", { status: 401 });
  }
  const host = req.headers.get("host") || new URL(req.url).host;
  const destination = new URL("/", `http://${host}`);
  const response = NextResponse.redirect(destination);
  response.cookies.set({
    name: SANDBOX_COOKIE,
    value: key,
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    path: "/",
    maxAge: 60 * 60 * 12,
  });
  return response;
}
