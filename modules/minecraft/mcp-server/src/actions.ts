import minecraftData from "minecraft-data";
import type { Bot } from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { type BotManager, formatPosition } from "./bot-manager.js";
import { ToolError } from "./types.js";

const { Movements, goals } = pathfinderPkg;

const IGNORED_OBSERVE_BLOCKS = new Set(["air", "cave_air", "void_air", "bedrock"]);
const REPLACEABLE_BLOCKS = new Set([
  "air",
  "cave_air",
  "void_air",
  "water",
  "flowing_water",
  "short_grass",
  "grass",
  "tall_grass",
  "fern",
  "large_fern",
  "snow",
  "dead_bush",
]);

const CARDINAL_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [0, -1, 0], // prefer supporting block underneath first
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, 1, 0],
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function yawToFacing(yaw: number): "north" | "south" | "east" | "west" {
  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  if (Math.abs(dx) >= Math.abs(dz)) {
    return dx >= 0 ? "east" : "west";
  }
  return dz >= 0 ? "south" : "north";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeInventory(bot: Bot): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of bot.inventory.items()) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + item.count);
  }
  return Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}

function findInventoryItem(bot: Bot, requestedName: string) {
  const normalized = requestedName.trim().toLowerCase();
  const items = bot.inventory.items();
  const exact = items.find((item) => item.name.toLowerCase() === normalized);
  if (exact) return exact;

  const partialMatches = items.filter((item) => item.name.toLowerCase().includes(normalized));
  const uniqueNames = Array.from(new Set(partialMatches.map((i) => i.name)));
  if (uniqueNames.length === 1) {
    return partialMatches[0];
  }

  const inventorySummary = summarizeInventory(bot)
    .map((entry) => `${entry.name} x${entry.count}`)
    .join(", ");

  if (uniqueNames.length > 1) {
    throw new ToolError(
      `Ambiguous item "${requestedName}" matched multiple inventory items: ${uniqueNames.join(", ")}.`,
      `Specify the exact item name. Current inventory: ${inventorySummary || "empty"}.`
    );
  }

  throw new ToolError(
    `Item "${requestedName}" was not found in inventory.`,
    `Gather or craft "${requestedName}" first, or use an item you already have. Current inventory: ${inventorySummary || "empty"}.`
  );
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => void,
  timeoutMessage: string,
  hint: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          try {
            onTimeout();
          } catch {
            // Ignore cleanup errors on timeout.
          }
          reject(new ToolError(timeoutMessage, hint));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function gotoGoal(
  bot: Bot,
  goal: pathfinderPkg.goals.Goal,
  timeoutMs: number,
  allowDig: boolean
): Promise<void> {
  const movements = new Movements(bot);
  movements.canDig = allowDig;
  movements.allowSprinting = true;
  bot.pathfinder.setMovements(movements);

  const pos = formatPosition(bot.entity.position);
  try {
    await withTimeout(
      bot.pathfinder.goto(goal),
      timeoutMs,
      () => bot.pathfinder.stop(),
      `Pathfinding timed out after ${timeoutMs}ms from (${pos.x}, ${pos.y}, ${pos.z}).`,
      "Try a closer intermediate waypoint, a larger range (e.g., 2 or 3), or set allow_dig: true."
    );
  } catch (err) {
    if (err instanceof ToolError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new ToolError(
      `Pathfinding failed from (${pos.x}, ${pos.y}, ${pos.z}): ${message}`,
      "Choose an unobstructed target coordinate, increase range, or set allow_dig: true."
    );
  }
}

async function navigateWithinReach(bot: Bot, target: Vec3, maxReach = 4.2): Promise<void> {
  const eyePos = bot.entity.position.offset(0, 1.62, 0);
  if (eyePos.distanceTo(target.offset(0.5, 0.5, 0.5)) <= maxReach) {
    return;
  }
  await gotoGoal(bot, new goals.GoalNear(target.x, target.y, target.z, 3), 12000, false);
}

function isBotOverlappingCell(bot: Bot, cell: Vec3): boolean {
  const feet = bot.entity.position.floored();
  const head = feet.offset(0, 1, 0);
  return (
    (feet.x === cell.x && feet.y === cell.y && feet.z === cell.z) ||
    (head.x === cell.x && head.y === cell.y && head.z === cell.z)
  );
}

async function stepAsideFromCell(bot: Bot, cell: Vec3): Promise<void> {
  const candidates: ReadonlyArray<readonly [number, number]> = [
    [2, 0],
    [-2, 0],
    [0, 2],
    [0, -2],
    [2, 2],
    [-2, -2],
  ];

  for (const [dx, dz] of candidates) {
    const candidate = new Vec3(cell.x + dx, Math.floor(bot.entity.position.y), cell.z + dz);
    const feetBlock = bot.blockAt(candidate);
    const headBlock = bot.blockAt(candidate.offset(0, 1, 0));
    const groundBlock = bot.blockAt(candidate.offset(0, -1, 0));
    if (
      feetBlock &&
      headBlock &&
      groundBlock &&
      REPLACEABLE_BLOCKS.has(feetBlock.name) &&
      REPLACEABLE_BLOCKS.has(headBlock.name) &&
      !REPLACEABLE_BLOCKS.has(groundBlock.name)
    ) {
      await gotoGoal(bot, new goals.GoalBlock(candidate.x, candidate.y, candidate.z), 5000, false);
      if (!isBotOverlappingCell(bot, cell)) return;
    }
  }

  throw new ToolError(
    `Bot is standing inside target block (${cell.x}, ${cell.y}, ${cell.z}).`,
    "Move at least 2 blocks away with go_to before placing a block at that coordinate."
  );
}

async function placeSingleBlock(
  bot: Bot,
  rawX: number,
  rawY: number,
  rawZ: number,
  blockName: string
): Promise<{ status: "placed" | "already_placed"; actualBlock: string; position: { x: number; y: number; z: number } }> {
  const x = Math.floor(rawX);
  const y = Math.floor(rawY);
  const z = Math.floor(rawZ);
  const targetPos = new Vec3(x, y, z);

  const item = findInventoryItem(bot, blockName);
  const existing = bot.blockAt(targetPos);
  if (!existing) {
    throw new ToolError(
      `Target chunk at (${x}, ${y}, ${z}) is not loaded.`,
      "Move closer to the target coordinates with go_to and retry."
    );
  }

  if (existing.name === item.name || existing.name === blockName.trim().toLowerCase()) {
    return {
      status: "already_placed",
      actualBlock: existing.name,
      position: { x, y, z },
    };
  }

  if (!REPLACEABLE_BLOCKS.has(existing.name)) {
    throw new ToolError(
      `Cannot place "${item.name}" at (${x}, ${y}, ${z}): occupied by "${existing.name}".`,
      "Call dig_block at that coordinate first, or choose an empty coordinate."
    );
  }

  if (isBotOverlappingCell(bot, targetPos)) {
    await stepAsideFromCell(bot, targetPos);
  }

  let refBlock = null as ReturnType<Bot["blockAt"]>;
  let faceVector: Vec3 | null = null;
  for (const [dx, dy, dz] of CARDINAL_OFFSETS) {
    const neighborPos = targetPos.offset(dx, dy, dz);
    const neighbor = bot.blockAt(neighborPos);
    if (neighbor && !REPLACEABLE_BLOCKS.has(neighbor.name)) {
      refBlock = neighbor;
      faceVector = new Vec3(-dx, -dy, -dz);
      break;
    }
  }

  if (!refBlock || !faceVector) {
    throw new ToolError(
      `Cannot place floating block at (${x}, ${y}, ${z}): no adjacent solid block.`,
      "Place a supporting block underneath or adjacent to this coordinate first."
    );
  }

  await navigateWithinReach(bot, targetPos);
  if (isBotOverlappingCell(bot, targetPos)) {
    await stepAsideFromCell(bot, targetPos);
  }

  await bot.equip(item, "hand");
  await withTimeout(
    bot.placeBlock(refBlock, faceVector),
    5000,
    () => undefined,
    `Timed out placing "${item.name}" at (${x}, ${y}, ${z}).`,
    "Check that the target spot is unobstructed and within 4 blocks of the bot."
  );

  const updated = bot.blockAt(targetPos);
  return {
    status: "placed",
    actualBlock: updated?.name ?? item.name,
    position: { x, y, z },
  };
}

export async function observe(
  botManager: BotManager,
  args: { bot_name: string; radius?: number }
): Promise<Record<string, unknown>> {
  const entry = botManager.getBotEntry(args.bot_name);
  const bot = entry.bot;
  const radius = clamp(Math.floor(args.radius ?? 8), 2, 24);
  const pos = bot.entity.position;
  const blockPos = pos.floored();
  const blockBelow = bot.blockAt(blockPos.offset(0, -1, 0));

  const nearbyPlayers = Object.values(bot.players)
    .filter((p) => p.username !== bot.username && p.entity)
    .map((p) => ({
      username: p.username,
      position: formatPosition(p.entity!.position),
      distance: Math.round(p.entity!.position.distanceTo(pos) * 10) / 10,
    }))
    .sort((a, b) => a.distance - b.distance);

  const nearbyEntities = Object.values(bot.entities)
    .filter((e) => e !== bot.entity && e.type !== "player")
    .map((e) => ({
      name: e.name ?? e.displayName ?? "unknown",
      type: e.type,
      position: formatPosition(e.position),
      distance: Math.round(e.position.distanceTo(pos) * 10) / 10,
    }))
    .filter((e) => e.distance <= radius)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 15);

  const blockStats = new Map<
    string,
    { count: number; nearestDist: number; nearest: { x: number; y: number; z: number } }
  >();

  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -Math.min(radius, 8); dy <= Math.min(radius, 8); dy++) {
      for (let dz = -radius; dz <= radius; dz++) {
        const b = bot.blockAt(blockPos.offset(dx, dy, dz));
        if (!b || IGNORED_OBSERVE_BLOCKS.has(b.name)) continue;
        const distSq = dx * dx + dy * dy + dz * dz;
        const existing = blockStats.get(b.name);
        if (!existing) {
          blockStats.set(b.name, {
            count: 1,
            nearestDist: distSq,
            nearest: { x: b.position.x, y: b.position.y, z: b.position.z },
          });
        } else {
          existing.count += 1;
          if (distSq < existing.nearestDist) {
            existing.nearestDist = distSq;
            existing.nearest = { x: b.position.x, y: b.position.y, z: b.position.z };
          }
        }
      }
    }
  }

  const nearbyBlocks = Array.from(blockStats.entries())
    .map(([name, info]) => ({
      name,
      count: info.count,
      nearest: info.nearest,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);

  let targetBlock: { name: string; position: { x: number; y: number; z: number } } | null = null;
  try {
    const b = bot.blockAtCursor(5);
    if (b) {
      targetBlock = {
        name: b.name,
        position: { x: b.position.x, y: b.position.y, z: b.position.z },
      };
    }
  } catch {
    // Ignore cursor raycast error on unloaded chunks.
  }

  let targetEntity: {
    name: string;
    type: string;
    position: { x: number; y: number; z: number };
  } | null = null;
  try {
    const e = typeof bot.entityAtCursor === "function" ? bot.entityAtCursor(5) : null;
    if (e) {
      targetEntity = {
        name: e.username ?? e.name ?? e.displayName ?? "unknown",
        type: e.type,
        position: formatPosition(e.position),
      };
    }
  } catch {
    // Ignore entity cursor raycast error.
  }

  return {
    bot_name: entry.name,
    busyAction: entry.busyAction,
    position: formatPosition(pos),
    blockPosition: { x: blockPos.x, y: blockPos.y, z: blockPos.z },
    blockBelowFeet: blockBelow ? blockBelow.name : null,
    lookingAt: {
      yaw: Math.round(bot.entity.yaw * 100) / 100,
      pitch: Math.round(bot.entity.pitch * 100) / 100,
      facing: yawToFacing(bot.entity.yaw),
      targetBlock,
      targetEntity,
    },
    health: bot.health,
    food: bot.food,
    gameMode: bot.game.gameMode,
    timeOfDay: bot.time?.timeOfDay ?? null,
    isDay: bot.time?.isDay ?? null,
    heldItem: bot.heldItem ? { name: bot.heldItem.name, count: bot.heldItem.count } : null,
    inventory: summarizeInventory(bot),
    nearbyPlayers,
    nearbyEntities,
    nearbyBlocks,
  };
}

export async function goTo(
  botManager: BotManager,
  args: {
    bot_name: string;
    x: number;
    y?: number;
    z: number;
    range?: number;
    timeout_ms?: number;
    allow_dig?: boolean;
  }
): Promise<Record<string, unknown>> {
  return botManager.withActionLock(args.bot_name, "go_to", async (entry) => {
    const range = clamp(args.range ?? 1, 0, 10);
    const timeoutMs = clamp(args.timeout_ms ?? 20000, 1000, 60000);
    const allowDig = args.allow_dig ?? false;

    const goal =
      args.y !== undefined
        ? new goals.GoalNear(args.x, args.y, args.z, range)
        : new goals.GoalNearXZ(args.x, args.z, range);

    await gotoGoal(entry.bot, goal, timeoutMs, allowDig);
    const pos = entry.bot.entity.position;
    const targetVec = new Vec3(args.x, args.y ?? pos.y, args.z);

    return {
      bot_name: entry.name,
      arrived: true,
      position: formatPosition(pos),
      distanceToTarget: Math.round(pos.distanceTo(targetVec) * 10) / 10,
    };
  });
}

export async function equipItem(
  botManager: BotManager,
  args: {
    bot_name: string;
    item_name: string;
    destination?: "hand" | "head" | "torso" | "legs" | "feet" | "off-hand";
  }
): Promise<Record<string, unknown>> {
  return botManager.withActionLock(args.bot_name, "equip_item", async (entry) => {
    const item = findInventoryItem(entry.bot, args.item_name);
    const destination = args.destination ?? "hand";
    await entry.bot.equip(item, destination);
    return {
      bot_name: entry.name,
      equipped: item.name,
      destination,
    };
  });
}

export async function placeBlock(
  botManager: BotManager,
  args: { bot_name: string; x: number; y: number; z: number; block_name: string }
): Promise<Record<string, unknown>> {
  return botManager.withActionLock(args.bot_name, "place_block", async (entry) => {
    const result = await placeSingleBlock(entry.bot, args.x, args.y, args.z, args.block_name);
    return {
      bot_name: entry.name,
      ...result,
      botPosition: formatPosition(entry.bot.entity.position),
    };
  });
}

export async function digBlock(
  botManager: BotManager,
  args: { bot_name: string; x: number; y: number; z: number }
): Promise<Record<string, unknown>> {
  return botManager.withActionLock(args.bot_name, "dig_block", async (entry) => {
    const bot = entry.bot;
    const x = Math.floor(args.x);
    const y = Math.floor(args.y);
    const z = Math.floor(args.z);
    const targetPos = new Vec3(x, y, z);

    const block = bot.blockAt(targetPos);
    if (!block || REPLACEABLE_BLOCKS.has(block.name) && block.name === "air") {
      throw new ToolError(
        `No solid block to dig at (${x}, ${y}, ${z}).`,
        "Call observe to inspect nearby block coordinates."
      );
    }

    await navigateWithinReach(bot, targetPos);

    if (!bot.canDigBlock(block)) {
      throw new ToolError(
        `Bot cannot dig "${block.name}" at (${x}, ${y}, ${z}).`,
        "Check that the block is diggable and not protected."
      );
    }

    const bestTool = bot.pathfinder.bestHarvestTool(block);
    if (bestTool) {
      try {
        await bot.equip(bestTool, "hand");
      } catch {
        // Proceed with current item if equipping fails.
      }
    }

    const blockName = block.name;
    await withTimeout(
      bot.dig(block),
      15000,
      () => bot.stopDigging(),
      `Timed out digging "${blockName}" at (${x}, ${y}, ${z}).`,
      "Make sure the bot is within 4 blocks and unobstructed."
    );

    return {
      bot_name: entry.name,
      dug: blockName,
      position: { x, y, z },
      botPosition: formatPosition(bot.entity.position),
    };
  });
}

export async function collectBlocks(
  botManager: BotManager,
  args: { bot_name: string; block_name: string; count?: number; max_distance?: number }
): Promise<Record<string, unknown>> {
  return botManager.withActionLock(args.bot_name, "collect_blocks", async (entry) => {
    const bot = entry.bot;
    const count = clamp(Math.floor(args.count ?? 4), 1, 32);
    const maxDistance = clamp(Math.floor(args.max_distance ?? 32), 4, 64);
    const query = args.block_name.trim().toLowerCase();

    const mcData = minecraftData(bot.version);
    const exactBlock = mcData.blocksByName[query];
    const matchedBlocks = exactBlock
      ? [exactBlock]
      : mcData.blocksArray.filter((b) => b.name.toLowerCase().includes(query));

    if (matchedBlocks.length === 0) {
      throw new ToolError(
        `Unknown block type "${args.block_name}" for Minecraft ${bot.version}.`,
        "Use a valid Minecraft block name or keyword such as oak_log, log, cobblestone, dirt, or sand."
      );
    }

    const matchingIds = matchedBlocks.map((b) => b.id);
    const matchedTypes = matchedBlocks.map((b) => b.name).slice(0, 10);
    let mined = 0;

    for (let i = 0; i < count; i++) {
      const target = bot.findBlock({
        matching: matchingIds,
        maxDistance,
      });
      if (!target) {
        break;
      }

      try {
        await gotoGoal(bot, new goals.GoalNear(target.position.x, target.position.y, target.position.z, 3), 15000, false);
        const refreshed = bot.blockAt(target.position);
        if (!refreshed || refreshed.name === "air") continue;

        const bestTool = bot.pathfinder.bestHarvestTool(refreshed);
        if (bestTool) {
          await bot.equip(bestTool, "hand").catch(() => undefined);
        }

        await withTimeout(
          bot.dig(refreshed),
          15000,
          () => bot.stopDigging(),
          `Timed out digging "${refreshed.name}".`,
          "Retry with a closer block."
        );
        mined += 1;

        // Step toward the mined spot briefly to pick up dropped items.
        await gotoGoal(
          bot,
          new goals.GoalNear(target.position.x, target.position.y, target.position.z, 1),
          4000,
          false
        ).catch(() => undefined);
        await sleep(300);
      } catch {
        // Stop collection loop if pathing/digging fails on a block; return partial progress.
        break;
      }
    }

    if (mined === 0) {
      throw new ToolError(
        `Could not find or collect any "${args.block_name}" within ${maxDistance} blocks.`,
        `Move to a different area with go_to or increase max_distance (up to 64). Matched types: ${matchedTypes.join(", ")}.`
      );
    }

    return {
      bot_name: entry.name,
      requested: count,
      mined,
      matchedTypes,
      inventory: summarizeInventory(bot),
      botPosition: formatPosition(bot.entity.position),
    };
  });
}

export async function craftItem(
  botManager: BotManager,
  args: { bot_name: string; item_name: string; count?: number }
): Promise<Record<string, unknown>> {
  return botManager.withActionLock(args.bot_name, "craft_item", async (entry) => {
    const bot = entry.bot;
    const count = clamp(Math.floor(args.count ?? 1), 1, 64);
    const query = args.item_name.trim().toLowerCase();
    const mcData = minecraftData(bot.version);
    const item = mcData.itemsByName[query];

    if (!item) {
      throw new ToolError(
        `Unknown item "${args.item_name}" for Minecraft ${bot.version}.`,
        "Use exact Minecraft item IDs such as oak_planks, stick, crafting_table, oak_door, or wooden_axe."
      );
    }

    const tableBlockType = mcData.blocksByName["crafting_table"];
    const nearbyTable = tableBlockType
      ? bot.findBlock({ matching: tableBlockType.id, maxDistance: 4 })
      : null;

    let recipes = bot.recipesFor(item.id, null, 1, null);
    let tableToUse: typeof nearbyTable = null;

    if (recipes.length === 0 && nearbyTable) {
      recipes = bot.recipesFor(item.id, null, 1, nearbyTable);
      tableToUse = nearbyTable;
    }

    if (recipes.length === 0) {
      const needsTableRecipes = bot.recipesAll(item.id, null, true);
      const inventorySummary = summarizeInventory(bot)
        .map((i) => `${i.name} x${i.count}`)
        .join(", ");
      const hint =
        needsTableRecipes.length > 0 && !nearbyTable
          ? `Place or stand within 4 blocks of a crafting_table and ensure you have the required ingredients. Inventory: ${inventorySummary || "empty"}.`
          : `Gather the missing ingredients first. Current inventory: ${inventorySummary || "empty"}.`;
      throw new ToolError(`Cannot craft "${item.name}": no available recipe with current inventory/setup.`, hint);
    }

    await withTimeout(
      bot.craft(recipes[0], count, tableToUse ?? undefined),
      8000,
      () => undefined,
      `Timed out crafting "${item.name}".`,
      "Ensure you are standing still near the crafting table and have free inventory space."
    );

    const craftedTotal = summarizeInventory(bot).find((i) => i.name === item.name)?.count ?? 0;

    return {
      bot_name: entry.name,
      crafted: item.name,
      craftsRequested: count,
      totalInInventory: craftedTotal,
    };
  });
}

export async function fillBlocks(
  botManager: BotManager,
  args: {
    bot_name: string;
    x1: number;
    y1: number;
    z1: number;
    x2: number;
    y2: number;
    z2: number;
    block_name: string;
    hollow?: boolean;
  }
): Promise<Record<string, unknown>> {
  return botManager.withActionLock(args.bot_name, "fill_blocks", async (entry) => {
    const bot = entry.bot;
    const minX = Math.floor(Math.min(args.x1, args.x2));
    const maxX = Math.floor(Math.max(args.x1, args.x2));
    const minY = Math.floor(Math.min(args.y1, args.y2));
    const maxY = Math.floor(Math.max(args.y1, args.y2));
    const minZ = Math.floor(Math.min(args.z1, args.z2));
    const maxZ = Math.floor(Math.max(args.z1, args.z2));
    const hollow = args.hollow ?? false;

    const targets: Array<{ x: number; y: number; z: number }> = [];
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        for (let z = minZ; z <= maxZ; z++) {
          if (hollow && x !== minX && x !== maxX && z !== minZ && z !== maxZ) {
            continue;
          }
          targets.push({ x, y, z });
        }
      }
    }

    if (targets.length === 0) {
      throw new ToolError("No blocks selected in fill_blocks bounds.", "Check your coordinates.");
    }

    if (targets.length > 64) {
      throw new ToolError(
        `fill_blocks selection contains ${targets.length} blocks (max 64 per call).`,
        "Split the build into smaller sections (for example, one wall or one horizontal layer at a time)."
      );
    }

    // Verify we have at least one matching block item before starting.
    const item = findInventoryItem(bot, args.block_name);

    let placed = 0;
    let skipped = 0;
    const failures: Array<{ x: number; y: number; z: number; reason: string }> = [];

    for (const pos of targets) {
      try {
        const res = await placeSingleBlock(bot, pos.x, pos.y, pos.z, item.name);
        if (res.status === "already_placed") {
          skipped += 1;
        } else {
          placed += 1;
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (failures.length < 5) {
          failures.push({ ...pos, reason });
        }
        // Stop early if we ran out of blocks in inventory.
        if (reason.includes("not found in inventory")) {
          break;
        }
      }
    }

    const remainingInventory =
      summarizeInventory(bot).find((i) => i.name === item.name)?.count ?? 0;

    return {
      bot_name: entry.name,
      block_name: item.name,
      hollow,
      totalTargets: targets.length,
      placed,
      skipped,
      failedCount: targets.length - placed - skipped,
      failures,
      remainingInventory,
      botPosition: formatPosition(bot.entity.position),
    };
  });
}

