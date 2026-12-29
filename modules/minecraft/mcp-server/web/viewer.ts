import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { io } from "socket.io-client";

// prismarine-viewer's Entity module expects global THREE to be set.
(globalThis as unknown as Record<string, unknown>).THREE = THREE;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Viewer } = require("prismarine-viewer/viewer") as {
  Viewer: new (renderer: THREE.WebGLRenderer) => {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    entities: { entities: Record<number, THREE.Object3D> };
    world: {
      resetWorld(): void;
      addColumn(x: number, z: number, chunk: string): void;
      removeColumn(x: number, z: number): void;
      setSectionDirty(pos: { x: number; y: number; z: number }, value?: boolean): void;
      sectionMeshs: Record<string, THREE.Mesh>;
    };
    playerHeight: number;
    setVersion(version: string): boolean;
    resetAll(): void;
    listen(emitter: unknown): void;
    update(): void;
  };
};

type LayoutMode = "split" | "fpv" | "third";
type ThirdCameraMode = "follow" | "orbit";

interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

interface ViewerBotSummary {
  bot_name: string;
  entity_id: number | null;
  mc_version: string;
  render_version: string;
  remapped: boolean;
}

interface ViewerStatusPayload {
  state: "waiting_for_bot" | "attached" | "bot_not_found" | "bot_disconnected";
  bot_name: string | null;
  bot_entity_id: number | null;
  mc_version: string | null;
  render_version: string | null;
  remapped: boolean;
  view_distance: number;
  available_bots: string[];
}

function computeBasePath(pathname: string): string {
  const viewerMatch = pathname.match(/^(.*)\/viewer(?:\/[^/]*)?\/?$/);
  if (!viewerMatch) return "";
  return viewerMatch[1].replace(/\/+$/, "");
}

function parseLayout(raw: string | null): LayoutMode {
  if (raw === "fpv" || raw === "third" || raw === "split") return raw;
  return "split";
}

function parseCameraMode(raw: string | null): ThirdCameraMode {
  return raw === "orbit" ? "orbit" : "follow";
}

function parseBotFromPath(pathname: string): string | null {
  const match = pathname.match(/\/viewer\/([^/]+)\/?$/);
  if (!match) return null;
  const segment = decodeURIComponent(match[1]);
  if (!segment || segment.includes(".")) return null;
  return segment;
}

const params = new URLSearchParams(window.location.search);
const basePath = computeBasePath(window.location.pathname);

let layout: LayoutMode = parseLayout(params.get("layout"));
let cameraMode: ThirdCameraMode = parseCameraMode(params.get("camera"));
let requestedBot: string | null =
  params.get("bot")?.trim() || parseBotFromPath(window.location.pathname) || null;
const viewDistanceParam = params.get("viewDistance");
const embedMode = params.get("embed") === "1" || params.get("embed") === "true";

if (embedMode) {
  document.body.classList.add("embed");
}

const stageEl = document.getElementById("canvas-stage") as HTMLDivElement;
const canvasEl = document.getElementById("viewer-canvas") as HTMLCanvasElement;
const statusDotEl = document.getElementById("status-dot") as HTMLSpanElement;
const statusTextEl = document.getElementById("status-text") as HTMLSpanElement;
const versionBadgeEl = document.getElementById("version-badge") as HTMLSpanElement;
const botSelectEl = document.getElementById("bot-select") as HTMLSelectElement;
const labelFpvEl = document.getElementById("label-fpv") as HTMLDivElement;
const labelThirdEl = document.getElementById("label-third") as HTMLDivElement;
const dividerEl = document.getElementById("vp-divider") as HTMLDivElement;
const coordsHudEl = document.getElementById("coords-hud") as HTMLDivElement;
const overlayEl = document.getElementById("standby-overlay") as HTMLDivElement;
const overlayTitleEl = document.getElementById("overlay-title") as HTMLDivElement;
const overlaySubEl = document.getElementById("overlay-sub") as HTMLDivElement;

const layoutButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("button[data-layout]")
);
const cameraButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("button[data-camera]")
);

const renderer = new THREE.WebGLRenderer({
  canvas: canvasEl,
  antialias: false,
  preserveDrawingBuffer: true,
});
renderer.autoClear = false;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

