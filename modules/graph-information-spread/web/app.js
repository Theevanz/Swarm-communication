const SVG_NS = "http://www.w3.org/2000/svg";
const WIDTH = 800;
const HEIGHT = 540;
const NODE_RADIUS = 20;

const CHART_COLORS = [
  "#16a34a",
  "#0284c7",
  "#d97706",
  "#9333ea",
  "#e11d48",
  "#65a30d",
  "#4f46e5",
  "#0d9488",
  "#ea580c",
  "#ca8a04",
];

const urlParams = new URLSearchParams(window.location.search);
const initialRoomId = urlParams.get("room_id");
const embedMode = urlParams.get("embed") === "1";
const replayKey = urlParams.get("replay");
const isReplayMode = Boolean(replayKey);

if (embedMode) {
  document.body.classList.add("embed");
}
if (isReplayMode) {
  document.body.classList.add("replay-mode");
}
if (urlParams.get("presenter") === "1") {
  document.documentElement.classList.add("presenter-mode");
}

const state = {
  snapshot: null,
  selectedTurn: 0,
  followLive: true,
  layoutMode: "ring", // "ring" | "force"
  lastRunId: null,
  positions: new Map(), // name -> { x, y }
  selectedNode: null,
  selectedChannel: null,
  initialRoomApplied: false,
  replayTimer: null,
  activeTab: "turns",
};

// DOM references
const sseDot = document.getElementById("sse-dot");
const runMetaEl = document.getElementById("run-meta");
const statStatus = document.getElementById("stat-status");
const statInformed = document.getElementById("stat-informed");
const statTurn = document.getElementById("stat-turn");
const statTopology = document.getElementById("stat-topology");
const statPath = document.getElementById("stat-path");
const statClustering = document.getElementById("stat-clustering");
const graphTurnLabel = document.getElementById("graph-turn-label");
const emptyOverlay = document.getElementById("empty-overlay");
const layerEdges = document.getElementById("layer-edges");
const layerActiveEdges = document.getElementById("layer-active-edges");
const layerNodes = document.getElementById("layer-nodes");
const turnPillsEl = document.getElementById("turn-pills");
const turnsListEl = document.getElementById("turns-list");
const chartContainerEl = document.getElementById("chart-container");
const chkFollowLive = document.getElementById("chk-follow-live");
const followLiveLabel = document.getElementById("follow-live-label");
const replayBadgeEl = document.getElementById("replay-badge");
const btnDownloadJsonl = document.getElementById("btn-download-jsonl");
const btnStartSim = document.getElementById("btn-start-sim");
const embedConvincedPill = document.getElementById("embed-convinced-pill");
const embedStartBtn = document.getElementById("embed-start-btn");
const legendHintEl = document.getElementById("legend-hint");
if (embedMode && legendHintEl) {
  legendHintEl.textContent = "Drag nodes • Click node = Private Mind • Click edge = Filter Bulletin";
}
if (isReplayMode) {
  state.followLive = false;
  if (chkFollowLive) chkFollowLive.checked = false;
  if (followLiveLabel) followLiveLabel.style.display = "none";
  if (replayBadgeEl) replayBadgeEl.style.display = "inline-flex";
  if (btnDownloadJsonl && replayKey) {
    btnDownloadJsonl.href = `/api/bulletin/rooms/${encodeURIComponent(replayKey)}/logs/full_log.jsonl`;
  }
}
const portalErrorEl = document.getElementById("portal-error");
const portalErrorTextEl = document.getElementById("portal-error-text");

// Private Mind Inspector (Node)
const inspectorEl = document.getElementById("agent-inspector");
const inspNameEl = document.getElementById("insp-name");
const inspStatusEl = document.getElementById("insp-status");
const inspMetaEl = document.getElementById("insp-meta");
const inspBeliefFillEl = document.getElementById("insp-belief-fill");
const inspThresholdTickEl = document.getElementById("insp-threshold-tick");
const inspBeliefPctEl = document.getElementById("insp-belief-pct");
const inspResearchedEl = document.getElementById("insp-researched");
const inspVoiceEl = document.getElementById("insp-voice");
const inspNeighborsEl = document.getElementById("insp-neighbors");
const inspEvalsEl = document.getElementById("insp-evals");

// Public Bulletin Drawer (Edge)
const channelEl = document.getElementById("channel-inspector");
const chTitleEl = document.getElementById("ch-title");
const chStateEl = document.getElementById("ch-state");
const chRoomIdEl = document.getElementById("ch-room-id");
const chFeedEl = document.getElementById("ch-feed");

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function showPortalError(message, hint) {
  portalErrorTextEl.textContent = hint ? `${message} (${hint})` : message;
  portalErrorEl.style.display = "flex";
}

function clearPortalError() {
  portalErrorEl.style.display = "none";
}

function computePositions(nodes, edges, mode) {
  const pos = new Map();
  const n = nodes.length;
  if (n === 0) return pos;

  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;
  const radius = Math.min(WIDTH, HEIGHT) * 0.37;

  nodes.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / n - Math.PI / 2;
    pos.set(node.name, {
      x: cx + radius * Math.cos(angle),
      y: cy + radius * Math.sin(angle),
    });
  });

  if (mode === "ring" || n <= 3) return pos;

  const area = (WIDTH - 120) * (HEIGHT - 120);
  const k = Math.sqrt(area / n) * 0.92;
  const disp = new Map();
  const iterations = 90;

  for (let iter = 0; iter < iterations; iter++) {
    const temp = 42 * (1 - iter / iterations);
    for (const node of nodes) disp.set(node.name, { x: 0, y: 0 });

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const u = nodes[i].name;
        const v = nodes[j].name;
        const pu = pos.get(u);
        const pv = pos.get(v);
        let dx = pu.x - pv.x;
        let dy = pu.y - pv.y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const force = (k * k) / dist;
        dx = (dx / dist) * force;
        dy = (dy / dist) * force;
        disp.get(u).x += dx;
        disp.get(u).y += dy;
        disp.get(v).x -= dx;
        disp.get(v).y -= dy;
      }
    }

    for (const e of edges) {
      const pu = pos.get(e.from);
      const pv = pos.get(e.to);
      if (!pu || !pv) continue;
      let dx = pu.x - pv.x;
      let dy = pu.y - pv.y;
      const dist = Math.hypot(dx, dy) || 0.01;
      const force = (dist * dist) / k;
      dx = (dx / dist) * force;
      dy = (dy / dist) * force;
      disp.get(e.from).x -= dx;
      disp.get(e.from).y -= dy;
      disp.get(e.to).x += dx;
      disp.get(e.to).y += dy;
    }

    for (const node of nodes) {
      const p = pos.get(node.name);
      const d = disp.get(node.name);
      d.x += (cx - p.x) * 0.06;
      d.y += (cy - p.y) * 0.06;
      const len = Math.hypot(d.x, d.y) || 0.01;
      p.x += (d.x / len) * Math.min(len, temp);
      p.y += (d.y / len) * Math.min(len, temp);
      p.x = Math.max(52, Math.min(WIDTH - 52, p.x));
      p.y = Math.max(52, Math.min(HEIGHT - 52, p.y));
    }
  }
  return pos;
}

