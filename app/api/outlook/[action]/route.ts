import { failure } from "@/lib/http";
import { ownerGuard } from "@/lib/owner-auth";
import { signIn, finishSignIn } from "@/lib/outlook";
export async function GET(
  req: Request,
  ctx: { params: Promise<{ action: string }> },
) {
  try {
    await ownerGuard(req);
    const { action } = await ctx.params;
    if (action === "connect") return Response.redirect(await signIn());
    if (action === "callback") {
      await finishSignIn(new URL(req.url));
      return Response.redirect(
        new URL(
          "/owner",
          process.env.APP_ORIGIN ||
            (process.env.VERCEL_PROJECT_PRODUCTION_URL
              ? "https://" + process.env.VERCEL_PROJECT_PRODUCTION_URL
              : "http://localhost:3000"),
        ),
      );
    }
    return new Response(null, { status: 404 });
  } catch (e) {
    return failure(e);
  }
}
