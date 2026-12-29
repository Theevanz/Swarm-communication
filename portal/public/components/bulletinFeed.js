import { esc, moduleLabel } from "./roomRail.js";

const KAREN_NAMES = new Set(["karen", "deborah", "brenda", "susan", "linda"]);
const AVATAR_PALETTE = [
  "#0284c7",
  "#0d9488",
  "#7c3aed",
  "#d97706",
  "#059669",
  "#4f46e5",
  "#ea580c",
  "#0891b2",
];

function isKarenSender(name) {
  return KAREN_NAMES.has(String(name || "").trim().toLowerCase());
}

function avatarColorFor(name) {
  if (isKarenSender(name)) return "#e11d48";
  const str = String(name || "");
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function initialsFor(name) {
  const clean = String(name || "?").trim();
  if (!clean) return "?";
  const parts = clean.split(/[\s_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function truncateText(text, maxLen = 90) {
  const single = String(text || "").replace(/\s+/g, " ").trim();
  if (single.length <= maxLen) return single;
  return `${single.slice(0, maxLen - 1)}…`;
}

function formatMessageText(text, mod) {
  const escaped = esc(text);
  if (mod !== "minecraft") return escaped;
  return escaped
    .replace(
      /\((-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?)\)/g,
      '<span class="coord-tag">($1)</span>'
    )
    .replace(/\b([xyz]=-?\d+(?:\.\d+)?)/gi, '<span class="coord-tag">$1</span>');
}

/**
 * Clean, human-readable Bulletin feed showing only posted messages between agents.
 * Used identically on Overview (recent messages across rooms) and Room View (room/edge messages).
 */
export class BulletinFeedPanel {
  constructor(container, opts = {}) {
    this.container = container;
    this.mode = opts.mode || "room"; // "room" | "overview"
    this.module = opts.module || "system";
    this.onSelectRoom = opts.onSelectRoom || null;
    this.onScopeChange = opts.onScopeChange || null;
    this.onSendMessage = opts.onSendMessage || null;

    this.messages = [];
    this.search = "";
    this.typingAgents = [];
    this.graphScope = "edge"; // "edge" | "all"
    this.hasGraphSiblings = false;
    this.edgeLabel = null;
    this.syncBadgeText = null;
    this.composerEnabled = Boolean(opts.composerEnabled);
    this.composerPlaceholder =
      opts.composerPlaceholder || "Send a message to the bulletin...";
    this.sending = false;
    this.rendered = false;

    this.listEl = null;
    this.countEl = null;
    this.titleEl = null;
    this.subtitleEl = null;
    this.scopeWrapEl = null;
    this.edgeLabelEl = null;
    this.syncBadgeEl = null;
    this.typingEl = null;
    this.composerEl = null;
    this.senderInputEl = null;
    this.textInputEl = null;
    this.sendBtnEl = null;
    this.composerErrorEl = null;
  }

  setModule(mod) {
    this.module = mod || "system";
    this.syncHeader();
  }

  setGraphScope({ scope, hasSiblings, edgeLabel }) {
    if (scope) this.graphScope = scope;
    if (typeof hasSiblings === "boolean") this.hasGraphSiblings = hasSiblings;
    if (edgeLabel !== undefined) this.edgeLabel = edgeLabel;
    this.syncHeader();
  }

  setTypingAgents(names) {
    this.typingAgents = Array.isArray(names) ? names.filter(Boolean) : [];
    this.renderTypingIndicator();
  }

  setSyncBadge(text) {
    this.syncBadgeText = text ? String(text).trim() : null;
    this.syncHeader();
  }

  setComposerEnabled(enabled, opts = {}) {
    this.composerEnabled = Boolean(enabled);
    if (opts.placeholder) {
      this.composerPlaceholder = opts.placeholder;
    }
    this.syncComposer();
  }

  syncComposer() {
    if (!this.composerEl) return;
    this.composerEl.style.display = this.composerEnabled ? "flex" : "none";
    if (this.textInputEl) {
      this.textInputEl.placeholder = this.composerPlaceholder;
    }
    if (!this.composerEnabled && this.composerErrorEl) {
      this.composerErrorEl.style.display = "none";
      this.composerErrorEl.textContent = "";
    }
  }

  setMessages(messages) {
    this.messages = Array.isArray(messages) ? messages : [];
    if (!this.rendered) {
      this.renderShell();
      this.rendered = true;
    }
    this.renderMessages();
  }

  ensureRendered() {
    if (!this.rendered) {
      this.renderShell();
      this.rendered = true;
    }
  }

  renderShell() {
    const isOverview = this.mode === "overview";
    this.container.innerHTML = `
      <div class="bulletin-feed">
        <div class="bulletin-feed-header">
          <div class="bulletin-feed-title-row">
            <div class="bulletin-feed-titles">
              <h2 class="bulletin-feed-title" id="bf-title"></h2>
              <span class="bulletin-feed-sub" id="bf-sub"></span>
            </div>
            <div class="bulletin-feed-meta">
              <span class="pill pill-replay" id="bf-sync-badge" style="display:none;"></span>
              <div class="scope-toggle" id="bf-scope-toggle" style="display:none;" role="group" aria-label="Bulletin scope">
                <button type="button" class="scope-btn active" data-scope="edge">This edge</button>
                <button type="button" class="scope-btn" data-scope="all">All edges</button>
              </div>
              <span class="bulletin-count" id="bf-count">0 messages</span>
            </div>
          </div>
          ${
            isOverview
              ? `
            <input
              type="search"
              class="input-search"
              id="bf-search"
              placeholder="Search messages, agents, or rooms..."
              value="${esc(this.search)}"
            />
          `
              : `<div class="edge-label-bar" id="bf-edge-label" style="display:none;"></div>`
          }
        </div>
        <div class="bulletin-messages" id="bf-list"></div>
        <div class="typing-indicator" id="bf-typing" style="display:none;"></div>
        <form class="bulletin-composer" id="bf-composer" style="display:none;">
          <div class="bulletin-composer-row">
            <input
              type="text"
              class="bulletin-sender-input"
              id="bf-sender"
              maxlength="64"
              placeholder="You"
              aria-label="Sender name"
              title="Display name used when posting to the bulletin"
            />
            <textarea
              class="bulletin-text-input"
              id="bf-input"
              rows="1"
              maxlength="2000"
              placeholder="Send a message to the bulletin..."
              aria-label="Bulletin message"
            ></textarea>
            <button type="submit" class="btn bulletin-send-btn" id="bf-send-btn">Send</button>
          </div>
          <div class="bulletin-composer-error" id="bf-composer-error" style="display:none;"></div>
        </form>
      </div>
    `;

    this.titleEl = this.container.querySelector("#bf-title");
    this.subtitleEl = this.container.querySelector("#bf-sub");
    this.countEl = this.container.querySelector("#bf-count");
    this.listEl = this.container.querySelector("#bf-list");
    this.scopeWrapEl = this.container.querySelector("#bf-scope-toggle");
    this.edgeLabelEl = this.container.querySelector("#bf-edge-label");
    this.syncBadgeEl = this.container.querySelector("#bf-sync-badge");
    this.typingEl = this.container.querySelector("#bf-typing");
    this.composerEl = this.container.querySelector("#bf-composer");
    this.senderInputEl = this.container.querySelector("#bf-sender");
    this.textInputEl = this.container.querySelector("#bf-input");
    this.sendBtnEl = this.container.querySelector("#bf-send-btn");
    this.composerErrorEl = this.container.querySelector("#bf-composer-error");

    if (this.senderInputEl) {
      let savedSender = "You";
      try {
        savedSender = window.localStorage.getItem("portal_bulletin_sender") || "You";
      } catch {
        // Ignore storage access errors
      }
      this.senderInputEl.value = savedSender;
      this.senderInputEl.addEventListener("change", () => {
        const val = this.senderInputEl.value.trim() || "You";
        this.senderInputEl.value = val;
        try {
          window.localStorage.setItem("portal_bulletin_sender", val);
        } catch {
          // Ignore storage access errors
        }
      });
    }

    if (this.textInputEl && this.composerEl) {
      this.textInputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          this.composerEl?.requestSubmit();
        }
      });
    }

    if (this.composerEl) {
      this.composerEl.addEventListener("submit", (e) => {
        e.preventDefault();
        void this.handleComposerSubmit();
      });
    }

    const searchInput = this.container.querySelector("#bf-search");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        this.search = e.target.value;
        this.renderMessages();
      });
    }

    if (this.scopeWrapEl) {
      for (const btn of this.scopeWrapEl.querySelectorAll(".scope-btn")) {
        btn.addEventListener("click", () => {
          const nextScope = btn.getAttribute("data-scope");
          if (nextScope && nextScope !== this.graphScope) {
            this.graphScope = nextScope;
            this.syncHeader();
            this.onScopeChange?.(nextScope);
          }
        });
      }
    }

    this.syncHeader();
    this.renderTypingIndicator();
    this.syncComposer();
  }

  async handleComposerSubmit() {
    if (this.sending || !this.onSendMessage || !this.textInputEl) return;
    const text = this.textInputEl.value.trim();
    if (!text) return;

    const sender = this.senderInputEl?.value.trim() || "You";
    try {
      window.localStorage.setItem("portal_bulletin_sender", sender);
    } catch {
      // Ignore storage access errors
    }

    this.sending = true;
    if (this.sendBtnEl) {
      this.sendBtnEl.disabled = true;
      this.sendBtnEl.textContent = "Sending...";
    }
    this.textInputEl.disabled = true;
    if (this.composerErrorEl) {
      this.composerErrorEl.style.display = "none";
      this.composerErrorEl.textContent = "";
    }

    try {
      await this.onSendMessage({ sender, text });
      if (this.textInputEl) {
        this.textInputEl.value = "";
      }
    } catch (err) {
      if (this.composerErrorEl) {
        this.composerErrorEl.textContent =
          err instanceof Error ? err.message : String(err);
        this.composerErrorEl.style.display = "block";
      }
    } finally {
      this.sending = false;
      if (this.sendBtnEl) {
        this.sendBtnEl.disabled = false;
        this.sendBtnEl.textContent = "Send";
      }
      if (this.textInputEl) {
        this.textInputEl.disabled = false;
        this.textInputEl.focus();
      }
    }
  }

  syncHeader() {
    if (!this.titleEl || !this.subtitleEl) return;

    if (this.mode === "overview") {
      this.titleEl.textContent = "Live Bulletin";
      this.subtitleEl.textContent = "Recent messages posted across rooms";
      if (this.scopeWrapEl) this.scopeWrapEl.style.display = "none";
      return;
    }

    if (this.module === "karen") {
      this.titleEl.textContent = "Bulletin · Group Chat";
      this.subtitleEl.textContent = "What agents are posting to each other";
    } else if (this.module === "graph") {
      this.titleEl.textContent = "Bulletin";
      this.subtitleEl.textContent =
        this.graphScope === "all"
          ? "Messages posted across all edges in this run"
          : "Messages posted on the selected edge";
    } else {
      this.titleEl.textContent = "Bulletin";
      this.subtitleEl.textContent = "What agents are posting to each other";
    }

    if (this.scopeWrapEl) {
      const showToggle = this.module === "graph" && this.hasGraphSiblings;
      this.scopeWrapEl.style.display = showToggle ? "inline-flex" : "none";
      for (const btn of this.scopeWrapEl.querySelectorAll(".scope-btn")) {
        btn.classList.toggle("active", btn.getAttribute("data-scope") === this.graphScope);
      }
    }

    if (this.syncBadgeEl) {
      if (this.syncBadgeText) {
        this.syncBadgeEl.textContent = this.syncBadgeText;
        this.syncBadgeEl.style.display = "inline-flex";
      } else {
        this.syncBadgeEl.style.display = "none";
      }
    }

    if (this.edgeLabelEl) {
      if (this.module === "graph" && this.graphScope === "edge" && this.edgeLabel) {
        this.edgeLabelEl.textContent = this.edgeLabel;
        this.edgeLabelEl.style.display = "inline-flex";
      } else {
        this.edgeLabelEl.style.display = "none";
      }
    }
  }

  getVisibleMessages() {
    const q = this.search.trim().toLowerCase();
    if (!q || this.mode !== "overview") return this.messages;
    return this.messages.filter((m) => {
      const hay = `${m.sender} ${m.text} ${m.room_name || ""} ${m.room_id || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }

  renderMessages() {
    this.ensureRendered();
    if (!this.listEl || !this.countEl) return;

    const wasNearBottom =
      this.listEl.scrollHeight - this.listEl.scrollTop - this.listEl.clientHeight <= 80;

    const visible = this.getVisibleMessages();
    this.countEl.textContent = `${visible.length} message${visible.length === 1 ? "" : "s"}`;

    if (visible.length === 0) {
      this.listEl.innerHTML = `<div class="bulletin-empty">${
        this.search.trim()
          ? "No matching messages."
          : "No messages posted yet."
      }</div>`;
      return;
    }

    const byRoomAndId = new Map();
    for (const m of this.messages) {
      if (m.room_id && m.message_id) {
        byRoomAndId.set(`${m.room_id}:${m.message_id}`, m);
      }
    }

    const showRoomChip =
      this.mode === "overview" || (this.module === "graph" && this.graphScope === "all");

    this.listEl.innerHTML = visible
      .map((m) => {
        const mod = m.module || this.module || "system";
        const karenStyle = mod === "karen" && isKarenSender(m.sender);
        const color = avatarColorFor(m.sender);
        const replyTarget =
          m.reply_to_message_id && m.room_id
            ? byRoomAndId.get(`${m.room_id}:${m.reply_to_message_id}`) || null
            : null;

        const replyHtml = replyTarget
          ? `
            <div class="msg-reply-quote">
              <span class="msg-reply-sender">Replying to ${esc(replyTarget.sender)}:</span>
              <span>${esc(truncateText(replyTarget.text, 90))}</span>
            </div>
          `
          : "";

        const roomChipHtml = showRoomChip
          ? `
            <button
              type="button"
              class="msg-room-chip pill-${esc(mod)}"
              data-open-room="${esc(m.room_id || "")}"
              title="${esc(m.room_name || m.room_id || "")}"
            >${esc(
              this.mode === "overview"
                ? `${moduleLabel(mod)} · ${m.room_name || m.room_id}`
                : m.room_name || m.room_id
            )}</button>
          `
          : "";

        return `
          <div class="msg-card${karenStyle ? " msg-card-karen" : ""}">
            <div class="msg-avatar" style="background:${esc(color)};" aria-hidden="true">${esc(
          initialsFor(m.sender)
        )}</div>
            <div class="msg-body-col">
              <div class="msg-meta-row">
                <span class="msg-sender">${esc(m.sender)}</span>
                <span class="msg-time">${esc(formatTime(m.timestamp))}</span>
                ${roomChipHtml}
              </div>
              ${replyHtml}
              <div class="msg-text">${formatMessageText(m.text, mod)}</div>
            </div>
          </div>
        `;
      })
      .join("");

    if (this.onSelectRoom) {
      for (const btn of this.listEl.querySelectorAll(".msg-room-chip")) {
        btn.addEventListener("click", () => {
          const roomId = btn.getAttribute("data-open-room");
          if (roomId) this.onSelectRoom(roomId);
        });
      }
    }

    if (wasNearBottom) {
      this.listEl.scrollTop = this.listEl.scrollHeight;
    }
  }

  renderTypingIndicator() {
    if (!this.typingEl) return;
    if (this.module !== "karen" || this.typingAgents.length === 0) {
      this.typingEl.style.display = "none";
      this.typingEl.innerHTML = "";
      return;
    }
    const label =
      this.typingAgents.length === 1
        ? `${this.typingAgents[0]} is typing...`
        : `${this.typingAgents.join(", ")} are typing...`;

    this.typingEl.style.display = "flex";
    this.typingEl.innerHTML = `
      <span class="typing-dots" aria-hidden="true">
        <span></span><span></span><span></span>
      </span>
      <span>${esc(label)}</span>
    `;
  }

  destroy() {
    this.rendered = false;
    this.listEl = null;
    this.countEl = null;
    this.titleEl = null;
    this.subtitleEl = null;
    this.scopeWrapEl = null;
    this.edgeLabelEl = null;
    this.syncBadgeEl = null;
    this.syncBadgeText = null;
    this.typingEl = null;
    this.composerEl = null;
    this.senderInputEl = null;
    this.textInputEl = null;
    this.sendBtnEl = null;
    this.composerErrorEl = null;
    this.sending = false;
  }
}