function getTurnRecord(turnNum) {
  if (!state.snapshot) return null;
  return state.snapshot.turns.find((t) => t.turn === turnNum) || null;
}

function isNodeInformedAtTurn(node, turnNum) {
  return node.informedAtTurn !== null && node.informedAtTurn <= turnNum;
}

function getBeliefAtTurn(node, turnNum) {
  const history = Array.isArray(node.beliefHistory) ? node.beliefHistory : [];
  let entry = null;
  for (const h of history) {
    if (h.turn <= turnNum) entry = h;
  }
  if (entry) {
    if (isNodeInformedAtTurn(node, turnNum)) {
      return { belief: entry.belief, state: "convinced" };
    }
    return { belief: entry.belief, state: entry.state };
  }
  return {
    belief: node.isSeed ? 100 : node.traits?.priorBelief ?? node.belief ?? 0,
    state: node.isSeed ? "convinced" : "unaware",
  };
}

function findChannelForEdge(snap, edge) {
  if (!snap || !Array.isArray(snap.channels)) return null;
  const directed = Boolean(snap.config?.directed);
  const key = directed ? `${edge.from}->${edge.to}` : [edge.from, edge.to].sort().join("--");
  return snap.channels.find((c) => c.key === key) || null;
}

function getChannelStateAtTurn(ch, turnNum, snap) {
  if (!ch || !ch.roomId || ch.openedAtTurn === null || ch.openedAtTurn > turnNum) {
    return "silent";
  }
  const nodeA = snap.nodes.find((n) => n.name === ch.from);
  const nodeB = snap.nodes.find((n) => n.name === ch.to);
  if (nodeA && nodeB && isNodeInformedAtTurn(nodeA, turnNum) && isNodeInformedAtTurn(nodeB, turnNum)) {
    return "converted";
  }
  if (turnNum === snap.currentTurn) {
    return ch.state;
  }
  return "persuading";
}

function beliefBarColor(bState) {
  switch (bState) {
    case "convinced":
      return "#22c55e";
    case "leaning":
      return "#84cc16";
    case "curious":
      return "#f59e0b";
    case "skeptical":
      return "#ef4444";
    default:
      return "#64748b";
  }
}

function buildEdgePath(p1, p2, directed, curveOffset = 0) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;

  const startOffset = NODE_RADIUS + 2;
  const endOffset = directed ? NODE_RADIUS + 6 : NODE_RADIUS + 2;
  const sx = p1.x + ux * startOffset;
  const sy = p1.y + uy * startOffset;
  const ex = p2.x - ux * endOffset;
  const ey = p2.y - uy * endOffset;

  if (curveOffset === 0) return `M ${sx} ${sy} L ${ex} ${ey}`;
  const mx = (sx + ex) / 2 - uy * curveOffset;
  const my = (sy + ey) / 2 + ux * curveOffset;
  return `M ${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}`;
}

function selectNode(agentName) {
  state.selectedNode = state.selectedNode === agentName ? null : agentName;
  if (state.selectedNode) state.selectedChannel = null;
  renderGraph();
  renderInspector();
  renderChannelInspector();
}

function selectChannel(channelKey) {
  state.selectedChannel = state.selectedChannel === channelKey ? null : channelKey;
  if (state.selectedChannel) state.selectedNode = null;
  renderGraph();
  renderInspector();
  renderChannelInspector();
  if (embedMode && window.parent !== window) {
    const ch = (state.snapshot?.channels || []).find((c) => c.key === state.selectedChannel);
    window.parent.postMessage(
      {
        type: "graph_channel_selected",
        roomId: ch?.roomId ?? null,
        channelKey: ch?.key ?? null,
        label: ch ? `${ch.from} ${ch.directed ? "→" : "↔"} ${ch.to}` : null,
      },
      "*"
    );
  }
}

function updateHeaderStats(snap) {
  if (!snap || !snap.runId) {
    runMetaEl.textContent = "No active simulation — initialize a graph via CLI / MCP";
    statStatus.textContent = "idle";
    statStatus.className = "stat-value badge badge-idle";
    statInformed.textContent = "0 / 0";
    statTurn.textContent = "0 / 0";
    statTopology.textContent = "—";
    statPath.textContent = "—";
    statClustering.textContent = "—";
    btnStartSim.style.display = "none";
    if (embedConvincedPill) embedConvincedPill.textContent = "Convinced 0/0";
    if (embedStartBtn) embedStartBtn.style.display = "none";
    return;
  }

  const directedLabel = snap.config?.directed ? "directed" : "undirected";
  runMetaEl.textContent = `${snap.runId} • ${directedLabel} • seed=${snap.config?.seed ?? "?"}`;
  statStatus.textContent = snap.status;
  statStatus.className = `stat-value badge badge-${snap.status}`;

  const viewedTurn = state.selectedTurn || snap.currentTurn;
  const informedAtViewed = snap.nodes.filter((n) => isNodeInformedAtTurn(n, viewedTurn)).length;
  statInformed.textContent = `${informedAtViewed} / ${snap.stats.totalAgents}`;
  if (embedConvincedPill) {
    embedConvincedPill.textContent = `Convinced ${informedAtViewed}/${snap.stats.totalAgents}`;
  }

  const phaseTag = viewedTurn === snap.currentTurn && snap.phase ? ` · ${snap.phase}` : "";
  statTurn.textContent = `T${viewedTurn}${phaseTag} / ${snap.config?.maxTurns ?? 20}`;
  statTopology.textContent = snap.config?.topology ?? "—";
  statPath.textContent =
    snap.metrics?.avgShortestPathLength !== null && snap.metrics?.avgShortestPathLength !== undefined
      ? String(snap.metrics.avgShortestPathLength)
      : "—";
  statClustering.textContent =
    snap.metrics?.clusteringCoefficient !== undefined ? String(snap.metrics.clusteringCoefficient) : "—";

  const showStart = !isReplayMode && snap.status === "waiting_for_agents";
  btnStartSim.style.display = showStart ? "inline-flex" : "none";
  if (embedStartBtn) embedStartBtn.style.display = showStart ? "inline-flex" : "none";
}

