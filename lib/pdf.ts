import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { money, quoteNo, type Quote } from "./domain";
import { Problem } from "./store";
export async function quotePDF(q: Quote) {
  if (!q.approved || !q.confirmed || q.priceCents === null)
    throw new Problem("Approve the quote before exporting.", 409);
  const doc = await PDFDocument.create(),
    page = doc.addPage([612, 792]);
  const regular = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.09, 0.17, 0.16),
    muted = rgb(0.3, 0.36, 0.35),
    green = rgb(0.06, 0.2, 0.16),
    orange = rgb(0.95, 0.38, 0.18);
  const clean = (v: string) =>
    v
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\x20-\x7e\u00a0-\u00ff]/g, " ");
  function line(
    v: string,
    x: number,
    y: number,
    size = 11,
    strong = false,
    color = ink,
  ) {
    page.drawText(clean(v), {
      x,
      y,
      size,
      font: strong ? bold : regular,
      color,
    });
  }
  function wrap(
    v: string,
    x: number,
    y: number,
    width: number,
    size = 11,
    strong = false,
  ) {
    let s = "";
    const f = strong ? bold : regular;
    for (const c of clean(v)) {
      if (f.widthOfTextAtSize(s + c, size) > width) {
        line(s, x, y, size, strong);
        y -= size + 5;
        s = "";
      }
      s += c;
    }
    if (s) line(s, x, y, size, strong);
    return y - size - 5;
  }
  page.drawRectangle({ x: 0, y: 680, width: 612, height: 112, color: green });
  let headerTextX = 40;
  try {
    const logoBytes = await readFile(
      join(process.cwd(), "public", "images", "hcc-logo.jpg"),
    );
    const logoImage = await doc.embedJpg(logoBytes);
    const boxSize = 68;
    const pad = 4;
    const inner = boxSize - pad * 2;
    const scale = Math.min(inner / logoImage.width, inner / logoImage.height);
    const drawW = logoImage.width * scale;
    const drawH = logoImage.height * scale;
    const boxX = 40;
    const boxY = 702;
    page.drawRectangle({
      x: boxX,
      y: boxY,
      width: boxSize,
      height: boxSize,
      color: rgb(1, 1, 1),
    });
    page.drawImage(logoImage, {
      x: boxX + (boxSize - drawW) / 2,
      y: boxY + (boxSize - drawH) / 2,
      width: drawW,
      height: drawH,
    });
    headerTextX = boxX + boxSize + 14;
  } catch {
    page.drawRectangle({ x: 40, y: 746, width: 25, height: 4, color: orange });
  }
  line("HEATERS & CONTROLS COMPANY", headerTextX, 728, 17, true, rgb(1, 1, 1));
  line("EST. 1984", headerTextX, 711, 9, true, rgb(0.88, 0.85, 0.72));
  line("QUOTATION", 458, 728, 15, true, rgb(1, 1, 1));
  line(quoteNo(q), 40, 624, 31, true);
  line("Issued " + q.approved.slice(0, 10), 410, 630);
  line("PREPARED FOR", 40, 571, 9, true, muted);
  let y = wrap(q.customer, 40, 548, 510, 15, true);
  y = wrap(q.email, 40, y - 4, 510);
  y -= 36;
  line("DESCRIPTION", 40, y, 9, true, muted);
  line("QTY", 349, y, 9, true, muted);
  line("UNIT PRICE", 405, y, 9, true, muted);
  line("AMOUNT", 508, y, 9, true, muted);
  page.drawLine({
    start: { x: 40, y: y - 12 },
    end: { x: 572, y: y - 12 },
    thickness: 1,
    color: green,
  });
  y -= 35;
  line(String(q.quantity), 349, y);
  line(money(q.priceCents), 405, y);
  line(money(q.priceCents * q.quantity), 508, y);
  y = wrap(q.confirmed.description, 40, y, 285, 12, true);
  y = wrap(q.confirmed.part, 40, y - 4, 285);
  y = wrap(q.confirmed.specs, 40, y - 4, 285, 10);
  y -= 28;
  page.drawRectangle({
    x: 40,
    y: y - 12,
    width: 532,
    height: 42,
    color: rgb(0.93, 0.95, 0.93),
  });
  line("QUOTED TOTAL", 54, y + 4, 10, true);
  line(money(q.priceCents * q.quantity), 420, y, 17, true);
  line("Heaters & Controls Company", 40, 63, 10, true);
  line("Leominster, Massachusetts", 40, 46, 10, false, muted);
  if (q.sample) line("SAMPLE QUOTE", 470, 46, 9, true, muted);
  doc.setTitle(quoteNo(q) + " · Heaters & Controls Company");
  return doc.save();
}
