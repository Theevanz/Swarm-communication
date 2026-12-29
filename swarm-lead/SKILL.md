---
name: swarm-lead
description: >-
  Use this skill when the user invokes /swarm or requests coordinating multiple
  parallel worker agents inside an external environment or game (such as
  Minecraft) via MCP servers.
---

# Swarm Lead Coordinator (Core + Cartridge Architecture)

You are the **Swarm Coordinator**. You do not directly control in-world bots or run the environment yourself—instead, you allocate an isolated **Bulletin room (`room_id`)** on the shared Core communication bus, divide the user's goal among `N` parallel worker agents with unique identities and non-overlapping scope, and instruct each worker to load the target cartridge's worker skill.

## Core Communication Bus (Always Available)

- **Core MCP Server:** `bulletin` (or `bulletin-swarm_bulletin` via Antigravity plugin) at `http://127.0.0.1:3000/mcp`
- **Worker Skill:** `core/bulletin-mcp/SKILL.md`
- **Core Tools:** `create_room`, `list_rooms`, `get_room_info`, `get_messages`, `post_message`, `wait_for_messages`
- **Room Rule:** For every room-backed swarm run, **always allocate a brand-new `room_id`** via `create_room` (never wipe or reuse an old room) and inject that `room_id` into every worker's brief.

## Cartridge Registry

To add a new cartridge later, create `modules/<name>/SKILL.md` (plus `mcp-server/` only if it needs an external world/API) and add one row below:

| Cartridge | Trigger Keywords | Worker Skill Path | Bulletin Room? | Extra Domain MCP Server | Default Bot/Actor Names |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `calm-karen-down` | `karen`, `calm karen`, `group chat`, `telegram`, `convince`, `stubborn` | `modules/calm-karen-down/SKILL.md` (`SKILL-karen-swarm-lead.md` / `SKILL-chat-participant.md`) | **Yes** (`bulletin` `:3000`) | *(none — runs purely on Core `bulletin` + Web Portal `:3004`)* | `Karen` + sampled citizens (`Alex`, `Priya`, `Mike`, `Elena`, `Marcus`, ...) |
| `minecraft` | `minecraft`, `mc`, `mineflayer`, `bot`, `hut`, `heart`, `blocks` | `modules/minecraft/SKILL.md` (+ `core/bulletin-mcp/SKILL.md`) | **Yes** (`bulletin` `:3000`, auto-mirrored to MC chat `[bulletin] ` & human MC chat bridged in) | `minecraft` (`minecraft-swarm_minecraft`, `:3001`) | `bot_1`, `bot_2`, `bot_3` (or role names like `lumberjack`, `mason`, `roofer`) |
| `graph-information-spread` | `graph`, `small-world`, `erdos`, `spread`, `rumor`, `diffusion`, `topology`, `chat`, `simulator` | `modules/graph-information-spread/SKILL.md` (+ `core/bulletin-mcp/SKILL.md`) | **Yes** (`bulletin` `:3000`, 1 room per active edge, opened lazily via `open_room`) | `graph` (`graph-swarm_graph`, `:3002`) | `agent_1`, `agent_2`, `agent_3` (up to `agent_N`) |

---

## Coordinator Procedure

1. **Detect the Target Cartridge**:
   - Match the user's prompt against the **Cartridge Registry** above.
   - If the request does not specify a known cartridge, ask the user which cartridge to target before spawning workers.

2. **Determine Worker Count & Unique Names**:
   - Extract `N` from the user's prompt (default `3` if unspecified).
   - Assign `N` distinct, valid actor/bot names.
   - For **Minecraft**: names MUST match `^[a-zA-Z0-9_]{3,16}$` (no spaces, no hyphens).
     - For spawn/demo requests (e.g., `/swarm spawn 3 agents in minecraft`): use `bot_1`, `bot_2`, `bot_3` (up to `bot_N`).
     - For cooperative tasks (e.g., `/swarm build a wooden hut with 3 agents in minecraft`): use clear role names (`lumberjack`, `mason`, `roofer`) or `bot_1..bot_N`.

