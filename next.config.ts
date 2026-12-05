import type { NextConfig } from "next";
// PDF.js and Tesseract open these assets at runtime, outside Next's import trace.
const extractionAssets = [
  "./node_modules/pdf-parse/dist/worker/pdf.worker.mjs",
  "./node_modules/@tesseract.js-data/eng/4.0.0/eng.traineddata.gz",
  "./node_modules/tesseract.js-core/*-lstm.wasm",
];
const config: NextConfig = {
  devIndicators: false,
  serverExternalPackages: [
    "@copilotkit/runtime",
    "@azure/msal-node",
    "better-auth",
    "kysely",
    "nodemailer",
    "pdf-parse",
    "pg",
    "tesseract.js",
  ],
  turbopack: { root: process.cwd() },
  outputFileTracingRoot: process.cwd(),
  outputFileTracingIncludes: {
    "/api/desk": extractionAssets,
    "/api/public/rfq/extract": extractionAssets,
    "/api/public/rfq/copilot/**": extractionAssets,
  },
};
export default config;