const viewer = new Viewer(renderer);

// Stock prismarine-viewer only marks y=0..240 dirty. Extend addColumn/removeColumn
// to cover negative-Y sections (-64..-16) and top sections (256..304) so 1.18+
// superflat and surface builds at y=-60 render and unload cleanly.
const EXTRA_DIRTY_Y = [-64, -48, -32, -16, 256, 272, 288, 304];
const origAddColumn = viewer.world.addColumn.bind(viewer.world);
viewer.world.addColumn = (x: number, z: number, chunk: string) => {
  origAddColumn(x, z, chunk);
  for (const y of EXTRA_DIRTY_Y) {
    viewer.world.setSectionDirty({ x, y, z });
    viewer.world.setSectionDirty({ x: x - 16, y, z });
    viewer.world.setSectionDirty({ x: x + 16, y, z });
    viewer.world.setSectionDirty({ x, y, z: z - 16 });
    viewer.world.setSectionDirty({ x, y, z: z + 16 });
  }
};
const origRemoveColumn = viewer.world.removeColumn.bind(viewer.world);
viewer.world.removeColumn = (x: number, z: number) => {
  origRemoveColumn(x, z);
  for (const y of EXTRA_DIRTY_Y) {
    viewer.world.setSectionDirty({ x, y, z }, false);
    const key = `${x},${y},${z}`;
    const mesh = viewer.world.sectionMeshs[key];
    if (mesh) {
      viewer.scene.remove(mesh);
      mesh.geometry?.dispose?.();
      delete viewer.world.sectionMeshs[key];
    }
  }
};
const fpvCamera = viewer.camera;
const thirdCamera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000);
const orbitControls = new OrbitControls(thirdCamera, canvasEl);
orbitControls.enableDamping = true;
orbitControls.dampingFactor = 0.08;
orbitControls.enabled = cameraMode === "orbit";

let botEntityId: number | null = null;
let targetBotPos = new THREE.Vector3(0, 64, 0);
let smoothBotPos = new THREE.Vector3(0, 64, 0);
let targetYaw = 0;
let targetPitch = 0;
let hasPose = false;
let orbitInitialized = false;
let viewerReady = false;
let attachedState: ViewerStatusPayload["state"] = "waiting_for_bot";
let attachedBotName: string | null = null;
let attachedAtMs = 0;
let lastCapturedAt = 0;
let captureRequested = false;

function emitPovSnapshot(botName: string): void {
  if (!botName || window.parent === window) return;
  try {
    const dataUrl = canvasEl.toDataURL("image/jpeg", 0.84);
    if (!dataUrl || !dataUrl.startsWith("data:image/jpeg;base64,")) return;
    window.parent.postMessage(
      {
        type: "viewer_pov_snapshot",
        botName,
        dataUrl,
        layout,
        camera: cameraMode,
        position: {
          x: Math.round(smoothBotPos.x * 10) / 10,
          y: Math.round(smoothBotPos.y * 10) / 10,
          z: Math.round(smoothBotPos.z * 10) / 10,
        },
        capturedAt: new Date().toISOString(),
      },
      "*"
    );
    lastCapturedAt = Date.now();
  } catch {
    // Ignore transient WebGL readback failures
  }
}

function syncToolbarUI(): void {
  for (const btn of layoutButtons) {
    btn.classList.toggle("active", btn.dataset.layout === layout);
  }
  for (const btn of cameraButtons) {
    btn.classList.toggle("active", btn.dataset.camera === cameraMode);
  }
  orbitControls.enabled = cameraMode === "orbit" && layout !== "fpv";

  if (layout === "split") {
    labelFpvEl.classList.remove("hidden");
    labelFpvEl.style.left = "10px";
    labelThirdEl.classList.remove("hidden");
    labelThirdEl.style.left = "calc(50% + 10px)";
    dividerEl.classList.remove("hidden");
  } else if (layout === "fpv") {
    labelFpvEl.classList.remove("hidden");
    labelFpvEl.style.left = "10px";
    labelThirdEl.classList.add("hidden");
    dividerEl.classList.add("hidden");
  } else {
    labelFpvEl.classList.add("hidden");
    labelThirdEl.classList.remove("hidden");
    labelThirdEl.style.left = "10px";
    dividerEl.classList.add("hidden");
  }
  labelThirdEl.textContent =
    cameraMode === "orbit" ? "3rd Person · Orbit" : "3rd Person · Follow";
}

