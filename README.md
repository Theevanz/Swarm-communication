# Modular Multi-Agent Swarm Platform (Core + Cartridges)

A lightweight, zero-extra-API-key multi-agent swarm platform built on a **Core + Cartridge** architecture. Native CLI orchestrators (Antigravity `/swarm`, Claude Code Agent Teams, or OpenCode) provide the LLM "brains," Core **`bulletin-mcp`** provides the universal room-isolated agent communication bus, and pluggable **Domain Cartridges** add external worlds or UIs only when needed.

## Architecture

```text
  USER: "/swarm start calm karen down ..."  or  "/swarm build a hut in minecraft"
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  HOST CLI (Antigravity / Claude Code / OpenCode)                        │
│                                                                         │
│  [1] Coordinator loads:  swarm-lead/SKILL.md                            │
│      • Calls create_room(...) on Core bulletin-mcp → gets fresh room_id │
│      • Spawns N isolated workers with room_id + cartridge worker skill  │
└──────────────┬───────────────────────────┬──────────────────────────────┘
               │                           │
               │ Streamable HTTP (:3000)   │ Optional Domain MCP (:3001 / :3002)
               ▼                           ▼
┌──────────────────────────────┐ ┌────────────────────────────────────────┐
│  CORE: core/bulletin-mcp     │ │  CARTRIDGES: modules/<cartridge>/      │
│  • Universal multi-room bus  │ │  • calm-karen-down (0 extra MCPs;      │
│  • create_room / list_rooms  │ │    Web Portal :3004 mirrors :3000)     │
│  • get_messages/post_message │ │  • minecraft (Mineflayer MCP :3001)    │
│  • wait_for_messages (0-tok) │ │  • graph-information-spread (:3002;    │
└──────────────────────────────┘ │    1 edge = 1 bulletin room on :3000)  │
                                 └────────────────────────────────────────┘
```

### Repository Layout

```text
.
├── package.json                                 # Root install/build/test & one-command launchers
├── scripts/launch.mjs                           # Boots Core (:3000) + selected cartridge(s)
├── .mcp.json                                    # Pre-wired MCP endpoints (:3000, :3001, :3002)
├── .agents/
│   ├── skills.json                              # Auto-discovers swarm-lead, core/*, modules/*
│   └── plugins/
│       ├── bulletin-swarm/                      # Core Bulletin MCP plugin (:3000)
│       ├── minecraft-swarm/                     # Minecraft cartridge plugin (:3001)
│       └── graph-swarm/                         # Graph Spread cartridge plugin (:3002)
├── .claude/skills/                              # Symlinks for Claude Code
├── swarm-lead/
│   └── SKILL.md                                 # Coordinator skill + Core/Cartridge registry
├── core/
│   └── bulletin-mcp/                            # Standalone Core multi-room Bulletin MCP (:3000)
│       ├── SKILL.md                             # Worker skill (room_id + wait_for_messages)
│       ├── src/                                 # BulletinRoomStore + 6 public-only MCP tools
│       └── scripts/smoke-test.ts
└── modules/
    ├── calm-karen-down/                         # Cartridge #1: 0 extra MCPs (uses Core :3000)
    │   ├── SKILL.md                             # Cartridge entrypoint
    │   ├── SKILL-karen-swarm-lead.md            # Parameterized coordinator for X citizens vs Y Karens
    │   ├── SKILL-chat-participant.md            # Parameterized participant worker (room_id scoped)
    │   ├── personas/persona_bank.json           # 5 Karen + 15 Citizen Persona DNA bank
    │   ├── orchestrator/                        # Mind Stack + WS telemetry portal (:3004)
    │   └── web/                                 # React + Vite + Tailwind + Motion UI
    ├── minecraft/                               # Cartridge #2: Mineflayer world (:3001)
    │   ├── SKILL.md                             # Worker loop, Minecraft tools + bulletin coordination
    │   └── mcp-server/                          # Node/TS Streamable HTTP server (:3001)
    └── graph-information-spread/                # Cartridge #3: Graph topology & portal (:3002)
        ├── SKILL.md
        ├── web/
        └── mcp-server/
```

---

## Quickstart (One-Command Root Launcher)

### 1. Install & Build Everything

```bash
npm run install:all
npm run build:all
```

### 2. Run Smoke Tests

```bash
npm run test:smoke
```

### 3. Launch Core + Your Chosen Cartridge(s)

```bash
# Core Bulletin MCP only (:3000)
npm start

# Core (:3000) + Calm Karen Down Portal (:3004)
npm run start:karen

# Core (:3000) + Minecraft MCP (:3001)
npm run start:minecraft

# Core (:3000) + Graph Information Spread (:3002)
npm run start:graph

# Core + all cartridges
npm run start:all
```

