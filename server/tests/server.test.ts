import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tempCache, makeFakeFetch } from "./helpers.js";
import { createServer, loadDotEnv } from "../src/index.js";
import { ChildPilotApi } from "../src/api.js";
import { FirebaseAuth } from "../src/auth.js";
import { FirestoreClient } from "../src/firestore.js";
import { VERSION } from "../src/version.js";

let client: Client;
async function connect(api: ChildPilotApi) {
  const server = createServer(api);
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
}
const parse = (r: any) => JSON.parse(r.content[0].text);

beforeEach(() => tempCache());
afterEach(() => {
  vi.unstubAllGlobals();
});

function apiWith(opts = {}) {
  const { fake } = makeFakeFetch(opts);
  const auth = new FirebaseAuth(fake);
  return new ChildPilotApi(auth, new FirestoreClient(auth, fake), fake);
}

describe("MCP server", () => {
  it("exposes only read-only childpilot_ tools", async () => {
    await connect(apiWith());
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "childpilot_get_billing_summary",
        "childpilot_get_family_profile",
        "childpilot_get_ical_feed_url",
        "childpilot_healthcheck",
        "childpilot_list_activity",
        "childpilot_list_daily_summaries",
        "childpilot_list_documents",
        "childpilot_list_events",
        "childpilot_list_invoices",
        "childpilot_list_messages",
        "childpilot_list_payments",
        "childpilot_list_photos",
      ].sort(),
    );
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
      const props = Object.keys((t.inputSchema as any).properties || {});
      expect(props.some((p) => /child|student|kid/i.test(p))).toBe(false);
    }
  });

  it("calls every tool, with brief views", async () => {
    await connect(apiWith());
    for (const name of [
      "childpilot_healthcheck",
      "childpilot_list_messages",
      "childpilot_list_activity",
      "childpilot_list_daily_summaries",
      "childpilot_list_photos",
      "childpilot_list_events",
      "childpilot_get_ical_feed_url",
      "childpilot_get_billing_summary",
      "childpilot_list_invoices",
      "childpilot_list_payments",
      "childpilot_list_documents",
      "childpilot_get_family_profile",
    ]) {
      const r: any = await client.callTool({ name, arguments: {} });
      expect(r.isError, name + " " + r.content?.[0]?.text).toBeFalsy();
      const b: any = await client.callTool({ name, arguments: { view: "brief" } });
      expect(b.isError, name).toBeFalsy();
    }
    const brief: any = parse(await client.callTool({ name: "childpilot_list_messages", arguments: { view: "brief", tab: "admins_only" } }));
    expect(Array.isArray(brief.messages)).toBe(true);
    if (brief.messages.length) expect(typeof brief.messages[0]).toBe("string");
  });

  it("returns typed errors as tool errors without leaking the password", async () => {
    await connect(apiWith({ signInStatus: 400 }));
    const r: any = await client.callTool({ name: "childpilot_healthcheck", arguments: {} });
    expect(r.isError).toBe(true);
    const e = parse(r);
    expect(e.cause).toBe("credential_rejected");
    expect(r.content[0].text).not.toContain("test-password");
  });

  it("rejects invalid arguments", async () => {
    await connect(apiWith());
    const r: any = await client.callTool({ name: "childpilot_list_messages", arguments: { since: "yesterday" } });
    expect(r.isError).toBe(true);
  });

  it("loads .env without overriding existing env", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-env-"));
    fs.writeFileSync(path.join(dir, ".env"), "# c\nCHILDPILOT_TEST_A=1\nexport CHILDPILOT_TEST_B=\"two\"\nCHILDPILOT_EMAIL=other@example.com\n");
    process.env.CHILDPILOT_ENV_FILE = path.join(dir, ".env");
    delete process.env.CHILDPILOT_TEST_A;
    loadDotEnv();
    expect(process.env.CHILDPILOT_TEST_A).toBe("1");
    expect(process.env.CHILDPILOT_TEST_B).toBe("two");
    expect(process.env.CHILDPILOT_EMAIL).toBe("parent@example.com");
    delete process.env.CHILDPILOT_ENV_FILE;
  });

  it("keeps versions in sync", () => {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const man = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    expect(pkg.version).toBe(VERSION);
    expect(man.version).toBe(VERSION);
  });
});
