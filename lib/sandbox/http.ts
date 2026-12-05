import { Problem } from "@/lib/store";
import { SandboxError } from "./errors";

const SAFE_EXTRA = new Set(["sku", "handoff", "duplicate"]);

export function sandboxFailure(error: unknown): Response {
  if (error instanceof SandboxError) {
    const body: Record<string, unknown> = {
      error: error.message,
      code: error.code,
    };
    for (const [key, value] of Object.entries(error.extra)) {
      if (SAFE_EXTRA.has(key)) body[key] = value;
    }
    return Response.json(body, { status: error.status });
  }
  if (error instanceof Problem) {
    return Response.json({ error: error.message, code: "rejected" }, { status: error.status });
  }
  console.error(
    "Sandbox error:",
    error instanceof Error ? error.name : "Unexpected error",
  );
  return Response.json(
    { error: "Sandbox request failed.", code: "sandbox_error" },
    { status: 500 },
  );
}
