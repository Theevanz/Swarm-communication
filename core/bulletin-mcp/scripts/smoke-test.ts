import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const tmpLogDir = fs.mkdtempSync(path.join(os.tmpdir(), "bulletin-smoke-log-"));
const tmpLogFile = path.join(tmpLogDir, "events.jsonl");
process.env.BULLETIN_LOG_DIR = tmpLogDir;
process.env.BULLETIN_LOG_FILE = tmpLogFile;
process.env.BULLETIN_HYDRATE_LOG = "0";

const { app } = await import("../src/index.js");

const FORBIDDEN_PRIVATE_KEYS = [
  "thought",
  "thought_preview",
  "full_thought_process",
  "planned_message_draft",
  "decision",
  "urgency",
  "persona",
  "conviction_score",
  "anger_level",
  "win_condition",
];

function parseToolText(result: { content: Array<{ type: string; text?: string }> }): unknown {
  const textPart = result.content.find((c) => c.type === "text");
  assert.ok(textPart?.text, "Expected text content in MCP tool result");
  return JSON.parse(textPart.text);
}

async function run(): Promise<void> {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const mcpUrl = new URL(`http://127.0.0.1:${port}/mcp`);

  const clientA = new Client({ name: "smoke-client-a", version: "0.1.0" });
  const clientB = new Client({ name: "smoke-client-b", version: "0.1.0" });

  try {
    await clientA.connect(new StreamableHTTPClientTransport(mcpUrl));
    await clientB.connect(new StreamableHTTPClientTransport(mcpUrl));

    // 1. Verify ONLY the 6 canonical public tools are exposed
    const listed = await clientA.listTools();
    const toolNames = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(
      toolNames,
      [
        "create_room",
        "get_messages",
        "get_room_info",
        "list_rooms",
        "post_message",
        "wait_for_messages",
      ],
      `Unexpected MCP tool surface: ${toolNames.join(", ")}`
    );

    // 2. Create Room 1 via create_room
    const room1Res = await clientA.callTool({
      name: "create_room",
      arguments: {
        name: "Smoke Test Room One",
        topic: "First isolated swarm run",
        member_names: ["Karen", "Alex", "Priya"],
      },
    });
    const room1 = parseToolText(room1Res as any) as {
      room_id: string;
      name: string;
      group_name: string;
      topic: string;
      member_names: string[];
      message_count: number;
    };
    assert.ok(room1.room_id.startsWith("smoke-test-room-one-"));
    assert.equal(room1.name, "Smoke Test Room One");
    assert.equal(room1.group_name, "Smoke Test Room One");
    assert.equal(room1.topic, "First isolated swarm run");
    assert.equal(room1.message_count, 0);

    // 3. Client A posts opening message to Room 1
    const sendRes1 = await clientA.callTool({
      name: "post_message",
      arguments: {
        room_id: room1.room_id,
        sender: "Karen",
        text: "Stop sending me NASA cartoons, anyone with eyes can see the horizon is flat!!",
      },
    });
    const sent1 = parseToolText(sendRes1 as any) as {
      ok: boolean;
      message: { room_id: string; message_id: string };
    };
    assert.equal(sent1.ok, true);
    assert.equal(sent1.message.room_id, room1.room_id);
    assert.equal(sent1.message.message_id, "msg_001");

    // 4. Client B reads Room 1 messages and replies
    const msgsRes = await clientB.callTool({
      name: "get_messages",
      arguments: { room_id: room1.room_id },
    });
    const msgs1 = parseToolText(msgsRes as any) as Array<Record<string, unknown>>;
    assert.equal(msgs1.length, 1);
    assert.deepEqual(Object.keys(msgs1[0]).sort(), [
      "message_id",
      "reply_to_message_id",
      "room_id",
      "sender",
      "text",
      "timestamp",
    ]);

    const sendRes2 = await clientB.callTool({
      name: "post_message",
      arguments: {
        room_id: room1.room_id,
        sender: "Alex",
        text: "forget nasa for a sec, call someone in tokyo right now and ask if the sun is up",
        reply_to_message_id: "msg_001",
      },
    });
    const sent2 = parseToolText(sendRes2 as any) as { ok: boolean; message: { message_id: string } };
    assert.equal(sent2.message.message_id, "msg_002");

    // 5. Incremental cursor read in Room 1
    const deltaRes = await clientA.callTool({
      name: "get_messages",
      arguments: { room_id: room1.room_id, since_message_id: "msg_001" },
    });
    const deltaMsgs = parseToolText(deltaRes as any) as Array<{
      room_id: string;
      message_id: string;
      sender: string;
    }>;
    assert.equal(deltaMsgs.length, 1);
    assert.equal(deltaMsgs[0].room_id, room1.room_id);
    assert.equal(deltaMsgs[0].message_id, "msg_002");
    assert.equal(deltaMsgs[0].sender, "Alex");

    // 6. Create Room 2 and verify complete isolation + Room 1 history preservation
    const room2Res = await clientA.callTool({
      name: "create_room",
      arguments: {
        name: "Minecraft Heart Build",
        topic: "Build a floating wool heart at (0, 80, 0)",
        member_names: ["lumberjack", "mason"],
      },
    });
    const room2 = parseToolText(room2Res as any) as {
      room_id: string;
      name: string;
      message_count: number;
    };
    assert.notEqual(room2.room_id, room1.room_id);
    assert.equal(room2.message_count, 0);

    const room2MsgsRes = await clientB.callTool({
      name: "get_messages",
      arguments: { room_id: room2.room_id },
    });
    const room2Msgs = parseToolText(room2MsgsRes as any) as Array<unknown>;
    assert.equal(room2Msgs.length, 0, "Room 2 must start empty");

    await clientB.callTool({
      name: "post_message",
      arguments: {
        room_id: room2.room_id,
        sender: "lumberjack",
        text: "Collected 64 red wool, ready for frame.",
      },
    });

    // Room 1 history is still intact
    const room1CheckMsgs = parseToolText(
      (await clientA.callTool({
        name: "get_messages",
        arguments: { room_id: room1.room_id },
      })) as any
    ) as Array<{ sender: string }>;
    assert.equal(room1CheckMsgs.length, 2);
    assert.equal(room1CheckMsgs[0].sender, "Karen");

    // list_rooms shows both rooms
    const roomsList = parseToolText(
      (await clientB.callTool({ name: "list_rooms", arguments: {} })) as any
    ) as Array<{ room_id: string; message_count: number }>;
    assert.ok(roomsList.some((r) => r.room_id === room1.room_id && r.message_count === 2));
    assert.ok(roomsList.some((r) => r.room_id === room2.room_id && r.message_count === 1));

    // Room info check
    const infoRes = await clientB.callTool({
      name: "get_room_info",
      arguments: { room_id: room1.room_id },
    });
    const info = parseToolText(infoRes as any) as {
      room_id: string;
      name: string;
      member_names: string[];
      message_count: number;
    };
    assert.equal(info.room_id, room1.room_id);
    assert.equal(info.name, "Smoke Test Room One");
    assert.equal(info.message_count, 2);

    // 7. wait_for_messages: immediate delta + async wake-on-delta + ignore_sender + timeout
    const immediateWait = parseToolText(
      (await clientA.callTool({
        name: "wait_for_messages",
        arguments: { room_id: room1.room_id, since_message_id: "msg_001", timeout_ms: 1000 },
      })) as any
    ) as { status: string; messages: Array<{ message_id: string }> };
    assert.equal(immediateWait.status, "received");
    assert.equal(immediateWait.messages.length, 1);
    assert.equal(immediateWait.messages[0].message_id, "msg_002");

    // Async wait woken by post_message from client B (ignoring client A's own post)
    const pendingWait = clientA.callTool({
      name: "wait_for_messages",
      arguments: {
        room_id: room2.room_id,
        since_message_id: "msg_001",
        ignore_sender: "mason",
        timeout_ms: 5000,
      },
    });
    setTimeout(() => {
      void clientB.callTool({
        name: "post_message",
        arguments: {
          room_id: room2.room_id,
          sender: "mason",
          text: "Self post should be ignored by mason's waiter",
        },
      });
    }, 60);
    setTimeout(() => {
      void clientB.callTool({
        name: "post_message",
        arguments: {
          room_id: room2.room_id,
          sender: "lumberjack",
          text: "Outline complete at y=80!",
        },
      });
    }, 140);

    const woken = parseToolText((await pendingWait) as any) as {
      status: string;
      messages: Array<{ sender: string; text: string }>;
      last_message_id: string;
    };
    assert.equal(woken.status, "received");
    assert.equal(woken.messages.length, 1);
    assert.equal(woken.messages[0].sender, "lumberjack");
    assert.equal(woken.last_message_id, "msg_003");

    // Timeout test on quiet room
    const timedOut = parseToolText(
      (await clientA.callTool({
        name: "wait_for_messages",
        arguments: {
          room_id: room2.room_id,
          since_message_id: "msg_003",
          timeout_ms: 500,
        },
      })) as any
    ) as { status: string; messages: Array<unknown> };
    assert.equal(timedOut.status, "timeout");
    assert.equal(timedOut.messages.length, 0);

    // Verify nullable since_message_id works cleanly for empty-room and initial polling
    const nullCursorMsgs = parseToolText(
      (await clientA.callTool({
        name: "get_messages",
        arguments: {
          room_id: room2.room_id,
          since_message_id: null,
        },
      })) as any
    ) as Array<unknown>;
    assert.equal(nullCursorMsgs.length, 3);

    const emptyRoom = parseToolText(
      (await clientA.callTool({
        name: "create_room",
        arguments: { name: "Empty Poll Room" },
      })) as any
    ) as { room_id: string };

    const nullCursorWait = parseToolText(
      (await clientA.callTool({
        name: "wait_for_messages",
        arguments: {
          room_id: emptyRoom.room_id,
          since_message_id: null,
          timeout_ms: 500,
        },
      })) as any
    ) as { status: string; messages: Array<unknown>; last_message_id: string | null };
    assert.equal(nullCursorWait.status, "timeout");
    assert.equal(nullCursorWait.messages.length, 0);
    assert.equal(nullCursorWait.last_message_id, null);

    // 8. Verify zero private keys exist anywhere in serialized responses
    const serialized = JSON.stringify({
      room1,
      room2,
      sent1,
      msgs1,
      sent2,
      deltaMsgs,
      roomsList,
      info,
      woken,
      timedOut,
    }).toLowerCase();
    for (const forbidden of FORBIDDEN_PRIVATE_KEYS) {
      assert.ok(
        !serialized.includes(`"${forbidden}"`),
        `Private field leaked in MCP output: ${forbidden}`
      );
    }

    // 9. Verify Portal Read/Stream API, Room Archiving & JSONL Event Log
    const baseUrl = `http://127.0.0.1:${port}`;
    const apiRoomsRes = await fetch(`${baseUrl}/api/rooms`);
    assert.equal(apiRoomsRes.status, 200);
    const apiRooms = (await apiRoomsRes.json()) as {
      rooms: Array<{ room_id: string; module: string; status: string; message_count: number }>;
    };
    const r1Meta = apiRooms.rooms.find((r) => r.room_id === room1.room_id);
    const r2Meta = apiRooms.rooms.find((r) => r.room_id === room2.room_id);
    assert.ok(r1Meta && r1Meta.module === "karen" && r1Meta.status === "active");
    assert.ok(r2Meta && r2Meta.module === "minecraft" && r2Meta.status === "active");

    const archiveRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "smoke-test" }),
    });
    assert.equal(archiveRes.status, 200);
    const archivedInfo = (await archiveRes.json()) as { status: string; archived_at: string | null };
    assert.equal(archivedInfo.status, "archived");
    assert.ok(archivedInfo.archived_at);

    const eventsRes = await fetch(`${baseUrl}/api/events?roomId=${encodeURIComponent(room2.room_id)}`);
    assert.equal(eventsRes.status, 200);
    const eventsJson = (await eventsRes.json()) as {
      total: number;
      events: Array<{
        id: string;
        timestamp: string;
        roomId: string;
        module: string;
        roomStatus: string;
        action: string;
        agent: string;
        summary: string;
        payload: Record<string, unknown>;
      }>;
    };
    assert.ok(eventsJson.total >= 4);
    assert.ok(eventsJson.events.some((e) => e.action === "ROOM_OPEN"));
    assert.ok(eventsJson.events.some((e) => e.action === "POST"));
    assert.ok(eventsJson.events.some((e) => e.action === "READ"));
    assert.ok(eventsJson.events.some((e) => e.action === "ROOM_ARCHIVE"));

    const exportRes = await fetch(`${baseUrl}/api/export?roomId=${encodeURIComponent(room2.room_id)}`);
    assert.equal(exportRes.status, 200);
    const exportText = await exportRes.text();
    const exportedLines = exportText.trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(exportedLines.length >= 4);

    assert.ok(fs.existsSync(tmpLogFile), "JSONL log file must exist on disk");
    const diskLines = fs.readFileSync(tmpLogFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(diskLines.length >= exportedLines.length);

    const mcRoomDir = path.join(tmpLogDir, "rooms", "minecraft");
    assert.ok(fs.existsSync(mcRoomDir), "Per-module room log directory must exist");
    const mcRoomFiles = fs.readdirSync(mcRoomDir).filter((f) => f.endsWith(".jsonl"));
    assert.ok(
      mcRoomFiles.some((f) => f.includes(room2.room_id)),
      `Expected per-room JSONL log for ${room2.room_id} in ${mcRoomDir}`
    );

    console.log("bulletin-mcp smoke-test PASSED");
  } finally {
    await clientA.close().catch(() => {});
    await clientB.close().catch(() => {});
    server.close();
    fs.rmSync(tmpLogDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("bulletin-mcp smoke-test FAILED:", err);
  process.exit(1);
});