function renderGraph() {
  const snap = state.snapshot;
  layerEdges.innerHTML = "";
  layerActiveEdges.innerHTML = "";
  layerNodes.innerHTML = "";

  if (!snap || snap.nodes.length === 0) {
    emptyOverlay.style.display = "flex";
    graphTurnLabel.textContent = "Turn 0";
    return;
  }

  emptyOverlay.style.display = "none";
  const viewedTurn = state.selectedTurn || snap.currentTurn;
  const turnRecord = getTurnRecord(viewedTurn);
  const phaseSuffix = viewedTurn === snap.currentTurn && snap.phase ? ` · ${snap.phase}` : "";
  graphTurnLabel.textContent =
    turnRecord?.kind === "seed" ? `Turn ${viewedTurn} (Seed)` : `Turn ${viewedTurn}${phaseSuffix}`;

  const directed = Boolean(snap.config?.directed);
  const edgeSet = new Set(snap.edges.map((e) => `${e.from}->${e.to}`));

  // 1. Base topology edges + interactive hit targets
  for (const edge of snap.edges) {
    const p1 = state.positions.get(edge.from);
    const p2 = state.positions.get(edge.to);
    if (!p1 || !p2) continue;

    const ch = findChannelForEdge(snap, edge);
    const chState = getChannelStateAtTurn(ch, viewedTurn, snap);
    const hasReverse = directed && edgeSet.has(`${edge.to}->${edge.from}`);
    const curve = hasReverse ? 18 : 0;
    const d = buildEdgePath(p1, p2, directed, curve);

    const isNeighborOfSelected =
      state.selectedNode && (edge.from === state.selectedNode || edge.to === state.selectedNode);
    const isEdgeSelected = ch && state.selectedChannel === ch.key;

    const marker =
      chState === "converted"
        ? "url(#arrow-spread)"
        : chState === "persuading"
          ? "url(#arrow-persuading)"
          : "url(#arrow-muted)";

    const path = svgEl("path", {
      d,
      class: [
        "edge-base",
        `edge-${chState}`,
        isNeighborOfSelected ? "edge-highlight" : "",
        isEdgeSelected ? "edge-selected" : "",
      ]
        .filter(Boolean)
        .join(" "),
      ...(directed ? { "marker-end": marker } : {}),
    });
    layerEdges.appendChild(path);

    if (ch) {
      const hit = svgEl("path", { d, class: "edge-hit" });
      const title = svgEl("title");
      title.textContent = `${ch.from} ${ch.directed ? "→" : "↔"} ${ch.to} (${chState}${
        ch.roomId ? ` · ${ch.roomId}` : " · no room yet"
      })\nClick to open Bulletin Room`;
      hit.appendChild(title);
      hit.addEventListener("click", (evt) => {
        evt.stopPropagation();
        selectChannel(ch.key);
      });
      layerEdges.appendChild(hit);
    }
  }

  // 2. Active messages sent in viewedTurn
  if (turnRecord && turnRecord.messages.length > 0) {
    for (const msg of turnRecord.messages) {
      const p1 = state.positions.get(msg.from);
      const p2 = state.positions.get(msg.to);
      if (!p1 || !p2) continue;

      const hasReverse =
        (directed && edgeSet.has(`${msg.to}->${msg.from}`)) ||
        turnRecord.messages.some((m) => m.from === msg.to && m.to === msg.from);
      const cls = [
        "edge-active",
        msg.kind === "reply" ? "reply" : "",
        msg.causedSpread ? "caused-spread" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const path = svgEl("path", {
        d: buildEdgePath(p1, p2, true, hasReverse ? 22 : 8),
        class: cls,
        "marker-end": msg.causedSpread ? "url(#arrow-spread)" : "url(#arrow-active)",
      });
      const title = svgEl("title");
      title.textContent = `[${msg.kind}] ${msg.from} → ${msg.to}: ${msg.message}`;
      path.appendChild(title);
      layerActiveEdges.appendChild(path);
    }
  }

  // 3. Nodes
  for (const node of snap.nodes) {
    const p = state.positions.get(node.name);
    if (!p) continue;

    const { belief, state: bState } = getBeliefAtTurn(node, viewedTurn);
    const informed = isNodeInformedAtTurn(node, viewedTurn);
    const newlyInformed = node.informedAtTurn === viewedTurn;
    const isSelected = state.selectedNode === node.name;

    const g = svgEl("g", {
      class: "node-group",
      transform: `translate(${p.x}, ${p.y})`,
      "data-agent": node.name,
    });

    if (newlyInformed) {
      g.appendChild(svgEl("circle", { cx: 0, cy: 0, r: NODE_RADIUS, class: "node-pulse" }));
    }

    const circleClass = ["node-circle", bState, isSelected ? "selected" : ""].filter(Boolean).join(" ");
    g.appendChild(svgEl("circle", { cx: 0, cy: 0, r: NODE_RADIUS, class: circleClass }));

    const label = svgEl("text", { x: 0, y: 4, class: "node-label" });
    label.textContent = node.name.length > 9 ? `${node.name.slice(0, 8)}…` : node.name;
    g.appendChild(label);

    const sub = svgEl("text", { x: 0, y: NODE_RADIUS + 13, class: "node-turn-tag" });
    if (node.isSeed) {
      sub.textContent = "seed · 100%";
    } else if (informed && node.informedAtTurn !== null) {
      sub.textContent = `T${node.informedAtTurn} · ${Math.round(belief)}%`;
    } else if (bState !== "unaware") {
      sub.textContent = `${Math.round(belief)}%`;
    } else {
      sub.textContent = "";
    }
    if (sub.textContent) g.appendChild(sub);

    const tooltip = svgEl("title");
    tooltip.textContent = `${node.name} (${bState}, ${Math.round(belief)}%)\nVoice: ${
      node.traits?.voice ?? "—"
    }\nNeighbors: ${node.neighbors.join(", ") || "none"}\nClick to view Private Mind`;
    g.appendChild(tooltip);

    attachNodeDragHandlers(g, node.name);
    layerNodes.appendChild(g);
  }
}

function attachNodeDragHandlers(groupEl, agentName) {
  const svg = document.getElementById("graph-svg");
  let dragging = false;
  let moved = false;

  const toSvgCoords = (evt) => {
    const rect = svg.getBoundingClientRect();
    const scaleX = WIDTH / rect.width;
    const scaleY = HEIGHT / rect.height;
    return {
      x: Math.max(30, Math.min(WIDTH - 30, (evt.clientX - rect.left) * scaleX)),
      y: Math.max(30, Math.min(HEIGHT - 30, (evt.clientY - rect.top) * scaleY)),
    };
  };

  groupEl.addEventListener("pointerdown", (evt) => {
    evt.stopPropagation();
    dragging = true;
    moved = false;
    groupEl.setPointerCapture(evt.pointerId);
  });

  groupEl.addEventListener("pointermove", (evt) => {
    if (!dragging) return;
    moved = true;
    state.positions.set(agentName, toSvgCoords(evt));
    renderGraph();
  });

  groupEl.addEventListener("pointerup", (evt) => {
    if (!dragging) return;
    dragging = false;
    groupEl.releasePointerCapture(evt.pointerId);
    if (!moved) {
      selectNode(agentName);
    }
  });
}

function renderInspector() {
  const snap = state.snapshot;
  if (!snap || !state.selectedNode) {
    inspectorEl.style.display = "none";
    return;
  }
  const node = snap.nodes.find((n) => n.name === state.selectedNode);
  if (!node) {
    inspectorEl.style.display = "none";
    return;
  }

  const viewedTurn = state.selectedTurn || snap.currentTurn;
  const { belief, state: bState } = getBeliefAtTurn(node, viewedTurn);
  const threshold = snap.config?.persuasion?.threshold ?? 65;

  inspectorEl.style.display = "block";
  inspNameEl.textContent = node.name;
  inspStatusEl.textContent = bState;
  inspStatusEl.className = `badge badge-${bState}`;

  const regText = node.registered ? "registered" : "not registered";
  const srcText = node.isSeed
    ? "seed agent (Turn 1)"
    : node.informedAtTurn
      ? `convinced at T${node.informedAtTurn} by ${node.informedBy}`
      : "not yet convinced";
  inspMetaEl.textContent = `• ${regText} • ${srcText}`;

  inspBeliefFillEl.style.width = `${Math.max(0, Math.min(100, belief))}%`;
  inspBeliefFillEl.style.background = beliefBarColor(bState);
  inspThresholdTickEl.style.left = `${threshold}%`;
  inspBeliefPctEl.textContent = `${Math.round(belief)}%`;
  inspResearchedEl.style.display = node.researched ? "inline-flex" : "none";

  const skep = node.traits?.skepticism !== undefined ? `${Math.round(node.traits.skepticism * 100)}% skepticism` : "";
  inspVoiceEl.textContent = node.traits?.voice ? `${node.traits.voice} (${skep})` : "—";

  if (node.neighbors.length === 0) {
    inspNeighborsEl.textContent = "(none)";
  } else {
    inspNeighborsEl.innerHTML = node.neighbors
      .map((nb) => {
        const trustVal = node.trust?.[nb] ?? node.traits?.baseTrust;
        const trustStr = trustVal !== undefined ? ` (trust ${Math.round(trustVal * 100)}%)` : "";
        return `<span>${esc(nb)}${esc(trustStr)}</span>`;
      })
      .join(", ");
  }

  const evals = (node.evaluations || []).filter((e) => e.turn <= viewedTurn);
  if (evals.length === 0) {
    inspEvalsEl.innerHTML = `<div class="muted" style="font-size:12px;">No private evaluations recorded up to Turn ${viewedTurn}.</div>`;
  } else {
    inspEvalsEl.innerHTML = evals
      .slice()
      .reverse()
      .map((ev) => {
        const r = ev.rubric
          ? `E:${ev.rubric.evidence} D:${ev.rubric.addresses_doubts} P:${ev.rubric.plausibility} T:${ev.rubric.tone}`
          : "skipped";
        const deltaStr = ev.delta >= 0 ? `+${ev.delta}` : `${ev.delta}`;
        const gateStr =
          ev.gateRoll !== null && ev.gateRoll !== undefined
            ? ` • gate p=${ev.gateProbability} roll=${ev.gateRoll}`
            : "";
        return `
          <div class="eval-card${ev.converted ? " converted" : ""}">
            <div class="eval-card-head">
              <span><strong>T${ev.turn}</strong> from ${esc(ev.from)} • ${r}</span>
              <span>${ev.beliefBefore} → ${ev.beliefAfter} (${deltaStr})${esc(gateStr)}</span>
            </div>
            <div class="msg-body">${esc(ev.thought || "(no private thought)")}</div>
          </div>`;
      })
      .join("");
  }
}

function renderChannelInspector() {
  if (embedMode) {
    channelEl.style.display = "none";
    return;
  }
  const snap = state.snapshot;
  if (!snap || !state.selectedChannel) {
    channelEl.style.display = "none";
    return;
  }
  const ch = (snap.channels || []).find((c) => c.key === state.selectedChannel);
  if (!ch) {
    channelEl.style.display = "none";
    return;
  }

  const viewedTurn = state.selectedTurn || snap.currentTurn;
  const chState = getChannelStateAtTurn(ch, viewedTurn, snap);

  channelEl.style.display = "block";
  chTitleEl.textContent = `${ch.from} ${ch.directed ? "→" : "↔"} ${ch.to}`;
  chStateEl.textContent = chState;
  chStateEl.className = `badge badge-${chState}`;
  chRoomIdEl.textContent = ch.roomId ? ch.roomId : "no room yet (opens on first pitch)";

  if (!ch.roomId) {
    chFeedEl.innerHTML = `<div class="muted" style="font-size:12px;">Bulletin rooms are created lazily only when two connected agents actually talk. No messages have been exchanged on this edge yet.</div>`;
    return;
  }

  const msgs = [];
  for (const turn of snap.turns) {
    if (turn.turn > viewedTurn) continue;
    for (const m of turn.messages) {
      if (m.roomId === ch.roomId) msgs.push(m);
    }
  }

  if (msgs.length === 0) {
    chFeedEl.innerHTML = `<div class="muted" style="font-size:12px;">Room opened at Turn ${ch.openedAtTurn}; waiting for first message.</div>`;
    return;
  }

  chFeedEl.innerHTML = msgs
    .map((m) => {
      const time = m.timestamp ? m.timestamp.split("T")[1]?.slice(0, 8) : "";
      return `
        <div class="chat-bubble ${esc(m.kind)}${m.causedSpread ? " spread" : ""}">
          <div class="chat-bubble-head">
            <span><strong>${esc(m.from)}</strong> · T${m.turn} · ${esc(m.kind)} ${
        m.causedSpread ? '<span class="badge badge-convinced">Convinced!</span>' : ""
      }</span>
            <span class="muted">${esc(time)}</span>
          </div>
          <div class="msg-body">${esc(m.message)}</div>
        </div>`;
    })
    .join("");
}

function renderScrubber() {
  const snap = state.snapshot;
  turnPillsEl.innerHTML = "";
  if (!snap || snap.turns.length === 0) return;

  for (const turn of snap.turns) {
    const btn = document.createElement("button");
    btn.className = `turn-pill${turn.turn === state.selectedTurn ? " active" : ""}`;
    btn.textContent = turn.kind === "seed" ? `T${turn.turn} (Seed)` : `T${turn.turn}`;
    btn.addEventListener("click", () => {
      stopReplay();
      state.followLive = false;
      chkFollowLive.checked = false;
      selectTurn(turn.turn);
    });
    turnPillsEl.appendChild(btn);
  }
}

function renderTurnsPanel() {
  const snap = state.snapshot;
  if (!snap || snap.turns.length === 0) {
    turnsListEl.innerHTML = `<div class="empty-state">Turns will appear here once a simulation starts.</div>`;
    return;
  }

  const roomToKey = new Map();
  for (const ch of snap.channels || []) {
    if (ch.roomId) roomToKey.set(ch.roomId, ch.key);
  }

  turnsListEl.innerHTML = snap.turns
    .map((turn) => {
      const isSelected = turn.turn === state.selectedTurn;
      const title =
        turn.kind === "seed"
          ? `Turn ${turn.turn} — Seed`
          : `Turn ${turn.turn} (${turn.messages.length} msg${turn.messages.length === 1 ? "" : "s"})`;

      const newlyHtml =
        turn.newlyInformed.length > 0
          ? `<span class="badge badge-convinced">+${turn.newlyInformed.map(esc).join(", +")}</span>`
          : "";

      const blockedBadge =
        turn.blockedAttempts.length > 0
          ? `<span class="badge badge-blocked">${turn.blockedAttempts.length} blocked</span>`
          : "";

      let bodyHtml = "";
      if (turn.kind === "seed") {
        bodyHtml = `
          <div class="turn-msg-item spread">
            <div class="msg-route">Seed → ${esc(turn.activeAgents.join(", "))}</div>
            <div class="msg-body">${esc(snap.config?.seedInformation ?? "")}</div>
          </div>`;
      } else if (turn.messages.length === 0 && turn.blockedAttempts.length === 0) {
        bodyHtml = `<div class="muted" style="font-size:12px;">Pitchers: ${esc(
          (turn.pitchers || turn.activeAgents).join(", ") || "none"
        )} — waiting or no messages yet.</div>`;
      } else {
        const msgs = turn.messages
          .map((m) => {
            const chKey = roomToKey.get(m.roomId);
            const roomBtn = m.roomId
              ? `<button type="button" class="room-link-btn" data-channel="${esc(chKey ?? "")}">${esc(
                  m.roomId
                )}</button>`
              : "";
            return `
              <div class="turn-msg-item${m.causedSpread ? " spread" : ""}">
                <div class="msg-route">
                  ${esc(m.from)} → ${esc(m.to)}
                  <span class="badge badge-neutral">${esc(m.kind)}</span>
                  ${m.causedSpread ? '<span class="badge badge-convinced">convinced</span>' : ""}
                  ${roomBtn}
                </div>
                <div class="msg-body">${esc(m.message)}</div>
              </div>`;
          })
          .join("");

        const blocked = turn.blockedAttempts
          .map(
            (b) => `
          <div class="turn-msg-item blocked">
            <div class="msg-route">BLOCKED: ${esc(b.from)} ✕→ ${esc(b.to)}</div>
            <div class="msg-body">${esc(b.reason)} — "${esc(b.message)}"</div>
          </div>`
          )
          .join("");

        bodyHtml = `<div class="turn-msg-list">${msgs}${blocked}</div>`;
      }

      return `
        <div class="turn-card${isSelected ? " selected" : ""}" data-turn="${turn.turn}">
          <div class="turn-card-head">
            <span class="turn-card-title">${esc(title)}</span>
            <div class="turn-badges">
              ${newlyHtml}
              ${blockedBadge}
              <span class="badge badge-neutral">${turn.informedSnapshot.length}/${snap.stats.totalAgents} convinced</span>
            </div>
          </div>
          ${bodyHtml}
        </div>`;
    })
    .join("");

  for (const btn of turnsListEl.querySelectorAll(".room-link-btn")) {
    btn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      const key = btn.getAttribute("data-channel");
      if (key) selectChannel(key);
    });
  }

  for (const card of turnsListEl.querySelectorAll(".turn-card")) {
    card.addEventListener("click", () => {
      stopReplay();
      state.followLive = false;
      chkFollowLive.checked = false;
      selectTurn(Number(card.getAttribute("data-turn")));
    });
  }
}