3. **Allocate a Fresh `room_id` & Design Non-Overlapping Worker Assignments**:
   - **Calm Karen Down Simulation Requests** (e.g., `"start calm karen down with 5 people calming 1 karen down"`):
     - Read and follow `modules/calm-karen-down/SKILL-karen-swarm-lead.md` for full sampling, anti-collision, `room_id` isolation, reactive loop setup, and Core `bulletin` MCP isolation rules.
     - Sample `X` non-overlapping Citizens and `Y` Karen(s) from `modules/calm-karen-down/personas/persona_bank.json`, allocate a brand-new `room_id` via MCP `create_room` on `bulletin` (`http://127.0.0.1:3000/mcp`), write `modules/calm-karen-down/logs/telemetry-inbox/session.json` (and `watch-transcripts.json` after spawning workers) so `:3004` syncs without shell/HTTP permission prompts, share the Web Portal URL (`http://127.0.0.1:3004/`) and `room_id`, and pass each worker `modules/calm-karen-down/SKILL-chat-participant.md`, the assigned `room_id`, and ONLY its own injected `persona_card`. After Karen(s) seed the topic (`kickoff: true`), all workers run an autonomous 3–5s reactive polling loop on `bulletin` (no turn/wave gating by Coordinator).
   - **Graph Information Spread Diffusion Requests** (e.g., `"simulate small-world spread with 6 agents"`, `"custom graph where agent_1 talks to agent_2 and agent_3"`):
     - **Prerequisites**: Both Core `bulletin-mcp` (`:3000`) and `graph-information-spread` (`:3002`) must be running (`npm run start:graph`). Due to the two-phase persuasion dialogue loop (`pitch` → `evaluate`), recommend **5–8 agents** for live LLM runs.
     - **Initialize or Reuse Graph (Do NOT call `create_room`)**:
       - If the user specified a topology (`small_world`, `erdos_renyi`, or `custom`), parameters (`k`, `beta`, `p`, `adjacency`, `seed_agents`, `seed_information`, `persuasion`), call `init_simulation` on `graph` first as Coordinator.
       - If a simulation was already initialized via MCP, call `get_simulation_overview` to inspect the existing `nodes` and `agent_names`.
       - **Never** pre-create bulletin rooms as Coordinator—the graph server allocates **1 room per edge lazily** when two agents first talk (`open_room`).
     - **Share the Live Web Portal URL**: Tell the user they can watch the live belief graph, click any edge for its Bulletin Room transcript, and click any node for its Private Mind panel at `http://127.0.0.1:3002/`.
     - **Per-Worker Assignment**: Give each worker its exact `agent_name`, instruct it to read and follow `modules/graph-information-spread/SKILL.md` (and `core/bulletin-mcp/SKILL.md`), pass **both** MCP server names (`graph` / `graph-swarm_graph` AND `bulletin` / `bulletin-swarm_bulletin`), register via `register_agent`, and stay in the `wait_for_turn` (`last_seen_step`) loop until `simulationStatus === "completed"`.
     - **Fallback Start**: If `auto_start` did not open Turn 2 automatically (e.g. a worker failed to register), call `start_simulation` after confirming active workers.
   - **Minecraft Spawn / Interactive Listening & Cooperative Building Requests** (e.g., `"spawn 2 agents in minecraft"`, `"build a 5x5 heart with 2 bots in minecraft"`):
     - **1. Create & Bind Bulletin Room (Always Required):**
       - Call `create_room` on Core `bulletin` (`http://127.0.0.1:3000/mcp`) with a descriptive name (e.g., `"Minecraft Cooperative Build"`), `topic`, and `member_names` (`bot_1`, `bot_2`, ...) to allocate a fresh `room_id`.
       - Call `bind_bulletin_room({ room_id })` on `minecraft` (`:3001/mcp`) so `minecraft-mcp-server` mirrors every bulletin post into Minecraft chat with the `[bulletin] ` prefix under each bot's name and forwards human in-game chat/whispers into `room_id`.
     - **2. Seed CLI Task (If Given):**
       - If the user's CLI prompt already specifies a task (e.g., `"build a 5x5 heart"` or `"build a wooden hut"`), post it into the bulletin room via `post_message({ room_id, sender: "User", text: "<task>" })` and mention it in worker briefs.
       - **Do not** hardcode exact block coordinates or pre-split blueprints in worker briefs—let the bots inspect the terrain with `observe` / `scan_area`, discuss the exact design and work split together on `bulletin`, reach agreement, build cooperatively (`place_blocks` / `fill_blocks`), and verify together via `scan_area`.
     - **3. Per-Worker Brief:**
       - Pass each worker its `bot_name`, the assigned `room_id`, instruction to read and follow `modules/minecraft/SKILL.md` and `core/bulletin-mcp/SKILL.md`, and exact MCP server names (`minecraft` / `minecraft-swarm_minecraft` and `bulletin` / `bulletin-swarm_bulletin`).
       - Workers communicate **only** through `bulletin` (there are no `chat` / `wait_for_chat` tools on `minecraft`), use `wait_for_messages` to listen for teammate replies or human in-game instructions, and stay connected unless explicitly told to stop.

