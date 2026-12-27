import { esc, moduleLabel } from "./roomRail.js";

const ACTION_FILTERS = ["ALL", "POST", "READ", "WAIT", "ROOM_OPEN", "ROOM_ARCHIVE"];

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || "";
  return d.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Shared Bulletin Board Log component used identically on BOTH
 * the Main Dashboard (all rooms/modules) and Zoomed Room View (locked to roomId).
 */
export class BulletinLogPanel {
  constructor(container, opts = {}) {
    this.container = container;
    this.lockedRoomId = opts.lockedRoomId ?? null;
    this.state = {
      search: "",
      moduleFilter: "all",
      actionFilter: "ALL",
      expandedIds: new Set(),
    };
    this.events = [];
    this.rooms = [];
    this.rendered = false;
  }

  setLockedRoomId(roomId) {
    if (this.lockedRoomId !== roomId) {
      this.lockedRoomId = roomId;
      this.state.expandedIds.clear();
      this.rendered = false;
    }
  }

  update(events, rooms) {
    this.events = events;
    this.rooms = rooms;
    if (!this.rendered) {
      this.renderShell();
      this.rendered = true;
    }
    this.renderRows();
  }

  getFilteredEvents() {
    const q = this.state.search.trim().toLowerCase();
    const mod = this.state.moduleFilter;
    const act = this.state.actionFilter;

    return this.events.filter((ev) => {
      if (this.lockedRoomId && ev.roomId !== this.lockedRoomId) return false;
      if (!this.lockedRoomId && mod !== "all" && ev.module !== mod) return false;
      if (act !== "ALL" && ev.action !== act) return false;
      if (q) {
        const hay = `${ev.summary} ${ev.agent} ${ev.roomId} ${ev.roomName} ${ev.action}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  exportHref() {
    if (this.lockedRoomId) {
      return `/api/bulletin/export?roomId=${encodeURIComponent(this.lockedRoomId)}`;
    }
    if (this.state.moduleFilter !== "all") {
      return `/api/bulletin/export?module=${encodeURIComponent(this.state.moduleFilter)}`;
    }
    return "/api/bulletin/export";
  }

  renderShell() {
    const moduleSelectHtml = this.lockedRoomId
      ? ""
      : `
        <select class="select-filter" id="bl-module-filter" aria-label="Filter by module">
          <option value="all">All modules</option>
          <option value="karen">Karen</option>
          <option value="graph">Graph</option>
          <option value="minecraft">Minecraft</option>
          <option value="system">System</option>
        </select>
      `;

    const actionPillsHtml = ACTION_FILTERS.map(
      (act) => `
        <button
          type="button"
          class="action-filter-btn${this.state.actionFilter === act ? " active" : ""}"
          data-action="${act}"
        >${act}</button>
      `
    ).join("");

    this.container.innerHTML = `
      <div class="bulletin-panel">
        <div class="bulletin-header">
          <div class="bulletin-title-row">
            <h2 class="bulletin-title">
              ${this.lockedRoomId ? "Room Bulletin Board Log" : "Unified Live Bulletin Board Log"}
            </h2>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="bulletin-count" id="bl-count">0 events</span>
              <a class="btn btn-sm" id="bl-export-btn" href="${esc(this.exportHref())}" target="_blank" rel="noopener">
                Export JSONL
              </a>
            </div>
          </div>

          <div class="bulletin-controls">
            <input
              type="search"
              class="input-search"
              id="bl-search"
              placeholder="Search agent, room, or message..."
              value="${esc(this.state.search)}"
            />
            ${moduleSelectHtml}
          </div>

          <div class="action-pills" id="bl-action-pills">
            ${actionPillsHtml}
          </div>
        </div>

        <div class="bulletin-list" id="bl-list"></div>
      </div>
    `;

    const searchInput = this.container.querySelector("#bl-search");
    searchInput?.addEventListener("input", (e) => {
      this.state.search = e.target.value;
      this.renderRows();
    });

    const modSelect = this.container.querySelector("#bl-module-filter");
    if (modSelect) {
      modSelect.value = this.state.moduleFilter;
      modSelect.addEventListener("change", (e) => {
        this.state.moduleFilter = e.target.value;
        const exportBtn = this.container.querySelector("#bl-export-btn");
        if (exportBtn) exportBtn.setAttribute("href", this.exportHref());
        this.renderRows();
      });
    }

    for (const btn of this.container.querySelectorAll(".action-filter-btn")) {
      btn.addEventListener("click", () => {
        const act = btn.getAttribute("data-action") || "ALL";
        this.state.actionFilter = act;
        for (const b of this.container.querySelectorAll(".action-filter-btn")) {
          b.classList.toggle("active", b.getAttribute("data-action") === act);
        }
        this.renderRows();
      });
    }
  }

  renderRows() {
    const listEl = this.container.querySelector("#bl-list");
    const countEl = this.container.querySelector("#bl-count");
    const exportBtn = this.container.querySelector("#bl-export-btn");
    if (!listEl || !countEl) return;

    if (exportBtn) {
      exportBtn.setAttribute("href", this.exportHref());
    }

    const filtered = this.getFilteredEvents();
    countEl.textContent = `${filtered.length} event${filtered.length === 1 ? "" : "s"}`;

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="empty-card-note" style="text-align:center;padding:28px 12px;">No matching bulletin events yet.</div>`;
      return;
    }

    const ordered = filtered.slice(-300).reverse();
    listEl.innerHTML = ordered
      .map((ev) => {
        const isExpanded = this.state.expandedIds.has(ev.id);
        const mod = ev.module || "system";
        return `
          <div class="log-row" data-event-id="${esc(ev.id)}">
            <div class="log-row-main">
              <span class="log-ts">${esc(formatTime(ev.timestamp))}</span>
              <span class="pill pill-${esc(mod)}">${esc(moduleLabel(mod))}</span>
              <span class="action-pill action-${esc(ev.action)}">${esc(ev.action)}</span>
              <span class="log-agent">${esc(ev.agent)}</span>
              ${
                !this.lockedRoomId
                  ? `<span class="log-room-chip" title="${esc(ev.roomName)}">${esc(ev.roomId)}</span>`
                  : ""
              }
            </div>
            <div class="log-summary">${esc(ev.summary)}</div>
            ${
              isExpanded
                ? `<pre class="log-payload">${esc(JSON.stringify(ev.payload, null, 2))}</pre>`
                : ""
            }
          </div>
        `;
      })
      .join("");

    for (const row of listEl.querySelectorAll(".log-row")) {
      row.addEventListener("click", () => {
        const id = row.getAttribute("data-event-id");
        if (!id) return;
        if (this.state.expandedIds.has(id)) {
          this.state.expandedIds.delete(id);
        } else {
          this.state.expandedIds.add(id);
        }
        this.renderRows();
      });
    }
  }
}
