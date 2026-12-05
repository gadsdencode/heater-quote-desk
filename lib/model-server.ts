import "server-only";
import { isHostedSandboxPreview } from "./sandbox/access";
import { Problem } from "./store";

const ICDU_BASE_URL = "https://icdu-api.uterpi.com/v1";

export function modelServer() {
  const address = process.env.QUOTE_LLM_BASE_URL?.trim();
  const model = process.env.QUOTE_MODEL?.trim();
  if (!address || !model) return null;
  const url = URL.canParse(address) ? new URL(address) : null;
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  const baseURL = url.href.replace(/\/+$/, "");
  if (process.env.VERCEL === "1" && process.env.SANDBOX_MODE?.trim() === "1") {
    if (!isHostedSandboxPreview() || baseURL !== ICDU_BASE_URL) return null;
  }
  return {
    baseURL,
    model,
    // The SDK requires a string even when a private inference server accepts anonymous requests.
    apiKey: process.env.QUOTE_LLM_API_KEY?.trim() || "local-inference",
  };
}

export function modelLabel() {
  const config = modelServer();
  if (!config) return null;
  if (config.baseURL === ICDU_BASE_URL)
    return "ICDU · Mac mini (" + config.model + ")";
  const host = new URL(config.baseURL).host;
  if (/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host))
    return "Local model · " + config.model;
  return host + " · " + config.model;
}

export function requireModelServer() {
  const config = modelServer();
  if (!config)
    throw new Problem(
      "Configure the model server URL and model ID in .env.local, then restart Quote Desk.",
      503,
    );
  return config;
}
