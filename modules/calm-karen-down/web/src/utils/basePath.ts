function getBaseDir(): string {
  if (typeof window === "undefined") return "/";
  const p = window.location.pathname;
  if (p.endsWith("/")) return p;
  const lastSlash = p.lastIndexOf("/");
  if (lastSlash <= 0) return "/";
  const tail = p.slice(lastSlash + 1);
  // If path ends with a file extension, strip filename; otherwise treat as directory
  if (tail.includes(".")) {
    return p.slice(0, lastSlash + 1);
  }
  return `${p}/`;
}

export function apiUrl(relPath: string): string {
  const clean = relPath.replace(/^\/+/, "");
  return `${getBaseDir()}${clean}`;
}

export function wsUrl(relPath = "ws"): string {
  const clean = relPath.replace(/^\/+/, "");
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${getBaseDir()}${clean}`;
}
