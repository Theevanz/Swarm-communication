import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  collectBlocks,
  craftItem,
  digBlock,
  equipItem,
  fillBlocks,
  goTo,
  observe,
  placeBlock,
  placeBlocks,
  scanArea,
} from "./actions.js";
import type { BotManager } from "./bot-manager.js";
import type { BulletinBridge } from "./bulletin-bridge.js";
import { errResult, okResult, ToolError } from "./types.js";

/**
 * Wraps every MCP tool handler with uniform JSON serialization and structured
 * error responses. Phase 2 telemetry/JSONL logging middleware can hook here.
 */
function wrapToolHandler<Args>(
  _toolName: string,
  fn: (args: Args) => Promise<unknown>
): (args: Args) => Promise<CallToolResult> {
  return async (args: Args) => {
    try {
      const result = await fn(args);
      return okResult(result);
    } catch (err) {
      if (err instanceof ToolError) {
        return errResult(err.message, err.hint, err.details);
      }
      const message = err instanceof Error ? err.message : String(err);
      return errResult(
        message,
        "Unexpected Mineflayer error; inspect bot status with observe or list_bots and respawn if needed."
      );
    }
  };
}

const botNameSchema = z
  .string()
  .min(3)
  .max(16)
  .describe("Unique Minecraft bot username (3-16 chars: letters, numbers, underscores).");

/**
 * Creates an McpServer instance bound to the shared BotManager registry and BulletinBridge.
 */
