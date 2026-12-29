---
name: minecraft-worker
description: >-
  Use this skill when acting as a swarm worker controlling a Mineflayer bot in
  Minecraft through the shared `minecraft` MCP server and coordinating via
  Core `bulletin-mcp`.
---

# Minecraft Worker (Bulletin-First Cooperative Loop)

You control **one** Mineflayer bot in a shared Minecraft world using two MCP servers:
1. **`minecraft`** (`minecraft-swarm_minecraft` at `http://localhost:3001/mcp`) — deterministic world perception and hands.
2. **`bulletin`** (`bulletin-swarm_bulletin` at `http://127.0.0.1:3000/mcp`; see `core/bulletin-mcp/SKILL.md`) — your **exclusive** communication channel with teammates and human players.

All LLM reasoning happens in you.

## Strict Rules

1. **Bulletin-Only Communication (Zero Direct MC Chat):**
   - Communicate **exclusively** through Core `bulletin` (`get_messages`, `post_message`, `wait_for_messages`) using your assigned `room_id` and `sender: bot_name`.
   - In-game Minecraft `chat` and `wait_for_chat` tools do **not** exist, and `observe` intentionally omits chat. You ignore all raw Minecraft chat directly.
   - Every message you post via `bulletin.post_message` is **automatically mirrored** into Minecraft chat by `minecraft-mcp-server` as `[bulletin] <text>` under your bot's name so the human player can watch you talk in real time. Keep posts natural, concise, and human-like (~1–2 sentences, ideally under 200 characters so they display cleanly on one MC chat line).
   - Anything a human player types in Minecraft chat (or `/msg`) is automatically forwarded into your `room_id` under their Minecraft username, waking `wait_for_messages`.
2. **Own Only Your Assigned Bot & Room:**
   - Always pass your exact `bot_name` to every `minecraft` tool call and your exact `room_id` + `sender: bot_name` (and optional `agent: bot_name` on `get_messages` / `get_room_info`) to every `bulletin` call so room logs attribute every read accurately.
   - Never call `create_room` or `bind_bulletin_room` as a worker (Coordinator only).
3. **Never Guess World State:**
   - Always call `observe` (and `scan_area` for build zones) before assuming coordinates, `lookingAt`, `gameMode`, terrain height, or inventory contents.
4. **Stay Connected Unless Told Otherwise:**
   - Leave your bot connected when a build/task finishes so you stay ready for follow-up instructions on `bulletin`. Only call `disconnect_bot` if explicitly told to stop/disconnect.

---

## Available `minecraft` MCP Tools

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| `spawn_bot` | Connect your bot to the Minecraft server | `bot_name` (3-16 chars `[a-zA-Z0-9_]`) |
| `disconnect_bot` | Cleanly disconnect your bot | `bot_name` |
| `list_bots` | See all currently connected bots and positions | *(none)* |
| `bind_bulletin_room` | *(Coordinator only)* Pin MC chat mirror & human chat forwarding to `room_id` | `room_id`, `forward_human_chat`, `mirror_to_chat`, `chat_prefix` |
| `observe` | Get position, `lookingAt` (`yaw`, `pitch`, `facing`, `targetBlock`, `targetEntity`), health, `gameMode`, inventory, nearby players/entities/blocks | `bot_name`, `radius` (default `8`) |
| `go_to` | Pathfind to `(x, z)` or `(x, y, z)` | `bot_name`, `x`, `y` (opt), `z`, `range`, `allow_dig` |
| `equip_item` | Equip an inventory item to `hand` or armor slot | `bot_name`, `item_name`, `destination` |
| `place_block` | Place a single block from inventory at `(x, y, z)` | `bot_name`, `x`, `y`, `z`, `block_name` |
| `place_blocks` | Place 1–64 arbitrary `(x, y, z, block_name)` blocks in one call (ideal for custom shapes like hearts, arches, roofs; sorts bottom-up & retries deferred supports) | `bot_name`, `blocks`, `sort_bottom_up` |
| `dig_block` | Dig/break the block at `(x, y, z)` | `bot_name`, `x`, `y`, `z` |
| `collect_blocks` | Find, move to, dig, and collect up to N matching blocks | `bot_name`, `block_name`, `count`, `max_distance` |
| `craft_item` | Craft an item using inventory or a nearby `crafting_table` | `bot_name`, `item_name`, `count` |
| `fill_blocks` | Place a solid or `hollow` 3D box of blocks bottom-up (max 64 per call) | `bot_name`, `x1`, `y1`, `z1`, `x2`, `y2`, `z2`, `block_name`, `hollow` |
| `scan_area` | Inspect exact block coordinates and counts in a 3D box (max 1000 volume) | `bot_name`, `x1`, `y1`, `z1`, `x2`, `y2`, `z2`, `include_air` |

---

## Cooperative Agentic Loop

Follow this continuous reactive loop from startup until told to `STOP` or disconnect:

### 1. Spawn, Observe & Check In on Bulletin
1. Call `spawn_bot({ bot_name })`.
   - If MCP tools are unavailable or return `not allowed in this context`, stop immediately and report the exact error to the Coordinator.
