#!/usr/bin/env node
/**
 * childpilot-mcp — unofficial, read-only MCP server for ChildPilot parent portals.
 * Uses ChildPilot's private Firebase backend (Firebase Auth + Firestore REST). Not affiliated with ChildPilot.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { ChildPilotApi } from "./api.js";
import { describeError } from "./errors.js";
import { VERSION } from "./version.js";
import { registerTools } from "./tools.js";

export { VERSION };
export { ChildPilotApi } from "./api.js";

/** Load KEY=VALUE pairs from a .env file (cwd or CHILDPILOT_ENV_FILE) without overriding existing env. */
export function loadDotEnv() {
  const file = process.env.CHILDPILOT_ENV_FILE || path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

export function createServer(api = new ChildPilotApi()) {
  const server = new McpServer({ name: "childpilot-mcp", version: VERSION });
  registerTools(server, api);
  return server;
}

async function main() {
  loadDotEnv();
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.error(
      "childpilot-mcp — unofficial read-only ChildPilot MCP server\n\nUsage:\n  childpilot-mcp            run over stdio (default)\n  childpilot-mcp --http [--port 3334]   run Streamable HTTP on 127.0.0.1 (endpoint /mcp)\n\nEnv: CHILDPILOT_EMAIL + CHILDPILOT_PASSWORD. See README.",
    );
    return;
  }
  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }
  if (args.includes("--http")) {
    const portIdx = args.indexOf("--port");
    const port = Number((portIdx >= 0 && args[portIdx + 1]) || process.env.PORT || 3334);
    const { StreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
    const http = await import("node:http");
    const srv = http.createServer(async (req, res) => {
      if (!req.url?.startsWith("/mcp")) {
        res.writeHead(404).end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST" }).end();
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      let parsed: unknown;
      try {
        parsed = body ? JSON.parse(body) : undefined;
      } catch {
        res.writeHead(400).end();
        return;
      }
      const server = createServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, parsed);
    });
    srv.listen(port, "127.0.0.1", () => console.error(`childpilot-mcp Streamable HTTP listening on http://127.0.0.1:${port}/mcp`));
    return;
  }
  const server = createServer();
  await server.connect(new StdioServerTransport());
  console.error("childpilot-mcp running on stdio");
}

const entry = process.argv[1] ? fs.realpathSync(process.argv[1]) : "";
if (entry && /index\.js$/.test(entry) && fs.realpathSync(new URL(import.meta.url).pathname) === entry) {
  main().catch((e) => {
    console.error(describeError(e).message);
    process.exit(1);
  });
}