function updateRendererSize(): void {
  const rect = stageEl.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  renderer.setSize(width, height, false);
}

const resizeObserver = new ResizeObserver(() => {
  updateRendererSize();
});
resizeObserver.observe(stageEl);
updateRendererSize();
syncToolbarUI();

function populateBotSelect(bots: ViewerBotSummary[]): void {
  const currentValue = requestedBot ?? "";
  const existingOptions = Array.from(botSelectEl.options).map((o) => o.value);
  const nextValues = ["", ...bots.map((b) => b.bot_name)];
  if (
    existingOptions.length !== nextValues.length ||
    existingOptions.some((val, i) => val !== nextValues[i])
  ) {
    botSelectEl.innerHTML = "";
    const autoOpt = document.createElement("option");
    autoOpt.value = "";
    autoOpt.textContent =
      bots.length > 0 ? `Auto (${bots[0].bot_name})` : "Auto (first active)";
    botSelectEl.appendChild(autoOpt);
    for (const bot of bots) {
      const opt = document.createElement("option");
      opt.value = bot.bot_name;
      opt.textContent = `${bot.bot_name} (${bot.mc_version})`;
      botSelectEl.appendChild(opt);
    }
  }
  if (nextValues.includes(currentValue)) {
    botSelectEl.value = currentValue;
  }
}

function updateStatusUI(status: ViewerStatusPayload): void {
  const prevState = attachedState;
  const prevBot = attachedBotName;

  // Before clearing state on disconnect, grab one last frame from the preserved WebGL buffer
  if (
    prevState === "attached" &&
    status.state !== "attached" &&
    prevBot &&
    viewerReady &&
    hasPose &&
    Object.keys(viewer.world.sectionMeshs).length > 0
  ) {
    emitPovSnapshot(prevBot);
  }

  attachedState = status.state;
  attachedBotName = status.state === "attached" ? status.bot_name : null;
  if (status.state === "attached" && prevState !== "attached") {
    attachedAtMs = Date.now();
    lastCapturedAt = 0;
  }
  botEntityId = status.bot_entity_id;

  const isLive = status.state === "attached";
  statusDotEl.classList.toggle("live", isLive);

  if (isLive && status.bot_name) {
    statusTextEl.textContent = `Live: ${status.bot_name}`;
    versionBadgeEl.textContent = status.remapped
      ? `MC ${status.mc_version} -> ${status.render_version} remapped`
      : `MC ${status.mc_version}`;
    overlayEl.classList.add("hidden");
  } else {
    versionBadgeEl.textContent = "";
    overlayEl.classList.remove("hidden");
    if (status.state === "bot_not_found") {
      statusTextEl.textContent = `Waiting: ${status.bot_name ?? "bot"} offline`;
      overlayTitleEl.textContent = `Bot "${status.bot_name}" is not connected`;
      overlaySubEl.textContent =
        status.available_bots.length > 0
          ? `Connected bots: ${status.available_bots.join(", ")}. Select one above or spawn "${status.bot_name}".`
          : "Spawn the bot via the Minecraft MCP server and this viewer will attach automatically.";
    } else if (status.state === "bot_disconnected") {
      statusTextEl.textContent = "Bot disconnected";
      overlayTitleEl.textContent = `Bot "${status.bot_name ?? ""}" disconnected`;
      overlaySubEl.textContent =
        "Waiting for reconnect or another bot to spawn...";
    } else {
      statusTextEl.textContent = "Standby (no bots)";
      overlayTitleEl.textContent = "Waiting for a Mineflayer bot...";
      overlaySubEl.textContent =
        "Spawn a bot via the Minecraft MCP server and the live dual-camera feed will attach automatically.";
    }
  }
}

const socketQuery: Record<string, string> = {};
if (requestedBot) socketQuery.bot = requestedBot;
if (viewDistanceParam) socketQuery.viewDistance = viewDistanceParam;

const socket = io({
  path: `${basePath}/socket.io`,
  query: socketQuery,
  transports: ["websocket", "polling"],
});

viewer.listen(socket);

