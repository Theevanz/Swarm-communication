import { renderMinecraftPane } from "./minecraftPane.js";
import { esc } from "./roomRail.js";

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function renderSystemPane(container, { room, messages }) {
  const listHtml =
    messages.length === 0
      ? `<div class="empty-card-note">No messages posted in this room yet.</div>`
      : messages
          .map(
            (m) => `
          <div class="transcript-item">
            <div class="transcript-item-head">
              <span class="transcript-sender">${esc(m.sender)}</span>
              <span class="log-ts">${esc(m.message_id)} · ${esc(formatTime(m.timestamp))}</span>
            </div>
            <div class="transcript-text">${esc(m.text)}</div>
          </div>
        `
          )
          .join("");

  container.innerHTML = `
    <div class="sys-pane">
      <div class="mc-transcript-card">
        <div class="module-card-header">
          <div class="module-card-title">${esc(room.name)}</div>
          <span class="bulletin-count">${messages.length} message${messages.length === 1 ? "" : "s"}</span>
        </div>
        ${room.topic ? `<div class="topbar-sub" style="margin-top:6px;">Topic: ${esc(room.topic)}</div>` : ""}
        <div class="transcript-list">${listHtml}</div>
      </div>
    </div>
  `;
}

export class RoomLeftPaneController {
  constructor(container) {
    this.container = container;
    this.mountedRoomId = null;
    this.mountedModule = null;
  }

  reset() {
    this.mountedRoomId = null;
    this.mountedModule = null;
  }

  async render(room) {
    if (!room) {
      this.reset();
      this.container.innerHTML = `<div class="sys-pane"><div class="empty-card-note">Room not found.</div></div>`;
      return;
    }

    const mod = room.module || "system";

    // Preserve live iframe DOM across SSE updates for Karen and Graph
    if (
      (mod === "karen" || mod === "graph") &&
      this.mountedRoomId === room.room_id &&
      this.mountedModule === mod &&
      this.container.querySelector("iframe.embed-frame")
    ) {
      return;
    }

    this.mountedRoomId = room.room_id;
    this.mountedModule = mod;

    if (mod === "karen") {
      const src = `/apps/karen/?room_id=${encodeURIComponent(room.room_id)}`;
      this.container.innerHTML = `<iframe class="embed-frame" src="${esc(src)}" title="Calm Karen Down"></iframe>`;
      return;
    }

    if (mod === "graph") {
      const src = `/apps/graph/?room_id=${encodeURIComponent(room.room_id)}`;
      this.container.innerHTML = `<iframe class="embed-frame" src="${esc(src)}" title="Graph Information Spread"></iframe>`;
      return;
    }

    let messages = room.recent_messages || [];
    try {
      const res = await fetch(`/api/bulletin/rooms/${encodeURIComponent(room.room_id)}`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.messages)) {
          messages = data.messages;
        }
      }
    } catch {
      // Fallback to recent_messages
    }

    if (mod === "minecraft") {
      await renderMinecraftPane(this.container, { room, messages });
    } else {
      renderSystemPane(this.container, { room, messages });
    }
  }
}
