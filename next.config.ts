import type { NextConfig } from "next";
const config: NextConfig = {
  devIndicators: false,
  serverExternalPackages: [
    "@copilotkit/runtime",
    "@azure/msal-node",
    "pdf-parse",
    "tesseract.js",
  ],
  turbopack: { root: process.cwd() },
  outputFileTracingRoot: process.cwd(),
};
export default config;
