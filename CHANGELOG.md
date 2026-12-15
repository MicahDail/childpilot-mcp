# Changelog

All notable changes to childpilot-mcp are documented here.

## [0.1.1]

### Changed

- npm-ready docs: the README install steps are npx-first (`npx -y childpilot-mcp`) for every client, with no links to the private GitHub repository. The CI badge was removed.
- The API map, OpenAPI description and changelog now ship inside the package (`docs/API-MAP.md`, `docs/openapi.yaml`, `CHANGELOG.md`), and the README links to them with relative paths. `.env.example` is included too.
- Removed `repository` from `package.json` and the repository URL from `manifest.json`, because they pointed to the private repository. Added `publishConfig.access = "public"`.

## [0.1.0] - 2026-12-14

### Added

- First release: unofficial, read-only MCP server for ChildPilot parent portals, with 12 `childpilot_` tools covering messages, activity, daily summaries, photos, events, the iCal feed URL, billing, documents and the family profile.
- Firebase email/password sign-in with a cached refresh token, persisted login backoff, request timeouts and retries.
- Roster cache and server-side child tagging: every call returns all children, each item tagged.
- stdio and optional Streamable HTTP transports, Claude Desktop `.mcpb` bundle, offline tests, live smoke test and CI.

### Changed

- Rewrote the README as full documentation: features, client setup, configuration, per-tool reference, how it works, caveats, troubleshooting, security and development.
- Added `tests/sync.test.ts`, which fails when the README tool table, per-tool sections, parameters or environment variables drift from the code.
