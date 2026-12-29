import { BulletinFeedPanel } from "./bulletinFeed.js";
import { esc } from "./roomRail.js";

function wsKarenUrl() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/apps/karen/ws`;
}

function normalizeRoomMessage(msg, room) {
  return {
    room_id: msg.room_id || room?.room_id || "",
    room_name: room?.name || msg.room_id || "",
    module: room?.module || "system",
    message_id: msg.message_id || "",
    sender: msg.sender || "unknown",
    text: msg.text || "",
    timestamp: msg.timestamp || "",
    reply_to_message_id: msg.reply_to_message_id ?? null,
  };
}

function convictionBarClass(score) {
  if (score > 65) return "meter-fill-rose";
  if (score > 30) return "meter-fill-amber";
  return "meter-fill-emerald";
}

function angerBarClass(level) {
  if (level >= 8) return "meter-fill-rose";
  if (level >= 5) return "meter-fill-amber";
  return "meter-fill-emerald";
}

function endReasonBadge(endReason) {
  switch (endReason) {
    case "convinced":
      return `<span class="pill pill-active">Convinced</span>`;
    case "rage_quit":
      return `<span class="pill pill-karen">Rage-quit</span>`;
    case "max_messages_reached":
      return `<span class="pill pill-archived">Max msgs</span>`;
    default:
      return "";
  }
}

export class RoomRightPaneController {
  constructor(container, opts = {}) {
    this.container = container;
    this.onSelectRoom = opts.onSelectRoom || null;

    this.room = null;
    this.allRooms = [];
    this.graphScope = "edge"; // "edge" | "all"
    this.messages = [];
    this.messageKeys = new Set();

    // Replay & Graph Session Rooms state
    this.isReplay = false;
    this.replayKey = null;
    this.sessionRoomsCollapsed = false;
    this.graphChannelsByRoomId = new Map();
    this.graphTurnByMsgKey = new Map();
    this.graphReplayTurn = null;
    this.graphReplayMaxTurn = null;
    this.karenReplayVisibleIds = null;
    this.karenReplayIsAtEnd = true;
    this.replayTimeCutoff = null;

    this.promptTextEl = null;
    this.sessionRoomsEl = null;
    this.karenMeterEl = null;
    this.bulletinHostEl = null;
    this.bulletinFeed = null;

    this.karenWs = null;
    this.karenReconnectTimer = null;
    this.karenSnapshot = null;
    this.karenWsActiveForRoom = null;

    this.graphSeedPrompt = null;
    this.mountToken = 0;
    this.shellMounted = false;
  }

  getSiblingGraphRooms(room, allRooms) {
    if (!room || room.module !== "graph" || !room.parent_group) return [];
    const sibs = allRooms.filter(
      (r) => r.module === "graph" && r.parent_group === room.parent_group
    );
    sibs.sort((a, b) => {
      const am = (a.message_count || 0) > 0 ? 1 : 0;
      const bm = (b.message_count || 0) > 0 ? 1 : 0;
      if (am !== bm) return bm - am;
      return String(a.name || a.room_id).localeCompare(String(b.name || b.room_id));
    });
    return sibs;
  }

  ensureShell() {
    if (
      this.shellMounted &&
      this.promptTextEl &&
      this.sessionRoomsEl &&
      this.karenMeterEl &&
      this.bulletinHostEl
    ) {
      return;
    }

    this.container.innerHTML = `
      <div class="right-pane-stack">
        <div class="prompt-card">
          <div class="prompt-label">Prompt</div>
          <div class="prompt-text" id="rp-prompt-text"></div>
        </div>
        <div class="session-rooms-card" id="rp-session-rooms" style="display:none;"></div>
        <div class="karen-meter-card" id="rp-karen-meter" style="display:none;"></div>
        <div class="bulletin-feed-host" id="rp-bulletin-host"></div>
      </div>
    `;

    this.promptTextEl = this.container.querySelector("#rp-prompt-text");
    this.sessionRoomsEl = this.container.querySelector("#rp-session-rooms");
    this.karenMeterEl = this.container.querySelector("#rp-karen-meter");
    this.bulletinHostEl = this.container.querySelector("#rp-bulletin-host");

    this.bulletinFeed = new BulletinFeedPanel(this.bulletinHostEl, {
      mode: "room",
      module: this.room?.module || "system",
      onSelectRoom: this.onSelectRoom,
      onScopeChange: (nextScope) => {
        void this.setGraphScope(nextScope);
      },
      onSendMessage: ({ sender, text }) => this.sendBulletinMessage(sender, text),
    });
    this.shellMounted = true;
  }

  setReplayContext({ isReplay, replayKey }) {
    this.isReplay = Boolean(isReplay);
    this.replayKey = replayKey || null;
  }

  setGraphSnapshotMeta(meta) {
    if (!meta || typeof meta !== "object") return;
    if (meta.seedInformation) {
      this.graphSeedPrompt = meta.seedInformation;
    }
    this.graphChannelsByRoomId = new Map();
    if (Array.isArray(meta.channels)) {
      for (const ch of meta.channels) {
        if (ch && ch.roomId) {
          this.graphChannelsByRoomId.set(ch.roomId, ch);
        }
      }
    }
    this.graphTurnByMsgKey = new Map();
    if (Array.isArray(meta.turns)) {
      for (const t of meta.turns) {
        if (!t || typeof t.turn !== "number" || !Array.isArray(t.messageIds)) continue;
        for (const k of t.messageIds) {
          this.graphTurnByMsgKey.set(k, t.turn);
        }
      }
    }
    this.updatePrompt();
    this.renderSessionRooms();
    this.pushVisibleMessages();
  }

  setGraphTurnFilter({ turn, maxTurn, replayMode }) {
    if (!replayMode) {
      this.graphReplayTurn = null;
      this.graphReplayMaxTurn = null;
    } else {
      this.graphReplayTurn = typeof turn === "number" ? turn : null;
      this.graphReplayMaxTurn = typeof maxTurn === "number" ? maxTurn : null;
    }
    this.pushVisibleMessages();
  }

  applyKarenReplayState({ snapshot, visibleMessageIds, isAtEnd }) {
    if (snapshot) {
      this.karenSnapshot = snapshot;
    }
    this.karenReplayIsAtEnd = Boolean(isAtEnd);
    this.karenReplayVisibleIds =
      Array.isArray(visibleMessageIds) && !isAtEnd ? new Set(visibleMessageIds) : null;
    this.renderKarenMeter();
    this.updatePrompt();
    this.pushVisibleMessages();
  }

  setReplayTimeCutoff(isoTimestamp) {
    this.replayTimeCutoff = isoTimestamp || null;
    this.pushVisibleMessages();
  }

  pushVisibleMessages() {
    if (!this.bulletinFeed) return;
    let visible = this.messages;
    let syncBadge = null;

    if (
      this.room?.module === "graph" &&
      this.graphReplayTurn !== null &&
      this.graphReplayMaxTurn !== null &&
      this.graphReplayTurn < this.graphReplayMaxTurn &&
      this.graphTurnByMsgKey.size > 0
    ) {
      visible = visible.filter((m) => {
        const t = this.graphTurnByMsgKey.get(`${m.room_id}:${m.message_id}`);
        return t === undefined || t <= this.graphReplayTurn;
      });
      syncBadge = `Turn ${this.graphReplayTurn}/${this.graphReplayMaxTurn}`;
    } else if (this.room?.module === "karen" && this.karenReplayVisibleIds) {
      visible = visible.filter((m) => this.karenReplayVisibleIds.has(m.message_id));
      syncBadge = "Synced to replay";
    } else if (this.room?.module === "minecraft" && this.replayTimeCutoff) {
      visible = visible.filter(
        (m) => !m.timestamp || String(m.timestamp) <= String(this.replayTimeCutoff)
      );
      syncBadge = "Synced to replay";
    }

    this.bulletinFeed.setSyncBadge(syncBadge);
    this.bulletinFeed.setMessages(visible);
  }

  async mount(room, allRooms = [], opts = {}) {
    if (!room) {
      this.destroy();
      this.container.innerHTML = `<div class="right-pane-stack"><div class="bulletin-empty">Room not found.</div></div>`;
      return;
    }

    const prevRoom = this.room;
    const isSameGraphRun =
      prevRoom &&
      prevRoom.module === "graph" &&
      room.module === "graph" &&
      prevRoom.parent_group &&
      prevRoom.parent_group === room.parent_group;

    const isSameRoom = prevRoom && prevRoom.room_id === room.room_id;
    const nextIsReplay = opts.isReplay !== undefined ? Boolean(opts.isReplay) : this.isReplay;
    const nextReplayKey = opts.replayKey !== undefined ? opts.replayKey : this.replayKey;
    const replayChanged = nextIsReplay !== this.isReplay || nextReplayKey !== this.replayKey;

    this.isReplay = nextIsReplay;
    this.replayKey = nextReplayKey || null;
    this.room = room;
    this.allRooms = allRooms;
    this.ensureShell();

    if (!isSameGraphRun && !isSameRoom) {
      this.graphScope = "edge";
      this.graphSeedPrompt = null;
      this.graphChannelsByRoomId = new Map();
      this.graphTurnByMsgKey = new Map();
      this.graphReplayTurn = null;
      this.graphReplayMaxTurn = null;
      this.karenReplayVisibleIds = null;
      this.karenReplayIsAtEnd = true;
      this.replayTimeCutoff = null;
    }
    if (isSameGraphRun && !isSameRoom) {
      this.graphScope = "edge";
    }

    const mod = room.module || "system";
    this.bulletinFeed.setModule(mod);
    this.bulletinFeed.setComposerEnabled(
      mod === "minecraft" && !this.isReplay && room.status !== "archived",
      {
        placeholder: "Message the Minecraft bulletin... (Enter to send)",
      }
    );

    const siblings = this.getSiblingGraphRooms(room, allRooms);
    this.bulletinFeed.setGraphScope({
      scope: this.graphScope,
      hasSiblings: siblings.length > 1,
      edgeLabel: mod === "graph" ? room.name : null,
    });

    this.renderSessionRooms();

    if (mod === "karen") {
      this.karenMeterEl.style.display = "block";
      if (this.isReplay) {
        this.disconnectKarenWs();
        this.karenWsActiveForRoom = null;
        if (replayChanged || !isSameRoom) {
          this.karenSnapshot = null;
        }
        this.renderKarenMeter();
      } else if (this.karenWsActiveForRoom !== room.room_id || replayChanged) {
        this.disconnectKarenWs();
        this.karenSnapshot = null;
        this.karenWsActiveForRoom = room.room_id;
        this.renderKarenMeter();
        this.connectKarenWs();
      } else {
        this.renderKarenMeter();
      }
    } else {
      this.disconnectKarenWs();
      this.karenSnapshot = null;
      this.karenWsActiveForRoom = null;
      this.karenMeterEl.style.display = "none";
      this.bulletinFeed.setTypingAgents([]);
    }

    this.updatePrompt();

    if (!isSameRoom || replayChanged) {
      await this.loadMessagesForCurrentScope();
      if (mod === "graph" && !this.isReplay && !this.graphSeedPrompt) {
        void this.fetchGraphPrompt(room);
      }
    }
  }

  updateRooms(room, allRooms = []) {
    if (!room || !this.shellMounted) return;
    this.room = room;
    this.allRooms = allRooms;
    const mod = room.module || "system";
    const siblings = this.getSiblingGraphRooms(room, allRooms);
    this.bulletinFeed?.setGraphScope({
      scope: this.graphScope,
      hasSiblings: siblings.length > 1,
      edgeLabel: mod === "graph" ? room.name : null,
    });
    this.renderSessionRooms();
    this.updatePrompt();
  }

  renderSessionRooms() {
    if (!this.sessionRoomsEl) return;
    const room = this.room;
    if (!room || room.module !== "graph") {
      this.sessionRoomsEl.style.display = "none";
      this.sessionRoomsEl.innerHTML = "";
      return;
    }

    const siblings = this.getSiblingGraphRooms(room, this.allRooms);
    if (siblings.length <= 1) {
      this.sessionRoomsEl.style.display = "none";
      this.sessionRoomsEl.innerHTML = "";
      return;
    }

    this.sessionRoomsEl.style.display = "flex";
    const totalMsgs = siblings.reduce((sum, s) => sum + (s.message_count || 0), 0);

    const rowsHtml = siblings
      .map((sib) => {
        const isSelected = this.graphScope === "edge" && sib.room_id === room.room_id;
        const ch = this.graphChannelsByRoomId.get(sib.room_id);
        const chState = ch?.state || null;
        const badgeClass =
          chState === "converted"
            ? "pill-converted"
            : chState === "persuading"
              ? "pill-persuading"
              : chState === "abandoned"
                ? "pill-abandoned"
                : sib.status === "active"
                  ? "pill-active"
                  : "pill-archived";
        const badgeText = chState || sib.status || "edge";
        const recent = Array.isArray(sib.recent_messages) ? sib.recent_messages : [];
        const latest = recent.length > 0 ? recent[recent.length - 1] : null;
        const preview = latest
          ? `${latest.sender}: ${String(latest.text || "").replace(/\s+/g, " ").trim()}`
          : "No messages yet";

        return `
          <button
            type="button"
            class="session-room-row${isSelected ? " selected" : ""}"
            data-session-room-id="${esc(sib.room_id)}"
            title="${esc(sib.room_id)}"
          >
            <div class="session-room-top">
              <span class="session-room-name">${esc(sib.name)}</span>
              <div class="session-room-pills">
                <span class="pill ${badgeClass}">${esc(badgeText)}</span>
                <span class="session-room-count mono">${sib.message_count || 0}</span>
              </div>
            </div>
            <div class="session-room-preview">${esc(preview)}</div>
          </button>
        `;
      })
      .join("");

    this.sessionRoomsEl.innerHTML = `
      <div class="session-rooms-header">
        <div class="session-rooms-title-wrap">
          <span class="prompt-label">Session Rooms</span>
          <span class="pill pill-graph">${siblings.length} rooms · ${totalMsgs} msgs</span>
        </div>
        <div class="session-rooms-actions">
          <button
            type="button"
            class="btn btn-sm${this.graphScope === "all" ? " btn-scope-active" : ""}"
            id="sr-all-edges-btn"
          >All edges</button>
          <button
            type="button"
            class="btn btn-sm"
            id="sr-collapse-btn"
            aria-expanded="${this.sessionRoomsCollapsed ? "false" : "true"}"
          >${this.sessionRoomsCollapsed ? "Show" : "Hide"}</button>
        </div>
      </div>
      ${
        this.sessionRoomsCollapsed
          ? ""
          : `<div class="session-rooms-list">${rowsHtml}</div>`
      }
    `;

    this.sessionRoomsEl.querySelector("#sr-all-edges-btn")?.addEventListener("click", () => {
      void this.setGraphScope(this.graphScope === "all" ? "edge" : "all");
    });

    this.sessionRoomsEl.querySelector("#sr-collapse-btn")?.addEventListener("click", () => {
      this.sessionRoomsCollapsed = !this.sessionRoomsCollapsed;
      this.renderSessionRooms();
    });

    for (const btn of this.sessionRoomsEl.querySelectorAll(".session-room-row")) {
      btn.addEventListener("click", () => {
        const targetId = btn.getAttribute("data-session-room-id");
        if (!targetId) return;
        if (targetId === this.room?.room_id) {
          void this.setGraphScope("edge");
        } else {
          this.onSelectRoom?.(targetId);
        }
      });
    }
  }

  async setGraphScope(scope) {
    if (!this.room || this.room.module !== "graph") return;
    this.graphScope = scope === "all" ? "all" : "edge";
    const siblings = this.getSiblingGraphRooms(this.room, this.allRooms);
    this.bulletinFeed?.setGraphScope({
      scope: this.graphScope,
      hasSiblings: siblings.length > 1,
      edgeLabel: this.room.name,
    });
    this.renderSessionRooms();
    await this.loadMessagesForCurrentScope();
  }

  async loadMessagesForCurrentScope() {
    if (!this.room || !this.bulletinFeed) return;
    const token = ++this.mountToken;
    const room = this.room;

    let targetRooms = [room];
    if (room.module === "graph" && this.graphScope === "all") {
      const siblings = this.getSiblingGraphRooms(room, this.allRooms);
      if (siblings.length > 0) targetRooms = siblings;
    }

    const fetched = [];
    await Promise.all(
      targetRooms.map(async (r) => {
        try {
          const res = await fetch(`/api/bulletin/rooms/${encodeURIComponent(r.room_id)}`, {
            cache: "no-store",
          });
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data.messages)) {
              for (const m of data.messages) {
                fetched.push(normalizeRoomMessage(m, r));
              }
              return;
            }
          }
        } catch {
          // Fallback to recent_messages below
        }
        if (Array.isArray(r.recent_messages)) {
          for (const m of r.recent_messages) {
            fetched.push(normalizeRoomMessage(m, r));
          }
        }
      })
    );

    if (token !== this.mountToken) return;

    fetched.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
    this.messages = [];
    this.messageKeys = new Set();
    for (const m of fetched) {
      const key = `${m.room_id}:${m.message_id}`;
      if (!this.messageKeys.has(key)) {
        this.messageKeys.add(key);
        this.messages.push(m);
      }
    }

    this.updatePrompt();
    this.pushVisibleMessages();
  }

  async sendBulletinMessage(sender, text) {
    if (!this.room?.room_id) {
      throw new Error("No active room selected.");
    }
    const res = await fetch(
      `/api/bulletin/rooms/${encodeURIComponent(this.room.room_id)}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sender: sender || "You", text }),
      }
    );
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(data?.error || `Failed to post message (HTTP ${res.status})`);
    }
    const msg = normalizeRoomMessage(data, this.room);
    const key = `${msg.room_id}:${msg.message_id}`;
    if (!this.messageKeys.has(key)) {
      this.messageKeys.add(key);
      this.messages.push(msg);
      this.updatePrompt();
      this.pushVisibleMessages();
    }
    return data;
  }

  handleLivePost(ev) {
    if (!this.room || !this.bulletinFeed || ev?.action !== "POST" || this.isReplay) return;
    const output = ev.payload?.output;
    if (!output) return;

    const targetRoomId = output.room_id || ev.roomId;
    let matchedRoom = null;

    if (targetRoomId === this.room.room_id) {
      matchedRoom = this.room;
    } else if (this.room.module === "graph" && this.graphScope === "all" && this.room.parent_group) {
      const sib = this.allRooms.find(
        (r) => r.room_id === targetRoomId && r.parent_group === this.room.parent_group
      );
      if (sib) matchedRoom = sib;
    }

    if (!matchedRoom) return;

    const msg = normalizeRoomMessage(output, matchedRoom);
    const key = `${msg.room_id}:${msg.message_id}`;
    if (this.messageKeys.has(key)) return;
    this.messageKeys.add(key);
    this.messages.push(msg);

    this.updatePrompt();
    this.pushVisibleMessages();
  }

  async fetchGraphPrompt(room) {
    const token = this.mountToken;
    try {
      const res = await fetch("/apps/graph/api/state", { cache: "no-store" });
      if (!res.ok) return;
      const snap = await res.json();
      if (token !== this.mountToken || !this.room || this.room.room_id !== room.room_id) return;

      const seedInfo = snap?.config?.seedInformation;
      if (!seedInfo) return;

      const runMatches =
        (snap.runId && room.parent_group && snap.runId === room.parent_group) ||
        (Array.isArray(snap.channels) && snap.channels.some((c) => c.roomId === room.room_id));

      if (runMatches) {
        this.graphSeedPrompt = seedInfo;
        this.updatePrompt();
      }
    } catch {
      // Ignore if graph service offline
    }
  }

  isKarenSnapshotMatchingRoom() {
    const snap = this.karenSnapshot;
    if (!snap || !this.room) return false;
    const hasAgents = Array.isArray(snap.agents) && snap.agents.length > 0;
    if (!hasAgents) return false;
    return !snap.room_id || snap.room_id === this.room.room_id;
  }

  updatePrompt() {
    if (!this.promptTextEl || !this.room) return;
    const mod = this.room.module || "system";
    let text = "";

    if (mod === "karen") {
      if (this.isKarenSnapshotMatchingRoom() && this.karenSnapshot?.scenario?.claim) {
        text = this.karenSnapshot.scenario.claim;
      } else {
        text = this.room.topic || "";
      }
    } else if (mod === "graph") {
      text = this.graphSeedPrompt || this.room.topic || "";
    } else {
      text = this.room.topic || "";
      if (!text) {
        const firstUserMsg = this.messages.find(
          (m) => String(m.sender || "").trim().toLowerCase() === "user"
        );
        if (firstUserMsg?.text) text = firstUserMsg.text;
      }
    }

    if (text) {
      this.promptTextEl.textContent = text;
      this.promptTextEl.classList.remove("prompt-text-muted");
    } else {
      this.promptTextEl.textContent = "No prompt recorded for this room.";
      this.promptTextEl.classList.add("prompt-text-muted");
    }
  }

  connectKarenWs() {
    const activeRoomId = this.room?.room_id;
    if (!activeRoomId) return;

    fetch("/apps/karen/api/state", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((snap) => {
        if (snap && this.karenWsActiveForRoom === activeRoomId) {
          this.karenSnapshot = snap;
          this.renderKarenMeter();
          this.updatePrompt();
        }
      })
      .catch(() => {});

    const openSocket = () => {
      if (this.karenWsActiveForRoom !== activeRoomId) return;
      let ws;
      try {
        ws = new WebSocket(wsKarenUrl());
      } catch {
        this.karenReconnectTimer = window.setTimeout(openSocket, 2000);
        return;
      }
      this.karenWs = ws;

      ws.onmessage = (ev) => {
        if (this.karenWsActiveForRoom !== activeRoomId) return;
        try {
          const event = JSON.parse(ev.data);
          this.applyKarenEvent(event);
        } catch {
          // Ignore invalid telemetry frame
        }
      };

      ws.onclose = () => {
        if (this.karenWsActiveForRoom === activeRoomId) {
          this.karenReconnectTimer = window.setTimeout(openSocket, 2000);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    openSocket();
  }

  applyKarenEvent(event) {
    if (!event || typeof event !== "object") return;
    switch (event.type) {
      case "session_snapshot": {
        this.karenSnapshot = event.payload;
        break;
      }
      case "agent_status": {
        if (!this.karenSnapshot || !Array.isArray(this.karenSnapshot.agents)) return;
        const agents = this.karenSnapshot.agents.map((a) =>
          a.agent_id === event.payload.agent_id ? { ...a, status: event.payload.status } : a
        );
        const typing_agents = agents.filter((a) => a.status === "TYPING").map((a) => a.name);
        this.karenSnapshot = { ...this.karenSnapshot, agents, typing_agents };
        break;
      }
      case "karen_metrics": {
        if (!this.karenSnapshot) return;
        const p = event.payload;
        const updatedList = Array.isArray(this.karenSnapshot.karens_metrics)
          ? this.karenSnapshot.karens_metrics.map((km) =>
              km.karen_id === p.karen_id ||
              String(km.karen_name).toLowerCase() === String(p.karen_name).toLowerCase()
                ? p
                : km
            )
          : undefined;
        this.karenSnapshot = {
          ...this.karenSnapshot,
          status: p.simulation_status,
          karen_metrics:
            this.karenSnapshot.karen_metrics?.karen_id === p.karen_id ||
            String(this.karenSnapshot.karen_metrics?.karen_name).toLowerCase() ===
              String(p.karen_name).toLowerCase()
              ? p
              : this.karenSnapshot.karen_metrics,
          karens_metrics: updatedList,
        };
        break;
      }
      default:
        return;
    }

    this.renderKarenMeter();
    this.updatePrompt();
  }

  renderKarenMeter() {
    if (!this.karenMeterEl) return;
    if (!this.isKarenSnapshotMatchingRoom()) {
      this.karenMeterEl.innerHTML = `
        <div class="karen-meter-empty">
          ${
            this.isReplay
              ? "No Karen meter telemetry recorded for this archived run"
              : "Live Karen meter is only available for the active session"
          }
        </div>
      `;
      this.bulletinFeed?.setTypingAgents([]);
      return;
    }

    const snap = this.karenSnapshot;
    const list =
      Array.isArray(snap.karens_metrics) && snap.karens_metrics.length > 0
        ? snap.karens_metrics
        : snap.karen_metrics
          ? [snap.karen_metrics]
          : [];

    this.bulletinFeed?.setTypingAgents(snap.typing_agents || []);

    if (list.length === 0) {
      this.karenMeterEl.innerHTML = `
        <div class="karen-meter-empty">Waiting for Karen state metrics...</div>
      `;
      return;
    }

    const rowsHtml = list
      .map((km) => {
        const conviction = Math.max(0, Math.min(100, Math.round(km.conviction_score ?? 0)));
        const anger = Math.max(0, Math.min(10, Math.round(km.anger_level ?? 0)));
        const angerPct = anger * 10;
        const badgeHtml = endReasonBadge(km.end_reason);

        return `
          <div class="karen-meter-row">
            <span class="pill pill-karen karen-meter-name">${esc(km.karen_name || "Karen")}</span>
            <div class="meter-group">
              <span class="meter-label">Conviction</span>
              <div class="meter-track">
                <div class="meter-fill ${convictionBarClass(conviction)}" style="width:${conviction}%;"></div>
              </div>
              <span class="meter-val mono">${conviction}%</span>
            </div>
            <div class="meter-group">
              <span class="meter-label">Anger</span>
              <div class="meter-track">
                <div class="meter-fill ${angerBarClass(anger)}" style="width:${angerPct}%;"></div>
              </div>
              <span class="meter-val mono">${anger}/10</span>
            </div>
            ${badgeHtml}
          </div>
        `;
      })
      .join("");

    this.karenMeterEl.innerHTML = `
      <div class="karen-meter-rows">${rowsHtml}</div>
    `;
  }

  disconnectKarenWs() {
    if (this.karenReconnectTimer !== null) {
      window.clearTimeout(this.karenReconnectTimer);
      this.karenReconnectTimer = null;
    }
    if (this.karenWs) {
      const ws = this.karenWs;
      this.karenWs = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }
  }

  destroy() {
    this.mountToken += 1;
    this.disconnectKarenWs();
    this.bulletinFeed?.destroy();
    this.bulletinFeed = null;
    this.shellMounted = false;
    this.room = null;
    this.messages = [];
    this.messageKeys = new Set();
    this.karenSnapshot = null;
    this.karenWsActiveForRoom = null;
    this.graphSeedPrompt = null;
    this.promptTextEl = null;
    this.sessionRoomsEl = null;
    this.karenMeterEl = null;
    this.bulletinHostEl = null;
    this.isReplay = false;
    this.replayKey = null;
    this.graphChannelsByRoomId = new Map();
    this.graphTurnByMsgKey = new Map();
    this.graphReplayTurn = null;
    this.graphReplayMaxTurn = null;
    this.karenReplayVisibleIds = null;
    this.karenReplayIsAtEnd = true;
    this.replayTimeCutoff = null;
  }
}
