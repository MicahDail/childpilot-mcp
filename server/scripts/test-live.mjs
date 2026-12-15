// Live, READ-ONLY smoke test. Starts the built MCP server over stdio and calls each tool once.
// Reads credentials from env or ./.env (CHILDPILOT_EMAIL + CHILDPILOT_PASSWORD).
// Prints counts and shapes only: no names, messages, amounts, URLs or tokens.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(here, "..", "dist", "index.js")],
  cwd: path.join(here, ".."),
  env: { ...process.env },
  stderr: "pipe",
});
const client = new Client({ name: "childpilot-mcp-live-test", version: "0.1.0" });
await client.connect(transport);
const { tools } = await client.listTools();
console.log("Server exposes " + tools.length + " tools: " + tools.map((t) => t.name).join(", ") + "\n");

const results = [];
async function call(name, args = {}) {
  const t0 = Date.now();
  try {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content?.map((c) => c.text).join("\n") ?? "";
    if (r.isError) {
      results.push({ tool: name + (Object.keys(args).length ? " " + JSON.stringify(args) : ""), status: "FAIL", info: text.slice(0, 300) });
      return null;
    }
    const data = JSON.parse(text);
    results.push({ tool: name + (Object.keys(args).length ? " " + JSON.stringify(args) : ""), status: "PASS", info: summarize(data), ms: Date.now() - t0 });
    return data;
  } catch (e) {
    results.push({ tool: name, status: "FAIL", info: String(e?.message || e).slice(0, 200) });
    return null;
  }
}
const first = (n) => String(n || "").trim().split(/\s+/)[0];
function kidsOf(items) {
  const s = new Set();
  for (const it of items || []) for (const c of it.children || []) s.add(first(c.name));
  return [...s].join("+");
}
function summarize(d) {
  if (d == null) return "";
  const parts = [];
  if (d.children && Array.isArray(d.children) && d.children[0]?.status !== undefined && d.daycare)
    parts.push("daycare set", "children: " + d.children.map((c) => first(c.name) + "(" + c.status + ")").join(", "), "tokenCached=" + d.token?.cached, "requests=" + d.firestoreRequests, "auth=" + JSON.stringify(d.authStats));
  if (d.count !== undefined) parts.push("count=" + d.count);
  if (d.countsByTab) parts.push("tabs=" + JSON.stringify(d.countsByTab));
  if (d.countsByGroup) parts.push("groups=" + JSON.stringify(d.countsByGroup), "incompleteRequired=" + d.incompleteRequired, "otherUploads=" + d.otherFamilyUploads.length);
  for (const k of ["messages", "activities", "photos", "summaries", "events", "invoices", "payments", "documents"]) {
    if (Array.isArray(d[k]) && d[k].length && d[k][0] && typeof d[k][0] === "object") {
      const days = d[k].map((x) => x.day || x.start).filter(Boolean).sort();
      if (days.length) parts.push("range=" + days[0] + ".." + days[days.length - 1]);
      parts.push("children tagged: " + (k === "summaries" ? [...new Set(d[k].map((x) => first(x.child?.name)))].join("+") : kidsOf(d[k])));
      const untagged = d[k].filter((x) => !(x.children || x.child || []).length).length;
      if (untagged) parts.push("untagged=" + untagged);
    }
    if (Array.isArray(d[k]) && d[k].length && typeof d[k][0] === "string") parts.push("brief lines=" + d[k].length);
  }
  if (d.activities) {
    const c = {};
    for (const a of d.activities) c[a.type] = (c[a.type] || 0) + 1;
    parts.push("types=" + JSON.stringify(c));
  }
  if (d.url) {
    const u = new URL(d.url);
    parts.push("ical host=" + u.host + " path=" + u.pathname + " hasToken=" + u.searchParams.has("token"));
  }
  if (d.familyBalance !== undefined)
    parts.push("balance fields numeric=" + (typeof d.familyBalance === "number"), "openInvoices=" + d.openInvoices, "invoiceCount=" + d.invoiceCount);
  if (d.family) {
    parts.push(
      "children=" + d.children.map((c) => first(c.name) + "(" + c.status + ")").join(", "),
      "guardians=" + d.guardians.length,
      "authorizedPickups=" + d.authorizedPickups.length,
      "emergencyContacts=" + d.emergencyContacts.length,
      "checkInCode present=" + !!d.family.checkInCode,
    );
  }
  return parts.join(" | ");
}

await call("childpilot_healthcheck");
await call("childpilot_list_messages", { limit: 500 });
await call("childpilot_list_messages", { tab: "admins_only", limit: 500 });
await call("childpilot_list_messages", { tab: "teachers_and_admins", view: "brief", limit: 5 });
await call("childpilot_list_activity", { limit: 500 });
await call("childpilot_list_activity", { type: "photos", view: "brief" });
await call("childpilot_list_daily_summaries", { days: 14 });
await call("childpilot_list_photos", { limit: 500 });
await call("childpilot_list_events");
await call("childpilot_get_ical_feed_url");
await call("childpilot_get_billing_summary");
await call("childpilot_list_invoices", { view: "brief" });
await call("childpilot_list_payments");
await call("childpilot_list_documents");
await call("childpilot_get_family_profile");
const h = await call("childpilot_healthcheck");

for (const r of results) console.log(r.status.padEnd(5), r.tool.padEnd(70), (r.ms ?? "") + (r.ms != null ? "ms " : ""), r.info);
const fails = results.filter((r) => r.status === "FAIL").length;
console.log("\n" + (results.length - fails) + " passed, " + fails + " failed; firestore requests this server process: " + h?.firestoreRequests);
await client.close();
process.exit(fails ? 1 : 0);
