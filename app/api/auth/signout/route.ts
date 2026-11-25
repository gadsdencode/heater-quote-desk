import { ensureAuthReady } from "@/lib/auth";
import { buildClearCustomerSessionCookieHeader } from "@/lib/customer-session";
import { publicFailure, publicGuard } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Signs out the Better Auth session AND clears the `rfq_session` cookie so
 * private customer history, receipts, and history-backed chat are never visible
 * to the next user on a shared browser.
 */
export async function POST(req: Request) {
  try {
    publicGuard(req);
    const auth = await ensureAuthReady();
    const res = await auth.api.signOut({
      headers: req.headers,
      asResponse: true,
    });

    const headers = new Headers();
    headers.set("Cache-Control", "private, no-store");
    const authCookies = res.headers.getSetCookie?.() ?? [];
    for (const cookie of authCookies) {
      headers.append("Set-Cookie", cookie);
    }
    headers.append("Set-Cookie", buildClearCustomerSessionCookieHeader());

    return Response.json({ ok: true }, { headers });
  } catch (err) {
    return publicFailure(err);
  }
}
