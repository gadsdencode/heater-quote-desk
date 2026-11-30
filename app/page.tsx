import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getOptionalServerAuthUser } from "@/lib/auth";
import { modelServer } from "@/lib/model-server";
import {
  isPublicIntakeOnly,
  isVerifiedCustomer,
  isVerifiedOwner,
} from "@/lib/owner-auth";
import { getCustomerSessionFromServerCookies } from "@/lib/customer-session";
import { toCustomerSafeDraft } from "@/lib/customer-rfq";
import { SANDBOX_COOKIE, isSandboxUnlockedSession } from "@/lib/sandbox/access";
import { chatThreadHasMessages, getCustomerLinkForDraft } from "@/lib/store";
import { CustomerIntake } from "@/components/customer-intake";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Request a Quote | Heaters & Controls Company",
  description:
    "Describe the industrial heater or control you need, attach a photo or spec sheet, and submit your request for quote to Heaters & Controls Company.",
};

export default async function Home() {
  const publicOnly = isPublicIntakeOnly();
  let authUser = null;
  try {
    authUser = await getOptionalServerAuthUser();
  } catch {
    // Allow guest intake to render if auth storage check throws transiently.
  }

  // Authenticated owners visiting `/` go directly to `/owner` unless owner routes are disabled.
  if (!publicOnly && isVerifiedOwner(authUser)) {
    redirect("/owner");
  }

  let initialDraft = null;
  let initialLinkedRequestId: string | null = null;
  let initialHasEarlierMessages = false;
  try {
    const existing = await getCustomerSessionFromServerCookies(authUser);
    if (existing) {
      initialDraft = toCustomerSafeDraft(existing.draft);
      initialHasEarlierMessages = await chatThreadHasMessages(existing.draft.id);
      if (existing.draft.status === "submitted" && isVerifiedCustomer(authUser)) {
        const link = await getCustomerLinkForDraft(existing.draft.id);
        if (link && link.userId === authUser.id) {
          initialLinkedRequestId = link.quoteId;
        }
      }
    }
  } catch {
    // Let client fetch recover cleanly if storage is temporarily unavailable.
  }

  const sandboxActive = isSandboxUnlockedSession(
    (await cookies()).get(SANDBOX_COOKIE)?.value,
    (await headers()).get("host"),
  );

  return (
    <CustomerIntake
      initialDraft={initialDraft}
      initialAiAvailable={Boolean(modelServer())}
      initialUser={authUser}
      initialLinkedRequestId={initialLinkedRequestId}
      initialHasEarlierMessages={initialHasEarlierMessages}
      publicIntakeOnly={publicOnly}
      sandboxActive={sandboxActive}
    />
  );
}
