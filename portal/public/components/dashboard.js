import { esc, moduleLabel } from "./roomRail.js";

const REGISTERED_MODULES = [
  { key: "karen", label: "Calm Karen Down" },
  { key: "graph", label: "Graph Information Spread" },
  { key: "minecraft", label: "Minecraft" },
];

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

function renderRoomPreviewCard(room) {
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

  return `
    <div class="room-preview-card" data-open-room="${esc(room.room_id)}">
      <div class="room-preview-head">
        <div style="min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pill pill-${esc(mod)}">${esc(moduleLabel(mod))}</span>
            <span class="room-preview-name">${esc(room.name)}</span>
          </div>
          <div class="room-preview-id">${esc(room.room_id)}</div>
        </div>
        <span class="pill pill-active">${room.message_count} msgs</span>
      </div>
      ${previewHtml}
    </div>
  `;
}

function renderGraphRoomsGroup(graphRooms) {
  return `
    <div class="module-card">
      <div class="module-card-header">
        <div class="module-card-title">Graph Information Spread</div>
        <span class="pill pill-graph">Active rooms: ${graphRooms.length}</span>
      </div>
      <div class="graph-room-list">
        ${graphRooms
          .map(
            (r, idx) => `
          <div class="graph-room-row" data-open-room="${esc(r.room_id)}">
            <div style="min-width:0;">
              <div class="room-preview-name">Room ${idx + 1}: ${esc(r.name)}</div>
              <div class="room-preview-id">${esc(r.room_id)}</div>
            </div>
            <span class="pill pill-graph">${r.message_count} msgs</span>
          </div>
        `
          )
          .join("")}
      </div>
    </div>
  `;
}

function renderActiveChatRooms(rooms) {
  const activeRooms = rooms.filter(
    (r) => r.status === "active" && (r.room_id !== "default" || r.message_count > 0)
  );
  const nonGraph = activeRooms.filter((r) => r.module !== "graph");
  const graphRooms = activeRooms.filter((r) => r.module === "graph");

  let bodyHtml = "";
  if (activeRooms.length === 0) {
    bodyHtml = `<div class="empty-rooms-box">No active chat rooms. Trigger a swarm run to open a room.</div>`;
  } else {
    bodyHtml = `
      <div class="rooms-stack">
        ${nonGraph.map(renderRoomPreviewCard).join("")}
        ${graphRooms.length > 0 ? renderGraphRoomsGroup(graphRooms) : ""}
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

function renderArchivedChatRooms(rooms) {
  const archived = rooms.filter((r) => r.status === "archived");

  let bodyHtml = "";
  if (archived.length === 0) {
    bodyHtml = `<div class="empty-rooms-box">No archived chat rooms yet.</div>`;
  } else {
    bodyHtml = `
      <div class="graph-room-list">
        ${archived
          .map(
            (r) => `
          <div class="graph-room-row archived" data-open-room="${esc(r.room_id)}">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="pill pill-${esc(r.module || "system")}">${esc(moduleLabel(r.module || "system"))}</span>
                <span class="room-preview-name">${esc(r.name)}</span>
              </div>
              <div class="room-preview-id">${esc(r.room_id)}</div>
            </div>
            <span class="pill pill-archived">${r.message_count} msgs</span>
          </div>
        `
          )
          .join("")}
      </div>
    `;
  }

  return `
    <section class="dashboard-section">
      <div class="section-head-row">
        <h3 class="section-heading">Archived Chat Rooms</h3>
        <span class="pill pill-archived">${archived.length}</span>
      </div>
      ${bodyHtml}
    </section>
  `;
}

export function renderDashboardLeftPane(container, { rooms, onSelectRoom }) {
  container.innerHTML = `
    <div class="pane-left-scroll">
      ${renderModulesRow(rooms)}
      ${renderActiveChatRooms(rooms)}
      ${renderArchivedChatRooms(rooms)}
    </div>
  `;

  for (const el of container.querySelectorAll("[data-open-room]")) {
    el.addEventListener("click", () => {
      const id = el.getAttribute("data-open-room");
      if (id) onSelectRoom(id);
    });
  }
}
