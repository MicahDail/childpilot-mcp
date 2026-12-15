# childpilot-mcp

An unofficial, read-only [Model Context Protocol](https://modelcontextprotocol.io) server for ChildPilot, a daycare and preschool parent portal.

> **Unofficial private API.** ChildPilot has no public API for parents. This server signs in like the web portal does and reads the private Firebase Authentication and Cloud Firestore endpoints the web app uses. ChildPilot can change these at any time, which can break the server. Use it only with your own account and keep request volume modest.

**Full documentation: [`server/README.md`](server/README.md)** covers features, setup for Claude Desktop, Claude Code, OpenCode, Cursor and Streamable HTTP, every configuration variable, a reference for every tool with scrubbed examples, how sign-in, caches and child tagging work, data caveats, troubleshooting, security, and development.

- API map: [`docs/API-MAP.md`](docs/API-MAP.md)
- OpenAPI description: [`docs/openapi.yaml`](docs/openapi.yaml)
- Changelog: [`CHANGELOG.md`](CHANGELOG.md)
- License: MIT ([`server/LICENSE`](server/LICENSE))

## Quick start

The package is set up to run with `npx -y childpilot-mcp` once it is published to npm; see [`server/README.md`](server/README.md) for npx client configs. From this repository, build it from source:

```bash
cd server
npm ci
npm run build
cp .env.example .env   # fill in CHILDPILOT_EMAIL and CHILDPILOT_PASSWORD
npm start              # stdio MCP server
```

Credentials are read from environment variables or a local `.env` file, never hardcoded. Caches live in `~/.cache/childpilot-mcp/` (mode 600). `npm run mcpb` builds a Claude Desktop bundle. The optional HTTP transport listens on `http://127.0.0.1:3334/mcp`.
