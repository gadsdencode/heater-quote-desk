import { file } from "@/lib/store";
import { failure } from "@/lib/http";
import { ownerGuard } from "@/lib/owner-auth";
export async function GET(
  req: Request,
  c: { params: Promise<{ id: string }> },
) {
  try {
    await ownerGuard(req);
    const f = await file((await c.params).id);
    return new Response(new Uint8Array(f.bytes), {
      headers: {
        "Content-Type": f.mime,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, no-store",
        "Content-Disposition":
          "inline; filename*=UTF-8''" + encodeURIComponent(f.name),
      },
    });
  } catch (e) {
    return failure(e);
  }
}
