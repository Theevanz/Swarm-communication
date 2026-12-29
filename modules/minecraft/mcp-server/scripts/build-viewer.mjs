import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "dist", "public");

fs.mkdirSync(outDir, { recursive: true });

const stubPlugin = {
  name: "prismarine-browser-stubs",
  setup(build) {
    build.onResolve({ filter: /^canvas$/ }, () => ({
      path: path.join(rootDir, "web", "canvas-shim.js"),
    }));
    build.onResolve({ filter: /^node-canvas-webgl\/lib$/ }, () => ({
      path: "node-canvas-webgl-stub",
      namespace: "empty-stub",
    }));
    build.onResolve({ filter: /^path$/ }, () => ({
      path: "path-stub",
      namespace: "empty-stub",
    }));
    build.onLoad({ filter: /.*/, namespace: "empty-stub" }, (args) => {
      if (args.path === "path-stub") {
        return {
          contents: "export const resolve = (...p) => p.join('/'); export default { resolve };",
          loader: "js",
        };
      }
      return {
        contents: "export const loadImage = async () => null; export default { loadImage };",
        loader: "js",
      };
    });
  },
};

await esbuild.build({
  entryPoints: [path.join(rootDir, "web", "viewer.ts")],
  bundle: true,
  outfile: path.join(outDir, "viewer.js"),
  platform: "browser",
  format: "iife",
  target: ["es2020"],
  sourcemap: false,
  minify: true,
  define: {
    "process.platform": JSON.stringify("browser"),
    "process.env.NODE_ENV": JSON.stringify("production"),
    global: "globalThis",
    __dirname: JSON.stringify(""),
  },
  plugins: [stubPlugin],
});

fs.copyFileSync(
  path.join(rootDir, "web", "viewer.html"),
  path.join(outDir, "viewer.html")
);

// Patch prismarine-viewer's worker.js so negative-Y chunk sections (minY = -64)
// index into `chunk.sections` properly instead of using negative array indices.
const workerSrcPath = path.join(
  rootDir,
  "node_modules",
  "prismarine-viewer",
  "public",
  "worker.js"
);
let workerCode = fs.readFileSync(workerSrcPath, "utf8");
const patches = [
  [
    "i&&i.sections[Math.floor(a/16)]",
    "i&&i.sections[Math.floor((a-(i.minY||0))/16)]",
  ],
  [
    "l&&l.sections[Math.floor(n/16)]",
    "l&&l.sections[Math.floor((n-(l.minY||0))/16)]",
  ],
  [
    "if(g.position.y<0)continue",
    "if(g.position.y<-64)continue",
  ],
  [
    "if(n.position.y<0)continue",
    "if(n.position.y<-64)continue",
  ],
];
for (const [findStr, replaceStr] of patches) {
  if (!workerCode.includes(findStr)) {
    throw new Error(
      `[build-viewer] Expected substring not found in worker.js: ${findStr}`
    );
  }
  workerCode = workerCode.replace(findStr, replaceStr);
}
fs.writeFileSync(path.join(outDir, "worker.js"), workerCode, "utf8");

console.log(
  "[build-viewer] Built dist/public/viewer.js, dist/public/viewer.html, and dist/public/worker.js"
);
