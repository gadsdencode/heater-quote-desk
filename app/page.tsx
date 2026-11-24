import { headers } from "next/headers";
import Link from "next/link";
import { allowedHost } from "@/lib/http";
import { checkOwnerPageAccess } from "@/lib/owner-auth";
import { modelLabel, modelServer } from "@/lib/model-server";
import { quotes, records } from "@/lib/store";
import { account, outlookConfigured } from "@/lib/outlook";
import { WorkspaceView } from "@/components/workspace";
import { OwnerSignInGate } from "@/components/owner-gate";

export const dynamic = "force-dynamic";

export default async function Home() {
  const host = (await headers()).get("host") || "";
  const access = await checkOwnerPageAccess(host);
  if (!access.allowed) {
    if (access.reason === "sign_in_required") {
      return <OwnerSignInGate />;
    }
    return (
      <main className="shell">
        <div className="owner-gate-card card">
          <h1>
            {access.reason === "public_only"
              ? "Customer Quote Portal"
              : "Owner Workspace Protected"}
          </h1>
          <p>
            {access.reason === "public_only"
              ? "This deployment serves customer quote requests only."
              : "Configure OWNER_ACCESS_TOKEN on hosted deployments to enable the owner workspace, or use the customer request page."}
          </p>
          <p style={{ marginTop: "12px" }}>
            <Link className="primarylink" href="/request-quote">
              Request a quote
            </Link>
          </p>
        </div>
      </main>
    );
  }

  if (!allowedHost(host)) return <main>Open this workspace on localhost.</main>;
  const [quoteList, recordList, acct] = await Promise.all([
    quotes(),
    records(),
    account(),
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
    />
  );
}
