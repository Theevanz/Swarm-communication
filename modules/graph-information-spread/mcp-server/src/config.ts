import path from "node:path";
import { fileURLToPath } from "node:url";

export interface ServerConfig {
  port: number;
  host: string;
  logDir: string;
  webDir: string;
  bulletinUrl: string;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
// Works identically from both src/config.ts and dist/config.js (one level under mcp-server/)
const SERVER_ROOT = path.resolve(THIS_DIR, "..");

function resolveDir(envValue: string | undefined, defaultRelativeToServerRoot: string): string {
  const raw = envValue?.trim();
  if (!raw) {
    return path.resolve(SERVER_ROOT, defaultRelativeToServerRoot);
  }
  return path.isAbsolute(raw) ? raw : path.resolve(SERVER_ROOT, raw);
}

export function loadConfig(): ServerConfig {
  const rawPort = Number.parseInt(process.env.PORT ?? "3002", 10);
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3002;
  const host = process.env.HOST?.trim() || "0.0.0.0";

  return {
    port,
    host,
    logDir: resolveDir(process.env.LOG_DIR, "../../../logs/modules/graph"),
    webDir: resolveDir(process.env.WEB_DIR, "../web"),
    bulletinUrl: (process.env.BULLETIN_MCP_URL?.trim() || "http://127.0.0.1:3000").replace(/\/+$/, ""),
  };
}
