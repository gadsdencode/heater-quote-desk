import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { allowedHost } from "@/lib/http";
import { checkOwnerPageAccess } from "@/lib/owner-auth";
import { modelLabel, modelServer } from "@/lib/model-server";
import { quotes, records } from "@/lib/store";
import { account, outlookConfigured } from "@/lib/outlook";
import { WorkspaceView } from "@/components/workspace";
import { SANDBOX_COOKIE, isSandboxUnlockedSession } from "@/lib/sandbox/access";
import { ownerPurchaseOrders } from "@/lib/sandbox/service";
import type { LocalPurchaseOrder } from "@/lib/sandbox/delivery";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Owner Desk | Heaters & Controls Quote Desk",
  description:
    "Internal quoting workbench for Heaters & Controls Company.",
};

export default async function OwnerPage() {
  // Resolve owner session on the server BEFORE loading any owner quotes, records, Outlook state, or CopilotKit data.
  const access = await checkOwnerPageAccess();
  if (!access.allowed) {
    if (access.reason === "sign_in_required") {
      redirect("/sign-in?next=%2Fowner");
    }
    if (access.reason === "public_only") {
      return (
        <main className="shell">
          <div className="owner-gate-card card">
            <h1>Customer Quote Portal</h1>
            <p>
              Owner workspace routes are disabled on this public intake
              deployment.
            </p>
            <p style={{ marginTop: "12px" }}>
              <Link className="primarylink" href="/">
                Request a quote
              </Link>
            </p>
          </div>
        </main>
      );
    }
    return (
      <main className="shell">
        <div className="owner-gate-card card" role="alert">
          <h1>Owner access required</h1>
          <p>
            Your signed-in account does not have owner permissions for the
            internal quoting desk.
          </p>
          <div className="dialog-actions" style={{ marginTop: "14px" }}>
            <Link className="primarylink" href="/">
              Back to quote request
            </Link>
            <Link className="rfq-inline-link" href="/my-requests">
              My requests
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const host = (await headers()).get("host") || "";
  if (!allowedHost(host)) {
    return <main>Open this workspace on localhost.</main>;
  }

  const sandboxUnlocked = isSandboxUnlockedSession(
    (await cookies()).get(SANDBOX_COOKIE)?.value,
    host,
  );

  const [quoteList, recordList, acct, sandboxOrders] = await Promise.all([
    quotes(),
    records(),
    account(),
    sandboxUnlocked
      ? ownerPurchaseOrders().catch((): LocalPurchaseOrder[] => [])
      : Promise.resolve<LocalPurchaseOrder[]>([]),
  ]);

  return (
    <WorkspaceView
      initial={{
        quotes: quoteList,
        records: recordList,
        ai: Boolean(modelServer()),
        modelLabel: modelLabel(),
        outlook: outlookConfigured(),
        account: Boolean(acct),
      }}
      ownerEmail={access.user.email}
      sandboxActive={sandboxUnlocked}
      initialSandboxOrders={sandboxOrders}
    />
  );
}
