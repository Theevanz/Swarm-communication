import { esc, moduleLabel } from "./roomRail.js";

const REGISTERED_MODULES = [
  { key: "karen", label: "Calm Karen Down" },
  { key: "graph", label: "Graph Information Spread" },
  { key: "minecraft", label: "Minecraft" },
];

function shortRunTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function truncatePrompt(text, maxLen = 110) {
  const single = String(text || "").replace(/\s+/g, " ").trim();
  if (!single) return "";
  if (single.length <= maxLen) return single;
  return `${single.slice(0, maxLen - 1)}…`;
}

function renderModulesRow(rooms) {
  const chips = REGISTERED_MODULES.map((m) => {
    const activeCount = rooms.filter(
      (r) => r.module === m.key && r.status === "active" && r.room_id !== "default"
    ).length;
    return `
      <span class="module-chip">
        <span class="module-dot dot-${esc(m.key)}"></span>
        <span class="module-chip-name">${esc(m.label)}</span>
        <span class="module-chip-count${activeCount > 0 ? " has-active" : ""}">${activeCount}</span>
      </span>
    `;
  }).join("");

  return `
    <section class="dashboard-section">
      <div class="section-head-row">
        <h3 class="section-heading">Modules</h3>
      </div>
      <div class="modules-strip">${chips}</div>
    </section>
  `;
}

function renderRoomPreviewCard(room, recordedRun = null) {
  const mod = room.module || "system";
  const recent = room.recent_messages || [];
  const previewHtml =
    recent.length === 0
      ? `<div class="empty-card-note" style="padding:2px 0;">Room opened (${room.member_names.length} members) — no messages yet.</div>`
      : `<div class="preview-msgs">
          ${recent
            .map(
              (m) => `
            <div class="preview-msg-row">
              <span class="preview-msg-sender">${esc(m.sender)}:</span>
              <span>${esc(m.text)}</span>
            </div>
          `
            )
            .join("")}
        </div>`;

  const outcomeHtml = recordedRun?.outcome_summary
    ? `<span class="pill pill-system">${esc(recordedRun.outcome_summary)}</span>`
    : "";
  const replayBadge =
    recordedRun && (recordedRun.has_snapshot || recordedRun.has_full_log)
      ? `<span class="pill pill-replay">Replay</span>`
      : "";

  return `
    <div class="room-preview-card" data-open-room="${esc(room.room_id)}">
      <div class="room-preview-head">
        <div style="min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pill pill-${esc(mod)}">${esc(moduleLabel(mod))}</span>
            <span class="room-preview-name">${esc(room.name)}</span>
            ${outcomeHtml}
            ${replayBadge}
          </div>
          <div class="room-preview-id">${esc(room.room_id)}</div>
        </div>
        <span class="pill pill-active">${room.message_count} msgs</span>
      </div>
      ${previewHtml}
    </div>
  `;
}

function groupGraphRooms(graphRooms) {
  const groups = new Map();
  const ungrouped = [];
  for (const r of graphRooms) {
    if (r.parent_group) {
      let g = groups.get(r.parent_group);
      if (!g) {
        g = {
          parent_group: r.parent_group,
          rooms: [],
          total_messages: 0,
          topic: r.topic || "",
          latest_at: r.last_activity_at || r.created_at || "",
          latest_room: r,
        };
        groups.set(r.parent_group, g);
      }
      g.rooms.push(r);
      g.total_messages += r.message_count || 0;
      if (!g.topic && r.topic) g.topic = r.topic;
      const ts = r.last_activity_at || r.created_at || "";
      if (ts > g.latest_at) {
        g.latest_at = ts;
        g.latest_room = r;
      }
    } else {
      ungrouped.push(r);
    }
  }
  const sortedGroups = Array.from(groups.values()).sort((a, b) =>
    String(b.latest_at).localeCompare(String(a.latest_at))
  );
  return { groups: sortedGroups, ungrouped };
}

