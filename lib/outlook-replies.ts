import type { Quote, Reply } from "./domain";

export type GraphMail = {
  id: string;
  subject?: string;
  body?: { content?: string };
  uniqueBody?: { content?: string };
  from?: { emailAddress?: { name?: string; address?: string } };
  conversationId?: string;
  receivedDateTime: string;
  isDraft?: boolean;
};

export function threadRepliesQuery(conversationId: string): string {
  const filter =
    "conversationId eq '" +
    String(conversationId).replaceAll("'", "''") +
    "'";
  return (
    "messages?$top=100&$filter=" +
    encodeURIComponent(filter) +
    "&$select=id,from,body,uniqueBody,receivedDateTime,isDraft"
  );
}

export function extractThreadReplies(
  q: Pick<Quote, "sourceId" | "email">,
  originalReceivedDateTime: string,
  msgs: GraphMail[],
): Reply[] {
  return msgs
    .filter(
      (m) =>
        m.id !== q.sourceId &&
        !m.isDraft &&
        m.receivedDateTime > originalReceivedDateTime &&
        m.from?.emailAddress?.address?.toLowerCase() === q.email.toLowerCase(),
    )
    .sort((a, b) => a.receivedDateTime.localeCompare(b.receivedDateTime))
    .map((m) => {
      const text = (m.body?.content ?? "").slice(0, 16000);
      const unique = m.uniqueBody?.content?.trim();
      return {
        id: m.id,
        text,
        ...(unique ? { authoredText: unique.slice(0, 16000) } : {}),
      };
    });
}

export async function fetchThreadReplies(
  q: Pick<Quote, "sourceId" | "conversationId" | "email">,
  callGraph: (path: string) => Promise<unknown>,
): Promise<Reply[]> {
  const original = (await callGraph(
    "messages/" + encodeURIComponent(q.sourceId!) + "?$select=receivedDateTime",
  )) as { receivedDateTime: string };
  const result = (await callGraph(threadRepliesQuery(q.conversationId!))) as {
    value?: GraphMail[];
  };
  return extractThreadReplies(q, original.receivedDateTime, result.value ?? []);
}
