# TODO: Minecraft Remote Viewer — Portal UI Integration

The live remote-viewer **backend & standalone dual-camera WebGL client** are now implemented inside `modules/minecraft/mcp-server/`. The **Unified Swarm Bulletin Portal (`portal/`) has NOT been modified yet** — this document gives you the exact API contract and minimal remaining steps to mount the live FPV + 3rd-person feed into the portal website.

---

## 1. What Is Already Implemented (`modules/minecraft/mcp-server/`)

- **Live WebGL stream (30–60 FPS, zero PNGs saved to disk):** Uses `prismarine-viewer/viewer` + Socket.IO + Three.js (`0.128.0`) directly in the browser — no Playwright/Puppeteer/headless Chromium and no `node-canvas-webgl` native build issues on macOS `arm64`.
- **Dual-viewport rendering (`web/viewer.ts` + `web/viewer.html`):** Single `THREE.Scene` and Web Worker mesher rendered via `renderer.setViewport` + `renderer.setScissor`:
  - **FPV (left / `"fpv"`):** Locked to bot eye height (`+1.62`), yaw & pitch; hides the bot's own entity mesh so its head doesn't clip the camera.
  - **3rd Person (right / `"third"`):** Shows the bot's own 3D player model plus teammates and builds. Supports **`follow`** (angled behind & above bot) and **`orbit`** (interactive drag/zoom `OrbitControls`).
- **Minecraft `1.21.6 → 1.21.4` block-state remapper (`src/viewer-remap.ts`):**
  - Stock `prismarine-viewer@1.33.0` supports up through `1.21.4`. Because `1.21.5`/`1.21.6` shifted 8,707 block state IDs (starting at ID `2051`), unremapped chunks render `white_wool` as `light_blue_wool`, `red_wool` as `moving_piston`, `crafting_table` as `farmland`, and `torch` as `wall_torch`.
  - `viewer-remap.ts` builds a cached `Uint32Array` lookup table by matching `(block.name, properties)` via `prismarine-block` and remaps every `single`, `indirect`, and `direct` chunk section plus live `blockUpdate` events before emitting over Socket.IO.
  - The 10 blocks added in `1.21.5`/`1.21.6` map to close `1.21.4` stand-ins (`bush` / `short_dry_grass` / `tall_dry_grass` → `short_grass`, `wildflowers` / `cactus_flower` → `pink_petals`, `leaf_litter` → `oak_leaves`, `firefly_bush` → `sweet_berry_bush`, `dried_ghast` → `bone_block`, `test_block` / `test_instance_block` → `structure_block`).
- **Multi-bot streaming (`src/viewer-manager.ts` + `src/bot-manager.ts` hooks):** Supports switching bots live, auto-attaching when a bot spawns (standby state when zero bots are connected), and strict listener cleanup on bot switch, disconnect, or socket close.
- **New MCP tool (`src/tools.ts`):** `get_viewer_info` (read-only) returns live status, direct & portal URLs, and the Socket.IO contract.
- **Build integration (`package.json` + `scripts/build-viewer.mjs`):** `npm run build` compiles backend TypeScript (`tsc`) and bundles the browser client via `esbuild` into `dist/public/viewer.js` and `dist/public/viewer.html`.

### Files Added / Updated
- `modules/minecraft/mcp-server/src/viewer-remap.ts` *(new)*
- `modules/minecraft/mcp-server/src/viewer-manager.ts` *(new)*
- `modules/minecraft/mcp-server/src/bot-manager.ts` *(added `onBotSpawn`, `onBotDisconnect`, `getAllBotEntries`, plus `entityId`/`yaw`/`pitch` in `listBots()`)*
- `modules/minecraft/mcp-server/src/config.ts` *(added `VIEWER_ENABLED`, `VIEWER_VIEW_DISTANCE`, `PORTAL_PUBLIC_URL`)*
- `modules/minecraft/mcp-server/src/tools.ts` *(registered `get_viewer_info`)*
- `modules/minecraft/mcp-server/src/index.ts` *(Express wrapped in `http.createServer`, mounted Socket.IO, `/viewer`, `/api/viewer/status`, extended `/health`)*
- `modules/minecraft/mcp-server/web/viewer.html`, `web/viewer.ts`, `web/canvas-shim.js` *(new)*
- `modules/minecraft/mcp-server/scripts/build-viewer.mjs` *(new)*

### Environment Variables (optional, in `modules/minecraft/mcp-server/.env`)
```env
VIEWER_ENABLED=true
VIEWER_VIEW_DISTANCE=5        # clamped 2..8
PORTAL_PUBLIC_URL=http://127.0.0.1:3003
```

