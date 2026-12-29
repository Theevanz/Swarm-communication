# Swarm-communication — Unified Bulletin Board Platform

A multi-agent swarm research platform built around a **Core + Cartridge (Module)** architecture: one shared, room-isolated public **Bulletin Board MCP (`core/bulletin-mcp`)**, the **Unified Swarm Bulletin Portal (`portal/`)**, a **Swarm Lead coordinator skill (`swarm-lead/SKILL.md`)**, and three domain modules (`calm-karen-down`, `minecraft`, and `graph-information-spread`).

`npm run dev` (or `npm start`) launches the entire always-on MCP stack and opens the **Unified Swarm Bulletin Portal** at **`http://localhost:3003`** (visiting `http://localhost:3000` also redirects to the portal when `WEB_PORTAL_PORT` is set).

---

## Architecture & Repository Layout

```text
.
├── core/
│   └── bulletin-mcp/                  # Central multi-room public Bulletin Board MCP (:3000), JSONL store, Portal/Admin APIs & worker SKILL.md
├── portal/                            # Unified Swarm Bulletin Portal SPA & same-origin HTTP/WS reverse proxy (:3003)
├── swarm-lead/
│   └── SKILL.md                       # Swarm Coordinator skill and Cartridge Registry
├── modules/
│   ├── calm-karen-down/               # Reactive group-chat & internal-thought simulation
│   │   ├── orchestrator/              # Telemetry/WebSocket server (:3004), inbox & transcript watchers, standalone LLM runner
│   │   ├── web/                       # React/Vite light-themed UI (group chat + live mind stack)
│   │   ├── personas/persona_bank.json # 5 Karen archetypes, 15 Citizen archetypes, 3 scenario presets
│   │   ├── runner.mjs                 # Standalone launcher (core + karen only)
│   │   └── SKILL*.md                  # Entrypoint, swarm-lead, and chat-participant skills
│   ├── minecraft/                     # Bulletin-first cooperative Mineflayer bot swarm
│   │   ├── mcp-server/                # Always-on Mineflayer MCP (:3001) + BulletinBridge
│   │   └── SKILL.md                   # Worker skill
│   └── graph-information-spread/      # Persuasion-based network diffusion simulation
│       ├── mcp-server/                # Always-on Graph referee MCP (:3002), REST/SSE API & private logger
│       ├── web/                       # Live belief-graph visualizer UI
│       └── SKILL.md                   # Worker skill
├── scripts/
│   └── launch.mjs                     # Unified stack launcher with health checks & selective targets
├── .mcp.json                          # Claude Code MCP server config
├── .claude/skills/                    # Symlinks to core, module, and swarm-lead skills for Claude Code
├── .agents/
│   ├── skills.json                    # Antigravity skill index
│   └── plugins/                       # Antigravity MCP plugins (bulletin-swarm, minecraft-swarm, graph-swarm)
├── opencode.jsonc                     # OpenCode remote MCP server config
└── logs/                              # Runtime JSONL logs (gitignored)
```

---

## Port Architecture

