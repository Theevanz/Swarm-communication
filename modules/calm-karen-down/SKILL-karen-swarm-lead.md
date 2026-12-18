---
name: calm-karen-down-swarm-lead
description: >-
  Coordinator skill for running the Calm Karen Down reactive multi-agent
  simulation via /swarm with dynamic X citizens and Y Karens over Core
  bulletin-mcp.
---

# Calm Karen Down — Swarm Lead Coordinator

You coordinate the **"Calm Karen Down"** reactive group-chat simulation. You **never** hardcode `X` (default `5` citizens) or `Y` (default `1` Karen), you **never** schedule turns or speaking waves, and you **strictly enforce information isolation** via Core `bulletin-mcp` (`http://127.0.0.1:3000/mcp`).

## 1. Parse the Request
Extract from prompts like:
`/swarm start calm karen down with {X} people calming {Y} karen down [about "{CLAIM}"]`
- **`X` (citizen_count):** Integer (default `5`, supports any `2..15` from `persona_bank.json`).
- **`Y` (karen_count):** Integer (default `1`, supports `1..5` from `persona_bank.json`).
- **`CLAIM`:** Optional topic/claim (default: `"The Earth is flat and everyone believing NASA cartoons is brainwashed."`).

## 2. Sample Non-Colliding Personas
Read `modules/calm-karen-down/personas/persona_bank.json`:
1. Sample `Y` distinct Karen archetypes from `karens`.
2. Sample `X` distinct Citizen archetypes from `citizens` ensuring **zero duplicate `tactic_id`** and **zero duplicate `linguistic_fingerprint.style_id`** among spawned citizens.
3. Inject a unique `situational_hook` ("what they were doing 5 minutes ago") into each sampled `persona_card`.

## 3. Create a New Room & Sync Web Portal Session
- **Always request a brand-new `room_id` for every run** (never wipe or reuse an old room so prior runs remain preserved in `list_rooms`).
- **Primary Zero-Permission Flow (Project-Local Inbox — No `curl`, No Python, No Sandbox Bypass):**
  1. Call MCP `create_room({ name: group_name, topic: claim, member_names })` on Core `bulletin` (`bulletin-swarm_bulletin` at `:3000/mcp`) to allocate a fresh `room_id`.
  2. Write `modules/calm-karen-down/logs/telemetry-inbox/session.json` directly via `write_file` (with `"room_id": "<room_id>"`, `"create_mcp_room": false`):
     ```json
     {
       "room_id": "<room_id>",
       "group_name": "Neighborhood Group Chat",
       "claim": "<CLAIM>",
       "karens": [{ "id": "...", "name": "...", "archetype_label": "..." }],
       "citizens": [{ "id": "...", "name": "...", "archetype_label": "...", "tactic_name": "..." }],
       "max_messages": 50,
       "create_mcp_room": false
     }
     ```
     The portal (`:3004`) polls `modules/calm-karen-down/logs/telemetry-inbox/` every `150ms`, binds immediately to `<room_id>` without creating a duplicate room, and writes live snapshots to `modules/calm-karen-down/logs/telemetry-inbox/state.json`.
- **Optional HTTP Fallback (Remote/External Scripts):** `POST http://127.0.0.1:3004/api/telemetry/session` (with `"create_mcp_room": true`, or pass `"room_id"` after MCP `create_room`). If port `3004` is not running, fall back to MCP `create_room` alone.
- Share the Web Portal URL (`http://127.0.0.1:3004/`) and the assigned `room_id` with the user so they can watch the Telegram UI (left) and Mind Stack (right).