---

## 2. Live Feed API Contract

### A. REST & Viewer Page Endpoints (`:3001` direct, `/apps/minecraft/...` via portal proxy)

| Method & Path (direct) | Via Portal Proxy (`:3003`) | Description |
| :--- | :--- | :--- |
| `GET /health` | `GET /apps/minecraft/health` | Existing health check, now includes `viewer` summary object. |
| `GET /api/viewer/status` | `GET /apps/minecraft/api/viewer/status` | Viewer status, `supportedVersions`, `connectedClients`, `activeStreams`, `socketioPath`, `portalSocketioPath`, `bots[]` (each with `bot_name`, `entity_id`, `mc_version`, `render_version`, `remapped`, `position`, `yaw`, `pitch`, `gameMode`, `busyAction`). |
| `GET /viewer` or `GET /viewer/` | `GET /apps/minecraft/viewer/` | Standalone dual-viewport WebGL feed HTML page (proxy-safe `<base>` handling). |
| `GET /viewer/:botName` | `GET /apps/minecraft/viewer/:botName` | Same page pre-targeted at a specific bot username. |

#### Query Parameters for `/viewer/`
| Param | Values | Default | Notes |
| :--- | :--- | :--- | :--- |
| `bot` | `<bot_name>` | *(first active bot)* | If offline, shows standby UI and auto-attaches on spawn. |
| `layout` | `split` \| `fpv` \| `third` | `split` | `split` renders FPV (left) and 3rd-person (right) side-by-side. |
| `camera` | `follow` \| `orbit` | `follow` | 3rd-person camera mode. |
| `embed` | `1` \| `true` | `0` | Hides the built-in toolbar for clean iframe embedding inside the Portal. |
| `viewDistance` | `2`–`8` | `5` | Chunk radius around the watched bot. |

**Example iframe URLs for the Portal:**
```
/apps/minecraft/viewer/?layout=split&camera=follow&embed=1
/apps/minecraft/viewer/?bot=mason&layout=split&camera=follow&embed=1
/apps/minecraft/viewer/?bot=mason&layout=fpv&embed=1
/apps/minecraft/viewer/?bot=mason&layout=third&camera=orbit&embed=1
```

### B. Socket.IO Live Feed Protocol (if building a custom UI instead of iframe)

- **Direct path:** `http://127.0.0.1:3001`, Socket.IO `path: "/socket.io"`
- **Portal proxy path:** `http://127.0.0.1:3003`, Socket.IO `path: "/apps/minecraft/socket.io"`
- **Handshake query params:** `{ bot?: string, viewDistance?: number }`

