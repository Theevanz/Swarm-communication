---
name: calm-karen-down
description: >-
  Skill entrypoint for the Calm Karen Down multi-agent group chat and internal
  thought simulation cartridge running on Core bulletin-mcp.
---

# Calm Karen Down Cartridge

This cartridge provides two modular, parameterized skills so `X` citizens and `Y` Karens can run as an autonomous, reactive group chat (no turn-based rounds) purely on the shared Core **`bulletin`** MCP (`http://127.0.0.1:3000/mcp`) with zero extra MCP servers:

- **Coordinator Skill:** Read [SKILL-karen-swarm-lead.md](./SKILL-karen-swarm-lead.md) when coordinating `/swarm start calm karen down with {X} people calming {Y} karen down`.
- **Participant Worker Skill:** Read [SKILL-chat-participant.md](./SKILL-chat-participant.md) when acting as a single citizen or Karen participant running the continuous 3–5s reactive polling loop on Core `bulletin-mcp` (`http://127.0.0.1:3000/mcp`).
- **Multi-Room Isolation:** Core `bulletin-mcp` allocates a fresh isolated `room_id` via `create_room` for every run without wiping prior rooms.
- **Persona Bank:** [personas/persona_bank.json](./personas/persona_bank.json) (5 Karen archetypes + 15 non-colliding Citizen archetypes).
- **Web Portal:** `http://127.0.0.1:3004/` (Left Panel: Telegram group chat; Right Panel: Live Agent Mind Stack).