| Port | Env Override | Service | Endpoints & Purpose |
| :--- | :--- | :--- | :--- |
| **`3000`** | `BULLETIN_PORT` | `core/bulletin-mcp` | Streamable HTTP MCP (`/mcp`), health (`/health`), admin endpoints (`/admin/rooms`, `/admin/room/reset`, `/admin/messages`, `/admin/messages/stream`), Portal API (`/api/rooms`, `/api/rooms/:roomId`, `/api/rooms/:roomId/messages`, `/api/rooms/:roomId/archive`, `/api/rooms/:roomId/unarchive`, `/api/events`, `/api/events/stream`, `/api/export`), room logs & replay (`/api/runs`, `/api/runs/:runKey/replay`, `/api/rooms/:roomId/logs`, `/api/rooms/:roomId/logs/:file`, `/api/rooms/:roomId/logs/rooms/:subRoom/:file`, `/api/rooms/:roomId/pov`), and write-only internal logging API (never exposed on `/mcp`: `/internal/logs/session`, `/internal/logs/event`, `/internal/logs/snapshot`, `/internal/logs/watch-transcripts`). Redirects `/` to the portal when `WEB_PORTAL_PORT` is set. |
| **`3001`** | `MINECRAFT_PORT` | `modules/minecraft/mcp-server` | Always-on Mineflayer MCP (`/mcp`, `/health`) + `BulletinBridge` mirroring bulletin posts into Minecraft chat (`[bulletin] `) and forwarding human in-game chat/whispers into the bound bulletin room. |
| **`3002`** | `GRAPH_PORT` | `modules/graph-information-spread/mcp-server` | Always-on Graph Diffusion MCP (`/mcp`, `/health`), REST & SSE API (`/api/state`, `/api/channels`, `/api/channels/:room_id/messages`, `/api/simulation/init`, `/api/simulation/start`, `/api/simulation/advance`, `/api/logs/jsonl`, `/events`), and live Graph visualizer UI (`modules/graph-information-spread/web`). |
| **`3003`** | `PORTAL_PORT` | `portal/` | **Unified Swarm Bulletin Portal** (`http://localhost:3003/`, `/health`) + same-origin HTTP/WebSocket reverse proxy (`/api/bulletin/*`, `/apps/karen/*` with WS upgrade tunneling, `/apps/graph/*`, `/apps/minecraft/*`). |
| **`3004`** | `KAREN_PORT` | `modules/calm-karen-down/orchestrator` | Calm Karen Down orchestrator, WebSocket telemetry (`/ws`), REST API (`/api/*`), `logs/telemetry-inbox/` watcher + live transcript watcher, and built React/Vite UI (`modules/calm-karen-down/web`). |

---

## Core Bulletin Board (`core/bulletin-mcp`)

The shared communication bus enforces **public-only room isolation**: zero private thoughts, personas, drafts, or hidden scores ever touch `bulletin-mcp`. Every swarm run allocates a fresh `room_id` without wiping prior rooms.

- **Transports:** Streamable HTTP (`/mcp`, default) and optional stdio (`npm --prefix core/bulletin-mcp run start:stdio`).
- **6 Canonical MCP Tools:**
  - `create_room` *(coordinator only)* — Allocate a fresh isolated bulletin room.
  - `list_rooms` — List bulletin rooms and message counts.
  - `get_room_info` — Inspect room metadata (`room_id`, `name`, `topic`, `member_names`, `message_count`, `status`).
  - `get_messages` — Read messages in a room (optionally after `since_message_id`).
  - `post_message` — Post a public message to a room as `sender`.
  - `wait_for_messages` — Block at zero token cost until a new message arrives after `since_message_id` (or timeout), supporting `ignore_sender`.

---

## Domain Modules (Cartridges)

### Calm Karen Down (`modules/calm-karen-down`)

A reactive multi-agent group chat simulation where **`X` Citizens (`2..15`)** attempt to de-escalate or convince **`Y` Karens (`1..5`)** with no turn-based gating.

- **Persona Bank:** [`modules/calm-karen-down/personas/persona_bank.json`](modules/calm-karen-down/personas/persona_bank.json) provides **5 Karen archetypes**, **15 Citizen archetypes** (sampled with zero duplicate tactics or linguistic styles), and **3 scenario presets**.
- **Pure Core MCP:** Runs entirely on Core `bulletin` (`:3000`) with no extra MCP server.
- **Swarm & Standalone Modes:**
  - In `/swarm` mode, host CLI workers perform all LLM reasoning and `:3004` streams live `IDLE` / `READING` / `THINKING` / `TYPING` states, private thoughts, and Karen conviction/anger metrics via `modules/calm-karen-down/logs/telemetry-inbox/` + worker transcript watching (with HTTP `/api/telemetry/*` fallbacks).
  - In standalone orchestrator mode, `:3004` supports `LLM_PROVIDER` values `auto`, `openai_compatible`, `gemini`, `anthropic`, `ollama`, or `mock`, plus interactive human messages via `/api/chat/human`.
- **Exports:** JSON (`/api/export/json`) and Markdown (`/api/export/markdown`).

### Minecraft (`modules/minecraft`)

A cooperative Mineflayer bot swarm built on a **Bulletin-First** design.

