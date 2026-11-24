import "server-only";
import { join } from "node:path";
import { PDFParse } from "pdf-parse";
import { createWorker } from "tesseract.js";
import { Problem } from "./store";

async function readImage(bytes: Uint8Array) {
  const worker = await createWorker("eng", 1, {
    langPath: join(
      process.cwd(),
      "node_modules",
      "@tesseract.js-data",
      "eng",
      "4.0.0",
    ),
    cacheMethod: "none",
  });
  try {
    const { data } = await worker.recognize(Buffer.from(bytes));
    return data.text.trim();
  } finally {
    await worker.terminate();
  }
}

export async function readSourceText(source: {
  mime: string;
  bytes: Buffer;
  name: string;
}) {
  try {
    if (source.mime !== "application/pdf") return await readImage(source.bytes);
    const pdf = new PDFParse({ data: Uint8Array.from(source.bytes) });
    try {
      const document = await pdf.getText();
      const pages: string[] = [];
      for (const page of document.pages) {
        let text = page.text.trim();
        if (text.length < 35) {
          const rendered = await pdf.getScreenshot({
            partial: [page.num],
            desiredWidth: 1700,
            imageDataUrl: false,
          });
          text = (await readImage(rendered.pages[0].data)) || text;
        }
        if (text) pages.push(text);
      }
      return pages.join("\n\n");
    } finally {
      await pdf.destroy();
    }
  } catch {
    throw new Problem(
      "Could not read " +
        source.name +
        ". Review its original and enter its details manually.",
      422,
    );
  }
}
