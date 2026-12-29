import { MinecraftViewsController } from "./minecraftPane.js";
import { esc } from "./roomRail.js";

function renderSystemPane(container, room) {
  const members = Array.isArray(room.member_names) ? room.member_names : [];
  const membersHtml =
    members.length > 0
      ? members.map((m) => `<span class="pill pill-system">${esc(m)}</span>`).join("")
      : `<span class="topbar-sub">No participants yet</span>`;

  container.innerHTML = `
    <div class="sys-pane">
      <div class="sys-info-card">
        <div class="module-card-header">
          <div class="module-card-title">${esc(room.name)}</div>
          <span class="pill pill-system mono">${esc(room.room_id)}</span>
        </div>
        <div class="sys-meta-block">
          <div class="prompt-label">Status</div>
          <div class="topbar-sub">${esc(room.status)} · ${room.message_count ?? 0} message${
            room.message_count === 1 ? "" : "s"
          }</div>
        </div>
        <div class="sys-meta-block">
          <div class="prompt-label">Participants</div>
          <div class="sys-members-wrap">${membersHtml}</div>
        </div>
      </div>
    </div>
  `;
}

export class RoomLeftPaneController {
  constructor(container) {
    this.container = container;
    this.mountedRoomId = null;
    this.mountedModule = null;
    this.mountedParentGroup = null;
    this.mountedReplayKey = null;
    this.mountedIsReplay = false;
    this.mcController = null;
    this.presenterMode = false;
  }

  reset() {
    this.mcController?.destroy();
    this.mcController = null;
    this.mountedRoomId = null;
    this.mountedModule = null;
    this.mountedParentGroup = null;
    this.mountedReplayKey = null;
    this.mountedIsReplay = false;
  }

  render(room, opts = {}) {
    if (!room) {
      this.reset();
      this.container.innerHTML = `<div class="sys-pane"><div class="empty-card-note">Room not found.</div></div>`;
      return;
    }

    const mod = room.module || "system";
    this.presenterMode = Boolean(opts.presenterMode);
    const isReplay = Boolean(opts.isReplay);
    const replayKey = opts.replayKey || (mod === "graph" && room.parent_group ? room.parent_group : room.room_id);
    const sameReplayState =
      this.mountedIsReplay === isReplay &&
      (!isReplay || this.mountedReplayKey === replayKey);

    // Preserve Karen iframe across SSE updates when replay mode matches
    if (
      mod === "karen" &&
      this.mountedRoomId === room.room_id &&
      this.mountedModule === "karen" &&
      sameReplayState &&
      this.container.querySelector("iframe.embed-frame")
    ) {
      this.syncIframePresenterMode();
      return;
    }

    // Preserve Graph iframe across SSE updates AND across sibling edge rooms in the same run (when replay mode matches)
    if (
      mod === "graph" &&
      this.mountedModule === "graph" &&
      sameReplayState &&
      this.container.querySelector("iframe.embed-frame")
    ) {
      const sameRoom = this.mountedRoomId === room.room_id;
      const sameRun =
        Boolean(room.parent_group) &&
        Boolean(this.mountedParentGroup) &&
        this.mountedParentGroup === room.parent_group;

      if (sameRoom) {
        this.syncIframePresenterMode();
        return;
      }

      if (sameRun) {
        this.mountedRoomId = room.room_id;
        const iframe = this.container.querySelector("iframe.embed-frame");
        try {
          iframe?.contentWindow?.postMessage(
            { type: "graph_select_room", roomId: room.room_id },
            "*"
          );
        } catch {
          // Ignore transient iframe readiness issues
        }
        this.syncIframePresenterMode();
        return;
      }
    }

    // Preserve persistent Minecraft bot views across SSE updates when replay mode matches
    if (
      mod === "minecraft" &&
      this.mountedModule === "minecraft" &&
      this.mountedRoomId === room.room_id &&
      sameReplayState &&
      this.mcController
    ) {
      this.mcController.updateRoom(room);
      return;
    }

    this.reset();
    this.mountedRoomId = room.room_id;
    this.mountedModule = mod;
    this.mountedParentGroup = room.parent_group || null;
    this.mountedIsReplay = isReplay;
    this.mountedReplayKey = isReplay ? replayKey : null;

    if (mod === "karen") {
      const presenterQuery = this.presenterMode ? "&presenter=1" : "";
      const src = isReplay
        ? `/apps/karen/?room_id=${encodeURIComponent(room.room_id)}&embed=mindstack&replay=${encodeURIComponent(replayKey)}${presenterQuery}`
        : `/apps/karen/?room_id=${encodeURIComponent(room.room_id)}&embed=mindstack${presenterQuery}`;
      this.container.innerHTML = `<iframe class="embed-frame" src="${esc(src)}" title="How They Think — Calm Karen Down"></iframe>`;
      this.container.querySelector("iframe.embed-frame")?.addEventListener("load", () => {
        this.syncIframePresenterMode();
      });
      return;
    }

    if (mod === "graph") {
      const presenterQuery = this.presenterMode ? "&presenter=1" : "";
      const src = isReplay
        ? `/apps/graph/?room_id=${encodeURIComponent(room.room_id)}&embed=1&replay=${encodeURIComponent(replayKey)}${presenterQuery}`
        : `/apps/graph/?room_id=${encodeURIComponent(room.room_id)}&embed=1${presenterQuery}`;
      this.container.innerHTML = `<iframe class="embed-frame" src="${esc(src)}" title="Graph Information Spread"></iframe>`;
      this.container.querySelector("iframe.embed-frame")?.addEventListener("load", () => {
        this.syncIframePresenterMode();
      });
      return;
    }

    if (mod === "minecraft") {
      this.mcController = new MinecraftViewsController(this.container);
      this.mcController.mount(room, {
        isReplay,
        replayKey,
      });
      return;
    }

    renderSystemPane(this.container, room);
  }

  sendReplayCommand(action) {
    const iframe = this.container.querySelector("iframe.embed-frame");
    if (!iframe?.contentWindow) return;
    try {
      iframe.contentWindow.postMessage({ type: "portal_replay_command", action }, "*");
    } catch {
      // Ignore transient iframe readiness issues
    }
  }

  setPresenterMode(enabled) {
    this.presenterMode = Boolean(enabled);
    this.syncIframePresenterMode();
  }

  syncIframePresenterMode() {
    const iframe = this.container.querySelector("iframe.embed-frame");
    if (!iframe?.contentWindow) return;
    try {
      iframe.contentWindow.postMessage(
        { type: "portal_presenter_mode", enabled: this.presenterMode },
        "*"
      );
    } catch {
      // Ignore transient iframe readiness issues
    }
  }

  captureMinecraftPovs() {
    this.mcController?.captureAllPovs();
  }
}
