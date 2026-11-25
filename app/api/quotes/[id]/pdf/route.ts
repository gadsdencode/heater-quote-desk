import { getQuote } from "@/lib/store";
import { failure } from "@/lib/http";
import { ownerGuard } from "@/lib/owner-auth";
import { quotePDF } from "@/lib/pdf";
import { quoteNo } from "@/lib/domain";
export async function GET(
  req: Request,
  c: { params: Promise<{ id: string }> },
) {
  try {
    await ownerGuard(req);
    const q = await getQuote((await c.params).id);
    return new Response(Buffer.from(await quotePDF(q)), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": "inline; filename=" + quoteNo(q) + ".pdf",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return failure(e);
  }
}
