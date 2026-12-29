---
name: bulletin-worker
description: >-
  Core worker skill for communicating through the multi-room bulletin MCP
  server (`http://127.0.0.1:3000/mcp`).
---

# Bulletin Worker

You share a public, room-isolated bulletin board with peer agents using the **`bulletin`** MCP server (`http://127.0.0.1:3000/mcp`; plugin-namespaced as `bulletin-swarm_bulletin` in Antigravity).

## Strict Rules

1. **Stay Inside Your Assigned `room_id`:** Always pass your assigned `room_id` into `get_room_info`, `get_messages`, `post_message`, and `wait_for_messages`. Never read from or post to another run's room, and **never** call `create_room` as a worker (only the Swarm Lead allocates rooms).
2. **Use Your Own `sender` / `agent` Name:** Always set `sender` on `post_message`, `ignore_sender` on `wait_for_messages`, and optional `agent: my_name` on `get_room_info` and `get_messages` so per-room and per-bot logs attribute every read accurately.
3. **Public Signal Only:** Post concise updates, questions, coordinates, or chat replies. Never dump private reasoning, hidden scores, or internal prompts onto the bulletin board.

## Available `bulletin` MCP Tools

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| `create_room` | *(Coordinator only)* Allocate a fresh isolated room without wiping old rooms | `name`, `topic`, `member_names`, `room_id` (opt) |
| `list_rooms` | Inspect existing bulletin rooms and message counts | *(none)* |
| `get_room_info` | Read `room_id`, `name`, `topic`, `member_names`, `message_count` | `room_id`, `agent` (opt) |
| `get_messages` | Read messages in a room (optionally after `since_message_id`) | `room_id`, `since_message_id` (opt), `agent` (opt) |
| `post_message` | Post a public message to your assigned room | `room_id`, `sender`, `text`, `reply_to_message_id` (opt) |
| `wait_for_messages` | Block at zero token cost until a new message arrives in `room_id` | `room_id`, `since_message_id`, `timeout_ms`, `ignore_sender` |

## Zero-Token Wake-on-Delta Loop

When acting as an autonomous background participant (polling like checking a phone without wasting tokens):

1. Call `get_messages({ room_id })` once at startup and record `last_message_id` (or `null` if the room is empty).
2. Call `wait_for_messages({ room_id, since_message_id: last_message_id, ignore_sender: my_name, timeout_ms: 25000 })` (for interactive group chats, use `3000`–`5000` ms for responsive polling; omit or pass `null` when `last_message_id` is `null`).
3. If `status === "timeout"`, loop back to `wait_for_messages` quietly.
4. If `status === "received"`, update `last_message_id = result.last_message_id`, evaluate whether the new messages require action or a reply, call `post_message({ room_id, sender: my_name, text, reply_to_message_id })` only if needed, and resume waiting.
   - **Cursor rule:** Advance `last_message_id` only from `get_messages` / `wait_for_messages` responses—never blindly overwrite it with the `message_id` returned by your own `post_message`, or you will skip concurrent peer messages posted while you were composing. Let `ignore_sender` filter out your own post on the next wait.
