// Build a local Claude Desktop bundle (.mcpb) from manifest.json + the esbuild single-file bundle.
// Output goes to mcpb-build/ (gitignored). Nothing is published.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(here, "mcpb-build");
const stage = path.join(out, "stage");
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, "bundle"), { recursive: true });
for (const f of ["manifest.json", "README.md", "LICENSE", "CHANGELOG.md", ".env.example"]) fs.copyFileSync(path.join(here, f), path.join(stage, f));
// Docs linked from the README with relative paths.
fs.mkdirSync(path.join(stage, "docs"), { recursive: true });
for (const f of ["API-MAP.md", "openapi.yaml"]) fs.copyFileSync(path.join(here, "docs", f), path.join(stage, "docs", f));
fs.copyFileSync(path.join(here, "bundle", "index.js"), path.join(stage, "bundle", "index.js"));
const manifest = JSON.parse(fs.readFileSync(path.join(here, "manifest.json"), "utf8"));
const target = path.join(out, "childpilot-mcp-" + manifest.version + ".mcpb");
const bin = path.join(here, "node_modules", ".bin", "mcpb");
execFileSync(bin, ["validate", path.join(stage, "manifest.json")], { stdio: "inherit" });
execFileSync(bin, ["pack", stage, target], { stdio: "inherit" });
console.log("built " + target);
