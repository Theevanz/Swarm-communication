import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const tmpLogDir = fs.mkdtempSync(path.join(os.tmpdir(), "bulletin-smoke-log-"));
const tmpLogFile = path.join(tmpLogDir, "events.jsonl");
const tmpInboxDir = path.join(tmpLogDir, "inbox");
process.env.BULLETIN_LOG_DIR = tmpLogDir;
process.env.BULLETIN_LOG_FILE = tmpLogFile;
process.env.BULLETIN_HYDRATE_LOG = "0";

const { app, transcriptWatcher } = await import("../src/index.js");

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

    // 9b. Verify Portal REST message posting endpoint persists message and wakes waiters
    const beforePostMsgs = parseToolText(
      (await clientB.callTool({
        name: "get_messages",
        arguments: { room_id: room2.room_id },
      })) as any
    ) as Array<{ message_id: string }>;
    const lastIdBeforePost = beforePostMsgs[beforePostMsgs.length - 1]?.message_id;

    const waiterPromise = clientB.callTool({
      name: "wait_for_messages",
      arguments: {
        room_id: room2.room_id,
        since_message_id: lastIdBeforePost,
        timeout_ms: 3000,
      },
    });
    await new Promise((r) => setTimeout(r, 80));

    const postMsgRes = await fetch(
      `${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sender: "PortalUser", text: "Build a chimney on top!" }),
      }
    );
    assert.equal(postMsgRes.status, 201);
    const postedMsg = (await postMsgRes.json()) as {
      room_id: string;
      message_id: string;
      sender: string;
      text: string;
    };
    assert.equal(postedMsg.room_id, room2.room_id);
    assert.equal(postedMsg.sender, "PortalUser");
    assert.equal(postedMsg.text, "Build a chimney on top!");

    const wokenByPortal = parseToolText((await waiterPromise) as any) as {
      status: string;
      messages: Array<{ message_id: string; sender: string; text: string }>;
    };
    assert.equal(wokenByPortal.status, "received");
    assert.ok(
      wokenByPortal.messages.some(
        (m) => m.message_id === postedMsg.message_id && m.sender === "PortalUser"
      )
    );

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
    const mcRoomSubdirs = fs
      .readdirSync(mcRoomDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.endsWith(`_${room2.room_id}`));
    assert.equal(
      mcRoomSubdirs.length,
      1,
      `Expected per-room folder ending with _${room2.room_id} in ${mcRoomDir}`
    );
    const room2Folder = path.join(mcRoomDir, mcRoomSubdirs[0].name);
    const bulletinLogPath = path.join(room2Folder, "bulletin.jsonl");
    const fullLogPath = path.join(room2Folder, "full_log.jsonl");
    const lumberjackLogPath = path.join(room2Folder, "lumberjack.jsonl");
    const masonLogPath = path.join(room2Folder, "mason.jsonl");

    assert.ok(fs.existsSync(bulletinLogPath), "bulletin.jsonl must exist inside room folder");
    assert.ok(fs.existsSync(fullLogPath), "full_log.jsonl must exist inside room folder");
    assert.ok(fs.existsSync(lumberjackLogPath), "lumberjack.jsonl must exist inside room folder");
    assert.ok(fs.existsSync(masonLogPath), "mason.jsonl must exist inside room folder");

    const bulletinRecords = fs
      .readFileSync(bulletinLogPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { event: string; source: string; data: Record<string, unknown> });
    assert.ok(bulletinRecords.every((r) => r.source === "bulletin"));
    assert.ok(bulletinRecords.some((r) => r.event === "ROOM_OPEN"));
    assert.ok(bulletinRecords.some((r) => r.event === "POST"));
    assert.ok(bulletinRecords.some((r) => r.event === "WAIT_START"));
    assert.ok(bulletinRecords.some((r) => r.event === "WAIT_WAKE"));
    assert.ok(bulletinRecords.some((r) => r.event === "WAIT_TIMEOUT"));
    assert.ok(bulletinRecords.some((r) => r.event === "ROOM_ARCHIVE"));

    // Verify full messages array is recorded in bulletin.jsonl on get_messages and wait_for_messages
    const getMsgsRec = bulletinRecords.find(
      (r) => r.event === "READ" && r.data.tool === "get_messages" && Array.isArray(r.data.output)
    );
    assert.ok(getMsgsRec, "get_messages must log full messages array in bulletin.jsonl");
    const wakeRec = bulletinRecords.find(
      (r) =>
        r.event === "WAIT_WAKE" &&
        r.data.output &&
        typeof r.data.output === "object" &&
        Array.isArray((r.data.output as Record<string, unknown>).messages) &&
        ((r.data.output as Record<string, unknown>).messages as unknown[]).length > 0
    );
    assert.ok(wakeRec, "WAIT_WAKE must log delivered messages in bulletin.jsonl");

    // 10. Verify write-only internal event logging isolates private/action logs from bulletin.jsonl
    const internalEventRes = await fetch(`${baseUrl}/internal/logs/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: room2.room_id,
        module: "minecraft",
        source: "minecraft",
        category: "action",
        event: "mc_place_block",
        agent: "lumberjack",
        summary: "lumberjack placed red_wool at (0, 80, 0)",
        data: { x: 0, y: 80, z: 0, block_name: "red_wool", private_note: "secret-heart-plan" },
      }),
    });
    assert.equal(internalEventRes.status, 200);
    const bulletinAfterInternal = fs.readFileSync(bulletinLogPath, "utf8");
    assert.ok(!bulletinAfterInternal.includes("secret-heart-plan"), "Private/action log must NOT enter bulletin.jsonl");
    const lumberjackAfterInternal = fs.readFileSync(lumberjackLogPath, "utf8");
    assert.ok(lumberjackAfterInternal.includes("mc_place_block"));
    const fullAfterInternal = fs.readFileSync(fullLogPath, "utf8");
    assert.ok(fullAfterInternal.includes("secret-heart-plan"));

    // 11. Verify UniversalTranscriptWatcher via POST /internal/logs/watch-transcripts & inbox file
    const tempTxDir = path.join(tmpLogDir, "tx-sim");
    fs.mkdirSync(tempTxDir, { recursive: true });
    const tempTxPath = path.join(tempTxDir, "transcript_full.jsonl");
    const txLines = [
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-28T05:00:00.000Z",
        model: "test-model",
        thinking: "Checking the terrain before placing the heart base.",
        input_tokens: 100,
        output_tokens: 50,
        tool_calls: [
          {
            name: "call_mcp_tool",
            args: {
              ServerName: "\"minecraft-swarm_minecraft\"",
              ToolName: "\"observe\"",
              Arguments: "{\"bot_name\":\"lumberjack\",\"radius\":8}",
            },
          },
          {
            name: "send_message",
            args: {
              Recipient: "\"coordinator-id\"",
              Message: "\"{\\\"thought_preview\\\":\\\"Checking ground\\\",\\\"full_thought_process\\\":\\\"Need flat ground for heart.\\\",\\\"decision\\\":\\\"SPEAK\\\"}\"",
            },
          },
        ],
      },
      {
        step_index: 2,
        type: "GENERIC",
        created_at: "2026-12-28T05:00:01.000Z",
        content: "Created At: 2026-12-28T13:00:01+08:00\nCompleted At: 2026-12-28T13:00:01+08:00\n{\"position\":{\"x\":0,\"y\":64,\"z\":0}}",
      },
    ];
    fs.writeFileSync(tempTxPath, `${txLines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");

    const watchRes = await fetch(`${baseUrl}/internal/logs/watch-transcripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: room2.room_id,
        module: "minecraft",
        agents: [{ agent_name: "lumberjack", transcript_path: `file://${tempTxPath}` }],
      }),
    });
    assert.equal(watchRes.status, 200);

    // Trigger duplicate watch registration to verify dedupeKey prevents duplicate thought entries
    transcriptWatcher.poll();

    const lumberjackTxRecords = fs
      .readFileSync(lumberjackLogPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { event: string; category: string; data: Record<string, unknown> });
    assert.ok(lumberjackTxRecords.some((r) => r.event === "llm_thinking"));
    assert.ok(lumberjackTxRecords.some((r) => r.event === "tool_call" && r.data.tool === "observe"));
    assert.ok(lumberjackTxRecords.some((r) => r.event === "private_thought"));
    assert.equal(
      lumberjackTxRecords.filter((r) => r.event === "private_thought").length,
      1,
      "Duplicate private_thought entries must be deduplicated"
    );
    assert.ok(lumberjackTxRecords.some((r) => r.event === "tool_result" && r.data.tool === "observe"));

    // Verify inbox watch-transcripts.json works for a second agent
    fs.mkdirSync(tmpInboxDir, { recursive: true });
    const tempMasonTxPath = path.join(tempTxDir, "mason_transcript_full.jsonl");
    fs.writeFileSync(
      tempMasonTxPath,
      `${JSON.stringify({
        step_index: 10,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-28T05:00:05.000Z",
        thinking: "Mason thinking about top lobes.",
        tool_calls: [],
      })}\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpInboxDir, "watch-transcripts.json"),
      JSON.stringify({
        room_id: room2.room_id,
        module: "minecraft",
        agents: [{ agent_name: "mason", transcript_path: tempMasonTxPath }],
      }),
      "utf8"
    );
    transcriptWatcher.poll();
    assert.ok(
      fs.readFileSync(masonLogPath, "utf8").includes("Mason thinking about top lobes."),
      "Inbox watch-transcripts.json should register watcher for mason"
    );

    // 12. Verify module relocation moves entire room folder cleanly
    const relocateRoom = parseToolText(
      (await clientA.callTool({
        name: "create_room",
        arguments: { name: "Relocate Test" },
      })) as any
    ) as { room_id: string };
    const patchRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(relocateRoom.room_id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ module: "minecraft" }),
    });
    assert.equal(patchRes.status, 200);
    const relocatedFolders = fs
      .readdirSync(mcRoomDir)
      .filter((name) => name.endsWith(`_${relocateRoom.room_id}`));
    assert.equal(relocatedFolders.length, 1, "Relocated room folder must move into rooms/minecraft/");
    const sysDir = path.join(tmpLogDir, "rooms", "system");
    if (fs.existsSync(sysDir)) {
      assert.equal(
        fs.readdirSync(sysDir).filter((name) => name.endsWith(`_${relocateRoom.room_id}`)).length,
        0,
        "Old room folder must be removed from rooms/system/ after relocation"
      );
    }

    // 13. Verify Graph parent_group groups multiple edge rooms into ONE folder under rooms/graph/
    const graphRunId = "run-2026-12-28T05-00-00-abc123";
    const graphSessionRes = await fetch(`${baseUrl}/internal/logs/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: graphRunId,
        group_id: graphRunId,
        module: "graph",
        member_names: ["agent_1", "agent_2", "agent_3"],
      }),
    });
    assert.equal(graphSessionRes.status, 200);
    await clientA.callTool({
      name: "create_room",
      arguments: {
        room_id: "gis-abc123-agent_1--agent_2",
        name: "agent_1 ↔ agent_2",
        module: "graph",
        parent_group: graphRunId,
        member_names: ["agent_1", "agent_2"],
      },
    });
    await clientA.callTool({
      name: "create_room",
      arguments: {
        room_id: "gis-abc123-agent_1--agent_3",
        name: "agent_1 ↔ agent_3",
        module: "graph",
        parent_group: graphRunId,
        member_names: ["agent_1", "agent_3"],
      },
    });
    const graphDir = path.join(tmpLogDir, "rooms", "graph");
    const graphFolders = fs.readdirSync(graphDir).filter((name) => name.endsWith(`_${graphRunId}`));
    assert.equal(graphFolders.length, 1, "All edge rooms for a graph run must share ONE folder");
    const graphSessionFolder = path.join(graphDir, graphFolders[0]);

    // Grouped multi-room Graph runs must NOT create a combined root bulletin.jsonl
    assert.ok(
      !fs.existsSync(path.join(graphSessionFolder, "bulletin.jsonl")),
      "Graph session root must not contain a combined bulletin.jsonl"
    );

    const graphFullLines = fs
      .readFileSync(path.join(graphSessionFolder, "full_log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { room_id: string });
    assert.ok(graphFullLines.some((r) => r.room_id === "gis-abc123-agent_1--agent_2"));
    assert.ok(graphFullLines.some((r) => r.room_id === "gis-abc123-agent_1--agent_3"));

    // Verify bulletin.jsonl is attached inside each edge room subfolder under rooms/
    const edge12Path = path.join(
      graphSessionFolder,
      "rooms",
      "gis-abc123-agent_1--agent_2",
      "bulletin.jsonl"
    );
    const edge13Path = path.join(
      graphSessionFolder,
      "rooms",
      "gis-abc123-agent_1--agent_3",
      "bulletin.jsonl"
    );
    assert.ok(fs.existsSync(edge12Path), "Expected bulletin.jsonl inside rooms/gis-abc123-agent_1--agent_2/");
    assert.ok(fs.existsSync(edge13Path), "Expected bulletin.jsonl inside rooms/gis-abc123-agent_1--agent_3/");
    const edge12Lines = fs
      .readFileSync(edge12Path, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { room_id: string });
    const edge13Lines = fs
      .readFileSync(edge13Path, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { room_id: string });
    assert.ok(edge12Lines.length > 0 && edge12Lines.every((r) => r.room_id === "gis-abc123-agent_1--agent_2"));
    assert.ok(edge13Lines.length > 0 && edge13Lines.every((r) => r.room_id === "gis-abc123-agent_1--agent_3"));

    // Verify single-room Minecraft session does NOT create a nested rooms/ subfolder
    assert.ok(
      !fs.existsSync(path.join(room2Folder, "rooms")),
      "Single-room sessions must not create a nested rooms/ subfolder"
    );

    // Verify HTTP listing and nested fetch for Graph session logs
    const graphLogsListRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(graphRunId)}/logs`);
    assert.equal(graphLogsListRes.status, 200);
    const graphLogsListJson = (await graphLogsListRes.json()) as { files: Array<{ name: string }> };
    const graphFileNames = graphLogsListJson.files.map((f) => f.name);
    assert.ok(!graphFileNames.includes("bulletin.jsonl"), "Root bulletin.jsonl must not exist in Graph logs listing");
    assert.ok(graphFileNames.includes("rooms/gis-abc123-agent_1--agent_2/bulletin.jsonl"));
    assert.ok(graphFileNames.includes("rooms/gis-abc123-agent_1--agent_3/bulletin.jsonl"));

    const nestedEdgeRes = await fetch(
      `${baseUrl}/api/rooms/${encodeURIComponent(graphRunId)}/logs/rooms/gis-abc123-agent_1--agent_2/bulletin.jsonl`
    );
    assert.equal(nestedEdgeRes.status, 200);
    assert.ok((await nestedEdgeRes.text()).includes("gis-abc123-agent_1--agent_2"));

    // 14. Verify GET /api/rooms/:roomId/logs and /:file + path traversal rejection
    const logsListRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/logs`);
    assert.equal(logsListRes.status, 200);
    const logsListJson = (await logsListRes.json()) as { files: Array<{ name: string }> };
    const names = logsListJson.files.map((f) => f.name);
    assert.ok(names.includes("bulletin.jsonl"));
    assert.ok(names.includes("full_log.jsonl"));
    assert.ok(names.includes("lumberjack.jsonl"));

    const fileRes = await fetch(
      `${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/logs/bulletin.jsonl`
    );
    assert.equal(fileRes.status, 200);
    assert.ok((await fileRes.text()).includes("ROOM_OPEN"));

    const traversalRes = await fetch(
      `${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/logs/..%2F..%2Fevents.jsonl`
    );
    assert.equal(traversalRes.status, 400);

    // 15. Verify POST /internal/logs/snapshot, GET /api/runs, and GET /api/runs/:key/replay
    const invalidSnapRes = await fetch(`${baseUrl}/internal/logs/snapshot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room_id: room2.room_id }),
    });
    assert.equal(invalidSnapRes.status, 400, "Snapshot without snapshot object must return 400");

    const singleSnapRes = await fetch(`${baseUrl}/internal/logs/snapshot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: room2.room_id,
        module: "minecraft",
        snapshot: {
          room_id: room2.room_id,
          server: "127.0.0.1:25565",
          bots: [{ bot_name: "lumberjack", connected: true }],
          action_count: 5,
          blocks_placed: 3,
          blocks_dug: 2,
          updated_at: new Date().toISOString(),
        },
      }),
    });
    assert.equal(singleSnapRes.status, 200);

    const graphSnapRes = await fetch(`${baseUrl}/internal/logs/snapshot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: graphRunId,
        group_id: graphRunId,
        module: "graph",
        snapshot: {
          runId: graphRunId,
          status: "completed",
          config: {
            topology: "small_world",
            directed: false,
            seedInformation: "Test seed claim",
          },
          stats: { totalAgents: 3, informedCount: 2, totalMessages: 4 },
          nodes: [{ name: "agent_1" }, { name: "agent_2" }, { name: "agent_3" }],
          edges: [{ from: "agent_1", to: "agent_2" }],
          channels: [
            {
              key: "agent_1--agent_2",
              from: "agent_1",
              to: "agent_2",
              directed: false,
              roomId: "gis-abc123-agent_1--agent_2",
              state: "converted",
              openedAtTurn: 2,
              pitchCount: {},
              messageCount: 2,
            },
          ],
          turns: [],
        },
      }),
    });
    assert.equal(graphSnapRes.status, 200);

    const runsRes = await fetch(`${baseUrl}/api/runs`);
    assert.equal(runsRes.status, 200);
    const runsJson = (await runsRes.json()) as {
      runs: Array<{ run_key: string; module: string; has_snapshot: boolean; outcome_summary?: string }>;
    };
    const graphRunEntry = runsJson.runs.find((r) => r.run_key === graphRunId);
    assert.ok(graphRunEntry, "GET /api/runs should list the grouped graph run");
    assert.equal(graphRunEntry.module, "graph");
    assert.equal(graphRunEntry.has_snapshot, true);
    assert.equal(graphRunEntry.outcome_summary, "Convinced 2/3");

    const mcRunEntry = runsJson.runs.find((r) => r.run_key === room2.room_id);
    assert.ok(mcRunEntry, "GET /api/runs should list the minecraft run");
    assert.equal(mcRunEntry.has_snapshot, true);

    // Cold-restart test: a brand-new RoomLogManager (empty in-memory maps) must resolve
    // a Graph child edge room_id back to its parent run folder and return the full replay bundle.
    const { RoomLogManager } = await import("../src/roomLogger.js");
    const coldLogger = new RoomLogManager({ roomsLogDir: path.join(tmpLogDir, "rooms") });
    const coldBundle = coldLogger.getRunReplayBundle("gis-abc123-agent_1--agent_2");
    assert.ok(coldBundle, "Cold RoomLogManager must resolve Graph child edge room_id");
    assert.equal(coldBundle.run_key, graphRunId);
    assert.equal(coldBundle.has_snapshot, true);
    assert.ok(coldBundle.events.length > 0, "Replay bundle must include full_log events");
    assert.ok(coldBundle.rooms.length >= 2, "Replay bundle must reconstruct Graph child rooms");

    const replayHttpRes = await fetch(
      `${baseUrl}/api/runs/${encodeURIComponent("gis-abc123-agent_1--agent_2")}/replay`
    );
    assert.equal(replayHttpRes.status, 200);
    const replayHttpJson = (await replayHttpRes.json()) as { run_key: string; has_snapshot: boolean };
    assert.equal(replayHttpJson.run_key, graphRunId);
    assert.equal(replayHttpJson.has_snapshot, true);

    // 16. Verify POST/GET /api/rooms/:roomId/pov final-state POV screenshot storage
    const tinyPngDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const badPovRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/pov`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bot_name: "lumberjack", image_data_url: "not-a-valid-data-url-at-all-123456789" }),
    });
    assert.equal(badPovRes.status, 400, "Invalid image_data_url must return 400");

    const savePovRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/pov`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bot_name: "lumberjack",
        image_data_url: tinyPngDataUrl,
        position: { x: 10, y: 64, z: -5 },
        layout: "split",
        camera: "follow",
      }),
    });
    assert.equal(savePovRes.status, 200, "Valid POV screenshot upload must succeed");
    const savePovJson = (await savePovRes.json()) as { ok: boolean; entry: { file: string; bot_name: string } };
    assert.equal(savePovJson.ok, true);
    assert.equal(savePovJson.entry.file, "lumberjack.png");

    const getPovRes = await fetch(
      `${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/pov/${encodeURIComponent(savePovJson.entry.file)}`
    );
    assert.equal(getPovRes.status, 200);
    assert.equal(getPovRes.headers.get("content-type"), "image/png");
    const povBytes = await getPovRes.arrayBuffer();
    assert.ok(povBytes.byteLength > 20, "Served POV screenshot must contain decoded image bytes");

    const povTraversalRes = await fetch(
      `${baseUrl}/api/rooms/${encodeURIComponent(room2.room_id)}/pov/..%2Fsnapshot.json`
    );
    assert.equal(povTraversalRes.status, 400, "POV path traversal must return 400");

    const mcReplayRes = await fetch(
      `${baseUrl}/api/runs/${encodeURIComponent(room2.room_id)}/replay`
    );
    assert.equal(mcReplayRes.status, 200);
    const mcReplayJson = (await mcReplayRes.json()) as {
      pov_screenshots?: Array<{ bot_name: string; file: string }>;
    };
    assert.equal(mcReplayJson.pov_screenshots?.length, 1);
    assert.equal(mcReplayJson.pov_screenshots?.[0].file, "lumberjack.png");

    console.log("bulletin-mcp smoke-test PASSED");
  } finally {
    transcriptWatcher.stop();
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
