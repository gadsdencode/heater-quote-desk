import { headers } from "next/headers";
import { modelServer } from "@/lib/model-server";
import { quotes, records } from "@/lib/store";
import { account, outlookConfigured } from "@/lib/outlook";
import { WorkspaceView } from "@/components/workspace";
export const dynamic = "force-dynamic";
export default async function Home() {
  const host = (await headers()).get("host") || "";
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host))
    return <main>Open this workspace on localhost.</main>;
  return (
    <WorkspaceView
      initial={{
        quotes: quotes(),
        records: records(),
        ai: Boolean(modelServer()),
        outlook: outlookConfigured(),
        account: Boolean(await account()),
      }}
    />
  );
}
