import { ZodError } from "zod";
import { Problem } from "./store";
export function guard(req: Request) {
  const host = req.headers.get("host") || "";
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host))
    throw new Problem("This workspace runs on localhost.", 403);
  const origin = req.headers.get("origin");
  if (
    (origin && new URL(origin).host !== host) ||
    (req.headers.get("sec-fetch-site") === "cross-site" && req.method !== "GET")
  )
    throw new Problem("Open the app locally to make changes.", 403);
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
            ? "The AI provider has reached a usage or credit limit. Check billing or enter the fields manually."
            : "The AI provider rejected its API key. Check .env.local.",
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
