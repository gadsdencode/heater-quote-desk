import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { signInAsOwner, signInOwnerApi } from "./helpers/auth";

test("hosted extraction routes include the runtime PDF and English OCR assets", () => {
  for (const route of ["desk", "public/rfq/extract", "public/rfq/copilot/[[...slug]]"]) {
    const trace = join(".next/server/app/api", route, "route.js.nft.json");
    const traced: string[] = JSON.parse(readFileSync(trace, "utf8")).files;
    const files = traced.map((file) => file.replaceAll("\\", "/"));
    for (const asset of [
      "pdf-parse/dist/worker/pdf.worker.mjs",
      "@tesseract.js-data/eng/4.0.0/eng.traineddata.gz",
      "tesseract-core.wasm",
      "tesseract-core-simd.wasm",
      "tesseract-core-relaxedsimd.wasm",
      "tesseract-core-lstm.wasm",
      "tesseract-core-simd-lstm.wasm",
      "tesseract-core-relaxedsimd-lstm.wasm",
    ]) {
      expect(files.some((file) => file.endsWith("/" + asset)), route + " requires " + asset).toBe(true);
    }
  }
});

test("review a batch beside each original and save corrected fields", async ({
  page,
  request,
}) => {
  await signInOwnerApi(request);
  await signInAsOwner(page);
  await page
    .getByRole("button", { name: "Source library", exact: true })
    .click();
  await page.getByRole("button", { name: "Import records" }).click();
  await page
    .locator("input[type=file]")
    .setInputFiles(
      ["NLM-1041.pdf", "NLM-1086.pdf"].map((f) =>
        join(process.cwd(), "public", "samples", f),
      ),
    );
  await expect(page.locator('iframe[title="Scanned original"]')).toBeVisible();
  for (const [i, part] of ["G4A87-L12", "G6A92-L12"].entries()) {
    if (!i) {
      await page
        .getByRole("button", { name: "Extract fields with AI" })
        .click();
      await expect(page.getByLabel("Part number", { exact: true })).toHaveValue(
        "G4A87-L12",
        { timeout: 45000 },
      );
      await expect(page.getByLabel("Customer", { exact: true })).toHaveValue(
        "Northline Molding",
      );
      await expect(page.getByLabel("Last quoted unit price ($)")).toHaveValue(
        "165.00",
      );
    }
    await page
      .getByLabel("Customer", { exact: true })
      .fill("Imported sample buyer");
    await page.getByLabel("Manufacturer", { exact: true }).fill("Watlow");
    await page.getByLabel("Part number", { exact: true }).fill(part);
    await page.getByLabel("Item description").fill("Cartridge heater");
    await page.getByLabel("Quote or order number").fill("Imported " + i);
    await page.getByLabel("Record date").fill("2025-11-06");
    await page.getByLabel("Last quoted unit price ($)").fill("165");
    await page.getByRole("button", { name: "Verify and save record" }).click();
    if (!i)
      await expect(page.getByLabel("Part number", { exact: true })).toHaveValue(
        "",
      );
  }
  await expect(page.getByText("Verified record saved.")).toBeVisible();
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page
    .getByPlaceholder("Search verified records…")
    .fill("Imported sample buyer");
  await expect(page.locator("a.listrow")).toHaveCount(2);
  const source = await page.locator("a.listrow").first().getAttribute("href");
  expect((await request.get(source!)).headers()["content-type"]).toBe(
    "application/pdf",
  );
});