export function createMcpServer(botManager: BotManager, bulletinBridge: BulletinBridge): McpServer {
  const server = new McpServer({
    name: "minecraft-mcp-server",
    version: "0.1.0",
  });

  server.registerTool(
    "spawn_bot",
    {
      description:
        "Connect and spawn a named Mineflayer bot into the Minecraft server. Keeps the bot connected across subsequent tool calls.",
      inputSchema: {
        bot_name: botNameSchema,
        host: z.string().optional().describe("Optional Minecraft server host override."),
        port: z.number().int().positive().optional().describe("Optional Minecraft port override."),
      },
    },
    wrapToolHandler("spawn_bot", async ({ bot_name, host, port }) =>
      botManager.spawnBot(bot_name, { host, port })
    )
  );

  server.registerTool(
    "disconnect_bot",
    {
      description: "Cleanly disconnect a bot from the Minecraft server.",
      inputSchema: {
        bot_name: botNameSchema,
      },
    },
    wrapToolHandler("disconnect_bot", async ({ bot_name }) =>
      botManager.disconnectBot(bot_name)
    )
  );

  server.registerTool(
    "list_bots",
    {
      description: "List all currently connected bots, their positions, health, and busy state.",
      inputSchema: {},
    },
    wrapToolHandler("list_bots", async () => ({
      count: botManager.listBots().length,
      bots: botManager.listBots(),
    }))
  );

  server.registerTool(
    "bind_bulletin_room",
    {
      description:
        "Coordinator-only: bind the Minecraft <-> Bulletin bridge to a specific bulletin room_id (so bulletin posts mirror into MC chat with [bulletin] prefix and human MC chat forwards into that room).",
      inputSchema: {
        room_id: z
          .string()
          .min(1)
          .nullable()
          .optional()
          .describe("Target bulletin room_id to pin, or null to follow the latest active room."),
        forward_human_chat: z
          .boolean()
          .optional()
          .describe("Whether human player MC chat/whispers forward into the bulletin room."),
        mirror_to_chat: z
          .boolean()
          .optional()
          .describe("Whether bulletin room posts mirror into MC chat under each bot's name."),
        chat_prefix: z
          .string()
          .optional()
          .describe("Optional MC chat display prefix (default '[bulletin] ')."),
      },
    },
    wrapToolHandler("bind_bulletin_room", async (args) => bulletinBridge.bindRoom(args))
  );

  server.registerTool(
    "observe",
    {
      description:
        "Observe the world around a bot: position, lookingAt (yaw, pitch, facing, targetBlock, targetEntity), health, gameMode, inventory, nearby players, entities, and summarized nearby blocks. In-game chat is omitted because all bot communication happens via bulletin MCP.",
      inputSchema: {
        bot_name: botNameSchema,
        radius: z
          .number()
          .int()
          .min(2)
          .max(24)
          .optional()
          .describe("Block scan radius around the bot (2-24, default 8)."),
      },
    },
    wrapToolHandler("observe", async (args) => observe(botManager, args))
  );

  server.registerTool(
    "go_to",
    {
      description: "Pathfind a bot to target world coordinates using mineflayer-pathfinder.",
      inputSchema: {
        bot_name: botNameSchema,
        x: z.number().describe("Target X coordinate."),
        y: z.number().optional().describe("Optional target Y coordinate (omit to navigate by X/Z)."),
        z: z.number().describe("Target Z coordinate."),
        range: z
          .number()
          .min(0)
          .max(10)
          .optional()
          .describe("Acceptable arrival distance in blocks (default 1)."),
        timeout_ms: z
          .number()
          .int()
          .min(1000)
          .max(60000)
          .optional()
          .describe("Pathfinding timeout in milliseconds (default 20000)."),
        allow_dig: z
          .boolean()
          .optional()
          .describe("Allow the bot to dig obstacles while pathfinding (default false)."),
      },
    },
    wrapToolHandler("go_to", async (args) => goTo(botManager, args))
  );

  server.registerTool(
    "equip_item",
    {
      description: "Equip an item from the bot's inventory to hand or armor slot.",
      inputSchema: {
        bot_name: botNameSchema,
        item_name: z.string().min(1).describe("Minecraft item name (e.g., oak_planks, wooden_axe)."),
        destination: z
          .enum(["hand", "head", "torso", "legs", "feet", "off-hand"])
          .optional()
          .describe("Target equipment slot (default hand)."),
      },
    },
    wrapToolHandler("equip_item", async (args) => equipItem(botManager, args))
  );

  server.registerTool(
    "place_block",
    {
      description:
        "Place a single block from inventory at integer world coordinates (x, y, z). Automatically walks into reach if needed.",
      inputSchema: {
        bot_name: botNameSchema,
        x: z.number().int().describe("Target block X coordinate."),
        y: z.number().int().describe("Target block Y coordinate."),
        z: z.number().int().describe("Target block Z coordinate."),
        block_name: z.string().min(1).describe("Block item name in inventory (e.g., oak_planks)."),
      },
    },
    wrapToolHandler("place_block", async (args) => placeBlock(botManager, args))
  );

  server.registerTool(
    "place_blocks",
    {
      description:
        "Place up to 64 arbitrary block coordinates in one call (ideal for custom shapes like hearts, roofs, arches, or mixed-material details). Sorts bottom-up by default and retries deferred blocks once adjacent supports are placed.",
      inputSchema: {
        bot_name: botNameSchema,
        blocks: z
          .array(
            z.object({
              x: z.number().int().describe("Target block X coordinate."),
              y: z.number().int().describe("Target block Y coordinate."),
              z: z.number().int().describe("Target block Z coordinate."),
              block_name: z.string().min(1).describe("Block item name in inventory."),
            })
          )
          .min(1)
          .max(64)
          .describe("List of 1-64 block placements."),
        sort_bottom_up: z
          .boolean()
          .optional()
          .describe("Sort placements by ascending Y before placing (default true)."),
      },
    },
    wrapToolHandler("place_blocks", async (args) => placeBlocks(botManager, args))
  );

  server.registerTool(
    "dig_block",
    {
      description: "Dig/break a block at integer world coordinates (x, y, z).",
      inputSchema: {
        bot_name: botNameSchema,
        x: z.number().int().describe("Target block X coordinate."),
        y: z.number().int().describe("Target block Y coordinate."),
        z: z.number().int().describe("Target block Z coordinate."),
      },
    },
    wrapToolHandler("dig_block", async (args) => digBlock(botManager, args))
  );

  server.registerTool(
    "collect_blocks",
    {
      description:
        "Find, pathfind to, mine, and collect up to N nearby blocks matching a name or keyword (e.g., oak_log, log, cobblestone).",
      inputSchema: {
        bot_name: botNameSchema,
        block_name: z.string().min(1).describe("Exact block name or substring (e.g., log, oak_log)."),
        count: z
          .number()
          .int()
          .min(1)
          .max(32)
          .optional()
          .describe("Maximum number of blocks to collect (1-32, default 4)."),
        max_distance: z
          .number()
          .int()
          .min(4)
          .max(64)
          .optional()
          .describe("Search radius in blocks (4-64, default 32)."),
      },
    },
    wrapToolHandler("collect_blocks", async (args) => collectBlocks(botManager, args))
  );

  server.registerTool(
    "craft_item",
    {
      description:
        "Craft an item using the bot's inventory (or a crafting_table within 4 blocks if required).",
      inputSchema: {
        bot_name: botNameSchema,
        item_name: z.string().min(1).describe("Exact Minecraft item ID (e.g., oak_planks, crafting_table)."),
        count: z
          .number()
          .int()
          .min(1)
          .max(64)
          .optional()
          .describe("Number of craft operations to perform (default 1)."),
      },
    },
    wrapToolHandler("craft_item", async (args) => craftItem(botManager, args))
  );

  server.registerTool(
    "fill_blocks",
    {
      description:
        "Place a solid or hollow 3D box of blocks bottom-up between (x1,y1,z1) and (x2,y2,z2) (max 64 blocks per call).",
      inputSchema: {
        bot_name: botNameSchema,
        x1: z.number().int().describe("First corner X."),
        y1: z.number().int().describe("First corner Y."),
        z1: z.number().int().describe("First corner Z."),
        x2: z.number().int().describe("Opposite corner X."),
        y2: z.number().int().describe("Opposite corner Y."),
        z2: z.number().int().describe("Opposite corner Z."),
        block_name: z.string().min(1).describe("Block item name in inventory (e.g., oak_planks)."),
        hollow: z
          .boolean()
          .optional()
          .describe("When true, places only the horizontal perimeter walls of each Y layer."),
      },
    },
    wrapToolHandler("fill_blocks", async (args) => fillBlocks(botManager, args))
  );

  server.registerTool(
    "scan_area",
    {
      description:
        "Inspect exact block names and coordinates inside a 3D bounding box (max volume 1000 blocks, e.g. 10x10x10) to verify builds or inspect terrain.",
      inputSchema: {
        bot_name: botNameSchema,
        x1: z.number().int().describe("First corner X."),
        y1: z.number().int().describe("First corner Y."),
        z1: z.number().int().describe("First corner Z."),
        x2: z.number().int().describe("Opposite corner X."),
        y2: z.number().int().describe("Opposite corner Y."),
        z2: z.number().int().describe("Opposite corner Z."),
        include_air: z
          .boolean()
          .optional()
          .describe("Include air/cave_air/void_air coordinates in blocks array (default false)."),
      },
    },
    wrapToolHandler("scan_area", async (args) => scanArea(botManager, args))
  );

  return server;
}