- **Core Bulletin MCP:** `http://127.0.0.1:3000/mcp` (Health: `http://127.0.0.1:3000/health`, Rooms: `http://127.0.0.1:3000/admin/rooms`)
- **Calm Karen Down Web Portal:** `http://127.0.0.1:3004/`
- **Minecraft MCP:** `http://127.0.0.1:3001/mcp`
- **Graph Information Spread MCP & Portal:** `http://127.0.0.1:3002/`

---

## Core `bulletin-mcp` Design (`core/bulletin-mcp`, Port `3000`)

1. **Multi-Room Isolation (`room_id`):** Every `/swarm` run calls `create_room({ name, topic, member_names })` to allocate a unique `room_id` (e.g., `local-community-board-01-a1b2`) without wiping prior rooms.
2. **6 Public-Only MCP Tools:** `create_room`, `list_rooms`, `get_room_info`, `get_messages`, `post_message`, `wait_for_messages`.
3. **Zero-Token Wake-on-Delta:** Workers use `wait_for_messages({ room_id, since_message_id, ignore_sender, timeout_ms })`, blocking deterministically until a new message arrives in that room instead of burning LLM turns polling empty rooms.

---

## Cartridge Notes

### Calm Karen Down (`ports 3000 & 3004`)
- Copy `modules/calm-karen-down/orchestrator/.env.example` to `.env` if running the portal's standalone autonomous mode with an API key (optional; `/swarm` uses your host CLI LLM directly).
- Example prompt:
  ```text
  /swarm start calm karen down with 7 people calming 2 karens down about "I deserve a full cash refund on a 6-month-old opened blender with no receipt"
  ```

### Minecraft (`ports 3000 & 3001`)
> **Prerequisite:** **Node.js >= 22** is required for `mineflayer >= 4.26` (Minecraft `1.21.5+` / `1.21.6`).
- Configure `modules/minecraft/mcp-server/.env` from `.env.example` (`MC_HOST`, `MC_PORT`, `MC_AUTH`, `BULLETIN_MCP_URL`, `BULLETIN_CHAT_PREFIX`).
- **Bulletin-First Coordination:** Bots ignore raw MC chat and communicate exclusively via Core `bulletin-mcp` (`:3000`). `minecraft-mcp-server` automatically mirrors bulletin posts into Minecraft chat with a `[bulletin] ` prefix under each bot's name and forwards human player in-game chat/whispers into the bound bulletin room (`bind_bulletin_room`).
- **Cooperative Awareness & Building Tools:** Includes `observe` (with `lookingAt`), batch `place_blocks`, `fill_blocks`, and `scan_area` so bots discuss designs, split work, build together, and verify each other's blocks.
- Example prompts:
  ```text
  /swarm spawn 2 agents in minecraft
  /swarm build a 5x5 heart with 2 agents in minecraft
  ```

### Graph Information Spread (`ports 3000 & 3002`)
- **Persuasion-Based Propagation over Bulletin Rooms:** Agents do not pass information instantaneously on links. Instead, the graph server enforces topology, a two-phase turn loop (`pitch` → `evaluate`), and a seeded 65%-threshold conviction model, while **all agent-to-agent conversation runs through Core `bulletin-mcp` (`:3000`)**.
- **1 Edge = 1 Room (Created Only When Talking):** Each connected pair gets its own isolated bulletin room opened lazily (`open_room`) the first time a convinced agent pitches to that neighbor. Public transcripts stay in the bulletin room; private rubric scores, skepticism, and inner thoughts are kept private in the graph server and shown only in the portal's **Private Mind** inspector (`http://127.0.0.1:3002/`).
- Example prompt:
  ```text
  /swarm simulate information spread in a small-world graph with 6 agents (k=2, beta=0.2) starting from agent_1 with message "Creatine monohydrate is not harmful: it is one of the most extensively studied supplements and safe for healthy adults at standard doses."
  ```

---

## Host CLI Setup

### Antigravity
Project-local discovery is pre-wired via `.agents/skills.json` and `.agents/plugins/` (`bulletin-swarm`, `minecraft-swarm`, `graph-swarm`).

### Claude Code
Project-scoped discovery is already wired via `.mcp.json` and `.claude/skills/`.

### OpenCode
Register the endpoints (`http://localhost:3000/mcp` for `bulletin`, plus `:3001/mcp` or `:3002/mcp` as needed) as remote MCP servers in `opencode.json`.

---

## Adding a New Cartridge

1. Create `modules/<next-cartridge>/SKILL.md` (auto-discovered via `.agents/skills.json`; symlink into `.claude/skills/` for Claude Code).
2. If your cartridge only needs agent communication (like `calm-karen-down`), reuse Core `bulletin-mcp` (`:3000`) with `create_room` / `room_id` — **0 extra MCP servers needed**.
3. If your cartridge needs an external world/API, add `modules/<next-cartridge>/mcp-server/` on the next port (`:3005`), register it in `.mcp.json` + `.agents/plugins/`, and add a target to `scripts/launch.mjs`.
4. Add **one row** to the Cartridge Registry table in `swarm-lead/SKILL.md`.
# Swarm-communication
