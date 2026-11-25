import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getServerAuthUser } from "@/lib/auth";
import { getCustomerSavedRequestDetail } from "@/lib/customer-history";
import { isVerifiedCustomer } from "@/lib/owner-auth";
import { MyRequestDetailView } from "@/components/my-requests";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Saved Request | Heaters & Controls Quote Desk",
};

const uuidSchema = z.string().uuid();

export default async function MyRequestDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await getServerAuthUser();
  if (!user) {
    redirect(`/sign-in?next=${encodeURIComponent(`/my-requests/${id}`)}`);
  }
  if (!isVerifiedCustomer(user)) {
    redirect("/sign-in");
  }

  const parsedId = uuidSchema.safeParse(id);
  const request = parsedId.success
    ? await getCustomerSavedRequestDetail(user.id, parsedId.data)
    : null;

  if (!request) {
    return (
      <main className="shell">
        <div className="owner-gate-card card" role="alert">
          <h1>Request not found</h1>
          <p>
            That quote request is not linked to your account or does not exist.
          </p>
          <p style={{ marginTop: "12px" }}>
            <Link className="primarylink" href="/my-requests">
              Back to My requests
            </Link>
          </p>
        </div>
      </main>
    );
  }

  return <MyRequestDetailView user={user} request={request} />;
}
