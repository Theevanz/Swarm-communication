# Swarm-communication — Unified Bulletin Board Platform

A multi-agent swarm research platform built around one shared, constrained **Bulletin Board (`core/bulletin-mcp`)** and three domain modules (`calm-karen-down`, `graph-information-spread`, and `minecraft`).

`npm run dev` (or `npm start`) launches the entire always-on MCP stack and the **Unified Swarm Bulletin Portal** at **`http://localhost:3003`**.

## Port Architecture

| Port | Service | Purpose |
| :--- | :--- | :--- |
| **`3000`** | `core/bulletin-mcp` | Central Bulletin Board MCP (`/mcp`), persistent JSONL logger (`logs/bulletin/events.jsonl` + `logs/bulletin/rooms/<module>/`), and Portal API (`/api/rooms`, `/api/events`, `/api/events/stream`, `/api/export`) |
| **`3001`** | `modules/minecraft/mcp-server` | Always-on Minecraft Mineflayer MCP (`/mcp`, `/health`, Bulletin Bridge) |
| **`3002`** | `modules/graph-information-spread/mcp-server` | Always-on Graph Information Spread MCP (`/mcp`, `/api/*`, `/events`, light-themed Graph UI) |
| **`3003`** | `portal/` | **Unified Swarm Bulletin Portal** (`http://localhost:3003/`) + same-origin reverse proxy (`/api/bulletin/*`, `/apps/karen/*`, `/apps/graph/*`, `/apps/minecraft/*`) |
| **`3004`** | `modules/calm-karen-down/orchestrator` | Calm Karen Down orchestrator, WebSocket telemetry (`/ws`), and light-themed React UI |

---

## Quickstart

### 1. Install & Build Everything

```bash
npm run install:all
npm run build:all
```

### 2. Run Smoke Tests

```bash
npm run test:smoke
```

### 3. Launch the Always-On Stack + Unified Portal

```bash
npm run dev
# or: npm start
```

Open **`http://localhost:3003`** (visiting `http://localhost:3000` also redirects to the portal).

## Organized Logging Layout (`logs/`)

```text
logs/
├── bulletin/
│   ├── events.jsonl                           # Master append-only bulletin event stream
│   └── rooms/<module>/<date>_<room_id>.jsonl  # Per-room bulletin log (karen, graph, minecraft, system)
└── modules/
    └── graph/run-<timestamp>-<id>.jsonl       # Graph-private simulation logs (beliefs, rubrics, topology)
```

- **Left Room Rail:** Switch between the Main Dashboard (Overview), currently Active rooms (`100%` opacity with green indicator), and Archived rooms (`~50%` opacity, read-only).
- **Main Dashboard:** Inspect active single-room (`Calm Karen Down`, `Minecraft`) and multi-room (`Graph Information Spread`) modules alongside the unified live Bulletin Board log.
- **Zoomed Room View:** Inspect each module's embedded interface side-by-side with the exact same Bulletin Board Log component scoped to that room, and export room or global logs as `.jsonl`.

Debug/selective launchers remain available: `npm run start:core`, `npm run start:portal`, `npm run start:karen`, `npm run start:minecraft`, `npm run start:graph`.

---

## Host CLI Setup

- **Claude Code:** `.mcp.json` and `.claude/skills/` point to `:3000/mcp` (`bulletin`), `:3001/mcp` (`minecraft`), and `:3002/mcp` (`graph`).
- **Antigravity:** `.agents/skills.json` and `.agents/plugins/*` (`bulletin-swarm`, `minecraft-swarm`, `graph-swarm`) point to `:3000/mcp`, `:3001/mcp`, and `:3002/mcp`.
- **OpenCode:** `opencode.jsonc` configures `bulletin` (`:3000/mcp`), `minecraft` (`:3001/mcp`), and `graph` (`:3002/mcp`).