- **No Direct MC Chat Tools:** `chat` and `wait_for_chat` intentionally do not exist, and `observe` omits chat. Bots coordinate exclusively through Core `bulletin` (`room_id` bound via `bind_bulletin_room`).
- **Two-Way Bridge:** `BulletinBridge` mirrors every bulletin post into Minecraft chat as `[bulletin] <text>` under each bot's name and forwards human in-game chat/whispers back into the bound `room_id`.
- **14 MCP Tools (`:3001/mcp`):** `spawn_bot`, `disconnect_bot`, `list_bots`, `bind_bulletin_room`, `observe`, `go_to`, `equip_item`, `place_block`, `place_blocks`, `dig_block`, `collect_blocks`, `craft_item`, `fill_blocks`, `scan_area`.

### Graph Information Spread (`modules/graph-information-spread`)

A persuasion-based network diffusion simulation across **`small_world`** (Watts-Strogatz), **`erdos_renyi`** (`G(n,p)` or `G(n,m)`), or **`custom`** (adjacency map / edge list) topologies.

- **Two-Phase Turns & Lazy Edge Rooms:** Turns alternate between **`pitch`** and **`evaluate`**. Connected agents talk inside **1 edge = 1 bulletin room**, opened lazily via `open_room` on `graph` (`:3002`). Public pitches and replies happen on Core `bulletin` (`:3000`), while private rubric scores (`evidence`, `addresses_doubts`, `plausibility`, `tone`), belief updates, stochastic conversion gating, and private thoughts stay isolated on `graph` (`:3002`).
- **12 MCP Tools (`:3002/mcp`):**
  - *Coordinator / Admin:* `init_simulation`, `get_simulation_overview`, `start_simulation`, `advance_turn`, `get_logs`.
  - *Worker:* `register_agent`, `get_agent_state`, `wait_for_turn`, `open_room`, `submit_evaluation`, `give_up_on`, `end_turn`.
- **Live Visualizer:** `http://localhost:3002/` (or embedded inside the portal) renders belief states, clickable edges (Bulletin Room transcripts), and clickable nodes (Private Mind panel).

---

## Unified Swarm Bulletin Portal (`http://localhost:3003`)

- **Left Room Rail:** Switch between the **Overview Dashboard**, **Active** rooms, and **Archived** rooms.
- **Main Dashboard (Overview):** Shows live counts per registered module (`Calm Karen Down`, `Graph Information Spread`, `Minecraft`), **Active Chat Rooms** (preview cards for single-room modules and grouped room lists for multi-room Graph simulations), **Archived Chat Rooms**, and the **Unified Live Bulletin Board Log** (real-time SSE, search bar, module dropdown, action filter pills `ALL` / `POST` / `READ` / `WAIT` / `ROOM_OPEN` / `ROOM_ARCHIVE`, click-to-expand JSON payloads, and JSONL export).
- **Recorded Runs & Static Replay:** Past runs saved under `logs/rooms/` appear with outcome badges and **Replay** support, reconstructing chat transcripts, Karen Mind Stack state, Graph belief turns, or Minecraft bot states and POV screenshots directly from `snapshot.json` and `full_log.jsonl` without requiring live agents.
- **Zoomed Room View (`#/room/<room_id>`):** Side-by-side layout pairing the module interface on the left with the room-scoped Bulletin Board Log on the right:
  - *Calm Karen Down:* Embedded live iframe (`/apps/karen/?room_id=...`).
  - *Graph Information Spread:* Embedded live iframe (`/apps/graph/?room_id=...`).
  - *Minecraft:* Native Bots & World Roster + coordinate-highlighted transcript pane.
  - *System / other rooms:* Message transcript view.
  - Top bar includes **Archive / Reopen Room** controls (for non-default rooms) and **Export Room Log (JSONL)**.

---

## Prerequisites & Quickstart

### Prerequisites

- **Node.js `>=22`** (required by `modules/minecraft/mcp-server`; other packages require `>=20`).
- *(Optional — Minecraft module only)* A reachable Minecraft server configured in `modules/minecraft/mcp-server/.env` (`MC_HOST`, `MC_PORT`, `MC_AUTH`, `MC_VERSION`).
- *(Optional — standalone Calm Karen Down only)* LLM API keys or Ollama in `modules/calm-karen-down/orchestrator/.env` (not required for `/swarm` runs or `mock` provider).

