/** Docs sync: the README tool table, per-tool reference sections, parameters and env vars must match the code. */
import { describe, test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoDir = path.resolve(serverDir, "..");
const read = (p: string) => fs.readFileSync(p, "utf8");
const PREFIX = "childpilot";
const pkg = JSON.parse(read(path.join(serverDir, "package.json")));
const BT = String.fromCharCode(96);

function srcFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? srcFiles(path.join(dir, d.name)) : d.name.endsWith(".ts") ? [path.join(dir, d.name)] : []));
}

async function listTools() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cp-sync-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(serverDir, "dist", "index.js")],
    cwd: home,
    env: { PATH: process.env.PATH || "", HOME: home, CHILDPILOT_ENV_FILE: path.join(home, "none.env"), CHILDPILOT_CACHE_DIR: path.join(home, "cache") },
    stderr: "pipe",
  });
  const c = new Client({ name: "sync", version: "0" });
  await c.connect(transport);
  try {
    return (await c.listTools()).tools;
  } finally {
    await c.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const built = fs.existsSync(path.join(serverDir, "dist", "index.js"));
const readme = () => read(path.join(serverDir, "README.md"));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Text of the per-tool section headed "### `tool`", up to the next level 2 or 3 heading. */
function section(md: string, tool: string): string | null {
  const start = md.indexOf("\n### " + BT + tool + BT + "\n");
  if (start < 0) return null;
  const rest = md.slice(start + 1);
  const next = rest.search(/\n#{2,3} /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe("docs sync", () => {
  test.skipIf(!built)("README tool table lists exactly the registered tools", async () => {
    const names = (await listTools()).map((t) => t.name).sort();
    const full = readme();
    const table = full.slice(full.indexOf("\n## Tools\n"), full.indexOf("\n## Tool reference"));
    const rows = [...table.matchAll(new RegExp("^\\| " + BT + "(" + PREFIX + "_[a-z_]+)" + BT + " \\|", "gm"))].map((m) => m[1]).sort();
    expect(rows).toEqual(names);
    expect(names.length).toBe(12);
  });

  test.skipIf(!built)("every tool has a reference section, and each section documents exactly its parameters", async () => {
    const tools = await listTools();
    const md = readme();
    const headings = [...md.matchAll(new RegExp("^### " + BT + "(" + PREFIX + "_[a-z_]+)" + BT + "$", "gm"))].map((m) => m[1]).sort();
    expect(headings).toEqual(tools.map((t) => t.name).sort());
    for (const t of tools) {
      const s = section(md, t.name);
      expect(s, t.name).toBeTruthy();
      const documented = [...s!.matchAll(new RegExp("^\\| " + BT + "([A-Za-z][A-Za-z0-9]*)" + BT + " \\|", "gm"))].map((m) => m[1]).sort();
      const props = (t.inputSchema as any)?.properties || {};
      const actual = Object.keys(props).sort();
      expect(documented, t.name).toEqual(actual);
      const required: string[] = (t.inputSchema as any)?.required || [];
      for (const p of actual) {
        const row = s!.split("\n").find((l) => l.startsWith("| " + BT + p + BT + " |"))!;
        const cells = row.replace(/\\\|/g, "").split("|").map((c) => c.trim());
        expect(cells[3], t.name + "." + p).toBe(required.includes(p) ? "yes" : "no");
      }
    }
  });

  test.skipIf(!built)("every tool is read-only and accepts no child filter", async () => {
    for (const t of await listTools()) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect(Object.keys((t.inputSchema as any)?.properties || {}).filter((k) => /child|kid|student/i.test(k)), t.name).toEqual([]);
    }
  });

  test("every env var read by src is documented in the README configuration table, and vice versa", () => {
    const used = new Set<string>();
    for (const f of srcFiles(path.join(serverDir, "src"))) {
      for (const m of read(f).matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(m[1]);
      for (const m of read(f).matchAll(/process\.env\["([A-Z][A-Z0-9_]*)"\]/g)) used.add(m[1]);
    }
    const md = readme();
    const cfg = md.slice(md.indexOf("\n## Configuration"), md.indexOf("\n## Tools\n"));
    const documented = new Set([...cfg.matchAll(new RegExp("^\\| " + BT + "([A-Z][A-Z0-9_]*)" + BT + " \\|", "gm"))].map((m) => m[1]));
    expect([...used].filter((v) => !documented.has(v))).toEqual([]);
    expect([...documented].filter((v) => !used.has(v))).toEqual([]);
    expect(used.size).toBeGreaterThan(5);
  });

  test("version matches package.json, VERSION, manifest.json and CHANGELOG", async () => {
    const { VERSION } = await import("../src/version.js");
    expect(VERSION).toBe(pkg.version);
    expect(JSON.parse(read(path.join(serverDir, "manifest.json"))).version).toBe(pkg.version);
    expect(read(path.join(repoDir, "CHANGELOG.md"))).toContain("## [" + pkg.version + "]");
  });
});

describe("npm-ready package docs", () => {
  const relTargets = (md: string) =>
    [...md.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((t) => !/^(https?:|mailto:|#)/.test(t));

  test("packaged docs are identical to the repository docs", () => {
    for (const f of ["API-MAP.md", "openapi.yaml"]) {
      expect(read(path.join(serverDir, "docs", f)), f).toBe(read(path.join(repoDir, "docs", f)));
    }
    expect(read(path.join(serverDir, "CHANGELOG.md"))).toBe(read(path.join(repoDir, "CHANGELOG.md")));
  });

  test("README relative links point to files shipped in the package", () => {
    const files: string[] = pkg.files;
    for (const t of relTargets(readme())) {
      const top = t.replace(/^\.\//, "").split("/")[0];
      expect([...files, "package.json"], t).toContain(top);
      expect(fs.existsSync(path.join(serverDir, t)), t).toBe(true);
    }
    expect(readme()).toContain("](docs/API-MAP.md)");
    expect(readme()).toContain("](docs/openapi.yaml)");
    expect(readme()).toContain("](CHANGELOG.md)");
  });

  test("README has no repository links, clone steps or CI badge, and uses npx in client configs", () => {
    const md = readme();
    expect(md).not.toMatch(/github\.com/i);
    expect(md).not.toMatch(/git clone/);
    expect(md).not.toMatch(/actions\/workflows/);
    expect(md).not.toMatch(/absolute\/path\/to/);
    expect((md.match(/npx", "-y", "childpilot-mcp/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  test("package.json and manifest.json point to this repository, and the package is publishable", () => {
    const repo = "MicahDail/" + pkg.name;
    expect(pkg.repository).toEqual({ type: "git", url: "git+https://github.com/" + repo + ".git", directory: "server" });
    expect(pkg.homepage).toBe("https://github.com/" + repo + "#readme");
    expect(pkg.bugs).toEqual({ url: "https://github.com/" + repo + "/issues" });
    expect(pkg.private).toBeUndefined();
    expect(pkg.publishConfig).toEqual({ access: "public" });
    expect(Array.isArray(pkg.keywords) && pkg.keywords.length > 0).toBe(true);
    const manifest = JSON.parse(read(path.join(serverDir, "manifest.json")));
    expect(manifest.repository).toEqual({ type: "git", url: "https://github.com/" + repo });
  });
});
