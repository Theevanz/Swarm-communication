import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");

const PORT = Number(process.env.PORT ?? 3003);
const HOST = process.env.HOST ?? "0.0.0.0";

const UPSTREAMS = {
  bulletin: (process.env.BULLETIN_MCP_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, ""),
  minecraft: (process.env.MINECRAFT_MCP_URL ?? "http://127.0.0.1:3001").replace(/\/+$/, ""),
  graph: (process.env.GRAPH_MCP_URL ?? "http://127.0.0.1:3002").replace(/\/+$/, ""),
  karen: (process.env.KAREN_ORCHESTRATOR_URL ?? "http://127.0.0.1:3004").replace(/\/+$/, ""),
};

const STATIC_FALLBACKS = {
  graph: path.resolve(__dirname, "../modules/graph-information-spread/web"),
  karen: path.resolve(__dirname, "../modules/calm-karen-down/web/dist"),
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json; charset=utf-8",
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function probeServiceHealth(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) {
      return { ok: false, status: res.status };
    }
    const payload = await res.json().catch(() => ({}));
    return { ok: true, status: res.status, details: payload };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function resolveProxyTarget(reqUrl) {
  const parsed = new URL(reqUrl, "http://localhost");
  const p = parsed.pathname;
  const search = parsed.search || "";

  if (p.startsWith("/api/bulletin/")) {
    const rest = p.slice("/api/bulletin".length);
    return { base: UPSTREAMS.bulletin, targetPath: `${rest.startsWith("/api") ? rest : `/api${rest}`}${search}` };
  }
  if (p === "/api/bulletin") {
    return { base: UPSTREAMS.bulletin, targetPath: `/api${search}` };
  }
  if (p === "/apps/karen") {
    return { redirect: "/apps/karen/" };
  }
  if (p.startsWith("/apps/karen/")) {
    const rest = p.slice("/apps/karen".length) || "/";
    return { base: UPSTREAMS.karen, targetPath: `${rest}${search}`, fallbackDir: STATIC_FALLBACKS.karen, fallbackRel: rest };
  }
  if (p === "/apps/graph") {
    return { redirect: "/apps/graph/" };
  }
  if (p.startsWith("/apps/graph/")) {
    const rest = p.slice("/apps/graph".length) || "/";
    return { base: UPSTREAMS.graph, targetPath: `${rest}${search}`, fallbackDir: STATIC_FALLBACKS.graph, fallbackRel: rest };
  }
  if (p === "/apps/minecraft") {
    return { redirect: "/apps/minecraft/" };
  }
  if (p.startsWith("/apps/minecraft/")) {
    const rest = p.slice("/apps/minecraft".length) || "/";
    return { base: UPSTREAMS.minecraft, targetPath: `${rest}${search}` };
  }
  return null;
}

function tryServeFallbackStatic(res, fallbackDir, fallbackRel) {
  if (!fallbackDir || !fs.existsSync(fallbackDir)) return false;
  const relPath = decodeURIComponent(fallbackRel || "/");
  // Never serve HTML fallback for API, SSE, or WebSocket requests
  if (
    relPath.startsWith("/api/") ||
    relPath === "/api" ||
    relPath.startsWith("/events") ||
    relPath.startsWith("/ws") ||
    relPath.startsWith("/mcp")
  ) {
    return false;
  }
  let normalized = path.normalize(path.join(fallbackDir, relPath === "/" ? "/index.html" : relPath));
  if (!normalized.startsWith(fallbackDir)) return false;
  if (!fs.existsSync(normalized) || fs.statSync(normalized).isDirectory()) {
    if (!path.extname(relPath)) {
      normalized = path.join(fallbackDir, "index.html");
    } else {
      return false;
    }
  }
  if (!fs.existsSync(normalized)) return false;
  const ext = path.extname(normalized).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": mime });
  fs.createReadStream(normalized).pipe(res);
  return true;
}

function proxyHttp(req, res, targetBase, targetPath, fallbackOpts = null) {
  const targetUrl = new URL(targetPath, targetBase);
  const headers = { ...req.headers };
  delete headers.host;

  const proxyReq = http.request(
    {
      hostname: targetUrl.hostname,
      port: Number(targetUrl.port) || 80,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      const resHeaders = { ...proxyRes.headers };
      // Prevent buffering on SSE streams
      if ((resHeaders["content-type"] || "").includes("text/event-stream")) {
        resHeaders["cache-control"] = "no-cache";
        resHeaders["x-accel-buffering"] = "no";
      }
      res.writeHead(proxyRes.statusCode || 502, resHeaders);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on("error", (err) => {
    if (!res.headersSent) {
      if (
        fallbackOpts?.fallbackDir &&
        req.method === "GET" &&
        tryServeFallbackStatic(res, fallbackOpts.fallbackDir, fallbackOpts.fallbackRel)
      ) {
        return;
      }
      sendJson(res, 502, {
        error: "Upstream service unavailable",
        upstream: targetBase,
        detail: err.message,
      });
    } else {
      res.end();
    }
  });

  res.on("close", () => {
    if (!res.writableEnded && !proxyReq.destroyed) {
      proxyReq.destroy();
    }
  });

  req.pipe(proxyReq);
}

function serveStatic(req, res) {
  const parsed = new URL(req.url || "/", "http://localhost");
  let reqPath = decodeURIComponent(parsed.pathname);
  if (reqPath === "/") reqPath = "/index.html";

  const candidate = path.normalize(path.join(PUBLIC_DIR, reqPath));
  if (!candidate.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  let filePath = candidate;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback for routes without a file extension
    if (!path.extname(reqPath)) {
      filePath = path.join(PUBLIC_DIR, "index.html");
    } else {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": mime });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const reqUrl = req.url || "/";
  const pathname = new URL(reqUrl, "http://localhost").pathname;

  if (pathname === "/health") {
    const [bulletin, minecraft, graph, karen] = await Promise.all([
      probeServiceHealth(UPSTREAMS.bulletin),
      probeServiceHealth(UPSTREAMS.minecraft),
      probeServiceHealth(UPSTREAMS.graph),
      probeServiceHealth(UPSTREAMS.karen),
    ]);
    sendJson(res, 200, {
      status: "ok",
      server: "swarm-bulletin-portal",
      port: PORT,
      services: { bulletin, minecraft, graph, karen },
    });
    return;
  }

  const proxyTarget = resolveProxyTarget(reqUrl);
  if (proxyTarget) {
    if (proxyTarget.redirect) {
      res.writeHead(302, { Location: proxyTarget.redirect });
      res.end();
      return;
    }
    proxyHttp(req, res, proxyTarget.base, proxyTarget.targetPath, {
      fallbackDir: proxyTarget.fallbackDir || null,
      fallbackRel: proxyTarget.fallbackRel || null,
    });
    return;
  }

  serveStatic(req, res);
});

// Tunnel WebSocket upgrades (e.g. /apps/karen/ws -> Karen orchestrator /ws)
server.on("upgrade", (req, clientSocket, head) => {
  const reqUrl = req.url || "/";
  const parsed = new URL(reqUrl, "http://localhost");
  let targetBase = null;
  let targetPath = parsed.pathname + parsed.search;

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

  if (!targetBase) {
    clientSocket.destroy();
    return;
  }

  const upstream = new URL(targetBase);
  const upstreamSocket = net.connect(
    Number(upstream.port) || 80,
    upstream.hostname,
    () => {
      const headerLines = [];
      headerLines.push(`${req.method} ${targetPath} HTTP/${req.httpVersion}`);
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        if (name.toLowerCase() === "host") {
          headerLines.push(`Host: ${upstream.host}`);
        } else {
          headerLines.push(`${name}: ${value}`);
        }
      }
      headerLines.push("", "");
      upstreamSocket.write(headerLines.join("\r\n"));
      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    }
  );

  upstreamSocket.on("error", () => clientSocket.destroy());
  clientSocket.on("error", () => upstreamSocket.destroy());
});

server.listen(PORT, HOST, () => {
  console.log(`swarm-bulletin-portal listening at http://${HOST}:${PORT}/`);
  console.log(`Proxying bulletin=${UPSTREAMS.bulletin}, minecraft=${UPSTREAMS.minecraft}, graph=${UPSTREAMS.graph}, karen=${UPSTREAMS.karen}`);
});

function shutdown(signal) {
  console.log(`Received ${signal}; shutting down swarm-bulletin-portal...`);
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
