export function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function moduleLabel(mod) {
  switch (mod) {
    case "karen":
      return "Karen";
    case "graph":
      return "Graph";
    case "minecraft":
      return "Minecraft";
    default:
      return "System";
  }
}

export function moduleShort(mod) {
  switch (mod) {
    case "karen":
      return "K";
    case "graph":
      return "G";
    case "minecraft":
      return "M";
    default:
      return "S";
  }
}

export function renderRoomRail(container, { rooms, selectedRoomId, onSelectOverview, onSelectRoom }) {
  const nonDefault = rooms.filter((r) => r.room_id !== "default");
  const activeRooms = nonDefault.filter((r) => r.status === "active");
  const archivedRooms = nonDefault.filter((r) => r.status === "archived");
  const defaultRoom = rooms.find((r) => r.room_id === "default");

  const homeSelected = !selectedRoomId;

  const renderBadge = (room, isArchived) => {
    const mod = room.module || "system";
    const isSel = selectedRoomId === room.room_id;
    const tooltip = `${room.name} (${moduleLabel(mod)} · ${room.status} · ${room.message_count} msgs)`;
    return `
      <button
        type="button"
        class="rail-room-btn mod-${esc(mod)}${isArchived ? " archived" : ""}${isSel ? " selected" : ""}"
        data-room-id="${esc(room.room_id)}"
        title="${esc(tooltip)}"
        aria-label="${esc(tooltip)}"
      >
        ${!isArchived ? '<span class="rail-active-dot" title="Active room"></span>' : ""}
        <span class="rail-mod-tag">${esc(moduleShort(mod))}</span>
        <span class="rail-count">${room.message_count}</span>
      </button>
    `;
  };

  container.innerHTML = `
    <button
      type="button"
      class="rail-home-btn${homeSelected ? " selected" : ""}"
      id="rail-home-btn"
      title="Overview / Main Dashboard"
      aria-label="Overview / Main Dashboard"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 10.5 12 3l9 7.5" />
        <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
      </svg>
    </button>

    <div class="rail-divider"></div>
    <div class="rail-section-label">Live</div>
    <div class="rail-list">
      ${activeRooms.map((r) => renderBadge(r, false)).join("")}
      ${defaultRoom ? renderBadge(defaultRoom, false) : ""}
    </div>

    ${
      archivedRooms.length > 0
        ? `
      <div class="rail-divider"></div>
      <div class="rail-section-label">Past</div>
      <div class="rail-list">
        ${archivedRooms.map((r) => renderBadge(r, true)).join("")}
      </div>
    `
        : ""
    }
  `;

  container.querySelector("#rail-home-btn")?.addEventListener("click", onSelectOverview);
  for (const btn of container.querySelectorAll(".rail-room-btn")) {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-room-id");
      if (id) onSelectRoom(id);
    });
  }
}
