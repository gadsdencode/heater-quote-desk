"use client";
import {
  CopilotKitProvider,
  CopilotChat,
  useAgentContext,
  useComponent,
  useFrontendTool,
  useHumanInTheLoop,
  useConfigureSuggestions,
} from "@copilotkit/react-core/v2";
import "@copilotkit/react-core/v2/styles.css";
import { z } from "zod";
import { useMemo, useState } from "react";
import { ExternalLink } from "lucide-react";
import {
  needsClarification,
  stateName,
  type Match,
  type Quote,
} from "@/lib/domain";
import { Button } from "./ui/button";
type Props = {
  q: Quote;
  matches: Match[];
  confirm: (id: string) => Promise<boolean>;
  open: (panel: "pricing" | "clarification" | "sources") => void;
};
function Agent({ q, matches, confirm, open }: Props) {
  const [error, setError] = useState("");
  const context = useMemo(
    () => ({
      quoteId: q.id,
      customer: q.customer,
      request: q.notes,
      reviewedIntakeDetails: q.evidence ?? null,
      quantity: q.quantity,
      state: stateName(q),
      replies: q.replies,
      confirmed: q.confirmed,
      confirmedCostCents: q.costCents,
      quotedUnitCents: q.priceCents,
      markupPercent: q.markup,
      candidates: matches,
    }),
    [q, matches],
  );
  useAgentContext({
    description:
      "Owner-reviewed quoting workspace. Prices use integer USD cents. Candidates are unconfirmed.",
    value: context,
  });
  useComponent(
    {
      name: "compare_parts",
      description:
        "Display the current evidence-backed product candidates and their original order or catalog sources.",
      parameters: z.object({}),
      render: () => (
        <div className="stack">
          {matches.length
            ? matches.map((m) => (
                <a
                  className="toolcard"
                  key={m.id}
                  href={m.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <b>{m.part}</b>
                  <span>{m.specs}</span>
                  <small>
                    {m.source} <ExternalLink size={12} />
                  </small>
                </a>
              ))
            : "No verified candidates found. Request a clearer nameplate or additional specifications."}
        </div>
      ),
    },
    [matches],
  );
  useFrontendTool(
    {
      name: "open_review",
      description: "Open the owner's requested quote review surface.",
      parameters: z.object({
        panel: z.enum(["pricing", "clarification", "sources"]),
      }),
      handler: async ({ panel }) => {
        open(panel);
        return { opened: panel };
      },
    },
    [open],
  );
  useHumanInTheLoop(
    {
      name: "review_part",
      description:
        "Ask the owner to confirm the one source-backed candidate identified by the latest reply. Use that candidate's exact matchId.",
      parameters: z.object({ matchId: z.string() }),
      render: ({ args, respond, status }) => {
        const m = matches.find((v) => v.id === args.matchId);
        return (
          <div className="toolcard">
            <b>{m?.part || "Review candidate"}</b>
            {m && (
              <a href={m.url} target="_blank" rel="noreferrer">
                {m.source}
              </a>
            )}
            <span>{m?.specs}</span>
            {respond && (
              <div className="actions">
                <Button
                  disabled={!m || needsClarification(q, matches)}
                  onClick={async () => {
                    if (m && (await confirm(m.id)))
                      await respond({ confirmed: m.part });
                  }}
                >
                  Confirm this part
                </Button>
                <Button
                  variant="outline"
                  onClick={() => respond({ cancelled: true })}
                >
                  Decline
                </Button>
              </div>
            )}
            {!respond && <small>{String(status)}</small>}
          </div>
        );
      },
    },
    [matches, confirm, q],
  );
  const replyNamesOnePart =
    q.replies.length > 0 && !q.confirmed && !needsClarification(q, matches);
  useConfigureSuggestions(
    {
      suggestions: [
        ...(replyNamesOnePart
          ? [
              {
                title: "Review the customer’s choice",
                message:
                  "Use review_part to show the owner a confirmation for the exact candidate supported by the customer’s latest reply.",
              },
            ]
          : []),
        {
          title: "Compare the matches",
          message: "Compare the candidate parts using their original sources.",
        },
        {
          title: "What is missing?",
          message:
            "What information is still needed before this quote can be approved?",
        },
      ],
      available: "always",
    },
    [replyNamesOnePart],
  );
  return (
    <div className="chat-surface">
      <CopilotChat
        threadId={q.id}
        labels={{
          chatInputPlaceholder: "Ask Quote Copilot about this quote…",
          welcomeMessageText:
            "Ask about this quote, compare prior orders, or confirm the customer’s part.",
        }}
        onError={() =>
          setError(
            "The model server could not complete this request. Check its connection, loaded model and tool-calling support, then retry.",
          )
        }
      />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
export default function Copilot(props: Props) {
  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
      <Agent {...props} />
    </CopilotKitProvider>
  );
}
