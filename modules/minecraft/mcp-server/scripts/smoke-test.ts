import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MCP_URL = process.env.MCP_URL ?? "http://127.0.0.1:3001/mcp";
const HEALTH_URL = MCP_URL.replace(/\/mcp\/?$/, "/health");
const RUN_LIVE = process.argv.includes("--live") || process.env.SMOKE_LIVE === "1";

const EXPECTED_TOOLS = [
  "spawn_bot",
  "disconnect_bot",
  "list_bots",
  "bind_bulletin_room",
  "observe",
  "go_to",
  "equip_item",
  "place_block",
  "place_blocks",
  "dig_block",
  "collect_blocks",
  "craft_item",
  "fill_blocks",
  "scan_area",
];

const REMOVED_TOOLS = ["chat", "wait_for_chat"];

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const first = Array.isArray(result.content) ? result.content[0] : undefined;
  assert.ok(first && first.type === "text", "Expected text content in MCP tool result");
  return JSON.parse(first.text) as Record<string, unknown>;
}

async function connectClient(name: string): Promise<Client> {
  const client = new Client({ name, version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  await client.connect(transport);
  return client;
}

async function main(): Promise<void> {
  console.log(`Checking health endpoint: ${HEALTH_URL}`);
  const healthRes = await fetch(HEALTH_URL);
  assert.equal(healthRes.status, 200, `Expected 200 from /health, got ${healthRes.status}`);
  const health = (await healthRes.json()) as Record<string, unknown>;
  assert.equal(health.status, "ok", "Expected health.status === 'ok'");
  const bulletinHealth = health.bulletin as Record<string, unknown> | undefined;
  assert.ok(bulletinHealth && typeof bulletinHealth === "object", "Expected health.bulletin status");
  assert.equal(typeof bulletinHealth.bulletinUrl, "string", "Expected bulletinUrl in health.bulletin");
  assert.equal(typeof bulletinHealth.chatPrefix, "string", "Expected chatPrefix in health.bulletin");
  console.log("Health OK:", JSON.stringify(health.minecraft), "Bulletin:", JSON.stringify(bulletinHealth));

  console.log(`Connecting two concurrent Streamable HTTP MCP clients to ${MCP_URL}...`);
  const [clientA, clientB] = await Promise.all([
    connectClient("smoke-client-a"),
    connectClient("smoke-client-b"),
  ]);

  try {
    const [toolsA, toolsB] = await Promise.all([clientA.listTools(), clientB.listTools()]);
    const namesA = new Set(toolsA.tools.map((t) => t.name));
    const namesB = new Set(toolsB.tools.map((t) => t.name));

    for (const expected of EXPECTED_TOOLS) {
      assert.ok(namesA.has(expected), `Client A missing expected tool: ${expected}`);
      assert.ok(namesB.has(expected), `Client B missing expected tool: ${expected}`);
    }
    for (const removed of REMOVED_TOOLS) {
      assert.ok(!namesA.has(removed), `Client A should not expose removed tool: ${removed}`);
      assert.ok(!namesB.has(removed), `Client B should not expose removed tool: ${removed}`);
    }
    console.log(`Verified ${EXPECTED_TOOLS.length} tools and confirmed removal of ${REMOVED_TOOLS.join(", ")}.`);

    const bindRes = await clientA.callTool({
      name: "bind_bulletin_room",
      arguments: { room_id: "smoke-test-room" },
    });
    assert.ok(!bindRes.isError, "bind_bulletin_room should succeed");
    const bindPayload = parseToolJson(bindRes);
    assert.equal(bindPayload.pinnedRoomId, "smoke-test-room", "Expected pinnedRoomId to match");
    assert.equal(bindPayload.effectiveRoomId, "smoke-test-room", "Expected effectiveRoomId to match");

    const unbindRes = await clientA.callTool({
      name: "bind_bulletin_room",
      arguments: { room_id: null },
    });
    assert.ok(!unbindRes.isError, "bind_bulletin_room reset to null should succeed");
    const unbindPayload = parseToolJson(unbindRes);
    assert.equal(unbindPayload.pinnedRoomId, null, "Expected pinnedRoomId reset to null");

    const [listA, listB] = await Promise.all([
      clientA.callTool({ name: "list_bots", arguments: {} }),
      clientB.callTool({ name: "list_bots", arguments: {} }),
    ]);
    assert.ok(!listA.isError, "list_bots on Client A should succeed");
    assert.ok(!listB.isError, "list_bots on Client B should succeed");
    const parsedListA = parseToolJson(listA);
    assert.ok(Array.isArray(parsedListA.bots), "list_bots should return bots array");

    const missingObserve = await clientA.callTool({
      name: "observe",
      arguments: { bot_name: "nonexistent_bot" },
    });
    assert.equal(missingObserve.isError, true, "observe on missing bot must set isError: true");
    const missingPayload = parseToolJson(missingObserve);
    assert.ok(typeof missingPayload.hint === "string" && missingPayload.hint.length > 0, "Expected actionable hint on error");

    const missingScanArea = await clientA.callTool({
      name: "scan_area",
      arguments: { bot_name: "nonexistent_bot", x1: 0, y1: 0, z1: 0, x2: 1, y2: 1, z2: 1 },
    });
    assert.equal(missingScanArea.isError, true, "scan_area on missing bot must set isError: true");
    const missingScanPayload = parseToolJson(missingScanArea);
    assert.ok(
      typeof missingScanPayload.hint === "string" && missingScanPayload.hint.length > 0,
      "Expected actionable hint on scan_area error"
    );

    const missingPlaceBlocks = await clientA.callTool({
      name: "place_blocks",
      arguments: {
        bot_name: "nonexistent_bot",
        blocks: [{ x: 0, y: 64, z: 0, block_name: "red_wool" }],
      },
    });
    assert.equal(missingPlaceBlocks.isError, true, "place_blocks on missing bot must set isError: true");
    const missingPlacePayload = parseToolJson(missingPlaceBlocks);
    assert.ok(
      typeof missingPlacePayload.hint === "string" && missingPlacePayload.hint.length > 0,
      "Expected actionable hint on place_blocks error"
    );
    console.log("Verified graceful isError + hint behavior.");

    if (RUN_LIVE) {
      const botName = "mcp_smoke_1";
      console.log(`Running live Minecraft check: spawning ${botName}...`);

      const spawnRes = await clientA.callTool({
        name: "spawn_bot",
        arguments: { bot_name: botName },
      });
      const spawnPayload = parseToolJson(spawnRes);
      assert.ok(!spawnRes.isError, `spawn_bot failed: ${JSON.stringify(spawnPayload)}`);
      console.log("Spawned:", spawnPayload);

      // Verify Client B sees the bot spawned by Client A (shared registry check).
      const sharedListRes = await clientB.callTool({ name: "list_bots", arguments: {} });
      const sharedList = parseToolJson(sharedListRes);
      const bots = sharedList.bots as Array<{ bot_name: string }>;
      assert.ok(
        bots.some((b) => b.bot_name === botName),
        "Client B should see bot spawned by Client A in shared registry"
      );
      console.log("Verified shared bot registry across independent HTTP sessions.");

      const obsRes = await clientA.callTool({
        name: "observe",
        arguments: { bot_name: botName, radius: 6 },
      });
      const obsPayload = parseToolJson(obsRes);
      assert.ok(!obsRes.isError, `observe failed: ${JSON.stringify(obsPayload)}`);
      assert.ok(obsPayload.lookingAt && typeof obsPayload.lookingAt === "object", "Expected lookingAt in observe");
      assert.equal(obsPayload.recentChat, undefined, "observe should not expose recentChat");
      assert.equal(obsPayload.lastChatSeq, undefined, "observe should not expose lastChatSeq");
      console.log("Observed:", {
        position: obsPayload.position,
        lookingAt: obsPayload.lookingAt,
        gameMode: obsPayload.gameMode,
        inventory: obsPayload.inventory,
      });

      const discRes = await clientA.callTool({
        name: "disconnect_bot",
        arguments: { bot_name: botName },
      });
      assert.ok(!discRes.isError, "disconnect_bot should succeed");
      console.log("Disconnected cleanly.");
    } else {
      console.log("Skipping live Minecraft spawn check (pass --live or SMOKE_LIVE=1 to run it).");
    }

    console.log("ALL SMOKE TESTS PASSED.");
  } finally {
    await Promise.allSettled([clientA.close(), clientB.close()]);
  }
}

main().catch((err) => {
  console.error("Smoke test failed:", err);
  process.exit(1);
});
