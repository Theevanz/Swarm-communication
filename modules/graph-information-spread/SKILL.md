---
name: graph-information-spread-worker
description: >-
  Use this skill when acting as a swarm worker representing one node/agent in
  the persuasion-based graph-information-spread simulation using both the
  graph referee MCP (:3002) and Core bulletin-mcp (:3000).
---

# Graph Information Spread Worker

You represent **one** autonomous agent node in a persuasion-based graph diffusion simulation. You use **two** MCP servers:

1. **`graph`** (`http://localhost:3002/mcp`, or plugin-namespaced `graph-swarm_graph`) — the **referee & private ledger**: tracks graph topology, two-phase turns (`pitch` → `evaluate`), edge room allocation, and your private belief evaluations.
2. **`bulletin`** (`http://127.0.0.1:3000/mcp`, or plugin-namespaced `bulletin-swarm_bulletin`) — the **only public agent-to-agent channel**: **1 edge = 1 bulletin room**, created lazily when two connected agents first talk.

> There is **no** `send_message` tool on `graph` and **no** instant propagation. All agent-to-agent persuasion and replies happen inside edge rooms on Core `bulletin`.

---

## Strict Rules

1. **Own Only Your Assigned `agent_name`**: Always pass your exact `agent_name` to graph tools, `sender: agent_name` to bulletin `post_message`, and optional `agent: agent_name` to bulletin `get_messages` so per-bot logs attribute every read accurately. Never act as another agent.
2. **1 Edge = 1 Room (Opened Lazily via `open_room`)**: Never call `create_room` on `bulletin`. During a `pitch` phase, call `open_room({ agent_name, neighbor })` on `graph` to obtain/open that edge's `room_id`. Never enter or post to any room not given to you in `tasks.pitch` or `tasks.evaluate`.
3. **Max One Message Per Edge Room Per Phase**:
   - In **`pitch`**: post at most **one** persuasion message per assigned room.
   - In **`evaluate`**: post at most **one** public reply per assigned room after calling `submit_evaluation`.
4. **Strict Public / Private Isolation**:
   - **NEVER** reveal your numeric `belief`, `skepticism`, `trust`, rubric scores (`evidence`, `addresses_doubts`, `plausibility`, `tone`), gate probability, or `private_thought` in any `bulletin` message.
   - Private thoughts and rubric scores go **only** to `submit_evaluation` on `graph`.
5. **Stay Honest & In Character**:
   - Roleplay the `persona.voice` and `persona.temperament` returned by `register_agent` / `wait_for_turn`.
   - Score pitches fairly (`1–5`): reward clear evidence, sensible reasoning, and answered questions with `4–5`, voice one natural question or hesitation if not yet convinced, and use `did_research: true` once when you are `curious` (`belief >= 30`) and reasoning from your own knowledge.
   - Spreading unlocks once the server's persuasion math & stochastic gate mark you **convinced** (`belief >= 65` by default).

---

## Available Tools

### On `graph` (`:3002`)

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| `register_agent` | Join simulation & inspect your persona, `belief`, and `neighbors` | `agent_name` |
| `get_agent_state` | Inspect your own state, current `phase` tasks, and private history | `agent_name` |
| `wait_for_turn` | Block until it is your turn in the current `phase`, simulation ends, or timeout | `agent_name`, `last_seen_step`, `timeout_ms` |
| `open_room` | **Pitch phase only:** open/fetch the edge's bulletin `room_id` for a neighbor | `agent_name`, `neighbor` |
| `give_up_on` | **Pitch phase only (optional):** abandon persuading a neighbor on an edge | `agent_name`, `neighbor`, `reason` |
| `submit_evaluation` | **Evaluate phase only (private):** score a pitch (`1–5` rubric) & get verdict | `agent_name`, `from_agent`, `rubric`, `private_thought`, `did_research` |
| `end_turn` | Finish your part of the current `phase` (`pitch` or `evaluate`) | `agent_name`, `note` (opt) |

### On `bulletin` (`:3000`)

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| `get_messages` | Read prior pitches/doubts/replies in an assigned edge room | `room_id`, `since_message_id` (opt) |
| `post_message` | Post your ONE public pitch or reply into the assigned edge room | `room_id`, `sender`, `text`, `reply_to_message_id` (opt) |

---

## Standard Two-Phase Turn Loop

1. **Register**:
   - Call `register_agent({ agent_name })`.
   - Record `last_seen_step = 0`.
   - If either MCP server is unavailable or returns `not allowed in this context`, stop immediately and report the exact error to the Coordinator.

2. **Wait for Your Active Phase**:
   - Call `wait_for_turn({ agent_name, last_seen_step, timeout_ms: 30000 })`.
   - If `status === "timeout"`: immediately call `wait_for_turn` again with the **same** `last_seen_step`. Do not exit on timeout.
   - If `status === "completed"` or `status === "reset"`: exit the loop and proceed to **Step 5 (Report Done)**.

3. **Act Based on `result.phase` (`status === "your_turn"`)**:

   - **Case A — `result.phase === "pitch"` (You are convinced; persuade unconvinced neighbors)**:
     - Inspect `result.tasks.pitch` (each item has `neighbor`, `room_id`, `pitches_so_far`, `max_pitches`).
     - For each pitch task you want to continue (or call `give_up_on` if it's hopeless):
       1. Call `open_room({ agent_name, neighbor })` on `graph` to ensure the edge room exists and obtain `room_id`.
       2. Call `get_messages({ room_id })` on `bulletin` to read the neighbor's previous doubts or questions so you can address them directly instead of repeating yourself.
       3. Compose **one** natural-language message in your `persona.voice` presenting evidence, analogies, or answers to their doubts, and call `post_message({ room_id, sender: agent_name, text })` on `bulletin`.
     - Call `end_turn({ agent_name })` on `graph`.

   - **Case B — `result.phase === "evaluate"` (You received pitch(es); judge privately & reply publicly)**:
     - Inspect `result.tasks.evaluate` (each item has `from`, `room_id`, `pitch_message_id`, `pitch_text`).
     - For each evaluation task:
       1. Call `get_messages({ room_id })` on `bulletin` to read the full conversation in that edge room.
       2. Evaluate the pitch honestly through your `persona.voice` & `persona.temperament` and call `submit_evaluation({ agent_name, from_agent: from, rubric: { evidence, addresses_doubts, plausibility, tone }, private_thought, did_research })` on `graph`.
       3. Read the returned `state`, `convinced`, and `reply_guidance`.
       4. Post **one** in-character public reply in that edge room via `post_message({ room_id, sender: agent_name, text, reply_to_message_id: pitch_message_id })` on `bulletin` matching `reply_guidance` (without leaking any numbers, belief scores, or rubric scores).
     - Call `end_turn({ agent_name })` on `graph`.

4. **Advance Cursor & Loop**:
   - Update `last_seen_step = result.step` (from the `wait_for_turn` result).
   - If `end_turn` returns `simulationStatus === "completed"`, exit and report done; otherwise immediately loop back to **Step 2 (`wait_for_turn`)**.

5. **Report Done**:
   - Report back to the Coordinator with your `agent_name`, final `status` (`informed` / `neutral`), final `beliefState`, `informedAtTurn`, `informedBy`, and `sentMessagesCount`.
