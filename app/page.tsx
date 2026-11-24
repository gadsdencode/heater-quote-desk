import { headers } from "next/headers";
import { allowedHost } from "@/lib/http";
import { modelLabel, modelServer } from "@/lib/model-server";
import { quotes, records } from "@/lib/store";
import { account, outlookConfigured } from "@/lib/outlook";
import { WorkspaceView } from "@/components/workspace";
export const dynamic = "force-dynamic";
export default async function Home() {
  const host = (await headers()).get("host") || "";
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
