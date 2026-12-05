import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { SandboxOwnerOrders } from "@/components/sandbox-owner-orders";
import { BrandMark } from "@/components/shared/quote-ui";
import { Button } from "@/components/ui/button";
import { allowedHost } from "@/lib/http";
import { checkOwnerPageAccess } from "@/lib/owner-auth";
import {
  SANDBOX_COOKIE,
  assertSandboxHost,
  assertSandboxIsolated,
  sandboxEnabled,
  sandboxTokenOk,
} from "@/lib/sandbox/access";
import { ownerPurchaseOrders } from "@/lib/sandbox/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Demo Orders | Heaters & Controls Owner Desk",
  robots: { index: false, follow: false },
};

function OwnerOrdersGate({
  title,
  message,
  locked = false,
  signInHref,
}: {
  title: string;
  message: string;
  locked?: boolean;
  signInHref?: string;
}) {
  return (
    <div className="app">
      <header className="appbar">
        <Link href="/" className="brand" style={{ textDecoration: "none" }}>
          <BrandMark header />
          <span>
            Quote Desk<small>Heaters &amp; Controls Co.</small>
          </span>
        </Link>
      </header>
      <main className="shell" data-sandbox-locked={locked ? "true" : undefined}>
        <section className="owner-gate-card card" role="alert">
          <h1>{title}</h1>
          <p>{message}</p>
          {signInHref ? (
            <div className="dialog-actions" style={{ marginTop: "14px" }}>
              <Button asChild>
                <Link href={signInHref}>Sign in</Link>
              </Button>
              <Link className="rfq-inline-link" href="/">
                Back to quote request
              </Link>
            </div>
          ) : null}
        </section>
      </main>
    </div>
  );
}

export default async function SandboxOrdersPage() {
  if (!sandboxEnabled()) notFound();
  const host = (await headers()).get("host");
  try {
    assertSandboxIsolated();
    assertSandboxHost(host);
  } catch {
    return (
      <OwnerOrdersGate
        title="Sandbox unavailable"
        message="This demo only runs on an isolated local database and a private network address."
      />
    );
  }
  if (!sandboxTokenOk((await cookies()).get(SANDBOX_COOKIE)?.value)) {
    return (
      <OwnerOrdersGate
        title="Sandbox locked"
        message="Open the private entry link before viewing demo orders."
        locked
      />
    );
  }
  const access = await checkOwnerPageAccess();
  if (!access.allowed) {
    return (
      <OwnerOrdersGate
        title="Owner access required"
        message="Test purchase orders are visible to the quoting owner only."
        signInHref="/sign-in?next=%2Fowner"
      />
    );
  }
  if (host && !allowedHost(host)) {
    return (
      <OwnerOrdersGate
        title="Unsupported address"
        message="Open this workspace from its own address."
      />
    );
  }
  const orders = await ownerPurchaseOrders();
  return (
    <div className="app">
      <header className="appbar">
        <Link href="/owner" className="brand" style={{ textDecoration: "none" }}>
          <BrandMark header />
          <span>
            Quote Desk<small>Heaters &amp; Controls Co.</small>
          </span>
        </Link>
        <div className="bar-right">
          <Button asChild size="sm" variant="outline">
            <Link href="/owner">
              <ArrowLeft size={14} />
              Back to Owner desk
            </Link>
          </Button>
        </div>
      </header>
      <div className="demo-mode-strip" data-demo-mode-banner="true" role="status">
        <span className="demo-mode-pill">Demo mode</span>
        <span>
          Local sandbox outbox — TEST purchase orders are recorded locally and never sent to MPI.
        </span>
      </div>
      <main className="shell">
        <SandboxOwnerOrders initialOrders={orders} />
      </main>
    </div>
  );
}