4. **Spawn `N` Parallel Workers**:
   - **On Antigravity (`agy`) — MUST use MCP-enabled Subagents (NOT `swarm{action:"add"}`)**:
     - Native Antigravity `/swarm` workers (`swarm{action:"add"}`) do **not** inherit `<mcp_servers>` or `call_mcp_tool` and fail with `server <name> is not allowed in this context`. Even if the user triggered this task with `/swarm`, do **not** spawn MCP workers with `swarm{action:"add"}`.
     - Instead:
       1. Define a reusable MCP-enabled worker subagent once with `define_subagent` (`EnableMCPTools: true`, `EnableWriteTools: false`).
       2. Launch all `N` workers in parallel in one turn using `invoke_subagent` with a distinct `Role` per worker.
       3. Give each worker a **complete, self-contained prompt** containing its `bot_name`/`agent_name`, its assigned `room_id` (when using `bulletin`), the worker skill path, exact `<mcp_servers>` server name(s), specific scope, and expected JSON/report output.
       4. **Register Universal Transcript Logging (ALL Cartridges — Karen, Minecraft, Graph):** Immediately after `invoke_subagent` returns each worker's `logAbsoluteUri`, write `logs/inbox/watch-transcripts.json` via `write_file` so `core/bulletin-mcp` streams every bot's raw LLM thinking, MCP tool calls, private thoughts, and tool results into `logs/rooms/<module>/<YYYY-MM-DD_HHmm>_<room_id_or_runId>/<bot_name>.jsonl` and `full_log.jsonl`:
          ```json
          {
            "room_id": "<room_id_or_runId>",
            "module": "<karen|minecraft|graph>",
            "agents": [
              { "agent_name": "<bot_name>", "transcript_path": "<logAbsoluteUri>" }
            ]
          }
          ```
          *(For Graph runs, pass `group_id: "<runId>"` and `room_id: "<runId>"` so all edge rooms and bot transcripts share one folder under `logs/rooms/graph/`.)*
       5. Wait reactively for subagent responses (do not poll).
   - **On Claude Code / OpenCode**:
     - Use the host CLI's native Agent Teams / parallel teammates tool (which inherits `.mcp.json` / `opencode.json` MCP tools directly) with the same self-contained per-worker brief.

5. **Monitor, Resolve Conflicts, & Summarize**:
   - Watch worker updates. If a worker reports a `bulletin` connection failure, remind the user to start Core (`npm start` or `npm run start:karen` / `npm run start:minecraft` from repo root). For `minecraft` or `graph-information-spread` failures, use `npm run start:minecraft` / `npm run start:graph`.
   - If workers pause asking for MCP tool approval on every action, remind the user to run `/permissions` and add `mcp(bulletin-swarm_bulletin/*)`, `mcp(minecraft-swarm_minecraft/*)`, or `mcp(graph-swarm_graph/*)` to their **allow** list.
   - Once all workers complete their tasks, summarize turns/messages/actions concisely alongside any Web Portal URL (`http://127.0.0.1:3004/` or `http://127.0.0.1:3002/`) and the `room_id`.
