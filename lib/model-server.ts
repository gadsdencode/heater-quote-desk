import "server-only";
import { isHostedSandboxPreview } from "./sandbox/access";
import { Problem } from "./store";

export function modelServer() {
  // Disable live AI calls inside the hosted simulation-only demo preview.
  if (isHostedSandboxPreview()) return null;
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
  return {
    baseURL: url.href.replace(/\/+$/, ""),
    model,
    // The SDK requires a string even when a private inference server accepts anonymous requests.
    apiKey: process.env.QUOTE_LLM_API_KEY?.trim() || "local-inference",
  };
}

export function modelLabel() {
  const config = modelServer();
  if (!config) return null;
  if (config.baseURL === "https://icdu-api.uterpi.com/v1")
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
