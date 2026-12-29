import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { io } from "socket.io-client";
import {
  remapChunkJson,
  remapStateId,
  resolveRenderVersion,
} from "../src/viewer-remap.js";

const require = createRequire(import.meta.url);
const pChunk = require("prismarine-chunk");
const mcDataLoader = require("minecraft-data");
const { supportedVersions } = require("prismarine-viewer/viewer/lib/version.js");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

async function testRemapper(): Promise<void> {
  const resolved = resolveRenderVersion("1.21.6", supportedVersions);
  assert.deepEqual(resolved, { renderVersion: "1.21.4", needsRemap: true });

  const exact = resolveRenderVersion("1.21.4", supportedVersions);
  assert.deepEqual(exact, { renderVersion: "1.21.4", needsRemap: false });

  const d6 = mcDataLoader("1.21.6");
  const d4 = mcDataLoader("1.21.4");
  const Chunk6 = pChunk("1.21.6");
  const Chunk4 = pChunk("1.21.4");

  const c6 = new Chunk6();
  const expectations: Array<{ x: number; y: number; z: number; src: string; expected: string }> = [
    { x: 0, y: 64, z: 0, src: "stone", expected: "stone" },
    { x: 1, y: 64, z: 0, src: "oak_planks", expected: "oak_planks" },
    { x: 2, y: 64, z: 0, src: "white_wool", expected: "white_wool" },
    { x: 3, y: 64, z: 0, src: "red_wool", expected: "red_wool" },
    { x: 4, y: 64, z: 0, src: "crafting_table", expected: "crafting_table" },
    { x: 5, y: 64, z: 0, src: "torch", expected: "torch" },
    { x: 6, y: 64, z: 0, src: "bush", expected: "short_grass" },
    { x: 7, y: 64, z: 0, src: "wildflowers", expected: "pink_petals" },
    { x: 8, y: 64, z: 0, src: "dried_ghast", expected: "bone_block" },
  ];

  for (const item of expectations) {
    const stateId = d6.blocksByName[item.src].defaultState;
    c6.setBlockStateId({ x: item.x, y: item.y, z: item.z }, stateId);
    const singleRemap = remapStateId(stateId, "1.21.6", "1.21.4");
    assert.equal(
      d4.blocksByStateId[singleRemap]?.name,
      item.expected,
      `remapStateId mismatch for ${item.src}`
    );
  }

  // Force a direct-palette section (>256 unique states) at y=80..95.
  const directTestBlocks = ["red_wool", "crafting_table", "white_wool", "dried_ghast"];
  for (let i = 0; i < 300; i++) {
    c6.setBlockStateId({ x: i & 15, y: 80 + ((i >> 8) & 15), z: (i >> 4) & 15 }, i);
  }
  for (let i = 0; i < directTestBlocks.length; i++) {
    c6.setBlockStateId(
      { x: i, y: 90, z: 0 },
      d6.blocksByName[directTestBlocks[i]].defaultState
    );
  }

  const remappedJson = remapChunkJson(c6.toJson(), "1.21.6", "1.21.4");
  const c4 = Chunk4.fromJson(remappedJson);

  for (const item of expectations) {
    const mappedId = c4.getBlockStateId({ x: item.x, y: item.y, z: item.z });
    assert.equal(
      d4.blocksByStateId[mappedId]?.name,
      item.expected,
      `chunk indirect remap mismatch for ${item.src}`
    );
  }

  for (let i = 0; i < directTestBlocks.length; i++) {
    const mappedId = c4.getBlockStateId({ x: i, y: 90, z: 0 });
    const expectedName =
      directTestBlocks[i] === "dried_ghast" ? "bone_block" : directTestBlocks[i];
    assert.equal(
      d4.blocksByStateId[mappedId]?.name,
      expectedName,
      `chunk direct remap mismatch for ${directTestBlocks[i]}`
    );
  }

  console.log("[verify] remapper OK (indirect, single, direct sections + stand-ins)");
}

