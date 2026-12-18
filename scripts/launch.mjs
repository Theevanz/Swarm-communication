import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bulletinDir = path.join(repoRoot, "core", "bulletin-mcp");
const bulletinUrl = process.env.BULLETIN_MCP_URL ?? "http://127.0.0.1:3000";

const rawArgs = process.argv.slice(2).map((a) => a.trim().toLowerCase()).filter(Boolean);

if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
  console.log(`Usage: node scripts/launch.mjs [targets...]

Targets:
  core        Boot only Core bulletin-mcp (:3000) [default]
  karen       Boot Core (:3000) + Calm Karen Down Portal (:3004)
  minecraft   Boot Core (:3000) + Minecraft MCP (:3001)
  graph       Boot Core (:3000) + Graph Information Spread MCP & Portal (:3002)
  all         Boot Core (:3000) + all cartridges (:3001, :3002, :3004)

Examples:
  npm start
  npm run start:karen
  npm run start:minecraft
  node scripts/launch.mjs karen minecraft`);
  process.exit(0);
}

const VALID = new Set(["core", "karen", "minecraft", "graph", "all"]);
for (const arg of rawArgs) {
  if (!VALID.has(arg)) {
    console.error(`Unknown target "${arg}". Run with --help to see valid targets.`);
    process.exit(1);
  }
}

const enableAll = rawArgs.includes("all");
const enableKaren = enableAll || rawArgs.includes("karen");
const enableMinecraft = enableAll || rawArgs.includes("minecraft");
const enableGraph = enableAll || rawArgs.includes("graph");

const children = [];
let shuttingDown = false;

function shutdown(signal = "SIGTERM", exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    try {
      child.kill(signal);
    } catch {
      // Ignore already exited processes
    }
  }
  setTimeout(() => process.exit(exitCode), 250).unref();
}

process.on("SIGINT", () => shutdown("SIGINT", 0));
process.on("SIGTERM", () => shutdown("SIGTERM", 0));

function spawnService(label, prefixDir, extraEnv = {}) {
  const proc = spawn("npm", ["--prefix", prefixDir, "start"], {
    stdio: "inherit",
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
  children.push(proc);
  proc.on("exit", (code) => {
    if (!shuttingDown && code && code !== 0) {
      console.error(`[launcher] ${label} exited with code ${code}; shutting down...`);
      shutdown("SIGTERM", code);
    }
  });
  return proc;
}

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

console.log("[launcher] Starting Core bulletin-mcp (:3000)...");
spawnService("core/bulletin-mcp", bulletinDir, {
  WEB_PORTAL_PORT: enableKaren ? process.env.PORT ?? "3004" : "",
});

await waitForHealth(bulletinUrl);

if (enableKaren) {
  console.log("[launcher] Starting Calm Karen Down cartridge (:3004)...");
  spawnService(
    "calm-karen-down/orchestrator",
    path.join(repoRoot, "modules", "calm-karen-down", "orchestrator"),
    { BULLETIN_MCP_URL: bulletinUrl }
  );
}

if (enableMinecraft) {
  console.log("[launcher] Starting Minecraft cartridge (:3001)...");
  spawnService(
    "minecraft/mcp-server",
    path.join(repoRoot, "modules", "minecraft", "mcp-server"),
    { BULLETIN_MCP_URL: bulletinUrl }
  );
}

if (enableGraph) {
  console.log("[launcher] Starting Graph Information Spread cartridge (:3002)...");
  spawnService(
    "graph-information-spread/mcp-server",
    path.join(repoRoot, "modules", "graph-information-spread", "mcp-server"),
    { BULLETIN_MCP_URL: bulletinUrl }
  );
}

console.log("[launcher] Ready. Press Ctrl+C to stop.");
