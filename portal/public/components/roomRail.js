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

function collapseGraphSessions(rooms) {
  const items = [];
  const graphGroups = new Map();

  for (const room of rooms) {
    if (room.module === "graph" && room.parent_group) {
      let group = graphGroups.get(room.parent_group);
      if (!group) {
        group = {
          kind: "graph_group",
          parent_group: room.parent_group,
          rooms: [],
          total_messages: 0,
          has_active: false,
          latest_room: room,
          latest_at: room.last_activity_at || room.created_at || "",
        };
        graphGroups.set(room.parent_group, group);
        items.push(group);
      }
      group.rooms.push(room);
      group.total_messages += room.message_count || 0;
      if (room.status === "active") group.has_active = true;
      const ts = room.last_activity_at || room.created_at || "";
      if (ts > group.latest_at) {
        group.latest_at = ts;
        group.latest_room = room;
      }
    } else {
      items.push({ kind: "room", room });
    }
  }

  return items;
}

export function renderRoomRail(container, { rooms, selectedRoomId, onSelectOverview, onSelectRoom }) {
  const nonDefault = rooms.filter((r) => r.room_id !== "default");
  const collapsed = collapseGraphSessions(nonDefault);

  const liveItems = collapsed.filter((it) =>
    it.kind === "graph_group" ? it.has_active : it.room.status === "active"
  );
  const pastItems = collapsed.filter((it) =>
    it.kind === "graph_group" ? !it.has_active : it.room.status === "archived"
  );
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

  const renderGroupBadge = (group, isArchived) => {
    const isSel = group.rooms.some((r) => r.room_id === selectedRoomId);
    const targetRoomId = group.latest_room?.room_id || group.rooms[0]?.room_id;
    const topicHint = group.latest_room?.topic
      ? ` — ${String(group.latest_room.topic).slice(0, 60)}`
      : "";
    const tooltip = `Graph session ${group.parent_group.slice(-6)} (${group.rooms.length} room${
      group.rooms.length === 1 ? "" : "s"
    } · ${group.total_messages} msgs)${topicHint}`;
    return `
      <button
        type="button"
        class="rail-room-btn mod-graph${isArchived ? " archived" : ""}${isSel ? " selected" : ""}"
        data-room-id="${esc(targetRoomId)}"
        title="${esc(tooltip)}"
        aria-label="${esc(tooltip)}"
      >
        ${!isArchived ? '<span class="rail-active-dot" title="Active graph session"></span>' : ""}
        <span class="rail-mod-tag">G</span>
        <span class="rail-count">${group.rooms.length}r</span>
      </button>
    `;
  };

  const renderItem = (it, isArchived) =>
    it.kind === "graph_group" ? renderGroupBadge(it, isArchived) : renderBadge(it.room, isArchived);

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
      ${liveItems.map((it) => renderItem(it, false)).join("")}
      ${defaultRoom ? renderBadge(defaultRoom, false) : ""}
    </div>

    ${
      pastItems.length > 0
        ? `
      <div class="rail-divider"></div>
      <div class="rail-section-label">Past</div>
      <div class="rail-list">
        ${pastItems.map((it) => renderItem(it, true)).join("")}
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