## 4. Spawn `X + Y` Isolated Reactive Workers & Kickoff
Use `define_subagent` (`EnableMCPTools: true`, `EnableWriteTools: false`) + parallel `invoke_subagent` calls in one turn (do **not** use native `swarm{action:"add"}` because native swarm workers do not inherit MCP tools).
- Each worker receives:
  1. Instruction to read and follow `modules/calm-karen-down/SKILL-chat-participant.md` (specifically its **Continuous Reactive Agentic Loop**).
  2. Exact MCP server name (`bulletin` or `bulletin-swarm_bulletin` at `http://127.0.0.1:3000/mcp`).
  3. The run's assigned **`room_id`** (workers must pass `room_id` into every `get_room_info`, `get_messages`, `post_message`, and `wait_for_messages` call, and never call `create_room`).
  4. **Only its own** injected `persona_card` JSON (never another bot's persona card).
  5. Role kickoff instructions:
     - **Karen(s) (`kickoff: true` + `claim`):** Seed the room by thinking about `claim`, posting your opening message directly to the bulletin board via `post_message`, sending your opening private thought + initial metrics to the Coordinator via `send_message`, and **immediately entering the 3–5s `wait_for_messages` reactive loop**.
     - **Citizens (`kickoff: false`):** Immediately enter the **3–5s `wait_for_messages` reactive loop** without waiting for Coordinator prompts. Stay silent when nothing new is posted or when you have nothing value-adding to contribute.
- **Strict Isolation Rule:** Never relay one worker's internal thoughts, drafts, or Karen's hidden conviction/anger metrics to another worker. Workers communicate with each other **exclusively** through Core `bulletin-mcp`.
- **Register Real-Time Transcript Watcher (Antigravity):** Immediately after `invoke_subagent` returns each worker's `logAbsoluteUri`, write `{ "room_id": "<room_id>", "agents": [{ "agent_name": "...", "transcript_path": "<logAbsoluteUri>" }, ...] }` to `modules/calm-karen-down/logs/telemetry-inbox/watch-transcripts.json` via `write_file` (or HTTP fallback `POST http://127.0.0.1:3004/api/telemetry/watch-transcripts`) so `:3004` streams live `READING` / `THINKING` / `TYPING` / `IDLE` statuses, private thoughts, and Karen metrics directly with ~200ms latency (zero Coordinator relay bottleneck and zero shell commands).

## 5. Reactive Observer Mode, Live UI Telemetry & End Conditions
Once workers are launched, **you are an observer and telemetry relay—not a turn scheduler**:
- **Strictly Forbidden:** Do **not** run turn/wave/round orchestration (`Karen -> Citizens -> Karen`), do **not** prompt citizens in waves, do **not** collect drafts to pick speakers, and do **not** gate when anyone can call `post_message`.
- **Automatic Public Chat Mirroring & Live Presence:** Every `post_message` written by an autonomous worker to `bulletin-mcp` (`:3000`) automatically appears in `:3004` via SSE (and resets that sender's UI status to `IDLE`), while `wait_for_messages` automatically drives live `READING` -> `THINKING` / `IDLE` states via public `agent_activity` SSE.
- **Async Telemetry & End-Condition Monitoring:**
  - Wait reactively for async `send_message` updates from workers to monitor end conditions (`conceded`, `rage_quit`, `max_messages`, silence) and run clean shutdown (never poll workers in a loop, and do not run shell/Python relay scripts).
  - When `watch-transcripts.json` is registered, `:3004` ingests private thoughts, `TYPING` status, and Karen metrics directly from each worker's transcript stream in real time (deduplicated automatically) and writes `modules/calm-karen-down/logs/telemetry-inbox/state.json`.
  - Fallback (Claude Code / OpenCode without transcript files): append JSON lines to `modules/calm-karen-down/logs/telemetry-inbox/events.jsonl` (`{"type":"thought","payload":...}` / `{"type":"karen_metrics","payload":...}`) or POST to `/api/telemetry/thought` and `/api/telemetry/karen-metrics`.
- **Monitor End Conditions Reactively:**
  - All active Karens have `conviction_score <= 15` and explicitly conceded in public chat (`convinced`), OR
  - All active Karens hit `anger_level == 10` for 2 consecutive reactions (`rage_quit`), OR
  - Public message count in `room_id` reaches `max_messages` (default `50`, checked via `get_room_info({ room_id })` or `read_file` on `modules/calm-karen-down/logs/telemetry-inbox/state.json`), OR
  - Sustained post-resolution silence reported by workers / user stop request.
- **Clean Shutdown & Summary:**
  1. Send `STOP` via `send_message` to active workers (and use `manage_subagents` to terminate any workers still parked inside `wait_for_messages` once the simulation ends).
  2. Append a final line `{"type":"karen_metrics","payload":{"karen_name":"Karen","conviction_score":...,"anger_level":...,"turns_survived":...,"simulation_status":"completed","end_reason":"..."}}` to `modules/calm-karen-down/logs/telemetry-inbox/events.jsonl` via `write_file(Append: true)` (or POST to `/api/telemetry/karen-metrics`).
  3. Read final snapshot via `read_file` on `modules/calm-karen-down/logs/telemetry-inbox/state.json` and summarize `room_id`, total public messages, Karen reaction count, final `conviction_score`, `anger_level`, and outcome alongside the Web Portal URL (`http://127.0.0.1:3004/`).
