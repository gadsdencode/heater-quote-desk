import type { Metadata } from "next";
import { ForgotPasswordView } from "@/components/auth-forms";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Reset Password | Heaters & Controls Quote Desk",
};

export default function ForgotPasswordPage() {
  return <ForgotPasswordView />;
}
