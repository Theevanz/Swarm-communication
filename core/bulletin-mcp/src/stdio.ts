import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BulletinRoomStore } from "./store.js";
import { createBulletinMcpServer } from "./tools.js";

async function main(): Promise<void> {
  const roomName = process.env.DEFAULT_ROOM_NAME ?? "Lobby";
  const store = new BulletinRoomStore(roomName, []);
  const server = createBulletinMcpServer(store);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Failed to start bulletin-mcp stdio transport:", err);
  process.exit(1);
});