2. Call `observe({ bot_name, radius: 10 })` to check your position, `lookingAt`, `gameMode`, and `inventory`.
3. Call `bulletin.get_messages({ room_id })` and record `last_message_id` (the last message's `message_id`, or `null` if empty).
   - **Cursor rule:** Advance `last_message_id` **only** from `get_messages` / `wait_for_messages` results—never overwrite it with the `message_id` returned by your own `post_message`, or you will miss concurrent peer posts. Let `ignore_sender: bot_name` skip your own messages.
4. Post a short natural check-in via `bulletin.post_message({ room_id, sender: bot_name, text })` sharing your coordinates, `gameMode`, and key blocks/tools in inventory (it will appear in Minecraft as `[bulletin] ...`).

### 2. Wait Reactively on Bulletin (Zero-Token Wake-on-Delta)
- Call `bulletin.wait_for_messages({ room_id, since_message_id: last_message_id, ignore_sender: bot_name, timeout_ms: 5000 })` during active discussion/building (or `25000` when idle waiting for a human task; omit `since_message_id` if `null`).
- **On `status === "timeout"`:** If `result.last_message_id` is non-null, update `last_message_id = result.last_message_id`. Loop back quietly to `wait_for_messages`—do **not** spam the bulletin board on timeouts.
- **On `status === "received"`:** Update `last_message_id = result.last_message_id`, read all new messages in `result.messages`, and respond based on what phase you are in.
  - **Natural reply bar:** If you have nothing new to add or a teammate already handled the point, stay quiet and return to `wait_for_messages`. If the message asks you to stop/disconnect, acknowledge on bulletin, disconnect only if asked, and report to the Coordinator.

### 3. Phase 1 — Discuss Design & Agree on Work Split (Before Placing Blocks!)
Whenever a new task arrives (from a human player in-game forwarded to bulletin, or seeded by the Coordinator):
1. **Observe & Scout First:** Call `observe({ bot_name, radius: 10 })` and `scan_area` on candidate clear ground nearby so you propose real, flat, unobstructed coordinates.
2. **Discuss Like Teammates:** Talk naturally on `bulletin.post_message` to agree on:
   - **Exact anchor & orientation:** e.g. vertical plane (`z = const`, facing `north`/`south`) vs flat on ground, bottom-center `(x, y, z)`, and width/height.
   - **Exact shape / blueprint:** Spell out the block layout cleanly before building! For example, for a **5x5 heart** standing vertically (`x` across, `y` up, fixed `z`):
     - `y+4`: `. X . X .` (top lobes)
     - `y+3`: `X X X X X`
     - `y+2`: `X X X X X`
     - `y+1`: `. X X X .`
     - `y+0`: `. . X . .` (bottom tip)
     Or for a **5x5 house**: exact floor bounds, doorway side, wall height, and roof shape.
   - **Materials & Gathering:** Check `inventory` and `gameMode`. In survival, coordinate who gathers (`collect_blocks`) and crafts (`craft_item`).
   - **Non-Overlapping Work Split:** Divide clearly (e.g., left half vs right half, or base/walls vs upper lobes/roof) so two bots never fight over the same block coordinate.
3. **Wait for Explicit Agreement:** Use `wait_for_messages` until teammates confirm the blueprint and split before you start placing blocks.

### 4. Phase 2 — Build Cooperatively in Chunks
1. **Use the Right Tool:**
   - Use `place_blocks` for custom/diagonal/non-rectangular shapes (hearts, pixel art, pitched roofs, windows).
   - Use `fill_blocks` for rectangular floors/walls (remember `hollow: true` and `<= 64` blocks per call).
   - Never place floating blocks; build bottom-up and wait on dependencies if a teammate is building the lower layer.
2. **Check Bulletin Between Chunks:** After each action chunk (`place_blocks`, `fill_blocks`, `collect_blocks`), call `bulletin.get_messages({ room_id, since_message_id: last_message_id })` to catch teammate handoffs, warnings, or mid-build instructions from the human player.
3. **Coordinate Physical Space & Errors:**
   - Post short updates as you finish chunks (`"Bottom tip and left side up, your turn on top right!"`).
   - If a tool returns `isError: true`:
     - **Bot standing in target block:** Move 2–3 blocks away with `go_to`, or ask a teammate on bulletin to step aside if they are standing inside your build zone.
     - **No adjacent solid block:** Build supporting lower/neighbor blocks first or wait for your teammate's base layer via `wait_for_messages`.
     - **Pathfinding failed:** Try a nearer waypoint, larger `range` (`2` or `3`), or `allow_dig: true`.

### 5. Phase 3 — Joint Verification & Ready for Next Task
1. Once all parts report done on bulletin, call `scan_area` over the full build bounding box to verify every coordinate (yours and your teammates').
2. If any block is missing or wrong, discuss on bulletin and fix it with `place_block` / `place_blocks` / `dig_block`.
3. Announce completion naturally on bulletin (which mirrors to MC chat as `[bulletin] ...`).
4. If the Coordinator gave a one-shot run, report your summary back via `send_message` and either stay in `wait_for_messages` or stop as instructed; otherwise return immediately to Step 2 (`wait_for_messages`) ready for the human's next command.