function renderGraphSessionCard(group, { isArchived = false, recordedRun = null } = {}) {
  const openRoomId = group.latest_room?.room_id || group.rooms[0]?.room_id;
  const promptText = truncatePrompt(recordedRun?.prompt || group.topic || "");
  const titleText =
    recordedRun?.title || `Graph Session · ${group.parent_group.slice(-6)}`;
  const timeText = shortRunTime(recordedRun?.updated_at || group.latest_at);
  const outcomeHtml = recordedRun?.outcome_summary
    ? `<span class="pill pill-graph">${esc(recordedRun.outcome_summary)}</span>`
    : "";
  const replayBadge =
    recordedRun && (recordedRun.has_snapshot || recordedRun.has_full_log)
      ? `<span class="pill pill-replay">Replay</span>`
      : "";

  return `
    <div class="room-preview-card${isArchived ? " archived-card" : ""}" data-open-room="${esc(openRoomId)}">
      <div class="room-preview-head">
        <div style="min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pill pill-graph">Graph</span>
            <span class="room-preview-name">${esc(titleText)}</span>
            ${outcomeHtml}
            ${replayBadge}
          </div>
          <div class="room-preview-id">${esc(group.parent_group)}${timeText ? ` · ${esc(timeText)}` : ""}</div>
        </div>
        <span class="pill ${isArchived ? "pill-archived" : "pill-graph"}">${group.rooms.length} room${
          group.rooms.length === 1 ? "" : "s"
        } · ${group.total_messages} msgs</span>
      </div>
      ${
        promptText
          ? `<div class="preview-msg-row">${esc(promptText)}</div>`
          : `<div class="empty-card-note" style="padding:2px 0;">Click to browse all ${group.rooms.length} edge room${
              group.rooms.length === 1 ? "" : "s"
            } in this session.</div>`
      }
    </div>
  `;
}

function renderActiveChatRooms(rooms, recordedRunsByKey) {
  const activeRooms = rooms.filter(
    (r) => r.status === "active" && (r.room_id !== "default" || r.message_count > 0)
  );
  const nonGraph = activeRooms.filter((r) => r.module !== "graph");
  const graphRooms = activeRooms.filter((r) => r.module === "graph");
  const { groups, ungrouped } = groupGraphRooms(graphRooms);

  let bodyHtml = "";
  if (activeRooms.length === 0) {
    bodyHtml = `<div class="empty-rooms-box">No active chat rooms. Trigger a swarm run to open a room.</div>`;
  } else {
    bodyHtml = `
      <div class="rooms-stack">
        ${nonGraph
          .map((r) => renderRoomPreviewCard(r, recordedRunsByKey.get(r.room_id) || null))
          .join("")}
        ${groups
          .map((g) =>
            renderGraphSessionCard(g, {
              isArchived: false,
              recordedRun: recordedRunsByKey.get(g.parent_group) || null,
            })
          )
          .join("")}
        ${ungrouped
          .map((r) => renderRoomPreviewCard(r, recordedRunsByKey.get(r.room_id) || null))
          .join("")}
      </div>
    `;
  }

  return `
    <section class="dashboard-section">
      <div class="section-head-row">
        <h3 class="section-heading">Active Chat Rooms</h3>
        <span class="pill ${activeRooms.length > 0 ? "pill-active" : "pill-archived"}">${activeRooms.length}</span>
      </div>
      ${bodyHtml}
    </section>
  `;
}

