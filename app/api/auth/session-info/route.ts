import { getAuthUserFromHeaders } from "@/lib/auth";
import { isPublicIntakeOnly, isVerifiedOwner } from "@/lib/owner-auth";
import { publicFailure } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const user = await getAuthUserFromHeaders(req.headers);
    const publicOnly = isPublicIntakeOnly();
    const destination =
      !publicOnly && isVerifiedOwner(user) ? "/owner" : "/";
    return Response.json(
      {
        user: user
          ? {
              id: user.id,
              email: user.email,
              name: user.name,
              role: user.role,
              emailVerified: user.emailVerified,
            }
          : null,
        destination,
        publicIntakeOnly: publicOnly,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return publicFailure(err);
  }
}