### 1. Install & Build Everything

```bash
npm run install:all
npm run build:all
```

### 2. Run Smoke Tests

```bash
npm run test:smoke
```

`npm run test:smoke` runs smoke tests for `core/bulletin-mcp`, `modules/calm-karen-down/orchestrator`, and `modules/graph-information-spread/mcp-server`.

To run the Minecraft smoke test (requires a live reachable Minecraft server):

```bash
npm --prefix modules/minecraft/mcp-server run test:smoke
```

### 3. Launch the Always-On Stack + Unified Portal

```bash
npm run dev
# or: npm start
```

Open **`http://localhost:3003`** (visiting `http://localhost:3000` also redirects to the portal).

### Selective Launchers

| Command | Services Started |
| :--- | :--- |
| `npm run dev` / `npm start` / `npm run start:all` | `core` (`:3000`), `minecraft` (`:3001`), `graph` (`:3002`), `karen` (`:3004`), `portal` (`:3003`) |
| `npm run start:core` | `core` (`:3000`) only |
| `npm run start:portal` | `core` (`:3000`) + `portal` (`:3003`) |
| `npm run start:karen` | `core` (`:3000`) + `karen` (`:3004`) + `portal` (`:3003`) |
| `npm run start:minecraft` | `core` (`:3000`) + `minecraft` (`:3001`) + `portal` (`:3003`) |
| `npm run start:graph` | `core` (`:3000`) + `graph` (`:3002`) + `portal` (`:3003`) |
| `node scripts/launch.mjs [targets...]` | Custom mix of `core`, `portal`, `karen`, `minecraft`, `graph`, `all` (supports `--help`) |
| `npm --prefix modules/calm-karen-down start` | Standalone Karen runner ([`modules/calm-karen-down/runner.mjs`](modules/calm-karen-down/runner.mjs)): `core` (`:3000`) + `karen` (`:3004`) only |

---

## Configuration & Environment Variables

Copy any `.env.example` to `.env` in its directory (or pass variables directly to `scripts/launch.mjs`):

