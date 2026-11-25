import type { NextConfig } from "next";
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
};
export default config;
