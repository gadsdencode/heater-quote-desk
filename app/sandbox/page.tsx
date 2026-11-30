import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SandboxDesk } from "@/components/sandbox-desk";
import { BrandMark } from "@/components/shared/quote-ui";
import { getOptionalServerAuthUser } from "@/lib/auth";
import { isPublicIntakeOnly } from "@/lib/owner-auth";
import {
  SANDBOX_COOKIE,
  assertSandboxHost,
  assertSandboxIsolated,
  sandboxEnabled,
  sandboxTokenOk,
} from "@/lib/sandbox/access";
import { buyerCatalogView, type BuyerCatalogItem } from "@/lib/sandbox/catalog";
import { runtimeHoldSkus } from "@/lib/sandbox/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "MPI Demo Catalog | Heaters & Controls Company",
  robots: { index: false, follow: false },
};

function SandboxLockedShell({
  title,
  message,
  locked = false,
}: {
  title: string;
  message: string;
  locked?: boolean;
}) {
  return (
    <div className="app">
      <header className="appbar">
        <Link href="/" className="brand" style={{ textDecoration: "none" }}>
          <BrandMark header />
          <span>
            Heaters &amp; Controls Co.<small>MPI demo catalog</small>
          </span>
        </Link>
      </header>
      <main className="shell" data-sandbox-locked={locked ? "true" : undefined}>
        <section className="owner-gate-card card">
          <h1>{title}</h1>
          <p>{message}</p>
          <p style={{ marginTop: "14px" }}>
            <Link className="rfq-inline-link" href="/">
              Back to request a quote
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}

export default async function SandboxPage() {
  if (!sandboxEnabled()) notFound();
  try {
    assertSandboxIsolated();
    assertSandboxHost((await headers()).get("host"));
  } catch {
    return (
      <SandboxLockedShell
        title="Sandbox unavailable"
        message="This demo only runs on an isolated local database and a private network address."
      />
    );
  }
  if (!sandboxTokenOk((await cookies()).get(SANDBOX_COOKIE)?.value)) {
    return (
      <SandboxLockedShell
        title="Sandbox locked"
        message="Open the private entry link from the computer running this demo."
        locked
      />
    );
  }

  let items: BuyerCatalogItem[] = [];
  let catalogError = "";
  try {
    const holds = await runtimeHoldSkus();
    items = buyerCatalogView(holds).items;
  } catch {
    catalogError = "Catalog verification is unavailable right now. Please try again or request a quote.";
  }

  let authUser = null;
  try {
    authUser = await getOptionalServerAuthUser();
  } catch {
    // Allow guest catalog browsing if auth check throws transiently.
  }

  return (
    <SandboxDesk
      initialItems={items}
      initialCatalogError={catalogError}
      initialUser={authUser}
      publicIntakeOnly={isPublicIntakeOnly()}
    />
  );
}