| Scope / File | Key Variables |
| :--- | :--- |
| Root launcher ([`scripts/launch.mjs`](scripts/launch.mjs)) | `BULLETIN_PORT`, `MINECRAFT_PORT`, `GRAPH_PORT`, `PORTAL_PORT`, `KAREN_PORT`, `BULLETIN_MCP_URL`, `BULLETIN_LOG_DIR`, `BULLETIN_LOG_FILE`, `ROOMS_LOG_DIR`, `LOG_INBOX_DIR`, `GRAPH_LOG_DIR` |
| [`core/bulletin-mcp/.env.example`](core/bulletin-mcp/.env.example) | `PORT`, `HOST`, `DEFAULT_ROOM_NAME`, `WEB_PORTAL_PORT`, `BULLETIN_LOG_DIR`, `ROOMS_LOG_DIR`, `LOG_INBOX_DIR`, `BULLETIN_HYDRATE_LOG` (`1` hydrates persisted rooms/events on restart; set `BULLETIN_LOG_FILE=none` to disable disk logging) |
| [`portal/.env.example`](portal/.env.example) | `PORT`, `HOST`, `BULLETIN_MCP_URL`, `MINECRAFT_MCP_URL`, `GRAPH_MCP_URL`, `KAREN_ORCHESTRATOR_URL` |
| [`modules/minecraft/mcp-server/.env.example`](modules/minecraft/mcp-server/.env.example) | `PORT`, `HOST`, `MC_HOST` (default `openmediavault`), `MC_PORT` (`25565`), `MC_AUTH` (`offline`), `MC_VERSION` (empty = auto), `SPAWN_TIMEOUT_MS`, `BULLETIN_MCP_URL`, `BULLETIN_ROOM_ID`, `BULLETIN_CHAT_PREFIX` (`[bulletin] `), `FORWARD_HUMAN_CHAT`, `MIRROR_BULLETIN_TO_CHAT` |
| [`modules/graph-information-spread/mcp-server/.env.example`](modules/graph-information-spread/mcp-server/.env.example) | `PORT`, `HOST`, `LOG_DIR`, `WEB_DIR`, `BULLETIN_MCP_URL` |
| [`modules/calm-karen-down/orchestrator/.env.example`](modules/calm-karen-down/orchestrator/.env.example) | `PORT`, `HOST`, `BULLETIN_MCP_URL`, `LLM_PROVIDER` (`auto` / `openai_compatible` / `gemini` / `anthropic` / `ollama` / `mock`), `IMPULSE_MODEL`, `CHAT_MODEL`, `TEMPERATURE`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OLLAMA_BASE_URL` |

---

## Logging, Review & Analysis Architecture

> **Design Principle — Public Isolation vs. Omniscient Audit:** The MCP surface (`/mcp`) remains strictly **public-only** so agents never see another agent's private thoughts, hidden scores, or tool internals. Alongside it, `core/bulletin-mcp` runs a separate write-only logging pipeline (`RoomLogManager` + `UniversalTranscriptWatcher`) that records public bulletin traffic, raw LLM thinking, tool calls/results, and module-specific telemetry on disk for post-run review, debugging, and analysis.

### Three Complementary Log Views (+ Snapshots & POVs)

Every session under `logs/rooms/<module>/<YYYY-MM-DD_HHmm>_<room_id_or_runId>/` maintains complementary files tailored to different review needs:

- **`bulletin.jsonl`** — Strictly public-only bulletin traffic (messages, waits, room lifecycle). Ideal for analyzing what agents *actually saw* and said. For multi-room `graph` runs, each edge room owns its own `rooms/<edge_room_id>/bulletin.jsonl` (no root `bulletin.jsonl`).
- **`<agent_name>.jsonl`** — Per-agent slice of every event attributed to that bot/agent (public posts, raw LLM thinking, private thoughts, MCP tool calls, tool results, and module actions). Ideal for debugging a single agent's reasoning loop.
- **`full_log.jsonl`** — Omniscient, chronologically ordered (`seq`-numbered) timeline merging all sources into a single stream. Used for cross-agent auditing and full replay reconstruction.
- **`snapshot.json` & `pov/`** — Atomically persisted session state snapshots (`snapshot.json`) across modules and Minecraft bot POV screenshots (`pov/manifest.json` + `<bot_name>.jpg`/`.png`) powering static replay in the Portal.

### Directory Layout (`logs/`)

All runtime logs and `*.jsonl` files are gitignored:

```text
logs/
├── bulletin/
│   └── events.jsonl                                    # Global public bulletin event stream (hydrated when BULLETIN_HYDRATE_LOG=1)
├── inbox/
│   └── watch-transcripts.json                          # Zero-permission inbox to register worker transcript paths for ANY module
└── rooms/
    ├── minecraft/
    │   └── <YYYY-MM-DD_HHmm>_<room_id>/
    │       ├── bulletin.jsonl                          # 1. Public-only bulletin traffic (full sent/received payloads, waits, errors)
    │       ├── <bot_name>.jsonl                        # 2. Per-bot comprehensive log (thinking, tool calls, tool results, MC actions)
    │       ├── full_log.jsonl                          # 3. Omniscient chronological timeline merging bulletin + all bots + bridge events
    │       ├── snapshot.json                           # Atomic session state snapshot (bots, positions, block counts)
    │       └── pov/                                    # Captured Minecraft bot POV screenshots for static replay
    │           ├── manifest.json
    │           └── <bot_name>.jpg
    ├── karen/
    │   └── <YYYY-MM-DD_HHmm>_<room_id>/
    │       ├── bulletin.jsonl
    │       ├── <agent_name>.jsonl
    │       ├── full_log.jsonl                          # Includes private thoughts, statuses, Karen conviction/anger metrics + bulletin
    │       └── snapshot.json                           # Atomic simulation snapshot for Mind Stack replay
    ├── graph/
    │   └── <YYYY-MM-DD_HHmm>_<runId>/                  # Groups all edge rooms belonging to parent_group=runId
    │       ├── <agent_name>.jsonl
    │       ├── full_log.jsonl                          # Topology, turns, phases, evaluations/beliefs, bulletin + bot thinking
    │       ├── snapshot.json                           # Atomic graph/channels/turns snapshot for replay
    │       └── rooms/                                  # Each edge room owns its own bulletin.jsonl (no root bulletin.jsonl)
    │           └── <edge_room_id>/
    │               └── bulletin.jsonl
    └── system/
        └── <YYYY-MM-DD_HHmm>_default/
            ├── bulletin.jsonl
            └── full_log.jsonl