| Direction | Event | Payload |
| :--- | :--- | :--- |
| Client → Server | `select_bot` | `{ bot_name: string \| null, view_distance?: number }` |
| Server → Client | `bots_updated` | `{ bots: ViewerBotSummary[] }` |
| Server → Client | `viewer_status` | `{ state: "waiting_for_bot" \| "attached" \| "bot_not_found" \| "bot_disconnected", bot_name, bot_entity_id, mc_version, render_version, remapped, view_distance, available_bots }` |
| Server → Client | `version` | `string` (e.g. `"1.21.4"`, already resolved for `prismarine-viewer`) |
| Server → Client | `position` | `{ pos: { x, y, z }, yaw: number, pitch: number, addMesh: true }` (~30 Hz throttled) |
| Server → Client | `loadChunk` | `{ x: number, z: number, chunk: string }` (`x`/`z` in world block coords multiples of 16; remapped JSON if needed) |
| Server → Client | `unloadChunk` | `{ x: number, z: number }` |
| Server → Client | `blockUpdate` | `{ pos: { x, y, z }, stateId: number }` (remapped if needed) |
| Server → Client | `entity` | `{ id, name, pos, width, height, username, yaw, pitch }` or `{ id, delete: true }` (explicitly includes the watched bot's own entity so 3rd-person view renders it) |

### C. MCP Tool
- **`get_viewer_info({ bot_name? })`** — returns viewer status, direct & portal URLs, and Socket.IO protocol summary.

---

## 3. Remaining Portal UI Implementation Steps

### Step 1: Add `/apps/minecraft/` WebSocket Upgrade Proxy (`portal/server.mjs`)
`portal/server.mjs` already HTTP-proxies `/apps/minecraft/*` → `http://127.0.0.1:3001/*`, **but does not yet tunnel WebSocket upgrades** for Minecraft.

In `portal/server.mjs` inside `server.on("upgrade", ...)`, add the `/apps/minecraft/` branch right next to `/apps/karen/` and `/apps/graph/`:

```js
  if (parsed.pathname.startsWith("/apps/karen/")) {
    targetBase = UPSTREAMS.karen;
    targetPath = `${parsed.pathname.slice("/apps/karen".length) || "/"}${parsed.search}`;
  } else if (parsed.pathname.startsWith("/apps/graph/")) {
    targetBase = UPSTREAMS.graph;
    targetPath = `${parsed.pathname.slice("/apps/graph".length) || "/"}${parsed.search}`;
  } else if (parsed.pathname.startsWith("/apps/minecraft/")) {
    targetBase = UPSTREAMS.minecraft;
    targetPath = `${parsed.pathname.slice("/apps/minecraft".length) || "/"}${parsed.search}`;
  }
```

### Step 2: Embed the Viewer Persistently Without SSE Teardown
**Critical pitfall:** Currently `portal/public/components/minecraftPane.js` overwrites `container.innerHTML` on **every** bulletin SSE update. If you put the viewer `<iframe>` inside that overwritten block, every chat message will destroy and reload the 3D WebGL world!

Pick one of these two clean patterns:

- **Option A — Split Persistent Viewer Card + Live Roster/Transcript (`minecraftPane.js` + `roomView.js`)** *(Recommended)*
  - In `roomView.js`, preserve the mounted Minecraft pane DOM when `this.mountedRoomId === room.room_id && this.mountedModule === "minecraft"` (just like `karen` and `graph`).
  - Create the viewer `<iframe src="/apps/minecraft/viewer/?layout=split&camera=follow&embed=1">` **once** per room inside a persistent top container (`height: 360px–420px; width: 100%; border: 0; border-radius: 8px;`).
  - Update **only** the bot roster chips and transcript list sub-DOM nodes on SSE events.
  - Add lightweight Portal controls above the iframe (or simply omit `embed=1` to use the built-in toolbar!):
    - Bot selector (synced from `/apps/minecraft/api/viewer/status` or `bots` in `/apps/minecraft/health`)
    - Layout toggle: `Split` | `FPV` | `3rd Person`
    - Camera toggle: `Follow` | `Orbit`
    - "Open Fullscreen" link → `/apps/minecraft/viewer/?bot=<name>&layout=split`
  - Changing controls updates `iframe.src` only when the user actually clicks a control (never on SSE events).

- **Option B — Full-Pane Iframe (matching `karen` and `graph`)**
  - In `roomView.js`, treat `mod === "minecraft"` the same as `karen`/`graph` and mount `<iframe class="embed-frame" src="/apps/minecraft/viewer/"></iframe>` directly (shows built-in toolbar with bot selector, Split/FPV/3rd-person, Follow/Orbit).

### Step 3: Verification Checklist (Next Session)
1. Run `node scripts/launch.mjs all` and open `http://localhost:3003`.
2. Navigate to a Minecraft room:
   - Confirm no 404/CORS errors on `/apps/minecraft/socket.io` (WebSocket `101 Switching Protocols`), `/apps/minecraft/viewer/worker.js`, `/apps/minecraft/viewer/textures/1.21.4.png`, and `/apps/minecraft/viewer/blocksStates/1.21.4.json`.
   - With no bots spawned: verify the clean standby overlay appears.
   - Spawn a bot on Minecraft `1.21.6`: verify both **FPV** (left) and **3rd Person** (right) auto-attach and stream smoothly.
   - Check block colors/models (`white_wool`, `red_wool`, `crafting_table`, `torch`, `oak_planks`, terrain) to confirm the `1.21.6 → 1.21.4` remapper displays correct textures.
   - Post bulletin messages and confirm the 3D WebGL view does **not** flicker or reload on SSE updates.
   - Test switching `layout` (`Split` / `FPV` / `3rd Person`), `camera` (`Follow` / `Orbit`), switching between 2 bots, and disconnecting a bot.

### Known Stock `prismarine-viewer@1.33.0` Limitations
- `worker.js` is ~63 MB raw (gzipped/cached by browser after first load) because upstream `prismarine-viewer` bundles all MC versions' `minecraft-data`.
- `prismarine-viewer`'s `WorldRenderer` iterates chunk sections `y = 0..255` (surface/sky builds render cleanly; underground builds below `y = 0` are outside stock renderer bounds).
- Visuals render blocks, terrain, and 3D player/entity models cleanly for monitoring — no Minecraft shaders, particles, HUD, or held-item animations.
