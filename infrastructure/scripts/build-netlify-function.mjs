import fs from "node:fs/promises";
import path from "node:path";
import esbuild from "esbuild";

const root = process.cwd();
const outDir = path.join(root, "netlify", "functions-dist");
await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "netlify", "functions", "api.mts")],
  outfile: path.join(outDir, "api.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: false,
  minify: true,
  mainFields: ["module", "main"],
  banner: {
    js: [
      'import { createRequire as __clCreateRequire } from "node:module";',
      'import { fileURLToPath as __clFileURLToPath } from "node:url";',
      'import { dirname as __clDirname } from "node:path";',
      "const require = __clCreateRequire(import.meta.url);",
      "const __filename = __clFileURLToPath(import.meta.url);",
      "const __dirname = __clDirname(__filename);",
    ].join("\n"),
  },
  logLevel: "info",
});

console.log("Built self-contained Netlify function:", path.join(outDir, "api.mjs"));
