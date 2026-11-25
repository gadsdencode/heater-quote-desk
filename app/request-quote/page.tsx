import type { Metadata } from "next";
import { modelServer } from "@/lib/model-server";
import { isPublicIntakeOnly } from "@/lib/owner-auth";
import { getCustomerSessionFromServerCookies } from "@/lib/customer-session";
import { toCustomerSafeDraft } from "@/lib/customer-rfq";
import { CustomerIntake } from "@/components/customer-intake";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Request a Quote | Heaters & Controls Company",
  description:
    "Describe the industrial heater or control you need, attach a photo or spec sheet, and submit your request for quote to Heaters & Controls Company.",
};

export default async function RequestQuotePage() {
  let initialDraft = null;
  try {
    const existing = await getCustomerSessionFromServerCookies();
    if (existing) {
      initialDraft = toCustomerSafeDraft(existing.draft);
    }
  } catch {
    // Let client fetch recover cleanly if storage is temporarily unavailable.
  }

  return (
    <CustomerIntake
      initialDraft={initialDraft}
      initialAiAvailable={Boolean(modelServer())}
      showOwnerSwitch={!isPublicIntakeOnly()}
    />
  );
}
