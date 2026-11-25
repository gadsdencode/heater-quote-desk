import { toNextJsHandler } from "better-auth/next-js";
import { deleteUnverifiedAuthUser, ensureAuthReady } from "@/lib/auth";
import { runWithEmailDeliveryTracker } from "@/lib/email";
import { Problem } from "@/lib/store";

export const dynamic = "force-dynamic";

function authFailure(err: unknown): Response {
  if (err instanceof Problem) {
    const clientMessage =
      err.status === 503
        ? "Account services are temporarily unavailable. Please try again shortly."
        : err.message;
    console.error("Quote Desk auth error:", err.message);
    return Response.json(
      { message: clientMessage, error: clientMessage },
      { status: err.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error(
    "Quote Desk auth error:",
    err instanceof Error ? err.message : "Unexpected failure",
  );
  const msg = "Could not complete that account request right now. Please try again.";
  return Response.json(
    { message: msg, error: msg },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}

async function dispatch(req: Request) {
  try {
    const auth = await ensureAuthReady();
    const handlers = toNextJsHandler(auth);
    if (req.method === "GET") {
      return await handlers.GET(req);
    }
    if (req.method === "POST") {
      const pathname = new URL(req.url).pathname;
      const isSignUp = pathname.endsWith("/sign-up/email");
      const isPasswordReset = pathname.endsWith("/request-password-reset");

      if (isSignUp || isPasswordReset) {
        const { result: res, email: delivery } =
          await runWithEmailDeliveryTracker(() => handlers.POST(req));

        if (delivery.error) {
          if (isSignUp && res.ok) {
            try {
              const payload = (await res.clone().json()) as {
                user?: { id?: string; emailVerified?: boolean };
              };
              if (payload?.user?.id && !payload.user.emailVerified) {
                await deleteUnverifiedAuthUser(payload.user.id).catch(() => {});
              }
            } catch {}
          }
          const msg = isSignUp
            ? "We could not send the verification email right now. Please try again later — you can still request a quote as a guest."
            : "We could not send the password reset email right now. Please try again later.";
          console.error(
            "Quote Desk auth email delivery failure:",
            delivery.error.message,
          );
          return Response.json(
            { message: msg, error: msg },
            { status: 503, headers: { "Cache-Control": "no-store" } },
          );
        }

        return res;
      }

      return await handlers.POST(req);
    }
    return new Response(null, { status: 405 });
  } catch (err) {
    return authFailure(err);
  }
}

export { dispatch as GET, dispatch as POST };
