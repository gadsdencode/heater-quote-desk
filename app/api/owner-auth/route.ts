import { publicFailure } from "@/lib/http";

export const dynamic = "force-dynamic";

const RETIRED_MESSAGE =
  "OWNER_ACCESS_TOKEN sign-in has been retired. Sign in with your verified owner email and password at /sign-in.";

export async function POST() {
  return Response.json({ error: RETIRED_MESSAGE }, { status: 410 });
}

export async function DELETE() {
  try {
    return Response.json({ error: RETIRED_MESSAGE }, { status: 410 });
  } catch (e) {
    return publicFailure(e);
  }
}
