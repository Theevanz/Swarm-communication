import { BulletinFeedPanel } from "./components/bulletinFeed.js";
import { renderDashboardLeftPane } from "./components/dashboard.js";
import { esc, moduleLabel, renderRoomRail } from "./components/roomRail.js";
import { RoomRightPaneController } from "./components/roomRightPane.js";
import { RoomLeftPaneController } from "./components/roomView.js";

const railEl = document.getElementById("room-rail");
const stageEl = document.getElementById("main-stage");

const PRESENTER_STORAGE_KEY = "portal:presenterMode";

function loadPresenterMode() {
  try {
    return window.localStorage.getItem(PRESENTER_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function savePresenterMode(enabled) {
  try {
    window.localStorage.setItem(PRESENTER_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage errors (e.g. private browsing)
  }
}

const initialPresenterMode = loadPresenterMode();
document.documentElement.classList.toggle("presenter-mode", initialPresenterMode);

const state = {
  rooms: [],
  recordedRuns: [],
  recordedRunsByKey: new Map(),
  postEvents: [],
  sseLive: false,
  selectedRoomId: parseRouteRoomId(),
  layoutMode: null, // "overview" | "room"
  renderedRoomHeaderId: null,
  liveProbeCache: new Map(), // replayKey -> { isLive, ts }
  currentReplayInfo: { isReplay: false, replayKey: null },
  replayPlayback: { playing: false, isAtEnd: true },
  presenterMode: initialPresenterMode,
};

function renderPresenterSwitchHtml() {
  return `
    <button
      type="button"
      role="switch"
      aria-checked="${state.presenterMode ? "true" : "false"}"
      class="presenter-switch${state.presenterMode ? " active" : ""}"
      id="btn-presenter-toggle"
      title="Toggle Presenter Mode (enlarged fonts for presenting)"
    >
      <span class="presenter-switch-label">Presenter</span>
      <span class="presenter-switch-track" aria-hidden="true">
        <span class="presenter-switch-thumb"></span>
      </span>
    </button>
  `;
}

function updatePresenterSwitchUi() {
  const btn = document.getElementById("btn-presenter-toggle");
  if (!btn) return;
  btn.setAttribute("aria-checked", state.presenterMode ? "true" : "false");
  btn.classList.toggle("active", state.presenterMode);
}

function togglePresenterMode() {
  state.presenterMode = !state.presenterMode;
  savePresenterMode(state.presenterMode);
  document.documentElement.classList.toggle("presenter-mode", state.presenterMode);
  updatePresenterSwitchUi();
  roomLeftController?.setPresenterMode(state.presenterMode);
}

let overviewFeedPanel = null;
let roomLeftController = null;
let roomRightController = null;
let probeToken = 0;

function indexRecordedRuns(runs) {
  const map = new Map();
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || !r.run_key) continue;
    map.set(r.run_key, r);
    for (const rid of Array.isArray(r.room_ids) ? r.room_ids : []) {
      map.set(rid, r);
    }
  }
  state.recordedRuns = Array.isArray(runs) ? runs : [];
  state.recordedRunsByKey = map;
}

function getReplayKeyForRoom(room) {
  if (!room) return null;
  if (room.module === "graph" && room.parent_group) return room.parent_group;
  return room.room_id;
}

async function resolveReplayModeForRoom(room) {
  if (!room) return { isReplay: false, replayKey: null };
  const replayKey = getReplayKeyForRoom(room);
  const recorded = state.recordedRunsByKey.get(replayKey) || state.recordedRunsByKey.get(room.room_id) || null;
  if (room.status === "archived") {
    return { isReplay: true, replayKey };
  }

  const cached = state.liveProbeCache.get(replayKey);
  if (cached && Date.now() - cached.ts < 5000) {
    return { isReplay: !cached.isLive && Boolean(recorded), replayKey };
  }

  let isLive = true;
  if (room.module === "graph") {
    try {
      const res = await fetch("/apps/graph/api/state", { cache: "no-store" });
      if (res.ok) {
        const snap = await res.json();
        isLive =
          (snap.runId && room.parent_group && snap.runId === room.parent_group) ||
          (Array.isArray(snap.channels) && snap.channels.some((c) => c.roomId === room.room_id));
      } else {
        isLive = false;
      }
    } catch {
      isLive = false;
    }
  } else if (room.module === "karen") {
    try {
      const res = await fetch("/apps/karen/api/state", { cache: "no-store" });
      if (res.ok) {
        const snap = await res.json();
        isLive =
          Array.isArray(snap.agents) &&
          snap.agents.length > 0 &&
          (!snap.room_id || snap.room_id === room.room_id);
      } else {
        isLive = false;
      }
    } catch {
      isLive = false;
    }
  }

  state.liveProbeCache.set(replayKey, { isLive, ts: Date.now() });
  return { isReplay: !isLive && Boolean(recorded), replayKey };
}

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

function postEventsToMessages(events) {
  return events.map((ev) => {
    const out = ev.payload?.output || {};
    return {
      room_id: out.room_id || ev.roomId || "",
      room_name: ev.roomName || out.room_id || ev.roomId || "",
      module: ev.module || "system",
      message_id: out.message_id || ev.id || "",
      sender: out.sender || ev.agent || "unknown",
      text: out.text || ev.summary || "",
      timestamp: out.timestamp || ev.timestamp || "",
      reply_to_message_id: out.reply_to_message_id ?? null,
    };
  });
}

function mergePostEvents(incoming) {
  if (!Array.isArray(incoming)) return;
  let changed = false;
  const known = new Set(state.postEvents.map((e) => e.id));
  for (const ev of incoming) {
    if (!ev || ev.action !== "POST" || !ev.id || known.has(ev.id)) continue;
    known.add(ev.id);
    state.postEvents.push(ev);
    changed = true;
  }
  if (changed) {
    state.postEvents.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
    if (state.postEvents.length > 500) {
      state.postEvents.splice(0, state.postEvents.length - 500);
    }
  }
  return changed;
}

async function toggleArchive(room) {
  if (room.status === "active" && room.module === "minecraft") {
    roomLeftController?.captureMinecraftPovs();
    await new Promise((r) => setTimeout(r, 200));
  }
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
  const replayInfo = currentRoom
    ? state.currentReplayInfo.replayKey === getReplayKeyForRoom(currentRoom)
      ? state.currentReplayInfo
      : { isReplay: currentRoom.status === "archived", replayKey: getReplayKeyForRoom(currentRoom) }
    : { isReplay: false, replayKey: null };

  if (desiredMode === "overview") {
    if (state.layoutMode !== "overview") {
      state.layoutMode = "overview";
      state.renderedRoomHeaderId = null;
      state.currentReplayInfo = { isReplay: false, replayKey: null };
      roomLeftController?.reset();
      roomLeftController = null;
      roomRightController?.destroy();
      roomRightController = null;

      stageEl.innerHTML = `
        <header class="topbar">
          <div class="topbar-left">
            <h1 class="topbar-title">Unified Swarm Bulletin Portal</h1>
            <span class="topbar-sub">Shared Agent Communication</span>
          </div>
          <div class="topbar-right">
            ${renderPresenterSwitchHtml()}
            <span class="sse-status">
              <span class="sse-dot${state.sseLive ? " live" : ""}" id="portal-sse-dot"></span>
              <span id="portal-sse-label">${state.sseLive ? "Live" : "Connecting"}</span>
            </span>
          </div>
        </header>
        <div class="dashboard-split">
          <div class="pane-left" id="stage-left"></div>
          <div class="pane-right" id="stage-right"></div>
        </div>
      `;

      stageEl.querySelector("#btn-presenter-toggle")?.addEventListener("click", togglePresenterMode);

      overviewFeedPanel = new BulletinFeedPanel(document.getElementById("stage-right"), {
        mode: "overview",
        onSelectRoom: navigateToRoom,
      });
    }
    return { mode: "overview", room: null };
  }

  const headerKey = currentRoom
    ? `${currentRoom.room_id}:${currentRoom.status}:${currentRoom.name}:${currentRoom.module}:${replayInfo.isReplay ? "replay" : "live"}:${replayInfo.replayKey || ""}:${state.replayPlayback.playing ? "p" : "s"}:${state.replayPlayback.isAtEnd ? "e" : "m"}`
    : `missing:${state.selectedRoomId}`;

  if (state.layoutMode !== "room") {
    state.layoutMode = "room";
    overviewFeedPanel?.destroy();
    overviewFeedPanel = null;

    stageEl.innerHTML = `
      <header class="topbar" id="room-topbar"></header>
      <div class="room-split">
        <div class="pane-left" id="stage-left"></div>
        <div class="pane-right" id="stage-right"></div>
      </div>
    `;
    roomLeftController = new RoomLeftPaneController(document.getElementById("stage-left"));
    roomRightController = new RoomRightPaneController(document.getElementById("stage-right"), {
      onSelectRoom: navigateToRoom,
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
          <div class="topbar-right">
            ${renderPresenterSwitchHtml()}
          </div>
        `;
      } else {
        const mod = currentRoom.module || "system";
        const isArchived = currentRoom.status === "archived";
        const recorded =
          state.recordedRunsByKey.get(replayInfo.replayKey) ||
          state.recordedRunsByKey.get(currentRoom.room_id) ||
          null;
        const fullLogHref = recorded?.has_full_log
          ? `/api/bulletin/rooms/${encodeURIComponent(recorded.run_key)}/logs/full_log.jsonl`
          : null;
        const showReplayBtn =
          replayInfo.isReplay && (mod === "karen" || mod === "graph");
        const showFinalBtn =
          showReplayBtn && (state.replayPlayback.playing || !state.replayPlayback.isAtEnd);
        topbar.innerHTML = `
          <div class="topbar-left">
            <button type="button" class="btn btn-sm" id="btn-back-overview">← Overview</button>
            <h1 class="topbar-title">${esc(currentRoom.name)}</h1>
            <span class="pill pill-${esc(mod)}">${esc(moduleLabel(mod))}</span>
            <span class="pill ${isArchived ? "pill-archived" : "pill-active"}">${esc(currentRoom.status)}</span>
            ${replayInfo.isReplay ? '<span class="pill pill-replay">Static Replay</span>' : ""}
          </div>
          <div class="topbar-right">
            ${
              showReplayBtn
                ? `<button type="button" class="btn btn-sm btn-replay-primary" id="btn-room-replay">${
                    state.replayPlayback.playing ? "❚❚ Pause" : "▶ Replay"
                  }</button>`
                : ""
            }
            ${
              showFinalBtn
                ? `<button type="button" class="btn btn-sm" id="btn-room-replay-final">Final State</button>`
                : ""
            }
            ${
              fullLogHref
                ? `<a class="btn btn-sm" href="${esc(fullLogHref)}" target="_blank" rel="noopener">Full Log</a>`
                : ""
            }
            ${renderPresenterSwitchHtml()}
            <span class="sse-status">
              <span class="sse-dot${state.sseLive ? " live" : ""}" id="portal-sse-dot"></span>
              <span id="portal-sse-label">${state.sseLive ? "Live" : "Connecting"}</span>
            </span>
            ${
              currentRoom.room_id !== "default"
                ? `<button type="button" class="btn btn-sm" id="btn-toggle-archive">${
                    isArchived ? "Reopen Room" : "Archive Room"
                  }</button>`
                : ""
            }
          </div>
        `;

        topbar.querySelector("#btn-room-replay")?.addEventListener("click", () => {
          roomLeftController?.sendReplayCommand("toggle");
        });
        topbar.querySelector("#btn-room-replay-final")?.addEventListener("click", () => {
          roomLeftController?.sendReplayCommand("final");
        });
        topbar.querySelector("#btn-toggle-archive")?.addEventListener("click", () => {
          void toggleArchive(currentRoom);
        });
      }
      topbar.querySelector("#btn-back-overview")?.addEventListener("click", navigateToOverview);
      topbar.querySelector("#btn-presenter-toggle")?.addEventListener("click", togglePresenterMode);
    }
  }

  return { mode: "room", room: currentRoom, replayInfo };
}

function updateSseBadge() {
  const dot = document.getElementById("portal-sse-dot");
  const label = document.getElementById("portal-sse-label");
  if (dot) dot.classList.toggle("live", state.sseLive);
  if (label) label.textContent = state.sseLive ? "Live" : "Reconnecting...";
}

function render() {
  renderRoomRail(railEl, {
    rooms: state.rooms,
    selectedRoomId: state.selectedRoomId,
    onSelectOverview: navigateToOverview,
    onSelectRoom: navigateToRoom,
  });

  const { mode, room, replayInfo } = ensureStageStructure();
  updateSseBadge();
  updatePresenterSwitchUi();

  if (mode === "overview") {
    const left = document.getElementById("stage-left");
    if (left) {
      renderDashboardLeftPane(left, {
        rooms: state.rooms,
        recordedRuns: state.recordedRuns,
        recordedRunsByKey: state.recordedRunsByKey,
        onSelectRoom: navigateToRoom,
      });
    }
    overviewFeedPanel?.setMessages(postEventsToMessages(state.postEvents));
    return;
  }

  roomLeftController?.render(room, { ...replayInfo, presenterMode: state.presenterMode });
  void roomRightController?.mount(room, state.rooms, replayInfo);

  // If room is marked active, asynchronously probe live module state to auto-fallback to replay when superseded/offline
  if (room && room.status === "active" && (room.module === "graph" || room.module === "karen")) {
    const tok = ++probeToken;
    void resolveReplayModeForRoom(room).then((resolved) => {
      if (tok !== probeToken) return;
      if (state.selectedRoomId !== room.room_id) return;
      if (resolved.isReplay !== replayInfo.isReplay) {
        state.currentReplayInfo = resolved;
        state.renderedRoomHeaderId = null;
        render();
      }
    });
  }
}

async function fetchInitialSnapshot() {
  try {
    const [roomsRes, eventsRes, runsRes] = await Promise.all([
      fetch("/api/bulletin/rooms", { cache: "no-store" }),
      fetch("/api/bulletin/events?action=POST&limit=300", { cache: "no-store" }),
      fetch("/api/bulletin/runs", { cache: "no-store" }),
    ]);
    if (roomsRes.ok) {
      const rData = await roomsRes.json();
      if (Array.isArray(rData.rooms)) state.rooms = rData.rooms;
    }
    if (eventsRes.ok) {
      const eData = await eventsRes.json();
      if (Array.isArray(eData.events)) {
        mergePostEvents(eData.events);
      }
    }
    if (runsRes.ok) {
      const runsData = await runsRes.json();
      if (Array.isArray(runsData.runs)) {
        indexRecordedRuns(runsData.runs);
      }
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
  updatePresenterSwitchUi();
  });

  es.addEventListener("init", (evt) => {
    state.sseLive = true;
    try {
      const data = JSON.parse(evt.data);
      if (Array.isArray(data.rooms)) state.rooms = data.rooms;
      if (Array.isArray(data.events)) {
        mergePostEvents(data.events);
      }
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
        if (state.layoutMode === "overview") {
          render();
        } else {
          renderRoomRail(railEl, {
            rooms: state.rooms,
            selectedRoomId: state.selectedRoomId,
            onSelectOverview: navigateToOverview,
            onSelectRoom: navigateToRoom,
          });
          const currentRoom = state.selectedRoomId
            ? state.rooms.find((r) => r.room_id === state.selectedRoomId) || null
            : null;
          if (currentRoom) {
            roomRightController?.updateRooms(currentRoom, state.rooms);
          }
        }
      }
    } catch {
      // Ignore
    }
  });

  es.addEventListener("bulletin_event", (evt) => {
    try {
      const ev = JSON.parse(evt.data);
      if (!ev || ev.action !== "POST") return;
      const added = mergePostEvents([ev]);
      if (added && state.layoutMode === "overview") {
        overviewFeedPanel?.setMessages(postEventsToMessages(state.postEvents));
      } else if (state.layoutMode === "room") {
        roomRightController?.handleLivePost(ev);
      }
    } catch {
      // Ignore
    }
  });

  es.addEventListener("error", () => {
    state.sseLive = false;
    updateSseBadge();
  updatePresenterSwitchUi();
  });
}

function syncReplayTopbarButtons(playing, isAtEnd) {
  if (
    state.replayPlayback.playing === Boolean(playing) &&
    state.replayPlayback.isAtEnd === Boolean(isAtEnd)
  ) {
    return;
  }
  state.replayPlayback = { playing: Boolean(playing), isAtEnd: Boolean(isAtEnd) };
  ensureStageStructure();
}

window.addEventListener("hashchange", () => {
  state.selectedRoomId = parseRouteRoomId();
  state.renderedRoomHeaderId = null;
  state.replayPlayback = { playing: false, isAtEnd: true };
  const targetRoom = state.selectedRoomId
    ? state.rooms.find((r) => r.room_id === state.selectedRoomId) || null
    : null;
  state.currentReplayInfo = targetRoom
    ? { isReplay: targetRoom.status === "archived", replayKey: getReplayKeyForRoom(targetRoom) }
    : { isReplay: false, replayKey: null };
  render();
});

window.addEventListener("message", (evt) => {
  const data = evt.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "graph_snapshot_loaded" && state.layoutMode === "room") {
    roomRightController?.setGraphSnapshotMeta(data);
    return;
  }

  if (data.type === "graph_turn_changed" && state.layoutMode === "room") {
    roomRightController?.setGraphTurnFilter(data);
    const isAtEnd =
      typeof data.turn === "number" &&
      typeof data.maxTurn === "number" &&
      data.turn >= data.maxTurn;
    syncReplayTopbarButtons(Boolean(data.isReplaying), isAtEnd);
    return;
  }

  if (data.type === "karen_replay_state" && state.layoutMode === "room") {
    roomRightController?.applyKarenReplayState(data);
    syncReplayTopbarButtons(Boolean(data.playing), Boolean(data.isAtEnd));
    return;
  }

  if (data.type !== "graph_channel_selected") return;
  if (state.layoutMode !== "room") return;

  const targetRoomId = data.roomId;
  if (targetRoomId && state.rooms.some((r) => r.room_id === targetRoomId)) {
    if (state.selectedRoomId !== targetRoomId) {
      navigateToRoom(targetRoomId);
    } else {
      void roomRightController?.setGraphScope("edge");
    }
    return;
  }

  if (!targetRoomId) {
    const currentRoom = state.rooms.find((r) => r.room_id === state.selectedRoomId);
    if (currentRoom?.module === "graph") {
      void roomRightController?.setGraphScope("all");
    }
  }
});

void fetchInitialSnapshot();
connectStream();
