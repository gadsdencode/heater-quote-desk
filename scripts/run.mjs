import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, delimiter } from "node:path";

// npm can place an ancestor project’s older Node binary ahead of the active runtime.
const node = process.env.npm_node_execpath || process.execPath;
const require = createRequire(import.meta.url);
const [tool, ...args] = process.argv.slice(2);
const cli = { next: "next/dist/bin/next", playwright: "@playwright/test/cli" }[
  tool
];
if (!cli) throw new Error("Unknown project command: " + tool);
const child = spawn(node, [require.resolve(cli), ...args], {
  stdio: "inherit",
  env: { ...process.env, PATH: dirname(node) + delimiter + process.env.PATH },
});
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
