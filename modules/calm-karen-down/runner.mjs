import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const moduleRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(moduleRoot, "../..");
const bulletinDir = path.join(repoRoot, "core", "bulletin-mcp");
const bulletinUrl = process.env.BULLETIN_MCP_URL ?? "http://127.0.0.1:3000";

const mcpProc = spawn("npm", ["--prefix", bulletinDir, "start"], {
  stdio: "inherit",
  env: {
    ...process.env,
    WEB_PORTAL_PORT: process.env.PORT ?? "3004",
  },
});

async function waitForHealth(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for core bulletin-mcp at ${url}/health`);
}

await waitForHealth(bulletinUrl);

const orchProc = spawn("npm", ["--prefix", path.join(moduleRoot, "orchestrator"), "start"], {
  stdio: "inherit",
  env: {
    ...process.env,
    BULLETIN_MCP_URL: bulletinUrl,
  },
});

function shutdown(signal) {
  mcpProc.kill(signal);
  orchProc.kill(signal);
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

mcpProc.on("exit", (code) => {
  if (code && code !== 0) {
    orchProc.kill("SIGTERM");
    process.exit(code);
  }
});

orchProc.on("exit", (code) => {
  if (code && code !== 0) {
    mcpProc.kill("SIGTERM");
    process.exit(code);
  }
});
