import { ZodError } from "zod";
import { Problem } from "./store";
import { RateLimitProblem } from "./rate-limit";

export function allowedHost(host: string): boolean {
  if (!host) return false;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) return true;
  if (process.env.VERCEL === "1") return true;
  const configured = process.env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      if (new URL(configured).host.toLowerCase() === host.toLowerCase())
        return true;
    } catch {
      // ignore invalid APP_ORIGIN
    }
  }
  return false;
}

export function guard(req: Request) {
  const host = req.headers.get("host") || "";
  if (!allowedHost(host))
    throw new Problem("This workspace runs on localhost.", 403);
  const origin = req.headers.get("origin");
  if (
    (origin && new URL(origin).host.toLowerCase() !== host.toLowerCase()) ||
    (req.headers.get("sec-fetch-site") === "cross-site" && req.method !== "GET")
  )
    throw new Problem("Open the app from its own origin to make changes.", 403);
}

/**
 * Same-origin guard for public customer intake routes.
 * Allows valid public deployments while preventing cross-site request forgery.
 */
export function publicGuard(req: Request) {
  const host = req.headers.get("host") || "";
  if (!host) throw new Problem("Request host header is missing.", 400);
  const origin = req.headers.get("origin");
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      throw new Problem("Invalid request origin.", 403);
    }
    if (originHost !== host.toLowerCase()) {
      throw new Problem("Cross-origin requests are not allowed.", 403);
    }
  }
  if (
    req.headers.get("sec-fetch-site") === "cross-site" &&
    req.method !== "GET" &&
    req.method !== "HEAD"
  ) {
    throw new Problem("Cross-site submissions are not allowed.", 403);
  }
}

/**
 * Customer-safe error responder for /api/public/rfq/* routes.
 * Never exposes internal server names, environment variables, or stack traces.
 */
export function publicFailure(error: unknown) {
  if (error instanceof RateLimitProblem) {
    return Response.json(
      { error: error.message },
      {
        status: 429,
        headers: { "Retry-After": String(error.retryAfterSeconds) },
      },
    );
  }
  if (error instanceof ZodError) {
    return Response.json(
      {
        error: "Please check the entered details and try again.",
      },
      { status: 400 },
    );
  }
  if (error instanceof Problem) {
    const safeMessage =
      error.status === 503
        ? "This service is temporarily unavailable. Your entered details are safe — please retry in a moment."
        : error.message;
    return Response.json({ error: safeMessage }, { status: error.status });
  }
  console.error(
    "Public RFQ error:",
    error instanceof Error ? error.name : "Unexpected failure",
  );
  return Response.json(
    {
      error: "We could not complete that request right now. Please try again.",
    },
    { status: 500 },
  );
}

export function failure(error: unknown) {
  if (error instanceof ZodError)
    return Response.json(
      {
        error: error.issues
          .map((i) => i.path.join(".") + " " + i.message)
          .join(", "),
      },
      { status: 400 },
    );
  if (error instanceof Problem)
    return Response.json({ error: error.message }, { status: error.status });
  if (
    error instanceof Error &&
    "status" in error &&
    (error.status === 429 || error.status === 401)
  )
    return Response.json(
      {
        error:
          error.status === 429
            ? "The model server is busy. Retry or enter the fields manually."
            : "The model server rejected its access token. Check QUOTE_LLM_API_KEY in server settings.",
      },
      { status: 503 },
    );
  console.error(
    "Quote Desk:",
    error instanceof Error ? error.name : "Unexpected failure",
  );
  return Response.json(
    {
      error:
        "The operation could not be completed. Check the server configuration and try again.",
    },
    { status: 500 },
  );
}