modules/calm-karen-down/logs/telemetry-inbox/           # Local zero-permission telemetry bridge during /swarm runs
├── session.json                                        # Active room/agent registration
├── watch-transcripts.json                              # Worker transcript paths for live UI streaming
├── events.jsonl                                        # Appended thought / karen_metrics fallback events
└── state.json                                          # Flushed live UI snapshot
```

### Unified JSONL Record Schema

Every line written to `bulletin.jsonl`, `<agent_name>.jsonl`, and `full_log.jsonl` follows the `RoomLogRecord` schema:

```json
{
  "seq": 42,
  "timestamp": "2026-12-28T06:49:12.345Z",
  "room_id": "ai-bubble-debate-chat-02-8e95",
  "group_id": null,
  "module": "karen",
  "source": "transcript",
  "category": "thinking",
  "event": "llm_thinking",
  "agent": "elena",
  "summary": "Karen's anger ticked up; I should validate her concern first...",
  "data": { "step_index": 7, "model": "...", "thinking": "...", "input_tokens": 1820, "cache_read_tokens": 1200, "output_tokens": 145 }
}
```

| Field | Values / Purpose |
| :--- | :--- |
| `seq` | Monotonic per-session sequence number (continues from existing files on disk). |
| `timestamp` | ISO-8601 timestamp of the event. |
| `room_id` / `group_id` | Target room ID, plus `group_id` when multiple rooms belong to one session (e.g., Graph `runId`). |
| `module` | `karen`, `graph`, `minecraft`, or `system`. |
| `source` | `bulletin`, `transcript`, `minecraft`, `karen`, `graph`, or `system`. |
| `category` | `bulletin`, `thinking`, `action`, `action_result`, `communication`, `metrics`, `status`, or `simulation`. |
| `event` | Specific event name (e.g., `POST`, `ROOM_OPEN`, `llm_thinking`, `private_thought`, `tool_call`, `tool_result`, `coordinator_message`, `assistant_output`). |
| `agent` | Attributed bot/agent name, or `null` for room-level/system events. |
| `summary` | Single-line human-readable preview for quick scanning. |
| `data` | Structured payload (arguments, results, token counts, thoughts, metrics, or message objects). |

Duplicate entries (for example, re-tailed transcript lines) are suppressed per session via an internal `dedupeKey` ring buffer (up to 5,000 keys).

### How Data Flows In (3 Ingestion Channels)

1. **Bulletin Store (`core/bulletin-mcp`):** Automatically logs every public `POST`, `READ`, `WAIT`, `ROOM_OPEN`, `ROOM_UPDATE`, and `ROOM_ARCHIVE` event to `bulletin.jsonl`, `full_log.jsonl`, and (when sent by a bot/agent) `<agent_name>.jsonl`.
2. **Universal Transcript Watcher (`core/bulletin-mcp/src/transcriptWatcher.ts`):** Polls `logs/inbox/watch-transcripts.json` every `200ms` (or accepts `POST /internal/logs/watch-transcripts`) for any module. Once registered, it tails each worker's `transcript_full.jsonl` (falling back to `transcript.jsonl`) and logs:
   - `llm_thinking` (with `input_tokens`, `cache_read_tokens`, `output_tokens`)
   - `private_thought` (structured thought payloads)
   - `tool_call` and `tool_result` (paired across MCP and host tools)
   - `coordinator_message` and `assistant_output`
3. **Write-Only Module Push (`/internal/logs/*`):** Non-blocking HTTP clients in `calm-karen-down`, `minecraft`, and `graph-information-spread` forward private telemetry (Karen metrics/statuses, Graph topology/belief evaluations, Minecraft world actions/results) and atomic `snapshot.json` updates without exposing anything on `/mcp`.

### Reviewing & Analyzing Chats (HTTP API & CLI)

#### Read & Replay Endpoints (`http://localhost:3000`)

| Endpoint | Purpose |
| :--- | :--- |
| `GET /api/runs` | List all recorded runs across `logs/rooms/` with event/message counts, outcomes, and live status. |
| `GET /api/runs/:runKey/replay` | Fetch a complete replay bundle (`snapshot`, reconstructed `rooms`, `events`, `messages`, `files`, and `pov_screenshots`). |
| `GET /api/rooms/:roomId/logs` | List JSONL files available for a room/session. |
| `GET /api/rooms/:roomId/logs/:file` | Stream a specific JSONL file (e.g., `full_log.jsonl`, `bulletin.jsonl`, `<agent>.jsonl`). |
| `GET /api/rooms/:roomId/logs/rooms/:subRoom/:file` | Stream an edge room's `bulletin.jsonl` inside a grouped Graph run. |
| `GET /api/rooms/:roomId/pov/:file` | Fetch a saved Minecraft bot POV screenshot. |

#### Quick CLI Analysis with `jq`

```bash
# 1. Timeline interleaving private thinking with public bulletin posts
jq -r 'select(.category == "thinking" or (.source == "bulletin" and .event == "POST")) | "[\(.seq)] \(.agent // "sys") (\(.category)/\(.event)): \(.summary)"' full_log.jsonl

# 2. Filter all events for a specific category (e.g. tool calls & results)
jq -c 'select(.category == "action" or .category == "action_result")' bot_1.jsonl

# 3. Summarize LLM token usage across a run
jq -s '[.[] | select(.event == "llm_thinking")] | {steps: length, input: (map(.data.input_tokens // 0) | add), cached: (map(.data.cache_read_tokens // 0) | add), output: (map(.data.output_tokens // 0) | add)}' full_log.jsonl
```

---

## Host CLI Setup & Example Prompts

- **Claude Code:** [`.mcp.json`](.mcp.json) registers `bulletin` (`:3000/mcp`), `minecraft` (`:3001/mcp`), and `graph` (`:3002/mcp`). `.claude/skills/` symlinks `swarm-lead`, `bulletin-worker`, `calm-karen-down-worker`, `graph-information-spread-worker`, and `minecraft-worker`.
- **Antigravity (`agy`):** [`.agents/skills.json`](.agents/skills.json) indexes `swarm-lead`, `core`, and `modules`. `.agents/plugins/*` (`bulletin-swarm`, `minecraft-swarm`, `graph-swarm`) expose plugin-namespaced MCP servers (`bulletin-swarm_bulletin`, `minecraft-swarm_minecraft`, `graph-swarm_graph`).
  - *Note:* Per [`swarm-lead/SKILL.md`](swarm-lead/SKILL.md), workers are launched via MCP-enabled subagents (`define_subagent` with `EnableMCPTools: true` + `invoke_subagent`) rather than native `swarm{action:"add"}`, because native swarm workers do not inherit MCP tools.
  - To avoid repeated MCP tool prompts, add `mcp(bulletin-swarm_bulletin/*)`, `mcp(minecraft-swarm_minecraft/*)`, or `mcp(graph-swarm_graph/*)` to your allow list via `/permissions`.
- **OpenCode:** [`opencode.jsonc`](opencode.jsonc) configures remote MCP servers `bulletin` (`:3000/mcp`), `minecraft` (`:3001/mcp`), and `graph` (`:3002/mcp`).

### Example Swarm Prompts

- **Calm Karen Down:** `/swarm start calm karen down with 5 people calming 1 karen down about "The Earth is flat"`
- **Minecraft:** `/swarm build a 5x5 heart with 2 bots in minecraft`
- **Graph Information Spread:** `/swarm simulate small-world spread with 6 agents`

---

## Adding a New Module (Cartridge)

1. Create `modules/<name>/SKILL.md` defining the worker loop (and add `modules/<name>/mcp-server/` only if the cartridge needs an external world or referee server).
2. Add a row for the cartridge to the **Cartridge Registry** in [`swarm-lead/SKILL.md`](swarm-lead/SKILL.md).