export interface PlaceBlockTarget {
  x: number;
  y: number;
  z: number;
  block_name: string;
}

export async function placeBlocks(
  botManager: BotManager,
  args: {
    bot_name: string;
    blocks: PlaceBlockTarget[];
    sort_bottom_up?: boolean;
  }
): Promise<Record<string, unknown>> {
  if (args.blocks.length === 0) {
    throw new ToolError("blocks array cannot be empty.", "Provide 1 to 64 block coordinates.");
  }
  if (args.blocks.length > 64) {
    throw new ToolError(
      `place_blocks selection contains ${args.blocks.length} blocks (max 64 per call).`,
      "Split the build into smaller batches of up to 64 blocks."
    );
  }

  return botManager.withActionLock(args.bot_name, "place_blocks", async (entry) => {
    const bot = entry.bot;
    const normalized = args.blocks.map((b, index) => ({
      x: Math.floor(b.x),
      y: Math.floor(b.y),
      z: Math.floor(b.z),
      block_name: b.block_name,
      index,
    }));

    if (args.sort_bottom_up ?? true) {
      normalized.sort((a, b) => a.y - b.y || a.index - b.index);
    }

    let placed = 0;
    let skipped = 0;
    let pending = normalized;
    const failures: Array<{ x: number; y: number; z: number; block_name: string; reason: string }> =
      [];

    for (let pass = 0; pass < 3 && pending.length > 0; pass++) {
      let placedThisPass = 0;
      const deferred: typeof pending = [];

      for (const target of pending) {
        try {
          const res = await placeSingleBlock(
            bot,
            target.x,
            target.y,
            target.z,
            target.block_name
          );
          if (res.status === "already_placed") {
            skipped += 1;
          } else {
            placed += 1;
            placedThisPass += 1;
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          const isFloating = reason.includes("no adjacent solid block");
          if (isFloating && pass < 2) {
            deferred.push(target);
            continue;
          }
          if (failures.length < 10) {
            failures.push({
              x: target.x,
              y: target.y,
              z: target.z,
              block_name: target.block_name,
              reason,
            });
          }
        }
      }

      pending = deferred;
      if (placedThisPass === 0) {
        for (const target of pending) {
          if (failures.length < 10) {
            failures.push({
              x: target.x,
              y: target.y,
              z: target.z,
              block_name: target.block_name,
              reason: `Cannot place floating block at (${target.x}, ${target.y}, ${target.z}): no adjacent solid block.`,
            });
          }
        }
        break;
      }
    }

    const totalTargets = normalized.length;
    return {
      bot_name: entry.name,
      totalTargets,
      placed,
      skipped,
      failedCount: totalTargets - placed - skipped,
      failures,
      remainingInventory: summarizeInventory(bot),
      botPosition: formatPosition(bot.entity.position),
    };
  });
}

const AIR_BLOCK_NAMES = new Set(["air", "cave_air", "void_air"]);

export async function scanArea(
  botManager: BotManager,
  args: {
    bot_name: string;
    x1: number;
    y1: number;
    z1: number;
    x2: number;
    y2: number;
    z2: number;
    include_air?: boolean;
  }
): Promise<Record<string, unknown>> {
  const entry = botManager.getBotEntry(args.bot_name);
  const bot = entry.bot;

  const minX = Math.floor(Math.min(args.x1, args.x2));
  const maxX = Math.floor(Math.max(args.x1, args.x2));
  const minY = Math.floor(Math.min(args.y1, args.y2));
  const maxY = Math.floor(Math.max(args.y1, args.y2));
  const minZ = Math.floor(Math.min(args.z1, args.z2));
  const maxZ = Math.floor(Math.max(args.z1, args.z2));

  const volume = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
  if (volume > 1000) {
    throw new ToolError(
      `scan_area volume is ${volume} blocks (max 1000).`,
      "Scan a smaller bounding box (for example <= 10x10x10)."
    );
  }

  const includeAir = args.include_air ?? false;
  const blockCounts: Record<string, number> = {};
  const blocks: Array<{ x: number; y: number; z: number; name: string }> = [];
  let nonAirCount = 0;
  let truncated = false;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const b = bot.blockAt(new Vec3(x, y, z));
        const name = b ? b.name : "unloaded";
        const isAir = AIR_BLOCK_NAMES.has(name);
        if (!isAir) {
          nonAirCount += 1;
          blockCounts[name] = (blockCounts[name] ?? 0) + 1;
        }
        if (includeAir || !isAir) {
          if (blocks.length < 500) {
            blocks.push({ x, y, z, name });
          } else {
            truncated = true;
          }
        }
      }
    }
  }

  return {
    bot_name: entry.name,
    bounds: {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    },
    volume,
    nonAirCount,
    blockCounts,
    blocks,
    truncated,
  };
}
