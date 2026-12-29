import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bulletinPort = process.env.BULLETIN_PORT ?? "3000";
const minecraftPort = process.env.MINECRAFT_PORT ?? "3001";
const graphPort = process.env.GRAPH_PORT ?? "3002";
const portalPort = process.env.PORTAL_PORT ?? "3003";
const karenPort = process.env.KAREN_PORT ?? "3004";

const bulletinUrl = (process.env.BULLETIN_MCP_URL ?? `http://127.0.0.1:${bulletinPort}`).replace(
  /\/+$/,
  ""
);

const rawArgs = process.argv.slice(2).map((a) => a.trim().toLowerCase()).filter(Boolean);

if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
  console.log(`Usage: node scripts/launch.mjs [targets...]

Targets:
  all         Boot Core (:3000) + Minecraft (:3001) + Graph (:3002) + Karen (:3004) + Portal (:3003) [default]
  core        Boot only Core bulletin-mcp (:3000)
  portal      Boot Core (:3000) + Unified Bulletin Portal (:3003)
  karen       Boot Core (:3000) + Calm Karen Down (:3004)
  minecraft   Boot Core (:3000) + Minecraft MCP (:3001)
  graph       Boot Core (:3000) + Graph Information Spread (:3002)

Examples:
  npm run dev
  npm start
  npm run start:core
  node scripts/launch.mjs core karen portal`);
  process.exit(0);
}

const VALID = new Set(["core", "portal", "karen", "minecraft", "graph", "all"]);
for (const arg of rawArgs) {
  if (!VALID.has(arg)) {
    console.error(`Unknown target "${arg}". Run with --help to see valid targets.`);
    process.exit(1);
  }
}

const enableAll = rawArgs.length === 0 || rawArgs.includes("all");
const enablePortal = enableAll || rawArgs.includes("portal");
const enableKaren = enableAll || rawArgs.includes("karen");
const enableMinecraft = enableAll || rawArgs.includes("minecraft");
const enableGraph = enableAll || rawArgs.includes("graph");

const COLORS = {
  bulletin: "\x1b[36m",
  minecraft: "\x1b[32m",
  graph: "\x1b[34m",
  karen: "\x1b[35m",
  portal: "\x1b[33m",
  reset: "\x1b[0m",
};

const children = [];
let shuttingDown = false;

function prefixStream(stream, label, color, target) {
  if (!stream) return;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  rl.on("line", (line) => {
    target.write(`${color}[${label}]${COLORS.reset} ${line}\n`);
  });
}

function assertBuilt(entryPath, buildHint) {
  if (!fs.existsSync(entryPath)) {
    console.error(
      `[launcher] Missing built entrypoint: ${path.relative(repoRoot, entryPath)}\n` +
        `Run \`npm run build:all\` first (or \`${buildHint}\`).`
    );
    process.exit(1);
  }
}

function spawnNodeService(label, entryPath, cwd, extraEnv = {}, color = COLORS.bulletin) {
  assertBuilt(entryPath, `npm --prefix ${path.relative(repoRoot, cwd)} run build`);
  const proc = spawn(process.execPath, [entryPath], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
  children.push({ label, proc });
  prefixStream(proc.stdout, label, color, process.stdout);
  prefixStream(proc.stderr, label, color, process.stderr);

  proc.on("exit", (code, signal) => {
    if (!shuttingDown && (code !== 0 || signal)) {
      console.error(
        `[launcher] ${label} exited unexpectedly (code=${code}, signal=${signal}); shutting down stack...`
      );
      void shutdown("SIGTERM", typeof code === "number" && code !== 0 ? code : 1);
    }
  });
  return proc;
}

async function waitForHealth(url, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return true;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${label} at ${url}/health`);
}

async function shutdown(signal = "SIGTERM", exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[launcher] Received ${signal}; stopping ${children.length} service(s)...`);

  const waitPromises = children.map(
    ({ proc }) =>
      new Promise((resolve) => {
        if (proc.exitCode !== null || proc.killed) {
          resolve();
          return;
        }
        proc.once("exit", () => resolve());
        try {
          proc.kill("SIGTERM");
        } catch {
          resolve();
        }
      })
  );

  const forceKillTimer = setTimeout(() => {
    for (const { proc } of children) {
      if (proc.exitCode === null) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Ignore
        }
      }
    }
  }, 2500);
  forceKillTimer.unref();

  await Promise.race([
    Promise.all(waitPromises),
    new Promise((r) => setTimeout(r, 3200)),
  ]);
  process.exit(exitCode);
}

process.on("SIGINT", () => void shutdown("SIGINT", 0));
process.on("SIGTERM", () => void shutdown("SIGTERM", 0));