socket.on("connect", () => {
  if (attachedState !== "attached") {
    statusTextEl.textContent = "Connected — waiting for bot";
  }
});

socket.on("disconnect", () => {
  statusDotEl.classList.remove("live");
  statusTextEl.textContent = "Reconnecting...";
});

socket.on("connect_error", (err: Error) => {
  statusDotEl.classList.remove("live");
  statusTextEl.textContent = "Viewer connection error";
  if (attachedState !== "attached") {
    overlayEl.classList.remove("hidden");
    overlayTitleEl.textContent = "Cannot connect to Minecraft viewer feed";
    overlaySubEl.textContent =
      err?.message || "Failed to connect to viewer Socket.IO endpoint.";
  }
});

socket.on("bots_updated", (payload: { bots: ViewerBotSummary[] }) => {
  populateBotSelect(payload.bots ?? []);
});

socket.on("viewer_status", (status: ViewerStatusPayload) => {
  updateStatusUI(status);
  if (status.state !== "attached") {
    hasPose = false;
    orbitInitialized = false;
    viewerReady = false;
    coordsHudEl.textContent = "";
  }
});

socket.on("version", (version: string) => {
  viewer.resetAll();
  viewerReady = viewer.setVersion(version);
  orbitInitialized = false;
});

socket.on(
  "position",
  (pkt: { pos: Vec3Like; yaw?: number; pitch?: number }) => {
    targetBotPos.set(pkt.pos.x, pkt.pos.y, pkt.pos.z);
    if (!hasPose) {
      smoothBotPos.copy(targetBotPos);
      hasPose = true;
    }
    if (typeof pkt.yaw === "number") targetYaw = pkt.yaw;
    if (typeof pkt.pitch === "number") targetPitch = pkt.pitch;

    coordsHudEl.textContent = `${pkt.pos.x.toFixed(1)}, ${pkt.pos.y.toFixed(1)}, ${pkt.pos.z.toFixed(1)}`;
  }
);

botSelectEl.addEventListener("change", () => {
  requestedBot = botSelectEl.value || null;
  viewer.resetAll();
  hasPose = false;
  orbitInitialized = false;
  socket.emit("select_bot", { bot_name: requestedBot });
});

for (const btn of layoutButtons) {
  btn.addEventListener("click", () => {
    const next = btn.dataset.layout;
    if (next === "split" || next === "fpv" || next === "third") {
      layout = next;
      syncToolbarUI();
    }
  });
}

for (const btn of cameraButtons) {
  btn.addEventListener("click", () => {
    const next = btn.dataset.camera;
    if (next === "follow" || next === "orbit") {
      cameraMode = next;
      if (cameraMode === "orbit" && hasPose) {
        orbitControls.target.set(targetBotPos.x, targetBotPos.y + 1.2, targetBotPos.z);
        thirdCamera.position.set(
          targetBotPos.x + Math.sin(targetYaw) * 6,
          targetBotPos.y + 4,
          targetBotPos.z + Math.cos(targetYaw) * 6
        );
        orbitControls.update();
        orbitInitialized = true;
      }
      syncToolbarUI();
    }
  });
}

window.addEventListener("message", (event: MessageEvent) => {
  const data = event.data as
    | { type?: string; layout?: string; camera?: string }
    | null
    | undefined;
  if (!data) return;
  if (data.type === "viewer_capture_snapshot") {
    captureRequested = true;
    return;
  }
  if (data.type !== "viewer_control") return;

  let changed = false;
  if (data.layout === "split" || data.layout === "fpv" || data.layout === "third") {
    if (layout !== data.layout) {
      layout = data.layout;
      changed = true;
    }
  }
  if (data.camera === "follow" || data.camera === "orbit") {
    if (cameraMode !== data.camera) {
      cameraMode = data.camera;
      if (cameraMode === "orbit" && hasPose) {
        orbitControls.target.set(targetBotPos.x, targetBotPos.y + 1.2, targetBotPos.z);
        thirdCamera.position.set(
          targetBotPos.x + Math.sin(targetYaw) * 6,
          targetBotPos.y + 4,
          targetBotPos.z + Math.cos(targetYaw) * 6
        );
        orbitControls.update();
        orbitInitialized = true;
      }
      changed = true;
    }
  }
  if (changed) {
    syncToolbarUI();
  }
});

