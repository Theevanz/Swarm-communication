import { esc } from "./roomRail.js";

function highlightCoordinates(text) {
  const escaped = esc(text);
  // Highlight integer/decimal coordinate triples like (12, 64, -5) or x=12 y=64 z=-5
  return escaped
    .replace(/\((-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?)\)/g, '<span class="coord-tag">($1)</span>')
    .replace(/\b([xyz]=-?\d+(?:\.\d+)?)/gi, '<span class="coord-tag">$1</span>');
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export async function renderMinecraftPane(container, { room, messages }) {
  let bots = [];
  let mcTarget = null;
  try {
    const res = await fetch("/apps/minecraft/health");
    if (res.ok) {
      const health = await res.json();
      bots = Array.isArray(health.activeBots) ? health.activeBots : [];
      mcTarget = health.minecraft || null;
    }
  } catch {
    // Minecraft MCP offline or unreachable
  }

  const members = room.member_names || [];
  const serverMeta = mcTarget ? `${mcTarget.host}:${mcTarget.port}` : "offline";

  const botsHtml =
    bots.length > 0
      ? bots
          .map((b) => {
            const pos = b.position
              ? `(${Math.round(b.position.x)}, ${Math.round(b.position.y)}, ${Math.round(b.position.z)})`
              : "connecting";
            return `
              <div class="mc-bot-chip">
                <div class="mc-bot-name">${esc(b.bot_name || b.name || "bot")}</div>
                <div class="mc-bot-meta">pos ${esc(pos)}${b.busy ? ` · ${esc(b.busy)}` : ""}</div>
              </div>
            `;
          })
          .join("")
      : members.length > 0
        ? members
            .map(
              (name) => `
            <div class="mc-bot-chip">
              <div class="mc-bot-name">${esc(name)}</div>
              <div class="mc-bot-meta">room participant</div>
            </div>
          `
            )
            .join("")
        : `<div class="empty-card-note">No active Mineflayer bots connected right now.</div>`;

  const transcriptHtml =
    messages.length === 0
      ? `<div class="empty-card-note">No Minecraft bulletin messages recorded in this room yet.</div>`
      : messages
          .map(
            (m) => `
          <div class="transcript-item">
            <div class="transcript-item-head">
              <span class="transcript-sender">${esc(m.sender)}</span>
              <span class="log-ts">${esc(m.message_id)} · ${esc(formatTime(m.timestamp))}</span>
            </div>
            <div class="transcript-text">${highlightCoordinates(m.text)}</div>
          </div>
        `
          )
          .join("");

  container.innerHTML = `
    <div class="mc-pane">
      <div class="mc-bots-card">
        <div class="module-card-header">
          <div class="module-card-title">Minecraft Bots &amp; World Roster</div>
          <span class="pill pill-minecraft mono">${esc(serverMeta)}</span>
        </div>
        <div class="mc-bots-grid">${botsHtml}</div>
      </div>

      <div class="mc-transcript-card">
        <div class="module-card-header">
          <div class="module-card-title">Swarm Bulletin Transcript</div>
          <span class="bulletin-count">${messages.length} message${messages.length === 1 ? "" : "s"}</span>
        </div>
        ${room.topic ? `<div class="topbar-sub" style="margin-top:6px;">Goal: ${esc(room.topic)}</div>` : ""}
        <div class="transcript-list">${transcriptHtml}</div>
      </div>
    </div>
  `;
}
