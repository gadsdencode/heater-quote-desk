import { z } from "zod";
import { modelLabel, modelServer } from "@/lib/model-server";
import { randomUUID } from "node:crypto";
import {
  account,
  inbox,
  outlookConfigured,
  prepareDraft,
  readMail,
  threadReplies,
} from "@/lib/outlook";
import {
  addQuote,
  addRecord,
  file,
  getQuote,
  Problem,
  quotes,
  records,
  save,
  saveFile,
} from "@/lib/store";
import {
  clarificationText,
  confirmationDecision,
  inputFields,
  matchesFor,
  recordFields,
  summaryText,
  unitSuggestion,
  type Attachment,
} from "@/lib/domain";
import { failure } from "@/lib/http";
import { ownerGuard } from "@/lib/owner-auth";
import { quotePDF } from "@/lib/pdf";
import { extract } from "@/lib/extract";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    await ownerGuard(req);
    const u = new URL(req.url);
    if (u.searchParams.get("view") === "inbox")
      return Response.json(await inbox());
    const [quoteList, recordList, acct] = await Promise.all([
      quotes(),
      records(),
      account(),
    ]);
    return Response.json({
      quotes: quoteList,
      records: recordList,
      ai: Boolean(modelServer()),
      modelLabel: modelLabel(),
      outlook: outlookConfigured(),
      account: Boolean(acct),
    });
  } catch (e) {
    return failure(e);
  }
}
const cents = z.number().int().min(1).max(100000000);
const ids = z.array(z.string().uuid()).max(12);
const locksGlobal = globalThis as typeof globalThis & {
  quoteLocks?: Set<string>;
};
const locks = (locksGlobal.quoteLocks ??= new Set());
async function attachment(id: string): Promise<Attachment> {
  const f = await file(id);
  return { name: f.name, mime: f.mime, url: "/api/files/" + id };
}
export async function POST(req: Request) {
  try {
    await ownerGuard(req);
    if (req.headers.get("content-type")?.startsWith("multipart/form-data")) {
      const form = await req.formData(),
        f = form.get("file");
      if (
        !(f instanceof File) ||
        !f.size ||
        f.size > 8 * 1024 * 1024 ||
        !["application/pdf", "image/png", "image/jpeg", "image/webp"].includes(
          f.type,
        )
      )
        throw new Problem("Choose a JPG, PNG, WebP or PDF up to 8 MB.");
      return Response.json(
        await saveFile(
          f.name.slice(0, 255),
          f.type,
          new Uint8Array(await f.arrayBuffer()),
        ),
      );
    }
    const b = await req.json();
    if (b.action === "extract")
      return Response.json(
        await extract(z.string().max(24000).parse(b.notes), ids.parse(b.files)),
      );
    if (b.action === "read-mail") {
      const { m, files } = await readMail(
        z.string().min(1).max(2048).parse(b.id),
      );
      return Response.json({
        title: m.subject,
        customer: m.from.emailAddress.name,
        email: m.from.emailAddress.address,
        notes: m.body.content.slice(0, 24000),
        sourceId: m.id,
        conversationId: m.conversationId,
        files,
      });
    }
    if (b.action === "sample") {
      const seed = (await quotes()).find((q) => q.sample)!;
      return Response.json(
        await addQuote({
          title: seed.title,
          customer: seed.customer,
          email: seed.email,
          notes: seed.notes,
          quantity: 2,
          channel: "Outlook",
          files: seed.files,
          sample: true,
          sourceId: "sample-request",
        }),
      );
    }
    if (b.action === "create") {
      const v = inputFields.parse(b);
      const channel = z.enum(["Phone", "Outlook"]).parse(b.channel);
      const mailbox = (await account()) || undefined;
      if (channel === "Outlook" && (!b.sourceId || !mailbox))
        throw new Problem("Select a message from the connected inbox.");
      const existing =
        b.sourceId &&
        (await quotes()).find(
          (q) => q.sourceId === b.sourceId && q.mailbox === mailbox,
        );
      return Response.json(
        existing ||
          (await addQuote({
            ...v,
            channel,
            files: await Promise.all(ids.parse(b.files).map(attachment)),
            sample: false,
            mailbox,
            sourceId:
              channel === "Outlook"
                ? z.string().max(2048).parse(b.sourceId)
                : undefined,
            conversationId:
              channel === "Outlook"
                ? z.string().max(2048).parse(b.conversationId)
                : undefined,
          })),
      );
    }
    if (b.action === "record") {
      const fields = recordFields.parse(b),
        original = await attachment(z.string().uuid().parse(b.file));
      const exists = (await records()).find(
        (r) => r.original.url === original.url,
      );
      return Response.json(
        exists ||
          (await addRecord({
            ...fields,
            id: randomUUID(),
            sample: false,
            original,
          })),
      );
    }
    const q = await getQuote(z.string().uuid().parse(b.id)),
      rev = z.number().int().parse(b.rev);
    if (q.rev !== rev)
      throw new Problem(
        "This quote changed. Refresh and review it again.",
        409,
      );
    if (locks.has(q.id))
      throw new Problem("An update is already in progress.", 409);
    locks.add(q.id);
    try {
      if (q.approved && b.action !== "deliver")
        throw new Problem("This quote has already been approved.", 409);
      const matches = matchesFor(q, await records());
      switch (b.action) {
        case "clarify": {
          if (q.confirmed)
            throw new Problem("This part is already confirmed.", 409);
          if (!q.clarification)
            q.clarification = await prepareDraft(
              q,
              "clarification",
              z
                .string()
                .trim()
                .min(1)
                .max(16000)
                .parse(b.body ?? clarificationText(q, matches)),
            );
          break;
        }
        case "reply": {
          if (!q.clarification)
            throw new Problem("Prepare a clarification first.");
          const explicit =
            typeof b.text === "string" && b.text.trim()
              ? z.string().trim().min(1).max(16000).parse(b.text)
              : "";
          const authored =
            q.sample && typeof b.authoredText === "string" && b.authoredText.trim()
              ? z.string().trim().min(1).max(16000).parse(b.authoredText)
              : undefined;
          if (explicit && !q.conversationId)
            q.replies.push({
              id: randomUUID(),
              text: explicit,
              ...(authored ? { authoredText: authored } : {}),
            });
          else if (q.sample)
            q.replies = [
              {
                id: "sample-reply",
                text: "It was the 6-inch heater for our molding press. Two please.",
              },
            ];
          else if (q.conversationId) q.replies = await threadReplies(q);
          else
            q.replies.push({
              id: randomUUID(),
              text: z.string().trim().min(1).max(16000).parse(b.text),
            });
          break;
        }
        case "resolve-evidence": {
          if (q.confirmed)
            throw new Problem("This part is already confirmed.", 409);
          const resolution = z
            .enum(["dismiss_ocr", "customer_correction"])
            .parse(b.resolution);
          const now = new Date().toISOString();
          if (resolution === "dismiss_ocr") {
            const evidenceId =
              typeof b.evidenceId === "string" && b.evidenceId.trim()
                ? b.evidenceId.trim()
                : undefined;
            const fileName =
              typeof b.fileName === "string" && b.fileName.trim()
                ? b.fileName.trim()
                : undefined;
            const reason =
              typeof b.note === "string" && b.note.trim()
                ? b.note.trim().slice(0, 400)
                : "Owner inspected original and dismissed misread OCR suggestion";
            if (!evidenceId && !fileName) {
              throw new Problem("Specify the OCR suggestion to dismiss.");
            }
            const items = q.partEvidence ?? [];
            let matchedCount = 0;
            q.partEvidence = items.map((item) => {
              if (item.kind !== "pending_ocr_suggestion" || item.resolution) {
                return item;
              }
              const hit =
                (evidenceId && item.id === evidenceId) ||
                (!evidenceId && fileName && item.fileName === fileName);
              if (!hit) return item;
              matchedCount += 1;
              return {
                ...item,
                resolution: {
                  status: "dismissed" as const,
                  reason,
                  resolvedAt: now,
                },
              };
            });
            if (matchedCount === 0) {
              throw new Problem(
                "That OCR suggestion was already resolved or not found.",
                409,
              );
            }
          } else {
            const text = z.string().trim().min(1).max(16000).parse(b.text);
            q.replies.push({
              id: randomUUID(),
              text,
            });
            // Re-evaluate with the newly recorded customer correction; if it
            // explicitly resolves a single part, mark pending OCR suggestions as superseded.
            const updatedDecision = confirmationDecision(q, matches);
            if (updatedDecision.resolvedPart && !updatedDecision.conflict) {
              q.partEvidence = (q.partEvidence ?? []).map((item) =>
                item.kind === "pending_ocr_suggestion" && !item.resolution
                  ? {
                      ...item,
                      resolution: {
                        status: "superseded" as const,
                        reason: "Superseded by recorded customer correction",
                        resolvedAt: now,
                      },
                    }
                  : item,
              );
            }
          }
          break;
        }
        case "confirm": {
          if (q.confirmed) throw new Problem("Part already confirmed.", 409);
          if (q.clarification && !q.replies.length)
            throw new Problem("Record the customer’s reply first.", 409);
          const decision = confirmationDecision(q, matches);
          if (
            decision.conflict ||
            decision.needsClarification ||
            !decision.eligibleMatchIds.length
          )
            throw new Problem(
              decision.reason ||
                "Resolve the ambiguous match with the customer first.",
              409,
            );
          const m = matches.find((r) => r.id === b.match);
          if (!m) throw new Problem("Select a current source-backed match.");
          if (!decision.eligibleMatchIds.includes(m.id))
            throw new Problem(
              "Customer evidence identifies " +
                decision.resolvedPart +
                ", not " +
                m.part +
                ". Review the customer’s latest reply before confirming.",
              409,
            );
          q.confirmed = m;
          break;
        }
        case "cost": {
          if (!q.confirmed) throw new Problem("Confirm the part first.", 409);
          q.costCents = cents.parse(b.costCents);
          q.markup = z.number().min(0).max(1000).parse(b.markup);
          q.priceCents = unitSuggestion(q.costCents, q.markup);
          break;
        }
        case "approve": {
          if (!q.confirmed || q.costCents === null)
            throw new Problem("Confirm the part and current cost first.", 409);
          q.priceCents = cents.parse(b.priceCents);
          q.approved = new Date().toISOString();
          break;
        }
        case "deliver": {
          if (!q.approved) throw new Problem("Approve the quote first.", 409);
          if (!q.delivery)
            q.delivery = await prepareDraft(
              q,
              "quote",
              summaryText(q),
              await quotePDF(q),
            );
          break;
        }
        default:
          throw new Problem("Unknown quote action.");
      }
      return Response.json(await save(q, rev));
    } finally {
      locks.delete(q.id);
    }
  } catch (e) {
    return failure(e);
  }
}
