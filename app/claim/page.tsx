import type { Metadata } from "next";
import { getServerAuthUser } from "@/lib/auth";
import { ClaimView } from "@/components/claim-view";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Save Quote Request | Heaters & Controls Quote Desk",
};

export default async function ClaimPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const params = await searchParams;
  let user = null;
  try {
    user = await getServerAuthUser();
  } catch {}

  return <ClaimView token={params.token?.trim() || ""} user={user} />;
}
