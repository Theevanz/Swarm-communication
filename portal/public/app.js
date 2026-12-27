import { BulletinLogPanel } from "./components/bulletinLog.js";
import { renderDashboardLeftPane } from "./components/dashboard.js";
import { esc, moduleLabel, renderRoomRail } from "./components/roomRail.js";
import { RoomLeftPaneController } from "./components/roomView.js";

const railEl = document.getElementById("room-rail");
const stageEl = document.getElementById("main-stage");

const state = {
  rooms: [],
  events: [],
  sseLive: false,
  selectedRoomId: parseRouteRoomId(),
  layoutMode: null, // "overview" | "room"
  renderedRoomHeaderId: null,
};

let bulletinPanel = null;
let roomLeftController = null;

function parseRouteRoomId() {
  const hash = window.location.hash || "";
  const match = hash.match(/^#\/room\/(.+)$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function navigateToOverview() {
  if (window.location.hash) {
    window.location.hash = "#/";
  } else {
    state.selectedRoomId = null;
    render();
  }
}

function navigateToRoom(roomId) {
  window.location.hash = `#/room/${encodeURIComponent(roomId)}`;
}

async function toggleArchive(room) {
  const endpoint =
    room.status === "archived"
      ? `/api/bulletin/rooms/${encodeURIComponent(room.room_id)}/unarchive`
      : `/api/bulletin/rooms/${encodeURIComponent(room.room_id)}/archive`;
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "portal" }),
    });
    await fetchInitialSnapshot();
  } catch {
    // Ignore transient network errors
  }
}

function ensureStageStructure() {
  const desiredMode = state.selectedRoomId ? "room" : "overview";
  const currentRoom = state.selectedRoomId
    ? state.rooms.find((r) => r.room_id === state.selectedRoomId) || null
    : null;

  if (desiredMode === "overview") {
    if (state.layoutMode !== "overview") {
      state.layoutMode = "overview";
      state.renderedRoomHeaderId = null;
      roomLeftController?.reset();
      roomLeftController = null;

      stageEl.innerHTML = `
        <header class="topbar">
          <div class="topbar-left">
            <h1 class="topbar-title">Unified Swarm Bulletin Portal</h1>
            <span class="topbar-sub">Shared MCP Communication Inspector</span>
          </div>
          <div class="topbar-right">
            <span class="sse-status">
              <span class="sse-dot${state.sseLive ? " live" : ""}" id="portal-sse-dot"></span>
              <span id="portal-sse-label">${state.sseLive ? "Live stream" : "Connecting"}</span>
            </span>
            <a class="btn" href="/api/bulletin/export" target="_blank" rel="noopener">Export All JSONL</a>
          </div>
        </header>
        <div class="dashboard-split">
          <div class="pane-left" id="stage-left"></div>
          <div class="pane-right" id="stage-right"></div>
        </div>
      `;

      bulletinPanel = new BulletinLogPanel(document.getElementById("stage-right"), {
        lockedRoomId: null,
      });
    }
    return { mode: "overview", room: null };
  }

  const headerKey = currentRoom
    ? `${currentRoom.room_id}:${currentRoom.status}:${currentRoom.name}:${currentRoom.module}`
    : `missing:${state.selectedRoomId}`;

  if (state.layoutMode !== "room") {
    state.layoutMode = "room";
    stageEl.innerHTML = `
      <header class="topbar" id="room-topbar"></header>
      <div class="room-split">
        <div class="pane-left" id="stage-left"></div>
        <div class="pane-right" id="stage-right"></div>
      </div>
    `;
    roomLeftController = new RoomLeftPaneController(document.getElementById("stage-left"));
    bulletinPanel = new BulletinLogPanel(document.getElementById("stage-right"), {
      lockedRoomId: state.selectedRoomId,
    });
    state.renderedRoomHeaderId = null;
  }

  if (state.renderedRoomHeaderId !== headerKey) {
    state.renderedRoomHeaderId = headerKey;
    const topbar = document.getElementById("room-topbar");
    if (topbar) {
      if (!currentRoom) {
        topbar.innerHTML = `
          <div class="topbar-left">
            <button type="button" class="btn btn-sm" id="btn-back-overview">← Overview</button>
            <h1 class="topbar-title">Room not found</h1>
            <span class="room-preview-id">${esc(state.selectedRoomId)}</span>
          </div>
        `;
      } else {
        const mod = currentRoom.module || "system";
        const isArchived = currentRoom.status === "archived";
        topbar.innerHTML = `
          <div class="topbar-left">
            <button type="button" class="btn btn-sm" id="btn-back-overview">← Overview</button>
            <h1 class="topbar-title">${esc(currentRoom.name)}</h1>
            <span class="room-preview-id">${esc(currentRoom.room_id)}</span>
            <span class="pill pill-${esc(mod)}">${esc(moduleLabel(mod))}</span>
            <span class="pill ${isArchived ? "pill-archived" : "pill-active"}">${esc(currentRoom.status)}</span>
          </div>
          <div class="topbar-right">
            ${
              currentRoom.room_id !== "default"
                ? `<button type="button" class="btn btn-sm" id="btn-toggle-archive">${
                    isArchived ? "Reopen Room" : "Archive Room"
                  }</button>`
                : ""
            }
            <a
              class="btn btn-sm"
              href="/api/bulletin/export?roomId=${encodeURIComponent(currentRoom.room_id)}"
              target="_blank"
              rel="noopener"
            >Export Room Log (JSONL)</a>
          </div>
        `;

        topbar.querySelector("#btn-toggle-archive")?.addEventListener("click", () => {
          void toggleArchive(currentRoom);
        });
      }
      topbar.querySelector("#btn-back-overview")?.addEventListener("click", navigateToOverview);
    }
  }

  bulletinPanel?.setLockedRoomId(state.selectedRoomId);
  return { mode: "room", room: currentRoom };
}

