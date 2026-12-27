import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebSocket } from "ws";
import { createOrchestratorServer } from "../src/index.js";
import type { TelemetryEvent } from "../src/types.js";

const mcpLogDir = fs.mkdtempSync(path.join(os.tmpdir(), "ckd-bulletin-log-"));
process.env.BULLETIN_LOG_DIR = mcpLogDir;
process.env.BULLETIN_LOG_FILE = path.join(mcpLogDir, "events.jsonl");
process.env.BULLETIN_HYDRATE_LOG = "0";
const { app: mcpApp } = await import("../../../../core/bulletin-mcp/src/index.js");

async function run(): Promise<void> {
  // 1. Start isolated MCP server on ephemeral port
  const mcpHttp = mcpApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => mcpHttp.once("listening", resolve));
  const mcpPort = (mcpHttp.address() as AddressInfo).port;
  const mcpUrl = `http://127.0.0.1:${mcpPort}`;

  // 2. Start orchestrator on ephemeral port with mock provider and isolated temp inbox
  const inboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "ckd-inbox-"));
  const handle = await createOrchestratorServer({
    mcpServerUrl: mcpUrl,
    provider: "mock",
    impulseModel: "mock-impulse",
    chatModel: "mock-chat",
    telemetryInboxDir: inboxDir,
  });

  await new Promise<void>((resolve) => handle.httpServer.listen(0, "127.0.0.1", resolve));
  const orchPort = (handle.httpServer.address() as AddressInfo).port;
  const orchBase = `http://127.0.0.1:${orchPort}`;

  const receivedEvents: TelemetryEvent[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${orchPort}/ws`);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  ws.on("message", (raw) => {
    receivedEvents.push(JSON.parse(raw.toString()) as TelemetryEvent);
  });

  try {
    // 3. Init 6 citizens + 1 Karen
    const initRes = await fetch(`${orchBase}/api/simulation/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        preset_id: "flat_earth",
        citizen_count: 6,
        typing_delay_ms: 10,
      }),
    });
    assert.equal(initRes.status, 200);
    const snap = (await initRes.json()) as {
      room_id: string | null;
      agents: Array<{ role: string; name: string }>;
    };
    assert.ok(snap.room_id, "Expected room_id to be assigned on /api/simulation/init");
    assert.equal(snap.agents.length, 7);
    assert.equal(snap.agents.filter((a) => a.role === "citizen").length, 6);

    // 4. Step 2 turns
    const step1 = await fetch(`${orchBase}/api/simulation/step`, { method: "POST" });
    assert.equal(step1.status, 200);
    const step2 = await fetch(`${orchBase}/api/simulation/step`, { method: "POST" });
    assert.equal(step2.status, 200);

    // 5. Post human message
    const humanRes = await fetch(`${orchBase}/api/chat/human`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Check sunset times in two cities on a phone call!" }),
    });
    assert.equal(humanRes.status, 200);

    // Wait briefly for WS frames to settle
    await new Promise((r) => setTimeout(r, 150));

    const eventTypes = new Set(receivedEvents.map((e) => e.type));
    assert.ok(eventTypes.has("session_snapshot"), "Missing session_snapshot WS event");
    assert.ok(eventTypes.has("chat_message"), "Missing chat_message WS event");
    assert.ok(eventTypes.has("agent_status"), "Missing agent_status WS event");
    assert.ok(eventTypes.has("agent_thought"), "Missing agent_thought WS event");
    assert.ok(eventTypes.has("karen_metrics"), "Missing karen_metrics WS event");

    // 6. Verify MCP server contains ONLY public messages (zero private thoughts)
    const mcpAdminRes = await fetch(`${mcpUrl}/admin/messages?room_id=${encodeURIComponent(snap.room_id)}`);
    const mcpPayload = (await mcpAdminRes.json()) as {
      messages: Array<Record<string, unknown>>;
    };
    assert.ok(mcpPayload.messages.length >= 4);
    for (const msg of mcpPayload.messages) {
      assert.deepEqual(Object.keys(msg).sort(), [
        "message_id",
        "reply_to_message_id",
        "room_id",
        "sender",
        "text",
        "timestamp",
      ]);
      assert.equal(msg.room_id, snap.room_id);
    }

    // 7. Verify exports
    const jsonExp = await fetch(`${orchBase}/api/export/json`);
    assert.equal(jsonExp.status, 200);
    const mdExp = await fetch(`${orchBase}/api/export/markdown`);
    assert.equal(mdExp.status, 200);
    const mdText = await mdExp.text();
    assert.ok(mdText.includes("Public Telegram Group Chat"));
    assert.ok(mdText.includes("Private Internal Mind Stack"));

    // 8. Verify GET /health on bulletin-mcp (200) and GET / on orchestrator serves index.html (200)
    const mcpHealthRootRes = await fetch(`${mcpUrl}/health`);
    assert.equal(mcpHealthRootRes.status, 200);
    const mcpHealthJson = (await mcpHealthRootRes.json()) as { server: string };
    assert.equal(mcpHealthJson.server, "bulletin-mcp");

    const webRootRes = await fetch(`${orchBase}/`);
    assert.equal(webRootRes.status, 200);
    const webHtml = await webRootRes.text();
    assert.ok(webHtml.includes("Calm Karen Down"));

    // 9. Verify external /swarm telemetry flow allocates a fresh room_id (2 Karens + 3 Citizens)
    const extSessionRes = await fetch(`${orchBase}/api/telemetry/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        group_name: "Local Community Board",
        claim: "I deserve a full cash refund on a 6-month-old opened blender with no receipt",
        karens: [
          { id: "karen_manager_summoner", name: "Deborah" },
          { id: "karen_hoa_crusader", name: "Karen" },
        ],
        citizens: [
          { id: "citizen_priya_socratic", name: "Priya" },
          { id: "citizen_elena_steelman", name: "Elena" },
          { id: "citizen_marcus_streetsmart", name: "Marcus" },
        ],
        create_mcp_room: true,
      }),
    });
    assert.equal(extSessionRes.status, 200);
    const extSnap = (await extSessionRes.json()) as {
      room_id: string | null;
      agents: Array<{ role: string; name: string }>;
      karens_metrics: Array<{ karen_name: string; conviction_score: number; anger_level: number }>;
    };
    assert.ok(extSnap.room_id, "Expected room_id to be assigned on /api/telemetry/session");
    assert.notEqual(extSnap.room_id, snap.room_id, "Each session must receive a fresh room_id");
    assert.equal(extSnap.agents.length, 5);
    assert.equal(extSnap.agents.filter((a) => a.role === "karen").length, 2);
    assert.equal(extSnap.karens_metrics.length, 2);

    const mcpResetCheck = await fetch(`${mcpUrl}/health`);
    const mcpHealth = (await mcpResetCheck.json()) as {
      activeRoomId: string;
      roomCount: number;
      room: { room_id: string; member_names: string[]; message_count: number };
    };
    assert.equal(mcpHealth.activeRoomId, extSnap.room_id);
    assert.ok(mcpHealth.roomCount >= 3);
    assert.equal(mcpHealth.room.member_names.length, 5);
    assert.equal(mcpHealth.room.message_count, 0);

    // 9b. Verify messages posted to the old room_id do NOT leak into the active session
    await handle.mcpClient.sendGroupMessage("Alex", "Stale room message", null, snap.room_id!);
    await new Promise((r) => setTimeout(r, 120));
    const activeStateBefore = (await (await fetch(`${orchBase}/api/state`)).json()) as {
      messages: Array<unknown>;
    };
    assert.equal(
      activeStateBefore.messages.length,
      0,
      "Messages posted to an older room_id must not bleed into the active room UI"
    );

    const prevCount = receivedEvents.length;
    const statusesRes = await fetch(`${orchBase}/api/telemetry/statuses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        updates: [
          { agent_name: "Priya", status: "THINKING", thought_preview: "Reading new messages..." },
          { agent_name: "Deborah", status: "TYPING", thought_preview: "Drafting reply..." },
        ],
      }),
    });
    assert.equal(statusesRes.status, 200);

    const thoughtRes = await fetch(`${orchBase}/api/telemetry/thought`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_name: "Priya",
        turn: 1,
        thought_preview: "Asking a calm Socratic question",
        full_thought_process: "Walk through how the blender serial number works.",
        decision: "SPEAK",
        urgency: 4,
      }),
    });
    assert.equal(thoughtRes.status, 200);

    const metricsRes = await fetch(`${orchBase}/api/telemetry/karen-metrics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        karen_name: "Karen",
        turn: 1,
        turns_survived: 1,
        conviction_score: 85,
        anger_level: 7,
        state_reason: "Testing second Karen metrics update.",
      }),
    });
    assert.equal(metricsRes.status, 200);

    await new Promise((r) => setTimeout(r, 150));
    const postExtEvents = receivedEvents.slice(prevCount);
    assert.ok(
      postExtEvents.some((e) => e.type === "agent_status" && e.payload.agent_name === "Priya"),
      "Missing Priya agent_status WS event"
    );
    assert.ok(
      postExtEvents.some((e) => e.type === "agent_status" && e.payload.agent_name === "Deborah"),
      "Missing Deborah agent_status WS event"
    );
    const priyaThoughtEvt = postExtEvents.find(
      (e) => e.type === "agent_thought" && e.payload.agent_name === "Priya"
    );
    assert.ok(priyaThoughtEvt && priyaThoughtEvt.type === "agent_thought");
    assert.equal(priyaThoughtEvt.payload.agent_id, "citizen_priya_socratic");

    const stateAfterExtRes = await fetch(`${orchBase}/api/state`);
    const stateAfterExt = (await stateAfterExtRes.json()) as {
      karens_metrics: Array<{ karen_name: string; conviction_score: number; anger_level: number }>;
    };
    const karen2 = stateAfterExt.karens_metrics.find((k) => k.karen_name === "Karen");
    assert.ok(karen2);
    assert.equal(karen2.conviction_score, 85);
    assert.equal(karen2.anger_level, 7);

    // 10. Verify external MCP create_room (and POST /admin/rooms) syncs :3004 via SSE room_created
    const directCreateRes = await fetch(`${mcpUrl}/admin/rooms`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        group_name: "SSE Synced Room",
        member_names: ["Karen", "Alex", "Nina"],
      }),
    });
    assert.equal(directCreateRes.status, 201);
    const createdInfo = (await directCreateRes.json()) as { room_id: string };
    await new Promise((r) => setTimeout(r, 200));

    const stateAfterResetRes = await fetch(`${orchBase}/api/state`);
    const stateAfterReset = (await stateAfterResetRes.json()) as {
      room_id: string | null;
      scenario: { group_name: string };
      agents: Array<{ name: string }>;
      messages: Array<unknown>;
    };
    assert.equal(stateAfterReset.room_id, createdInfo.room_id);
    assert.equal(stateAfterReset.scenario.group_name, "SSE Synced Room");
    assert.equal(stateAfterReset.agents.length, 3);
    assert.equal(stateAfterReset.messages.length, 0);

    // 11. Verify pre-created MCP room_id binds cleanly in /api/telemetry/session without duplicate creation
    const preCreated = await handle.mcpClient.createRoom("Pre-Created Swarm Room", ["Karen", "Priya"]);
    const bindRes = await fetch(`${orchBase}/api/telemetry/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: preCreated.room_id,
        group_name: "Pre-Created Swarm Room",
        claim: "Testing explicit room_id binding",
        karens: [{ id: "karen_hoa_crusader", name: "Karen" }],
        citizens: [{ id: "citizen_priya_socratic", name: "Priya" }],
      }),
    });
    assert.equal(bindRes.status, 200);
    const boundSnap = (await bindRes.json()) as { room_id: string | null };
    assert.equal(boundSnap.room_id, preCreated.room_id);
    const roomsRes = await fetch(`${orchBase}/api/rooms`);
    assert.equal(roomsRes.status, 200);
    const roomsJson = (await roomsRes.json()) as {
      active_room_id: string;
      rooms: Array<{ room_id: string }>;
    };
    assert.equal(roomsJson.active_room_id, preCreated.room_id);
    assert.ok(roomsJson.rooms.length >= 4);

    // 12. Verify bulletin-mcp wait_for_messages emits agent_activity SSE and drives READING -> THINKING -> IDLE
    const evtIdx12 = receivedEvents.length;
    const priyaClient = new Client({ name: "smoke-priya", version: "0.1.0" });
    await priyaClient.connect(new StreamableHTTPClientTransport(new URL(`${mcpUrl}/mcp`)));
    try {
      const waitPromise = priyaClient.callTool({
        name: "wait_for_messages",
        arguments: {
          room_id: preCreated.room_id,
          ignore_sender: "Priya",
          timeout_ms: 2500,
        },
      });
      await new Promise((r) => setTimeout(r, 80));
      const postedForPriya = await handle.mcpClient.sendGroupMessage(
        "Karen",
        "Wind chimes at 6am should be banned!",
        null,
        preCreated.room_id
      );
      await waitPromise;
      // Allow 900ms READING -> THINKING transition timer to fire
      await new Promise((r) => setTimeout(r, 1050));
      // Park Priya listening again so SSE emits activity:"listening" -> IDLE
      await priyaClient.callTool({
        name: "wait_for_messages",
        arguments: {
          room_id: preCreated.room_id,
          since_message_id: postedForPriya.message_id,
          ignore_sender: "Priya",
          timeout_ms: 500,
        },
      });
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      await priyaClient.close().catch(() => {});
    }

    const priyaStatuses = receivedEvents
      .slice(evtIdx12)
      .filter((e): e is Extract<TelemetryEvent, { type: "agent_status" }> =>
        e.type === "agent_status" && e.payload.agent_name === "Priya"
      )
      .map((e) => e.payload.status);
    const readingIdx = priyaStatuses.indexOf("READING");
    const thinkingIdx = priyaStatuses.indexOf("THINKING", Math.max(0, readingIdx));
    const idleIdx = priyaStatuses.indexOf("IDLE", Math.max(0, thinkingIdx));
    assert.ok(readingIdx >= 0, `Expected READING status for Priya, got: ${priyaStatuses.join(", ")}`);
    assert.ok(thinkingIdx > readingIdx, `Expected THINKING after READING, got: ${priyaStatuses.join(", ")}`);
    assert.ok(idleIdx > thinkingIdx, `Expected IDLE after THINKING, got: ${priyaStatuses.join(", ")}`);

    // 13. Verify TranscriptWatcher streams thoughts + KarenTurnSnapshot + metrics deltas + deduplication
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ckd-watch-"));
    try {
      const transcriptPath = path.join(tmpDir, "transcript_full.jsonl");
      fs.writeFileSync(transcriptPath, "", "utf8");

      const watchSessionRes = await fetch(`${orchBase}/api/telemetry/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_name: "Transcript Watcher Test",
          claim: "Testing live transcript streaming",
          karens: [{ id: "karen_hoa_crusader", name: "Karen" }],
          citizens: [{ id: "citizen_priya_socratic", name: "Priya" }],
          create_mcp_room: true,
        }),
      });
      assert.equal(watchSessionRes.status, 200);
      const watchSnap = (await watchSessionRes.json()) as { room_id: string };

      const watchRegRes = await fetch(`${orchBase}/api/telemetry/watch-transcripts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room_id: watchSnap.room_id,
          agents: [{ agent_name: "Karen", transcript_path: transcriptPath }],
        }),
      });
      assert.equal(watchRegRes.status, 200);

      const evtIdx13 = receivedEvents.length;
      const karenThoughtPayload = {
        agent_name: "Karen",
        thought_preview: "Testing transcript watcher",
        full_thought_process: "Watching transcript lines stream live.",
        planned_message_draft: "Fine, maybe a total ban is tough!",
        decision: "SPEAK",
        urgency: 4,
        reply_to_message_id: null,
        pass_reason: null,
        reflection_note: "First reaction",
        conviction_score: 85,
        anger_level: 7,
        turns_survived: 1,
        state_reason: "Challenged on neighborhood vote.",
        conceded: false,
        rage_quit: false,
      };
      const transcriptLine = {
        step_index: 5,
        type: "PLANNER_RESPONSE",
        created_at: new Date().toISOString(),
        tool_calls: [
          {
            name: "call_mcp_tool",
            args: {
              ServerName: "bulletin-swarm_bulletin",
              ToolName: "post_message",
              Arguments: {
                room_id: watchSnap.room_id,
                sender: "Karen",
                text: "Fine, maybe a total ban is tough!",
              },
            },
          },
          {
            name: "send_message",
            args: {
              Recipient: "coord-1",
              Message: JSON.stringify(karenThoughtPayload),
            },
          },
        ],
      };
      fs.appendFileSync(transcriptPath, JSON.stringify(transcriptLine) + "\n", "utf8");
      await new Promise((r) => setTimeout(r, 450));

      const watchEvents = receivedEvents.slice(evtIdx13);
      const watchedThought = watchEvents.find(
        (e): e is Extract<TelemetryEvent, { type: "agent_thought" }> =>
          e.type === "agent_thought" && e.payload.agent_name === "Karen"
      );
      assert.ok(watchedThought, "Expected agent_thought streamed by TranscriptWatcher");
      assert.equal(watchedThought.payload.turn, 1);
      assert.ok(watchedThought.payload.karen_turn_snapshot, "Expected karen_turn_snapshot on Karen thought");
      assert.equal(watchedThought.payload.karen_turn_snapshot.conviction_score, 85);
      assert.equal(watchedThought.payload.karen_turn_snapshot.conviction_delta, -15);
      assert.equal(watchedThought.payload.karen_turn_snapshot.anger_level, 7);
      assert.equal(watchedThought.payload.karen_turn_snapshot.anger_delta, 1);

      const watchedMetrics = watchEvents.find(
        (e): e is Extract<TelemetryEvent, { type: "karen_metrics" }> =>
          e.type === "karen_metrics" && e.payload.conviction_score === 85
      );
      assert.ok(watchedMetrics, "Expected karen_metrics streamed by TranscriptWatcher");
      assert.equal(watchedMetrics.payload.conviction_delta, -15);
      assert.equal(watchedMetrics.payload.anger_level, 7);
      assert.equal(watchedMetrics.payload.anger_delta, 1);

      // Re-POSTing the identical thought via HTTP should deduplicate cleanly
      const dupRes = await fetch(`${orchBase}/api/telemetry/thought`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(karenThoughtPayload),
      });
      assert.equal(dupRes.status, 200);
      const dedupState = (await (await fetch(`${orchBase}/api/state`)).json()) as {
        agents: Array<{ name: string; thoughts: Array<unknown> }>;
      };
      const karenAgent = dedupState.agents.find((a) => a.name === "Karen");
      assert.ok(karenAgent);
      assert.equal(karenAgent.thoughts.length, 1, "Duplicate thought must not be added twice");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 14. Verify zero-HTTP project-local TelemetryInboxWatcher flow (session.json -> watch-transcripts.json -> events.jsonl -> state.json)
    const inboxTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ckd-inbox-tx-"));
    try {
      const inboxRoom = await handle.mcpClient.createRoom("Inbox Flow Room", ["Karen", "Priya"]);
      fs.writeFileSync(
        path.join(inboxDir, "session.json"),
        JSON.stringify({
          room_id: inboxRoom.room_id,
          group_name: "Inbox Flow Room",
          claim: "Zero HTTP telemetry test",
          karens: [{ id: "karen_hoa_crusader", name: "Karen" }],
          citizens: [{ id: "citizen_priya_socratic", name: "Priya" }],
          create_mcp_room: false,
        }),
        "utf8"
      );
      await new Promise((r) => setTimeout(r, 350));

      const inboxApiState = (await (await fetch(`${orchBase}/api/state`)).json()) as {
        room_id: string;
        agents: Array<{ name: string }>;
      };
      assert.equal(inboxApiState.room_id, inboxRoom.room_id);
      assert.equal(inboxApiState.agents.length, 2);

      const stateFileAfterSession = JSON.parse(
        fs.readFileSync(path.join(inboxDir, "state.json"), "utf8")
      ) as { room_id: string; agents: Array<{ name: string }> };
      assert.equal(stateFileAfterSession.room_id, inboxRoom.room_id);
      assert.equal(stateFileAfterSession.agents.length, 2);

      const inboxTranscript = path.join(inboxTmpDir, "transcript_full.jsonl");
      fs.writeFileSync(inboxTranscript, "", "utf8");
      fs.writeFileSync(
        path.join(inboxDir, "watch-transcripts.json"),
        JSON.stringify({
          room_id: inboxRoom.room_id,
          agents: [{ agent_name: "Karen", transcript_path: inboxTranscript }],
        }),
        "utf8"
      );
      await new Promise((r) => setTimeout(r, 250));

      const evtIdx14 = receivedEvents.length;
      const inboxThoughtPayload = {
        agent_name: "Karen",
        thought_preview: "Testing inbox-wired transcript watcher",
        full_thought_process: "Testing full zero-HTTP flow.",
        planned_message_draft: "Okay maybe I overreacted!",
        decision: "SPEAK",
        urgency: 3,
        reply_to_message_id: null,
        pass_reason: null,
        reflection_note: "Inbox check",
        conviction_score: 75,
        anger_level: 4,
        turns_survived: 1,
        state_reason: "Inbox watcher test.",
        conceded: false,
        rage_quit: false,
      };
      fs.appendFileSync(
        inboxTranscript,
        JSON.stringify({
          step_index: 2,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          tool_calls: [
            {
              name: "send_message",
              args: {
                Recipient: "coord-1",
                Message: JSON.stringify(inboxThoughtPayload),
              },
            },
          ],
        }) + "\n",
        "utf8"
      );
      await new Promise((r) => setTimeout(r, 450));

      const inboxEvents = receivedEvents.slice(evtIdx14);
      assert.ok(
        inboxEvents.some(
          (e) =>
            e.type === "agent_thought" &&
            e.payload.agent_name === "Karen" &&
            e.payload.thought_preview === "Testing inbox-wired transcript watcher"
        ),
        "Expected agent_thought streamed via watch-transcripts.json"
      );

      fs.appendFileSync(
        path.join(inboxDir, "events.jsonl"),
        JSON.stringify({
          type: "karen_metrics",
          payload: {
            karen_name: "Karen",
            conviction_score: 10,
            anger_level: 1,
            turns_survived: 2,
            simulation_status: "completed",
            end_reason: "convinced",
          },
        }) + "\n",
        "utf8"
      );
      await new Promise((r) => setTimeout(r, 350));

      const finalStateFile = JSON.parse(
        fs.readFileSync(path.join(inboxDir, "state.json"), "utf8")
      ) as {
        status: string;
        karen_metrics: { conviction_score: number; anger_level: number; end_reason: string | null };
      };
      assert.equal(finalStateFile.status, "completed");
      assert.equal(finalStateFile.karen_metrics.conviction_score, 10);
      assert.equal(finalStateFile.karen_metrics.anger_level, 1);
      assert.equal(finalStateFile.karen_metrics.end_reason, "convinced");
    } finally {
      fs.rmSync(inboxTmpDir, { recursive: true, force: true });
    }

    console.log("orchestrator smoke-test PASSED");
  } finally {
    ws.close();
    await handle.close();
    mcpHttp.close();
    fs.rmSync(inboxDir, { recursive: true, force: true });
    fs.rmSync(mcpLogDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("orchestrator smoke-test FAILED:", err);
  process.exit(1);
});
