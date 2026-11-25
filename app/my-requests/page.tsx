import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerAuthUser } from "@/lib/auth";
import { listCustomerSavedRequests } from "@/lib/customer-history";
import { isVerifiedCustomer, isVerifiedOwner, isPublicIntakeOnly } from "@/lib/owner-auth";
import { MyRequestsListView } from "@/components/my-requests";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "My Requests | Heaters & Controls Quote Desk",
};

export default async function MyRequestsPage() {
  const user = await getServerAuthUser();
  if (!user) {
    redirect("/sign-in?next=%2Fmy-requests");
  }
  if (isVerifiedOwner(user) && !isPublicIntakeOnly()) {
    redirect("/owner");
  }
  if (!isVerifiedCustomer(user)) {
    redirect("/sign-in");
  }

  const requests = await listCustomerSavedRequests(user.id);
  return <MyRequestsListView user={user} requests={requests} />;
}