function updateSseBadge() {
  const dot = document.getElementById("portal-sse-dot");
  const label = document.getElementById("portal-sse-label");
  if (dot) dot.classList.toggle("live", state.sseLive);
  if (label) label.textContent = state.sseLive ? "Live stream" : "Reconnecting...";
}

function render() {
  renderRoomRail(railEl, {
    rooms: state.rooms,
    selectedRoomId: state.selectedRoomId,
    onSelectOverview: navigateToOverview,
    onSelectRoom: navigateToRoom,
  });

  const { mode, room } = ensureStageStructure();
  updateSseBadge();

  if (mode === "overview") {
    const left = document.getElementById("stage-left");
    if (left) {
      renderDashboardLeftPane(left, {
        rooms: state.rooms,
        onSelectRoom: navigateToRoom,
      });
    }
    bulletinPanel?.update(state.events, state.rooms);
    return;
  }

  void roomLeftController?.render(room);
  bulletinPanel?.update(state.events, state.rooms);
}

async function fetchInitialSnapshot() {
  try {
    const [roomsRes, eventsRes] = await Promise.all([
      fetch("/api/bulletin/rooms"),
      fetch("/api/bulletin/events?limit=300"),
    ]);
    if (roomsRes.ok) {
      const rData = await roomsRes.json();
      if (Array.isArray(rData.rooms)) state.rooms = rData.rooms;
    }
    if (eventsRes.ok) {
      const eData = await eventsRes.json();
      if (Array.isArray(eData.events)) state.events = eData.events;
    }
    render();
  } catch {
    // Wait for SSE reconnect
  }
}

function connectStream() {
  const es = new EventSource("/api/bulletin/events/stream");

  es.addEventListener("open", () => {
    state.sseLive = true;
    updateSseBadge();
  });

  es.addEventListener("init", (evt) => {
    state.sseLive = true;
    try {
      const data = JSON.parse(evt.data);
      if (Array.isArray(data.rooms)) state.rooms = data.rooms;
      if (Array.isArray(data.events)) state.events = data.events;
      render();
    } catch {
      // Ignore malformed init
    }
  });

  es.addEventListener("rooms_updated", (evt) => {
    try {
      const data = JSON.parse(evt.data);
      if (Array.isArray(data.rooms)) {
        state.rooms = data.rooms;
        render();
      }
    } catch {
      // Ignore
    }
  });

  es.addEventListener("bulletin_event", (evt) => {
    try {
      const ev = JSON.parse(evt.data);
      if (!state.events.some((existing) => existing.id === ev.id)) {
        state.events.push(ev);
        if (state.events.length > 2000) {
          state.events.splice(0, state.events.length - 2000);
        }
      }
      render();
    } catch {
      // Ignore
    }
  });

  es.addEventListener("error", () => {
    state.sseLive = false;
    updateSseBadge();
  });
}

window.addEventListener("hashchange", () => {
  state.selectedRoomId = parseRouteRoomId();
  state.renderedRoomHeaderId = null;
  render();
});

void fetchInitialSnapshot();
connectStream();
