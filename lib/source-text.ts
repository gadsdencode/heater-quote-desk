import "server-only";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Problem } from "./store";

function ensurePdfDomPolyfills() {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.DOMMatrix === "undefined") {
    class MinimalDOMMatrix {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
      constructor(init?: number[] | string) {
        if (Array.isArray(init) && init.length >= 6) {
          [this.a, this.b, this.c, this.d, this.e, this.f] = init;
        }
      }
      multiplySelf() {
        return this;
      }
      preMultiplySelf() {
        return this;
      }
      translate(tx = 0, ty = 0) {
        const m = new MinimalDOMMatrix([
          this.a,
          this.b,
          this.c,
          this.d,
          this.e + tx,
          this.f + ty,
        ]);
        return m;
      }
      scale(sx = 1, sy = sx) {
        return new MinimalDOMMatrix([
          this.a * sx,
          this.b * sx,
          this.c * sy,
          this.d * sy,
          this.e,
          this.f,
        ]);
      }
      invertSelf() {
        return this;
      }
    }
    g.DOMMatrix = MinimalDOMMatrix;
  }
  if (typeof g.Path2D === "undefined") {
    g.Path2D = class MinimalPath2D {};
  }
  if (typeof g.ImageData === "undefined") {
    g.ImageData = class MinimalImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    };
  }
}

async function readImage(bytes: Uint8Array) {
  const { createWorker } = await import("tesseract.js");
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
    ensurePdfDomPolyfills();
    const { PDFParse } = await import("pdf-parse");
    PDFParse.setWorker(pathToFileURL(join(
      process.cwd(), "node_modules", "pdf-parse", "dist", "worker", "pdf.worker.mjs",
    )).href);
    const pdf = new PDFParse({ data: Uint8Array.from(source.bytes) });
    try {
      const document = await pdf.getText();
      const pages: string[] = [];
      for (const page of document.pages) {
        let text = page.text.trim();
        if (text.length < 35) {
          try {
            const rendered = await pdf.getScreenshot({
              partial: [page.num],
              desiredWidth: 1700,
              imageDataUrl: false,
            });
            text = (await readImage(rendered.pages[0].data)) || text;
          } catch {
            // Canvas rendering unavailable on serverless; keep extracted PDF text.
          }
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
