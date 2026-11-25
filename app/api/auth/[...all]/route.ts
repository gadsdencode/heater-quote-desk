import { toNextJsHandler } from "better-auth/next-js";
import { ensureAuthReady } from "@/lib/auth";
import { failure } from "@/lib/http";

export const dynamic = "force-dynamic";

async function dispatch(req: Request) {
  try {
    const auth = await ensureAuthReady();
    const handlers = toNextJsHandler(auth);
    if (req.method === "GET") {
      return await handlers.GET(req);
    }
    if (req.method === "POST") {
      return await handlers.POST(req);
    }
    return new Response(null, { status: 405 });
  } catch (err) {
    return failure(err);
  }
}

export { dispatch as GET, dispatch as POST };