function renderBeliefChart() {
  const snap = state.snapshot;
  if (!snap || !snap.turns || snap.turns.length === 0 || !snap.nodes || snap.nodes.length === 0) {
    chartContainerEl.innerHTML = `<div class="empty-state">Belief curves over turns will appear once a simulation starts.</div>`;
    return;
  }

  const W = 420;
  const H = 240;
  const pad = { top: 16, right: 16, bottom: 28, left: 34 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const turnNums = snap.turns.map((t) => t.turn);
  const minT = turnNums[0];
  const maxT = Math.max(minT + 1, turnNums[turnNums.length - 1]);
  const xFor = (t) => pad.left + ((t - minT) / (maxT - minT)) * plotW;
  const yFor = (b) => pad.top + ((100 - Math.max(0, Math.min(100, b))) / 100) * plotH;

  const threshold = snap.config?.persuasion?.threshold ?? 65;
  const threshY = yFor(threshold);

  const gridLines = [0, 25, 50, 75, 100]
    .map((val) => {
      const y = yFor(val);
      return `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="#e2e8f0" stroke-width="1" />
              <text x="${pad.left - 6}" y="${y + 3}" fill="#64748b" font-size="9" text-anchor="end">${val}</text>`;
    })
    .join("");

  const xTicks = turnNums
    .map((t) => {
      const x = xFor(t);
      return `<text x="${x}" y="${H - 8}" fill="#64748b" font-size="9" text-anchor="middle">T${t}</text>`;
    })
    .join("");

  const polylines = snap.nodes
    .map((node, idx) => {
      const color = CHART_COLORS[idx % CHART_COLORS.length];
      const pts = turnNums
        .map((t) => {
          const { belief } = getBeliefAtTurn(node, t);
          return `${xFor(t).toFixed(1)},${yFor(belief).toFixed(1)}`;
        })
        .join(" ");
      const strokeW = state.selectedNode === node.name ? 3 : 1.8;
      return `<polyline fill="none" stroke="${color}" stroke-width="${strokeW}" stroke-linejoin="round" points="${pts}" />`;
    })
    .join("");

  const legend = snap.nodes
    .map((node, idx) => {
      const color = CHART_COLORS[idx % CHART_COLORS.length];
      return `<button type="button" class="chart-legend-btn" data-agent="${esc(node.name)}">
        <span class="swatch" style="background:${color};"></span>
        <span>${esc(node.name)} (${Math.round(node.belief)}%)</span>
      </button>`;
    })
    .join("");

  chartContainerEl.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}">
      ${gridLines}
      <line x1="${pad.left}" y1="${threshY}" x2="${W - pad.right}" y2="${threshY}" stroke="#16a34a" stroke-width="1.2" stroke-dasharray="4 3" />
      <text x="${W - pad.right}" y="${threshY - 4}" fill="#15803d" font-size="9" text-anchor="end">${threshold}% threshold</text>
      ${xTicks}
      ${polylines}
    </svg>
    <div class="chart-legend">${legend}</div>
  `;

  for (const btn of chartContainerEl.querySelectorAll(".chart-legend-btn")) {
    btn.addEventListener("click", () => {
      const agent = btn.getAttribute("data-agent");
      if (agent) selectNode(agent);
    });
  }
}

function selectTurn(turnNum) {
  if (!state.snapshot || state.snapshot.turns.length === 0) return;
  const maxT = state.snapshot.turns[state.snapshot.turns.length - 1].turn;
  const minT = state.snapshot.turns[0].turn;
  state.selectedTurn = Math.max(minT, Math.min(maxT, turnNum));
  updateHeaderStats(state.snapshot);
  renderGraph();
  renderScrubber();
  renderInspector();
  renderChannelInspector();
  renderTurnsPanel();

  if (embedMode && window.parent !== window) {
    window.parent.postMessage(
      {
        type: "graph_turn_changed",
        turn: state.selectedTurn,
        maxTurn: maxT,
        replayMode: isReplayMode,
        isReplaying: Boolean(state.replayTimer),
      },
      "*"
    );
  }
}

function stopReplay(notifyParent = true) {
  const wasPlaying = Boolean(state.replayTimer);
  if (state.replayTimer) {
    clearInterval(state.replayTimer);
    state.replayTimer = null;
    document.getElementById("btn-replay").textContent = "▶ Replay";
  }
  if (notifyParent && wasPlaying && embedMode && window.parent !== window && state.snapshot?.turns?.length) {
    const maxT = state.snapshot.turns[state.snapshot.turns.length - 1].turn;
    window.parent.postMessage(
      {
        type: "graph_turn_changed",
        turn: state.selectedTurn,
        maxTurn: maxT,
        replayMode: isReplayMode,
        isReplaying: false,
      },
      "*"
    );
  }
}

function toggleReplay() {
  if (!state.snapshot || state.snapshot.turns.length === 0) return;
  if (state.replayTimer) {
    stopReplay();
    return;
  }
  state.followLive = false;
  chkFollowLive.checked = false;
  const turns = state.snapshot.turns;
  let idx = 0;
  document.getElementById("btn-replay").textContent = "❚❚ Stop";
  state.replayTimer = setInterval(() => {
    idx += 1;
    if (idx >= turns.length) {
      stopReplay();
      return;
    }
    selectTurn(turns[idx].turn);
  }, 850);
  selectTurn(turns[0].turn);
}

function jumpToFinalTurn() {
  if (!state.snapshot || state.snapshot.turns.length === 0) return;
  stopReplay(false);
  const lastTurn = state.snapshot.turns[state.snapshot.turns.length - 1].turn;
  selectTurn(lastTurn);
}

function applySnapshot(snap) {
  const isNewRun = snap.runId !== state.lastRunId;
  state.snapshot = snap;

  if (isNewRun) {
    stopReplay();
    state.lastRunId = snap.runId;
    state.selectedNode = null;
    state.selectedChannel = null;
    state.initialRoomApplied = false;
    const defaultLayout = snap.config?.topology === "small_world" ? "ring" : "force";
    setLayoutMode(defaultLayout, false);
    state.positions = computePositions(snap.nodes, snap.edges, state.layoutMode);
    state.selectedTurn = snap.currentTurn || 0;
  } else {
    if (state.positions.size !== snap.nodes.length) {
      state.positions = computePositions(snap.nodes, snap.edges, state.layoutMode);
    }
    if (state.followLive) {
      state.selectedTurn = snap.currentTurn || 0;
    }
  }

  if (initialRoomId && !state.initialRoomApplied && Array.isArray(snap.channels)) {
    const matched = snap.channels.find((c) => c.roomId === initialRoomId);
    if (matched) {
      state.selectedChannel = matched.key;
      state.initialRoomApplied = true;
    }
  }

  updateHeaderStats(snap);
  renderGraph();
  renderScrubber();
  renderInspector();
  renderChannelInspector();
  renderTurnsPanel();
  renderBeliefChart();

  if (embedMode && window.parent !== window && snap.runId) {
    window.parent.postMessage(
      {
        type: "graph_snapshot_loaded",
        runId: snap.runId,
        seedInformation: snap.config?.seedInformation || "",
        status: snap.status,
        channels: snap.channels || [],
        turns: (snap.turns || []).map((t) => ({
          turn: t.turn,
          messageIds: (t.messages || []).map((m) => `${m.roomId}:${m.messageId}`),
        })),
        replayMode: isReplayMode,
      },
      "*"
    );
  }
}

function setLayoutMode(mode, recompute = true) {
  state.layoutMode = mode;
  document.getElementById("layout-ring").classList.toggle("active", mode === "ring");
  document.getElementById("layout-force").classList.toggle("active", mode === "force");
  if (recompute && state.snapshot) {
    state.positions = computePositions(state.snapshot.nodes, state.snapshot.edges, mode);
    renderGraph();
  }
}

// ---------------- Event Listeners ----------------

document.getElementById("layout-ring").addEventListener("click", () => setLayoutMode("ring", true));
document.getElementById("layout-force").addEventListener("click", () => setLayoutMode("force", true));
document.getElementById("btn-reset-layout").addEventListener("click", () => {
  if (state.snapshot) {
    state.positions = computePositions(state.snapshot.nodes, state.snapshot.edges, state.layoutMode);
    renderGraph();
  }
});

document.getElementById("btn-close-inspector").addEventListener("click", () => {
  state.selectedNode = null;
  renderGraph();
  renderInspector();
});

document.getElementById("btn-close-channel").addEventListener("click", () => {
  state.selectedChannel = null;
  renderGraph();
  renderChannelInspector();
});

document.getElementById("btn-close-error").addEventListener("click", clearPortalError);

document.getElementById("btn-prev-turn").addEventListener("click", () => {
  stopReplay();
  state.followLive = false;
  chkFollowLive.checked = false;
  selectTurn(state.selectedTurn - 1);
});

document.getElementById("btn-next-turn").addEventListener("click", () => {
  stopReplay();
  state.followLive = false;
  chkFollowLive.checked = false;
  selectTurn(state.selectedTurn + 1);
});

document.getElementById("btn-replay").addEventListener("click", () => {
  toggleReplay();
});

chkFollowLive.addEventListener("change", () => {
  state.followLive = chkFollowLive.checked;
  if (state.followLive && state.snapshot) {
    stopReplay();
    selectTurn(state.snapshot.currentTurn);
  }
});

for (const btn of document.querySelectorAll(".tab-btn")) {
  btn.addEventListener("click", () => {
    const tab = btn.getAttribute("data-tab");
    state.activeTab = tab;
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
    document.getElementById("tab-turns").classList.toggle("active", tab === "turns");
    document.getElementById("tab-chart").classList.toggle("active", tab === "chart");
  });
}

async function triggerStartSimulation() {
  clearPortalError();
  const res = await fetch("./api/simulation/start", { method: "POST" });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    showPortalError(data.error || "Start failed", data.hint);
  }
}

btnStartSim.addEventListener("click", triggerStartSimulation);
if (embedStartBtn) {
  embedStartBtn.addEventListener("click", triggerStartSimulation);
}

window.addEventListener("message", (evt) => {
  const data = evt.data;
  if (!data) return;
  if (data.type === "portal_presenter_mode") {
    document.documentElement.classList.toggle("presenter-mode", Boolean(data.enabled));
    return;
  }
  if (data.type === "portal_replay_command") {
    if (data.action === "toggle") toggleReplay();
    else if (data.action === "start") {
      if (!state.replayTimer) toggleReplay();
    } else if (data.action === "pause") {
      stopReplay();
    } else if (data.action === "final") {
      jumpToFinalTurn();
    }
    return;
  }
  if (data.type !== "graph_select_room") return;
  const roomId = data.roomId;
  if (!roomId) {
    state.selectedChannel = null;
    renderGraph();
    return;
  }
  const matched = (state.snapshot?.channels || []).find((c) => c.roomId === roomId);
  if (matched) {
    state.selectedChannel = matched.key;
    state.selectedNode = null;
    renderGraph();
    renderInspector();
  }
});

// ---------------- Static Replay Reconstruction ----------------

function showReplayNotice(title, subtitle) {
  emptyOverlay.style.display = "flex";
  emptyOverlay.innerHTML = `<p><strong>${esc(title)}</strong></p><p class="muted">${esc(subtitle)}</p>`;
}

function reconstructGraphSnapshotFromEvents(bundle) {
  const events = Array.isArray(bundle?.events) ? bundle.events : [];
  const initEv = events.find((e) => e.event === "graph_simulation_init");
  if (!initEv) return null;

  const d = initEv.data || {};
  const directed = Boolean(d.directed);
  const seedEv = events.find((e) => e.event === "graph_seed");
  const seedAgents = Array.isArray(d.seedAgents)
    ? d.seedAgents
    : Array.isArray(seedEv?.data?.seedAgents)
      ? seedEv.data.seedAgents
      : [];
  const seedSet = new Set(seedAgents);
  const seedInfo =
    typeof d.seedInformation === "string"
      ? d.seedInformation
      : typeof seedEv?.data?.message === "string"
        ? seedEv.data.message
        : "";

  const edges = Array.isArray(d.edges) ? d.edges.map((e) => ({ from: e.from, to: e.to })) : [];
  const nodeMap = new Map();
  const initialNodes = Array.isArray(d.initialNodes) ? d.initialNodes : [];
  if (initialNodes.length > 0) {
    for (const n of initialNodes) {
      const isSeed = Boolean(n.isSeed || seedSet.has(n.name));
      nodeMap.set(n.name, {
        name: n.name,
        index: n.index ?? nodeMap.size,
        registered: false,
        status: isSeed ? "informed" : "neutral",
        isSeed,
        informedAtTurn: isSeed ? 1 : null,
        informedBy: null,
        knowledge: isSeed && seedInfo ? [seedInfo] : [],
        neighbors: Array.isArray(n.neighbors) ? [...n.neighbors] : [],
        incomingNeighbors: Array.isArray(n.incomingNeighbors) ? [...n.incomingNeighbors] : [],
        belief: typeof n.belief === "number" ? n.belief : isSeed ? 100 : 25,
        beliefState: isSeed ? "convinced" : "unaware",
        traits: n.traits || { skepticism: 0.3, priorBelief: 25, baseTrust: 0.75, voice: "—" },
        trust: {},
        researched: false,
        beliefHistory: [{ turn: 1, belief: typeof n.belief === "number" ? n.belief : isSeed ? 100 : 25, state: isSeed ? "convinced" : "unaware" }],
        evaluations: [],
        sentMessagesCount: 0,
        receivedMessagesCount: 0,
      });
    }
  } else {
    const names = Array.isArray(d.nodes) ? d.nodes : [];
    for (const name of names) {
      const isSeed = seedSet.has(name);
      nodeMap.set(name, {
        name,
        index: nodeMap.size,
        registered: false,
        status: isSeed ? "informed" : "neutral",
        isSeed,
        informedAtTurn: isSeed ? 1 : null,
        informedBy: null,
        knowledge: isSeed && seedInfo ? [seedInfo] : [],
        neighbors: [],
        incomingNeighbors: [],
        belief: isSeed ? 100 : 25,
        beliefState: isSeed ? "convinced" : "unaware",
        traits: { skepticism: 0.3, priorBelief: 25, baseTrust: 0.75, voice: "—" },
        trust: {},
        researched: false,
        beliefHistory: [{ turn: 1, belief: isSeed ? 100 : 25, state: isSeed ? "convinced" : "unaware" }],
        evaluations: [],
        sentMessagesCount: 0,
        receivedMessagesCount: 0,
      });
    }
  }

  const channelMap = new Map();
  for (const e of edges) {
    const key = directed ? `${e.from}->${e.to}` : [e.from, e.to].sort().join("--");
    if (!channelMap.has(key)) {
      const [a, b] = directed ? [e.from, e.to] : [e.from, e.to].sort();
      channelMap.set(key, {
        key,
        from: a,
        to: b,
        directed,
        roomId: null,
        state: "silent",
        openedAtTurn: null,
        pitchCount: {},
        messageCount: 0,
      });
    }
  }

  const snapBeliefs = () => {
    const out = {};
    for (const n of nodeMap.values()) out[n.name] = n.belief;
    return out;
  };
  const informedList = () =>
    Array.from(nodeMap.values())
      .filter((n) => n.status === "informed")
      .map((n) => n.name);

  const turns = [
    {
      turn: 1,
      kind: "seed",
      startedAt: seedEv?.timestamp || initEv.timestamp,
      endedAt: seedEv?.timestamp || initEv.timestamp,
      activeAgents: [...seedAgents],
      pitchers: [...seedAgents],
      evaluators: [],
      newlyInformed: [...seedAgents],
      informedSnapshot: [...seedAgents],
      beliefSnapshot: snapBeliefs(),
      messages: [],
      blockedAttempts: [],
      evaluations: [],
    },
  ];
  const turnMap = new Map([[1, turns[0]]]);
  const getTurn = (tNum, ts) => {
    if (!turnMap.has(tNum)) {
      const rec = {
        turn: tNum,
        kind: tNum === 1 ? "seed" : "round",
        startedAt: ts,
        endedAt: null,
        activeAgents: [],
        pitchers: [],
        evaluators: [],
        newlyInformed: [],
        informedSnapshot: informedList(),
        beliefSnapshot: snapBeliefs(),
        messages: [],
        blockedAttempts: [],
        evaluations: [],
      };
      turns.push(rec);
      turnMap.set(tNum, rec);
    }
    return turnMap.get(tNum);
  };

  let status = "completed";
  let currentTurn = 1;
  let totalMessages = 0;
  let totalBlocked = 0;

  for (const ev of events) {
    const data = ev.data || {};
    const tNum = typeof data.turn === "number" ? data.turn : currentTurn;
    if (ev.event === "graph_agent_registered" && data.from) {
      const n = nodeMap.get(data.from);
      if (n) n.registered = true;
    } else if (ev.event === "graph_turn_start") {
      currentTurn = tNum;
      const rec = getTurn(tNum, ev.timestamp);
      if (Array.isArray(data.pitchers)) {
        rec.pitchers = [...data.pitchers];
        rec.activeAgents = [...data.pitchers];
      }
    } else if (ev.event === "graph_room_opened") {
      const chKey =
        typeof data.channel === "string"
          ? data.channel
          : directed
            ? `${data.from}->${data.to}`
            : [data.from, data.to].sort().join("--");
      const ch = channelMap.get(chKey);
      if (ch && data.roomId) {
        ch.roomId = data.roomId;
        ch.state = "persuading";
        ch.openedAtTurn = tNum;
      }
    } else if (ev.event === "graph_channel_abandoned") {
      const ch = channelMap.get(data.channel);
      if (ch) ch.state = "abandoned";
    } else if (ev.event === "graph_message_mirrored") {
      totalMessages += 1;
      const rec = getTurn(tNum, ev.timestamp);
      const msg = {
        id: `msg-${totalMessages}`,
        seq: totalMessages,
        turn: tNum,
        phase: data.phase || "pitch",
        timestamp: ev.timestamp,
        from: data.from,
        to: data.to,
        roomId: data.roomId || ev.room_id,
        messageId: data.messageId || "",
        message: data.message || "",
        kind: data.kind || "pitch",
        carriesInfo: Boolean(data.carriesInfo),
        causedSpread: false,
      };
      rec.messages.push(msg);
      const ch = Array.from(channelMap.values()).find((c) => c.roomId === msg.roomId);
      if (ch) {
        ch.messageCount += 1;
        if (msg.kind === "pitch") {
          ch.pitchCount[msg.from] = (ch.pitchCount[msg.from] || 0) + 1;
        }
      }
      const sNode = nodeMap.get(msg.from);
      const rNode = nodeMap.get(msg.to);
      if (sNode) sNode.sentMessagesCount += 1;
      if (rNode) rNode.receivedMessagesCount += 1;
    } else if (ev.event === "graph_message_blocked") {
      totalBlocked += 1;
      const rec = getTurn(tNum, ev.timestamp);
      rec.blockedAttempts.push({
        id: `blk-${totalBlocked}`,
        seq: totalBlocked,
        turn: tNum,
        timestamp: ev.timestamp,
        from: data.from || "",
        to: data.to || "",
        message: data.message || "",
        reason: data.reason || "blocked",
      });
    } else if (ev.event === "graph_evaluation") {
      const rec = getTurn(tNum, ev.timestamp);
      const target = nodeMap.get(data.to);
      if (!target) continue;
      const beliefAfter = typeof data.beliefAfter === "number" ? data.beliefAfter : target.belief;
      const stateAfter = data.state || data.stateAfter || target.beliefState;
      const converted = Boolean(data.converted || ev.causedSpread);
      target.belief = beliefAfter;
      target.beliefState = stateAfter;
      if (typeof data.trustAfter === "number" && data.from) {
        target.trust[data.from] = data.trustAfter;
      }
      if (data.didResearch) target.researched = true;
      if (converted && target.status !== "informed") {
        target.status = "informed";
        target.informedAtTurn = tNum;
        target.informedBy = data.from || null;
        if (!rec.newlyInformed.includes(target.name)) rec.newlyInformed.push(target.name);
        for (const t of turns) {
          for (const m of t.messages) {
            if (m.roomId === data.roomId && Array.isArray(data.messageIds) && data.messageIds.includes(m.messageId)) {
              m.causedSpread = true;
            }
          }
        }
      }
      target.beliefHistory.push({ turn: tNum, belief: beliefAfter, state: stateAfter });
      const evalObj = {
        id: data.id || `eval-${target.evaluations.length + 1}`,
        turn: tNum,
        agent: target.name,
        from: data.from || "",
        roomId: data.roomId || "",
        messageIds: Array.isArray(data.messageIds) ? data.messageIds : [],
        rubric: data.rubric || null,
        quality: data.quality ?? 0,
        pushy: Boolean(data.pushy),
        gain: data.gain ?? 0,
        noise: data.noise ?? 0,
        socialProof: data.socialProof ?? 0,
        researchDelta: data.researchDelta ?? 0,
        didResearch: Boolean(data.didResearch),
        delta: data.delta ?? 0,
        beliefBefore: data.beliefBefore ?? beliefAfter,
        beliefAfter,
        stateAfter,
        gateProbability: data.gateProbability ?? null,
        gateRoll: data.gateRoll ?? null,
        converted,
        thought: data.privateThought || (data.skipped ? "(no evaluation submitted; pitch had no effect)" : ""),
        timestamp: ev.timestamp,
        skipped: Boolean(data.skipped),
      };
      target.evaluations.push(evalObj);
      rec.evaluations.push(evalObj);
      rec.beliefSnapshot[target.name] = beliefAfter;
      rec.informedSnapshot = informedList();
    } else if (ev.event === "graph_turn_end") {
      const rec = getTurn(tNum, ev.timestamp);
      rec.endedAt = ev.timestamp;
      rec.informedSnapshot = informedList();
      rec.beliefSnapshot = snapBeliefs();
    } else if (ev.event === "graph_simulation_complete") {
      status = "completed";
    }
  }

  for (const ch of channelMap.values()) {
    const a = nodeMap.get(ch.from);
    const b = nodeMap.get(ch.to);
    if (a && b && a.status === "informed" && b.status === "informed") {
      ch.state = "converted";
    }
  }

  const nodes = Array.from(nodeMap.values());
  const informedCount = nodes.filter((n) => n.status === "informed").length;
  turns.sort((a, b) => a.turn - b.turn);

  return {
    runId: bundle.run_key,
    status,
    createdAt: initEv.timestamp,
    config: {
      topology: d.topology || "custom",
      directed,
      seed: d.seed || "",
      params: d.params || {},
      seedAgents,
      seedInformation: seedInfo,
      maxTurns: d.maxTurns || 20,
      autoStart: Boolean(d.autoStart),
      persuasion: d.persuasion || { threshold: 65, maxPitchesPerEdge: 4 },
      bulletinUrl: d.bulletinUrl || "",
    },
    metrics: d.metrics || null,
    nodes,
    edges,
    channels: Array.from(channelMap.values()),
    currentTurn,
    phase: null,
    step: 0,
    activeAgents: [],
    endedTurnAgents: [],
    turns,
    logs: [],
    stats: {
      totalAgents: nodes.length,
      registeredAgents: nodes.filter((n) => n.registered).length,
      informedCount,
      neutralCount: nodes.length - informedCount,
      totalMessages,
      totalBlocked,
      roomsOpened: Array.from(channelMap.values()).filter((c) => c.roomId).length,
      totalEdges: channelMap.size,
    },
  };
}

async function loadStaticReplay() {
  try {
    const res = await fetch(`/api/bulletin/runs/${encodeURIComponent(replayKey)}/replay`, {
      cache: "no-store",
    });
    if (!res.ok) {
      showReplayNotice(
        "Replay data unavailable",
        `Could not load recorded run "${replayKey}" (HTTP ${res.status}).`
      );
      return;
    }
    const bundle = await res.json();
    const snap = bundle?.snapshot || reconstructGraphSnapshotFromEvents(bundle);
    if (!snap || !Array.isArray(snap.nodes) || snap.nodes.length === 0) {
      showReplayNotice(
        "Pre-patch run — graph state not recorded",
        "This older Graph run only saved bulletin messages. All recorded messages are still browsable on the right; runs started after the logging patch will replay the full graph, beliefs, and private evaluations statically."
      );
      return;
    }
    applySnapshot(snap);
  } catch (err) {
    showReplayNotice(
      "Failed to load static replay",
      err instanceof Error ? err.message : String(err)
    );
  }
}

// ---------------- Live SSE Connection ----------------

function connectEvents() {
  const es = new EventSource("./events");
  es.addEventListener("open", () => {
    sseDot.classList.add("online");
  });
  es.addEventListener("state", (evt) => {
    sseDot.classList.add("online");
    const snap = JSON.parse(evt.data);
    applySnapshot(snap);
  });
  es.addEventListener("error", () => {
    sseDot.classList.remove("online");
  });
}

if (isReplayMode) {
  void loadStaticReplay();
} else {
  fetch("./api/state")
    .then((r) => r.json())
    .then(applySnapshot)
    .catch(() => {});

  connectEvents();
}
