import { z } from "zod";
import { failure, guard } from "@/lib/http";
import {
  configuredOwnerToken,
  isOwnerTokenValid,
  isPublicIntakeOnly,
  makeOwnerCookieValue,
  OWNER_SESSION_COOKIE,
} from "@/lib/owner-auth";
import { Problem } from "@/lib/store";

export const dynamic = "force-dynamic";

function ownerCookieHeader(value: string, maxAge: number): string {
  const parts = [
    `${OWNER_SESSION_COOKIE}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  const origin = process.env.APP_ORIGIN || "";
  if (process.env.VERCEL === "1" || origin.startsWith("https://")) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export async function POST(req: Request) {
  try {
    if (isPublicIntakeOnly()) {
      throw new Problem(
        "Owner workspace is disabled on public intake deployments.",
        403,
      );
    }
    guard(req);
    if (!configuredOwnerToken()) {
      throw new Problem("Owner access token sign-in is not configured.", 400);
    }
    const body = z
      .object({ token: z.string().min(1).max(512) })
      .parse(await req.json());
    if (!isOwnerTokenValid(body.token)) {
      throw new Problem("Invalid owner access token.", 401);
    }
    return Response.json(
      { ok: true },
      {
        headers: {
          "Set-Cookie": ownerCookieHeader(makeOwnerCookieValue(), 60 * 60 * 12),
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (e) {
    return failure(e);
  }
}

export async function DELETE(req: Request) {
  try {
    guard(req);
    return Response.json(
      { ok: true },
      {
        headers: {
          "Set-Cookie": ownerCookieHeader("", 0),
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (e) {
    return failure(e);
  }
}
