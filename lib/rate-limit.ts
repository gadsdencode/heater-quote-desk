import "server-only";
import { Problem } from "./store";

type BucketEntry = {
  timestamps: number[];
};

const rateGlobals = globalThis as typeof globalThis & {
  quotePublicRateBuckets?: Map<string, BucketEntry>;
};

const buckets = (rateGlobals.quotePublicRateBuckets ??= new Map());

export class RateLimitProblem extends Problem {
  constructor(
    message: string,
    public retryAfterSeconds: number,
  ) {
    super(message, 429);
  }
}

export function clientIpFromRequest(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  return "local";
}

/**
 * Bounded sliding-window rate limiter for public intake routes.
 * Prevents abuse of uploads, OCR extraction, chat completions, and submissions.
 */
export function checkPublicRateLimit(options: {
  bucket: string;
  key: string;
  maxRequests: number;
  windowMs: number;
}): void {
  const now = Date.now();
  const compositeKey = `${options.bucket}:${options.key}`;
  const cutoff = now - options.windowMs;

  // Periodic bounded cleanup so the in-memory map never grows unbounded.
  if (buckets.size > 4000) {
    for (const [k, entry] of buckets) {
      const recent = entry.timestamps.filter((t: number) => t > cutoff);
      if (recent.length === 0) buckets.delete(k);
      else entry.timestamps = recent;
    }
  }

  const entry = buckets.get(compositeKey) ?? { timestamps: [] };
  entry.timestamps = entry.timestamps.filter((t: number) => t > cutoff);

  if (entry.timestamps.length >= options.maxRequests) {
    const oldest = entry.timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + options.windowMs - now) / 1000),
    );
    buckets.set(compositeKey, entry);
    throw new RateLimitProblem(
      "You’re sending requests a bit too quickly. Please wait a moment and try again.",
      retryAfterSeconds,
    );
  }

  entry.timestamps.push(now);
  buckets.set(compositeKey, entry);
}
