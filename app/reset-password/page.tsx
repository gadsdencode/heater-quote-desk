import type { Metadata } from "next";
import { ResetPasswordView } from "@/components/auth-forms";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Choose New Password | Heaters & Controls Quote Desk",
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const params = await searchParams;
  return <ResetPasswordView token={params.token?.trim() || ""} />;
}