function renderArchivedChatRooms(rooms, recordedRuns = [], recordedRunsByKey = new Map()) {
  const archived = rooms.filter((r) => r.status === "archived");
  const archivedNonGraph = archived.filter((r) => r.module !== "graph");
  const archivedGraph = archived.filter((r) => r.module === "graph");
  const { groups: archivedGraphGroups, ungrouped: ungroupedGraph } =
    groupGraphRooms(archivedGraph);

  // Surface disk-only recorded runs not already represented in state.rooms
  const knownKeys = new Set();
  for (const r of rooms) {
    knownKeys.add(r.room_id);
    if (r.parent_group) knownKeys.add(r.parent_group);
  }
  const diskOnlyRuns = recordedRuns.filter(
    (run) => !knownKeys.has(run.run_key) && !run.room_ids.some((id) => knownKeys.has(id))
  );

  const totalCount =
    archivedNonGraph.length +
    archivedGraphGroups.length +
    ungroupedGraph.length +
    diskOnlyRuns.length;

  let bodyHtml = "";
  if (totalCount === 0) {
    bodyHtml = `<div class="empty-rooms-box">No past runs or archived chat rooms yet.</div>`;
  } else {
    const graphGroupCards = archivedGraphGroups
      .map((g) =>
        renderGraphSessionCard(g, {
          isArchived: true,
          recordedRun: recordedRunsByKey.get(g.parent_group) || null,
        })
      )
      .join("");

    const roomRows = [...archivedNonGraph, ...ungroupedGraph]
      .map((r) => {
        const rec = recordedRunsByKey.get(r.room_id) || null;
        const hasReplay = Boolean(rec && (rec.has_snapshot || rec.has_full_log));
        const timeText = shortRunTime(rec?.updated_at || r.last_activity_at);
        return `
          <div class="graph-room-row archived" data-open-room="${esc(r.room_id)}">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="pill pill-${esc(r.module || "system")}">${esc(moduleLabel(r.module || "system"))}</span>
                <span class="room-preview-name">${esc(r.name)}</span>
                ${rec?.outcome_summary ? `<span class="pill pill-system">${esc(rec.outcome_summary)}</span>` : ""}
                ${hasReplay ? `<span class="pill pill-replay">Replay</span>` : ""}
              </div>
              <div class="room-preview-id">${esc(r.room_id)}${timeText ? ` · ${esc(timeText)}` : ""}</div>
            </div>
            <span class="pill pill-archived">${r.message_count} msgs</span>
          </div>
        `;
      })
      .join("");

    const diskRows = diskOnlyRuns
      .map((run) => {
        const timeText = shortRunTime(run.updated_at);
        return `
          <div class="graph-room-row archived" data-open-room="${esc(run.run_key)}">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="pill pill-${esc(run.module || "system")}">${esc(moduleLabel(run.module || "system"))}</span>
                <span class="room-preview-name">${esc(run.title)}</span>
                ${run.outcome_summary ? `<span class="pill pill-system">${esc(run.outcome_summary)}</span>` : ""}
                <span class="pill pill-replay">Replay</span>
              </div>
              <div class="room-preview-id">${esc(run.run_key)}${timeText ? ` · ${esc(timeText)}` : ""}</div>
            </div>
            <span class="pill pill-archived">${run.message_count} msgs</span>
          </div>
        `;
      })
      .join("");

    bodyHtml = `
      <div class="rooms-stack">
        ${graphGroupCards}
        ${roomRows || diskRows ? `<div class="graph-room-list">${roomRows}${diskRows}</div>` : ""}
      </div>
    `;
  }

  return `
    <section class="dashboard-section">
      <div class="section-head-row">
        <h3 class="section-heading">Past Runs &amp; Archived Rooms</h3>
        <span class="pill pill-archived">${totalCount}</span>
      </div>
      ${bodyHtml}
    </section>
  `;
}

export function renderDashboardLeftPane(
  container,
  { rooms, recordedRuns = [], recordedRunsByKey = new Map(), onSelectRoom }
) {
  container.innerHTML = `
    <div class="pane-left-scroll">
      ${renderModulesRow(rooms)}
      ${renderActiveChatRooms(rooms, recordedRunsByKey)}
      ${renderArchivedChatRooms(rooms, recordedRuns, recordedRunsByKey)}
    </div>
  `;

  for (const el of container.querySelectorAll("[data-open-room]")) {
    el.addEventListener("click", () => {
      const id = el.getAttribute("data-open-room");
      if (id) onSelectRoom(id);
    });
  }
}