async function waitForHealth(baseUrl: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/health`);
}

async function testServer(): Promise<void> {
  const port = 3099;
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.join(rootDir, "dist", "index.js")], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      BULLETIN_MCP_URL: "http://127.0.0.1:3999",
      VIEWER_ENABLED: "true",
      VIEWER_VIEW_DISTANCE: "5",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let childLogs = "";
  child.stdout.on("data", (chunk) => { childLogs += String(chunk); });
  child.stderr.on("data", (chunk) => { childLogs += String(chunk); });

  try {
    await waitForHealth(baseUrl);

    // 1. /health
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(health.status, "ok");
    const healthViewer = health.viewer as Record<string, unknown>;
    assert.equal(healthViewer.enabled, true);

    // 2. /api/viewer/status
    const statusRes = await fetch(`${baseUrl}/api/viewer/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as Record<string, unknown>;
    assert.equal(statusJson.enabled, true);
    assert.equal(statusJson.socketioPath, "/socket.io");
    assert.equal(statusJson.portalSocketioPath, "/apps/minecraft/socket.io");
    assert.ok(Array.isArray(statusJson.bots));

    // 3. Viewer HTML routes (base href handling)
    const viewerSlashHtml = await (await fetch(`${baseUrl}/viewer/`)).text();
    assert.ok(viewerSlashHtml.includes("viewer.js"), "expected viewer.js in /viewer/");
    assert.ok(!viewerSlashHtml.includes('<base href='), "no base href needed on /viewer/");

    const viewerNoSlashHtml = await (await fetch(`${baseUrl}/viewer`)).text();
    assert.ok(viewerNoSlashHtml.includes('<base href="viewer/" />'), "expected base href on /viewer");

    const viewerBotHtml = await (await fetch(`${baseUrl}/viewer/mason`)).text();
    assert.ok(viewerBotHtml.includes('<base href="../" />'), "expected base href on /viewer/mason");

    // 4. Static assets
    for (const asset of [
      "/viewer/viewer.js",
      "/viewer/worker.js",
      "/viewer/textures/1.21.4.png",
      "/viewer/blocksStates/1.21.4.json",
    ]) {
      const r = await fetch(`${baseUrl}${asset}`);
      assert.equal(r.status, 200, `expected 200 for ${asset}`);
      // Drain body without buffering entire 63MB worker.js into test assertions.
      await r.body?.cancel();
    }

    // 5. Socket.IO live feed handshake
    const viewerStatusEvt = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const socket = io(baseUrl, {
        path: "/socket.io",
        transports: ["websocket"],
        timeout: 4000,
      });
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("Timed out waiting for viewer_status Socket.IO event"));
      }, 4000);
      socket.on("viewer_status", (payload: Record<string, unknown>) => {
        clearTimeout(timer);
        socket.close();
        resolve(payload);
      });
      socket.on("connect_error", (err: Error) => {
        clearTimeout(timer);
        socket.close();
        reject(err);
      });
    });
    assert.equal(viewerStatusEvt.state, "waiting_for_bot");
    assert.deepEqual(viewerStatusEvt.available_bots, []);

    // 6. MCP initialize + tools/call get_viewer_info
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "verify-viewer", version: "1.0.0" },
        },
      }),
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get("mcp-session-id");
    assert.ok(sessionId, "expected mcp-session-id header");
    await initRes.text();

    const toolRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": sessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "get_viewer_info",
          arguments: { bot_name: "mason" },
        },
      }),
    });
    assert.equal(toolRes.status, 200);
    const toolBody = await toolRes.text();
    assert.ok(toolBody.includes("portalEmbedRelative"), "expected portalEmbedRelative in tool output");
    assert.ok(toolBody.includes("/apps/minecraft/viewer/?bot=mason&layout=split&embed=1"));
    assert.ok(toolBody.includes("/apps/minecraft/socket.io"));

    console.log("[verify] server HTTP, static assets, Socket.IO, and MCP get_viewer_info OK");
  } catch (err) {
    if (childLogs) {
      console.error("[verify] child server logs:\n" + childLogs);
    }
    throw err;
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 2000).unref();
    });
  }
}

await testRemapper();
await testServer();
console.log("[verify] ALL REMOTE VIEWER CHECKS PASSED");
