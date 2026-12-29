import { esc } from "./roomRail.js";

const POLL_INTERVAL_MS = 3000;

function formatPos(pos) {
  if (!pos || typeof pos.x !== "number" || typeof pos.y !== "number" || typeof pos.z !== "number") {
    return "connecting";
  }
  return `(${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})`;
}

function formatCapturedTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export class MinecraftViewsController {
  constructor(container) {
    this.container = container;
    this.mountedRoomId = null;
    this.room = null;
    this.pollTimer = null;
    this.botCards = new Map();
    this.mcTarget = null;
    this.offline = false;
    this.viewsEl = null;
    this.serverBadgeEl = null;
    this.countBadgeEl = null;
    this.standbyEl = null;
    this.savePovBtnEl = null;
    this.destroyed = false;
    this.refreshInFlight = false;

    this.isReplay = false;
    this.replayKey = null;
    this.snapshotViewActive = false;
    this.snapshotChecked = false;
    this.boundMessageHandler = (evt) => this.handleViewerMessage(evt);
  }

  mount(room, opts = {}) {
    this.destroy();
    this.destroyed = false;
    this.mountedRoomId = room?.room_id ?? null;
    this.room = room ?? null;
    this.isReplay = Boolean(opts.isReplay);
    this.replayKey = opts.replayKey || room?.room_id || null;
    this.snapshotViewActive = false;
    this.snapshotChecked = false;

    window.addEventListener("message", this.boundMessageHandler);

    if (this.isReplay) {
      void this.loadFinalPovSnapshots(this.replayKey);
      return;
    }

    this.mountLiveView();
  }

  handleViewerMessage(evt) {
    if (this.destroyed || this.isReplay) return;
    const data = evt?.data;
    if (!data || data.type !== "viewer_pov_snapshot") return;
    const roomId = this.room?.room_id;
    if (!roomId || !data.botName || !data.dataUrl) return;

    void fetch(`/api/bulletin/rooms/${encodeURIComponent(roomId)}/pov`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bot_name: data.botName,
        image_data_url: data.dataUrl,
        position: data.position ?? null,
        layout: data.layout || "split",
        camera: data.camera || "follow",
        captured_at: data.capturedAt || new Date().toISOString(),
      }),
    }).catch(() => {
      // Ignore transient upload errors
    });
  }

  captureAllPovs() {
    let sent = 0;
    for (const entry of this.botCards.values()) {
      try {
        entry.iframe?.contentWindow?.postMessage({ type: "viewer_capture_snapshot" }, "*");
        sent += 1;
      } catch {
        // Ignore transient iframe readiness issues
      }
    }
    if (this.savePovBtnEl && sent > 0) {
      const prev = this.savePovBtnEl.textContent;
      this.savePovBtnEl.textContent = "Saved!";
      window.setTimeout(() => {
        if (this.savePovBtnEl) this.savePovBtnEl.textContent = prev;
      }, 1200);
    }
  }

  mountLiveView() {
    this.container.innerHTML = `
      <div class="mc-views-pane">
        <div class="mc-views-header">
          <div class="mc-views-title-group">
            <h2 class="mc-views-title">Minecraft Bot Views</h2>
            <span class="pill pill-minecraft" id="mc-bot-count">0 bots</span>
          </div>
          <div class="mc-views-header-right">
            <button type="button" class="btn btn-sm" id="mc-save-pov-btn" style="display:none;" title="Capture current POV screenshot for archived replay">Save POV</button>
            <span class="pill pill-system mono" id="mc-server-badge">checking...</span>
          </div>
        </div>
        <div class="mc-views-body" id="mc-views-body">
          <div class="mc-views-container mc-views-stack" id="mc-views-container"></div>
          <div class="mc-standby-card" id="mc-standby-card"></div>
        </div>
      </div>
    `;

    this.viewsEl = this.container.querySelector("#mc-views-container");
    this.serverBadgeEl = this.container.querySelector("#mc-server-badge");
    this.countBadgeEl = this.container.querySelector("#mc-bot-count");
    this.standbyEl = this.container.querySelector("#mc-standby-card");
    this.savePovBtnEl = this.container.querySelector("#mc-save-pov-btn");
    this.savePovBtnEl?.addEventListener("click", () => this.captureAllPovs());

    this.renderStandby();
    void this.refreshBots();

    this.pollTimer = window.setInterval(() => {
      if (!this.destroyed && !this.snapshotViewActive) {
        void this.refreshBots();
      }
    }, POLL_INTERVAL_MS);
  }

  updateRoom(room) {
    this.room = room ?? this.room;
    if (!this.snapshotViewActive && this.botCards.size === 0) {
      this.renderStandby();
    }
  }

  async loadFinalPovSnapshots(runKey) {
    if (!runKey || this.destroyed) return;
    this.snapshotChecked = true;
    this.container.innerHTML = `
      <div class="mc-views-pane">
        <div class="mc-views-header">
          <div class="mc-views-title-group">
            <h2 class="mc-views-title">Minecraft Bot Views</h2>
            <span class="pill pill-replay">Final State Snapshot</span>
          </div>
        </div>
        <div class="mc-views-body">
          <div class="mc-standby-card">
            <div class="mc-standby-inner">
              <div class="mc-standby-title">Loading final POV snapshot...</div>
            </div>
          </div>
        </div>
      </div>
    `;

    try {
      const res = await fetch(`/api/bulletin/runs/${encodeURIComponent(runKey)}/replay`, {
        cache: "no-store",
      });
      if (!res.ok) {
        this.renderNoSnapshotCard([], null, `Could not load recorded run "${runKey}" (HTTP ${res.status}).`);
        return;
      }
      const bundle = await res.json();
      if (this.destroyed) return;

      const screenshots = Array.isArray(bundle?.pov_screenshots) ? bundle.pov_screenshots : [];
      const snapshotBots = Array.isArray(bundle?.snapshot?.bots) ? bundle.snapshot.bots : [];

      if (screenshots.length === 0) {
        this.renderNoSnapshotCard(snapshotBots, bundle?.run_key || runKey);
        return;
      }

      if (this.pollTimer !== null) {
        window.clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      this.snapshotViewActive = true;

      const gridClass =
        screenshots.length >= 3
          ? "mc-views-container mc-views-grid-multi"
          : "mc-views-container mc-views-stack";
      const cardsHtml = screenshots
        .map((s) => {
          const imgUrl = `/api/bulletin/rooms/${encodeURIComponent(bundle.run_key)}/pov/${encodeURIComponent(s.file)}?t=${encodeURIComponent(s.captured_at || "")}`;
          const posText = s.position ? formatPos(s.position) : null;
          const timeText = formatCapturedTime(s.captured_at);
          return `
            <div class="mc-bot-view-card">
              <div class="mc-bot-view-head">
                <div class="mc-bot-view-meta">
                  <span class="mc-bot-view-name">${esc(s.bot_name)}</span>
                  ${posText ? `<span class="mc-coords-badge mono">${esc(posText)}</span>` : ""}
                  <span class="mc-pov-meta-tag">${esc(s.layout || "split")} · ${esc(s.camera || "follow")}</span>
                </div>
                ${timeText ? `<span class="topbar-sub mono">${esc(timeText)}</span>` : ""}
              </div>
              <div class="mc-pov-snapshot-wrap">
                <img class="mc-pov-snapshot-img" src="${esc(imgUrl)}" alt="Final POV screenshot of ${esc(s.bot_name)}" />
              </div>
            </div>
          `;
        })
        .join("");

      this.container.innerHTML = `
        <div class="mc-views-pane">
          <div class="mc-views-header">
            <div class="mc-views-title-group">
              <h2 class="mc-views-title">Minecraft Bot Views</h2>
              <span class="pill pill-replay">Final State Snapshot</span>
              <span class="pill pill-minecraft">${screenshots.length} bot${screenshots.length === 1 ? "" : "s"}</span>
            </div>
            <span class="topbar-sub">Captured from live WebGL POV</span>
          </div>
          <div class="mc-views-body">
            <div class="${gridClass}">${cardsHtml}</div>
          </div>
        </div>
      `;
    } catch (err) {
      if (!this.destroyed) {
        this.renderNoSnapshotCard([], runKey, err instanceof Error ? err.message : String(err));
      }
    }
  }

  renderNoSnapshotCard(snapshotBots = [], _runKey = null, errorMsg = null) {
    const members =
      snapshotBots.length > 0
        ? snapshotBots.map((b) =>
            b.position ? `${b.bot_name} ${formatPos(b.position)}` : b.bot_name
          )
        : Array.isArray(this.room?.member_names)
          ? this.room.member_names
          : [];

    const membersHtml =
      members.length > 0
        ? `
          <div class="mc-standby-members">
            <span class="mc-standby-members-label">${snapshotBots.length > 0 ? "Last recorded bots" : "Room participants"}</span>
            <div class="mc-standby-chips">
              ${members.map((m) => `<span class="pill pill-minecraft">${esc(m)}</span>`).join("")}
            </div>
          </div>
        `
        : "";

    this.container.innerHTML = `
      <div class="mc-views-pane">
        <div class="mc-views-header">
          <div class="mc-views-title-group">
            <h2 class="mc-views-title">Minecraft Bot Views</h2>
            <span class="pill pill-replay">Final State Snapshot</span>
          </div>
        </div>
        <div class="mc-views-body">
          <div class="mc-standby-card">
            <div class="mc-standby-inner">
              <div class="mc-standby-title">${errorMsg ? "Snapshot unavailable" : "No final POV screenshot saved"}</div>
              <p class="mc-standby-sub">${esc(
                errorMsg ||
                  "Live Minecraft views are captured automatically while this room is open (and on bot disconnect / Save POV / Archive). Future runs viewed live will display their final POV screenshot here."
              )}</p>
              ${membersHtml}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  async refreshBots() {
    if (this.destroyed || this.refreshInFlight || this.snapshotViewActive) return;
    this.refreshInFlight = true;

    let bots = [];
    let reachable = false;
    let target = this.mcTarget;

    try {
      const statusRes = await fetch("/apps/minecraft/api/viewer/status", { cache: "no-store" });
      if (statusRes.ok) {
        const data = await statusRes.json();
        bots = Array.isArray(data.bots) ? data.bots : [];
        reachable = true;
      }
    } catch {
      // Fallback to health endpoint below
    }

    if (!reachable || !target) {
      try {
        const healthRes = await fetch("/apps/minecraft/health", { cache: "no-store" });
        if (healthRes.ok) {
          const health = await healthRes.json();
          reachable = true;
          if (health.minecraft && health.minecraft.host) {
            target = `${health.minecraft.host}:${health.minecraft.port}`;
          }
          if (bots.length === 0 && Array.isArray(health.activeBots)) {
            bots = health.activeBots;
          }
        }
      } catch {
        // Minecraft MCP server unreachable
      }
    }

    this.refreshInFlight = false;
    if (this.destroyed || this.snapshotViewActive) return;

    this.offline = !reachable;
    if (target) this.mcTarget = target;

    const normalizedBots = bots
      .map((b) => ({
        bot_name: b.bot_name || b.name || "",
        position: b.position || null,
        busy: b.busyAction || b.busy || "",
      }))
      .filter((b) => b.bot_name.length > 0);

    // If no live bots are connected and a saved POV screenshot exists, display it over the POV area
    if (normalizedBots.length === 0 && !this.snapshotChecked && this.replayKey) {
      this.snapshotChecked = true;
      try {
        const checkRes = await fetch(
          `/api/bulletin/runs/${encodeURIComponent(this.replayKey)}/replay`,
          { cache: "no-store" }
        );
        if (checkRes.ok) {
          const bundle = await checkRes.json();
          const hasPov =
            Array.isArray(bundle?.pov_screenshots) && bundle.pov_screenshots.length > 0;
          if (hasPov && !this.destroyed) {
            void this.loadFinalPovSnapshots(this.replayKey);
            return;
          }
        }
      } catch {
        // Stay on standby card
      }
    }

    this.syncHeader(normalizedBots.length);
    this.reconcileBotCards(normalizedBots);
  }

  syncHeader(botCount) {
    if (this.countBadgeEl) {
      this.countBadgeEl.textContent = `${botCount} bot${botCount === 1 ? "" : "s"}`;
    }
    if (this.savePovBtnEl) {
      this.savePovBtnEl.style.display = botCount > 0 ? "inline-flex" : "none";
    }
    if (this.serverBadgeEl) {
      if (this.offline) {
        this.serverBadgeEl.textContent = "offline";
        this.serverBadgeEl.className = "pill pill-archived mono";
      } else {
        this.serverBadgeEl.textContent = this.mcTarget || "connected";
        this.serverBadgeEl.className = "pill pill-minecraft mono";
      }
    }
  }

  reconcileBotCards(bots) {
    if (!this.viewsEl || !this.standbyEl) return;

    const activeNames = new Set(bots.map((b) => b.bot_name));

    for (const [name, entry] of Array.from(this.botCards.entries())) {
      if (!activeNames.has(name)) {
        entry.el.remove();
        this.botCards.delete(name);
      }
    }

    for (const bot of bots) {
      const existing = this.botCards.get(bot.bot_name);
      if (existing) {
        existing.coordsEl.textContent = formatPos(bot.position);
        if (bot.busy) {
          existing.busyEl.textContent = bot.busy;
          existing.busyEl.style.display = "inline-flex";
        } else {
          existing.busyEl.textContent = "";
          existing.busyEl.style.display = "none";
        }
        continue;
      }

      const entry = this.createBotCard(bot);
      this.botCards.set(bot.bot_name, entry);
      this.viewsEl.appendChild(entry.el);
    }

    if (bots.length === 0) {
      this.viewsEl.style.display = "none";
      this.standbyEl.style.display = "flex";
      this.renderStandby();
    } else {
      this.standbyEl.style.display = "none";
      this.viewsEl.style.display = "grid";
      this.viewsEl.className =
        bots.length >= 3 ? "mc-views-container mc-views-grid-multi" : "mc-views-container mc-views-stack";
    }
  }

  createBotCard(bot) {
    const el = document.createElement("div");
    el.className = "mc-bot-view-card";

    const viewerSrc = `/apps/minecraft/viewer/?bot=${encodeURIComponent(
      bot.bot_name
    )}&layout=split&camera=follow&embed=1`;

    el.innerHTML = `
      <div class="mc-bot-view-head">
        <div class="mc-bot-view-meta">
          <span class="mc-live-dot" title="Live viewer"></span>
          <span class="mc-bot-view-name">${esc(bot.bot_name)}</span>
          <span class="mc-coords-badge mono">${esc(formatPos(bot.position))}</span>
          <span class="mc-busy-badge" style="display:${bot.busy ? "inline-flex" : "none"};">${esc(bot.busy)}</span>
        </div>
        <div class="mc-bot-view-controls">
          <div class="mc-seg-group" role="group" aria-label="View layout for ${esc(bot.bot_name)}">
            <button type="button" class="mc-seg-btn active" data-layout="split">Split</button>
            <button type="button" class="mc-seg-btn" data-layout="fpv">FPV</button>
            <button type="button" class="mc-seg-btn" data-layout="third">3rd</button>
          </div>
          <div class="mc-seg-group" role="group" aria-label="Camera mode for ${esc(bot.bot_name)}">
            <button type="button" class="mc-seg-btn active" data-camera="follow">Follow</button>
            <button type="button" class="mc-seg-btn" data-camera="orbit">Orbit</button>
          </div>
        </div>
      </div>
      <iframe
        class="mc-viewer-frame"
        src="${esc(viewerSrc)}"
        title="Minecraft view: ${esc(bot.bot_name)}"
      ></iframe>
    `;

    const iframe = el.querySelector("iframe.mc-viewer-frame");
    const coordsEl = el.querySelector(".mc-coords-badge");
    const busyEl = el.querySelector(".mc-busy-badge");
    const layoutBtns = Array.from(el.querySelectorAll("button[data-layout]"));
    const cameraBtns = Array.from(el.querySelectorAll("button[data-camera]"));

    const entry = {
      el,
      iframe,
      coordsEl,
      busyEl,
      layout: "split",
      camera: "follow",
      layoutBtns,
      cameraBtns,
    };

    const sendControl = () => {
      try {
        iframe?.contentWindow?.postMessage(
          { type: "viewer_control", layout: entry.layout, camera: entry.camera },
          "*"
        );
      } catch {
        // Ignore transient iframe readiness issues
      }
    };

    for (const btn of layoutBtns) {
      btn.addEventListener("click", () => {
        const nextLayout = btn.getAttribute("data-layout");
        if (!nextLayout) return;
        entry.layout = nextLayout;
        for (const b of layoutBtns) {
          b.classList.toggle("active", b.getAttribute("data-layout") === nextLayout);
        }
        sendControl();
      });
    }

    for (const btn of cameraBtns) {
      btn.addEventListener("click", () => {
        const nextCamera = btn.getAttribute("data-camera");
        if (!nextCamera) return;
        entry.camera = nextCamera;
        for (const b of cameraBtns) {
          b.classList.toggle("active", b.getAttribute("data-camera") === nextCamera);
        }
        sendControl();
      });
    }

    return entry;
  }

  renderStandby() {
    if (!this.standbyEl) return;

    const members = Array.isArray(this.room?.member_names) ? this.room.member_names : [];
    const targetText = this.offline
      ? "Minecraft MCP server is currently offline"
      : this.mcTarget
        ? `Server target: ${this.mcTarget}`
        : "Connected to Minecraft MCP server";

    const membersHtml =
      members.length > 0
        ? `
          <div class="mc-standby-members">
            <span class="mc-standby-members-label">Room participants</span>
            <div class="mc-standby-chips">
              ${members.map((m) => `<span class="pill pill-minecraft">${esc(m)}</span>`).join("")}
            </div>
          </div>
        `
        : "";

    this.standbyEl.innerHTML = `
      <div class="mc-standby-inner">
        <div class="mc-standby-title">${
          this.offline ? "Minecraft viewer unavailable" : "No bots spawned right now"
        }</div>
        <p class="mc-standby-sub">${esc(targetText)}. Live FPV &amp; 3rd-person views will appear here automatically once bots spawn.</p>
        ${membersHtml}
      </div>
    `;
  }

  destroy() {
    this.destroyed = true;
    window.removeEventListener("message", this.boundMessageHandler);
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.botCards.clear();
    this.mountedRoomId = null;
    this.viewsEl = null;
    this.serverBadgeEl = null;
    this.countBadgeEl = null;
    this.standbyEl = null;
    this.savePovBtnEl = null;
    this.refreshInFlight = false;
    this.snapshotViewActive = false;
  }
}
