import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerAuthUser } from "@/lib/auth";
import { isPublicIntakeOnly, isVerifiedOwner } from "@/lib/owner-auth";
import { UnifiedAuthView } from "@/components/auth-forms";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign In | Heaters & Controls Quote Desk",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string;
    mode?: string;
    email?: string;
    verified?: string;
  }>;
}) {
  const params = await searchParams;
  const publicOnly = isPublicIntakeOnly();
  let user = null;
  try {
    user = await getServerAuthUser();
  } catch {}

  if (user && user.emailVerified) {
    if (!publicOnly && isVerifiedOwner(user)) {
      redirect("/owner");
    }
    const next = params.next;
    if (next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/owner")) {
      redirect(next);
    }
    redirect("/");
  }

  return (
    <UnifiedAuthView
      initialMode={params.mode === "signup" ? "signup" : "signin"}
      nextPath={params.next ?? null}
      prefillEmail={params.email ?? ""}
      verifiedNotice={params.verified === "1"}
    />
  );
}
