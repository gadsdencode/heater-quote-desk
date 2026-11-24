import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

// Prefer Node.js 22.14.0 locally, and accept any Node.js >= 22 (for Vercel / CI).
const preferred = "v22.14.0";
const require = createRequire(import.meta.url);
const [tool, ...args] = process.argv.slice(2);
const cli = {
  next: "next/dist/bin/next",
  playwright: "@playwright/test/cli",
  tsc: "typescript/bin/tsc",
}[tool];
if (!cli) throw new Error("Unknown project command: " + tool);

function versionOf(node) {
  if (!node || !existsSync(node)) return "";
  const result = spawnSync(node, ["-p", "process.version"], {
    encoding: "utf8",
  });
  return result.status === 0 ? (result.stdout || "").trim() : "";
}
function isSupported(version) {
  const major = Number(version.replace(/^v/, "").split(".")[0]);
  return Number.isFinite(major) && major >= 22;
}
const candidates = [
  process.env.npm_node_execpath,
  process.execPath,
  join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"),
  join(process.env.NVM_HOME || "", "v22.14.0", "node.exe"),
  join(process.env.APPDATA || "", "nvm", "v22.14.0", "node.exe"),
];
const node =
  candidates.find((candidate) => versionOf(candidate) === preferred) ||
  candidates.find((candidate) => isSupported(versionOf(candidate)));
if (!node) {
  console.error(
    "Quote Desk requires Node.js 22 or newer (preferred: " +
      preferred +
      "). Install Node.js 22, then run this command again.",
  );
  process.exit(1);
}
const chosenVersion = versionOf(node);
if (versionOf(process.execPath) !== chosenVersion)
  console.error("Using Node.js " + chosenVersion + " (" + node + ").");
const child = spawn(node, [require.resolve(cli), ...args], {
  stdio: "inherit",
  env: {
    ...process.env,
    PATH: dirname(node) + delimiter + (process.env.PATH || ""),
    npm_node_execpath: node,
  },
});
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