// Keep cameras synced with pose and render 1 or 2 viewports per frame.
function animate(): void {
  requestAnimationFrame(animate);
  viewer.update();

  if (hasPose) {
    smoothBotPos.lerp(targetBotPos, 0.35);
    fpvCamera.position.set(
      smoothBotPos.x,
      smoothBotPos.y + 1.62,
      smoothBotPos.z
    );
    fpvCamera.rotation.set(targetPitch, targetYaw, 0, "ZYX");

    if (cameraMode === "follow") {
      // Mineflayer yaw=0 faces -Z; position behind bot along +sin(yaw), +cos(yaw).
      const distance = 5.2;
      const heightOffset = 3.2;
      const desiredX = smoothBotPos.x + Math.sin(targetYaw) * distance;
      const desiredY = smoothBotPos.y + heightOffset;
      const desiredZ = smoothBotPos.z + Math.cos(targetYaw) * distance;
      thirdCamera.position.lerp(
        new THREE.Vector3(desiredX, desiredY, desiredZ),
        0.18
      );
      thirdCamera.lookAt(smoothBotPos.x, smoothBotPos.y + 1.2, smoothBotPos.z);
    } else {
      if (!orbitInitialized) {
        orbitControls.target.set(smoothBotPos.x, smoothBotPos.y + 1.2, smoothBotPos.z);
        thirdCamera.position.set(
          smoothBotPos.x + Math.sin(targetYaw) * 6,
          smoothBotPos.y + 4,
          smoothBotPos.z + Math.cos(targetYaw) * 6
        );
        orbitInitialized = true;
      }
      orbitControls.update();
    }
  }

  const size = renderer.getSize(new THREE.Vector2());
  const width = Math.max(1, size.x);
  const height = Math.max(1, size.y);

  renderer.setScissorTest(false);
  renderer.clear();

  if (!viewerReady) return;

  const botMesh =
    botEntityId !== null ? viewer.entities.entities[botEntityId] : undefined;

  renderer.setScissorTest(true);

  if (layout === "split") {
    const halfWidth = Math.floor(width / 2);

    // Pass 1: FPV (left half) — hide own bot mesh so head doesn't clip lens.
    if (botMesh) botMesh.visible = false;
    fpvCamera.aspect = halfWidth / height;
    fpvCamera.updateProjectionMatrix();
    renderer.setViewport(0, 0, halfWidth, height);
    renderer.setScissor(0, 0, halfWidth, height);
    renderer.render(viewer.scene, fpvCamera);

    // Pass 2: 3rd-person (right half) — show own bot mesh.
    if (botMesh) botMesh.visible = true;
    const rightWidth = Math.max(1, width - halfWidth);
    thirdCamera.aspect = rightWidth / height;
    thirdCamera.updateProjectionMatrix();
    renderer.setViewport(halfWidth, 0, rightWidth, height);
    renderer.setScissor(halfWidth, 0, rightWidth, height);
    renderer.render(viewer.scene, thirdCamera);
  } else if (layout === "fpv") {
    if (botMesh) botMesh.visible = false;
    fpvCamera.aspect = width / height;
    fpvCamera.updateProjectionMatrix();
    renderer.setViewport(0, 0, width, height);
    renderer.setScissor(0, 0, width, height);
    renderer.render(viewer.scene, fpvCamera);
  } else {
    if (botMesh) botMesh.visible = true;
    thirdCamera.aspect = width / height;
    thirdCamera.updateProjectionMatrix();
    renderer.setViewport(0, 0, width, height);
    renderer.setScissor(0, 0, width, height);
    renderer.render(viewer.scene, thirdCamera);
  }

  renderer.setScissorTest(false);

  if (
    attachedState === "attached" &&
    attachedBotName &&
    hasPose &&
    window.parent !== window &&
    Object.keys(viewer.world.sectionMeshs).length > 0
  ) {
    const now = Date.now();
    const firstDue = lastCapturedAt === 0 && now - attachedAtMs >= 2500;
    const periodicDue = lastCapturedAt > 0 && now - lastCapturedAt >= 8000;
    if (captureRequested || firstDue || periodicDue) {
      captureRequested = false;
      emitPovSnapshot(attachedBotName);
    }
  }
}

animate();