const bulletinDir = path.join(repoRoot, "core", "bulletin-mcp");
const bulletinLogDir =
  process.env.BULLETIN_LOG_DIR ?? path.join(repoRoot, "logs", "bulletin");
const bulletinLogFile =
  process.env.BULLETIN_LOG_FILE ?? path.join(bulletinLogDir, "events.jsonl");
const roomsLogDir =
  process.env.ROOMS_LOG_DIR ?? path.join(repoRoot, "logs", "rooms");
const logInboxDir =
  process.env.LOG_INBOX_DIR ?? path.join(repoRoot, "logs", "inbox");
const graphLogDir =
  process.env.GRAPH_LOG_DIR ?? path.join(roomsLogDir, "graph");

console.log(`[launcher] Starting core/bulletin-mcp (:${bulletinPort})...`);
spawnNodeService(
  "bulletin",
  path.join(bulletinDir, "dist", "index.js"),
  bulletinDir,
  {
    PORT: bulletinPort,
    WEB_PORTAL_PORT: enablePortal ? portalPort : enableKaren ? karenPort : "",
    BULLETIN_LOG_DIR: bulletinLogDir,
    BULLETIN_LOG_FILE: bulletinLogFile,
    ROOMS_LOG_DIR: roomsLogDir,
    LOG_INBOX_DIR: logInboxDir,
  },
  COLORS.bulletin
);

await waitForHealth(bulletinUrl, "core/bulletin-mcp");

const readyChecks = [];

if (enableMinecraft) {
  const mcDir = path.join(repoRoot, "modules", "minecraft", "mcp-server");
  spawnNodeService(
    "minecraft",
    path.join(mcDir, "dist", "index.js"),
    mcDir,
    {
      PORT: minecraftPort,
      BULLETIN_MCP_URL: bulletinUrl,
    },
    COLORS.minecraft
  );
  readyChecks.push(waitForHealth(`http://127.0.0.1:${minecraftPort}`, "minecraft"));
}

if (enableGraph) {
  const graphDir = path.join(repoRoot, "modules", "graph-information-spread", "mcp-server");
  spawnNodeService(
    "graph",
    path.join(graphDir, "dist", "index.js"),
    graphDir,
    {
      PORT: graphPort,
      BULLETIN_MCP_URL: bulletinUrl,
      LOG_DIR: graphLogDir,
    },
    COLORS.graph
  );
  readyChecks.push(waitForHealth(`http://127.0.0.1:${graphPort}`, "graph"));
}

if (enableKaren) {
  const karenDir = path.join(repoRoot, "modules", "calm-karen-down", "orchestrator");
  spawnNodeService(
    "karen",
    path.join(karenDir, "dist", "index.js"),
    karenDir,
    {
      PORT: karenPort,
      BULLETIN_MCP_URL: bulletinUrl,
    },
    COLORS.karen
  );
  readyChecks.push(waitForHealth(`http://127.0.0.1:${karenPort}`, "karen"));
}

if (enablePortal) {
  const portalDir = path.join(repoRoot, "portal");
  spawnNodeService(
    "portal",
    path.join(portalDir, "server.mjs"),
    portalDir,
    {
      PORT: portalPort,
      BULLETIN_MCP_URL: bulletinUrl,
      MINECRAFT_MCP_URL: `http://127.0.0.1:${minecraftPort}`,
      GRAPH_MCP_URL: `http://127.0.0.1:${graphPort}`,
      KAREN_ORCHESTRATOR_URL: `http://127.0.0.1:${karenPort}`,
    },
    COLORS.portal
  );
  readyChecks.push(waitForHealth(`http://127.0.0.1:${portalPort}`, "portal"));
}

await Promise.all(readyChecks);

console.log("");
console.log("[launcher] Always-On Swarm Stack Ready:");
if (enablePortal) {
  console.log(`  Unified Bulletin Portal : http://localhost:${portalPort}`);
}
console.log(`  Bulletin MCP            : http://localhost:${bulletinPort}/mcp`);
if (enableMinecraft) {
  console.log(`  Minecraft MCP           : http://localhost:${minecraftPort}/mcp`);
}
if (enableGraph) {
  console.log(`  Graph Spread MCP        : http://localhost:${graphPort}/mcp`);
}
if (enableKaren) {
  console.log(`  Calm Karen Orchestrator : http://localhost:${karenPort}`);
}
console.log(`  Bulletin Master Log     : ${bulletinLogFile}`);
console.log(`  Room Log Archive        : ${roomsLogDir}`);
console.log(`  Transcript Watch Inbox  : ${logInboxDir}`);
if (enableGraph) {
  console.log(`  Graph Module Logs       : ${graphLogDir}`);
}
console.log("[launcher] Press Ctrl+C to shut down all services.");
