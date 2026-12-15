/** All childpilot_* tools. Read-only; each call returns every child's data, tagged server-side. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ChildPilotApi } from "./api.js";
import { describeError } from "./errors.js";

type Any = Record<string, any>;
const kids = (x: Any) => (Array.isArray(x.children) ? x.children.map((c: Any) => String(c.name || "").split(/\s+/)[0]).join("+") : "");
const clip = (s: unknown, n = 90) => String(s ?? "").replace(/\s+/g, " ").slice(0, n);

export const brief = {
  messages: (d: Any) => ({ tab: d.tab, count: d.count, countsByTab: d.countsByTab, messages: d.messages.map((m: Any) => [m.day, m.tab, m.fromParent ? "parent" : m.sender, kids(m), clip(m.message), m.images.length ? `${m.images.length} img` : ""].filter(Boolean).join(" | ")) }),
  activity: (d: Any) => ({ count: d.count, activities: d.activities.map((a: Any) => [a.day, a.time, a.type, kids(a), clip(a.message), a.images.length ? `${a.images.length} img` : ""].filter(Boolean).join(" | ")) }),
  photos: (d: Any) => ({ count: d.count, photos: d.photos.map((p: Any) => [p.day, p.source, kids(p), clip(p.caption, 60), p.url].filter(Boolean).join(" | ")) }),
  summaries: (d: Any) => ({ count: d.count, summaries: d.summaries.map((s: Any) => [s.day, s.child.name, `in ${s.checkIn ?? "-"}`, `out ${s.checkOut ?? "-"}`, Object.entries(s.counts).map(([k, v]) => `${k}:${v}`).join(","), `photos:${s.photos}`].join(" | ")) }),
  events: (d: Any) => ({ count: d.count, events: d.events.map((e: Any) => [e.start, e.end !== e.start ? "to " + e.end : "", e.name, e.holiday ? "holiday" : "", e.blackout ? "closed" : ""].filter(Boolean).join(" | ")) }),
  invoices: (d: Any) => ({ count: d.count, invoices: d.invoices.map((i: Any) => [i.day, kids(i), clip(i.description, 60), `amt ${i.amount}`, `bal ${i.balance}`, i.paid ? "paid" : "unpaid", i.dueDay ? "due " + i.dueDay : ""].filter(Boolean).join(" | ")) }),
  payments: (d: Any) => ({ count: d.count, payments: d.payments.map((p: Any) => [p.day, `amt ${p.amount}`, p.method, p.confirmationNumber ? "#" + p.confirmationNumber : ""].filter(Boolean).join(" | ")) }),
  documents: (d: Any) => ({ count: d.count, countsByGroup: d.countsByGroup, incompleteRequired: d.incompleteRequired, documents: d.documents.map((x: Any) => [x.group, x.completed ? "done" : "not done", x.name, kids(x)].filter(Boolean).join(" | ")) }),
};

export function registerTools(server: McpServer, api: ChildPilotApi) {
  const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
  const wrap =
    <T>(fn: (args: T) => Promise<unknown>) =>
    async (args: T) => {
      try {
        api.beginCall();
        return ok(await fn(args ?? ({} as T)));
      } catch (e) {
        const d = describeError(e);
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(d) }] };
      }
    };
  const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
  const view = z.enum(["full", "brief"]).optional().describe('"full" (default) or "brief": one short line per item');
  const date = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe(`${what} (YYYY-MM-DD, local daycare day)`);
  const limit = (d: number, max = 500) => z.number().int().min(1).max(max).optional().describe(`Max items (default ${d})`);
  const refreshRoster = z.boolean().optional().describe("Re-fetch the family roster instead of using the cache");

  server.registerTool(
    "childpilot_healthcheck",
    { title: "Health check", description: "Check sign-in and roster: daycare, children (all of them), token cache state and request counters. Signs in / refreshes tokens if needed.", inputSchema: { refreshRoster }, annotations: RO },
    wrap(async ({ refreshRoster }: Any) => {
      if (refreshRoster) await api.roster(true);
      return api.healthcheck();
    }),
  );

  server.registerTool(
    "childpilot_list_messages",
    {
      title: "List messages",
      description: "Messages for the whole family from both portal tabs: 'teachers_and_admins' (Teachers and Admins / staff messages) and 'admins_only' (Admins Only / admin messages). Newest first; each message is tagged with the children it concerns.",
      inputSchema: { tab: z.enum(["all", "teachers_and_admins", "admins_only"]).optional().describe("Default all"), limit: limit(50), since: date("Earliest day"), until: date("Latest day"), view },
      annotations: RO,
    },
    wrap(async ({ view, ...a }: Any) => {
      const d = await api.listMessages(a);
      return view === "brief" ? brief.messages(d) : d;
    }),
  );

  server.registerTool(
    "childpilot_list_activity",
    {
      title: "Daily activity feed",
      description: "Daily activity feed for all children (photos, meals, naps, potty, incidents, check-in/out, curriculum), newest first, with photo URLs and children tags. Entries hidden from the parent portal are omitted.",
      inputSchema: {
        limit: limit(50),
        since: date("Earliest day"),
        until: date("Latest day"),
        type: z.enum(["photo", "photos", "video", "meal", "nap", "reminder", "potty", "medicine", "incident", "check_in", "check_out", "curriculum"]).optional().describe("Filter by activity type; 'photos' = any entry with images"),
        view,
      },
      annotations: RO,
    },
    wrap(async ({ view, ...a }: Any) => {
      const d = await api.listActivity(a);
      return view === "brief" ? brief.activity(d) : d;
    }),
  );

  server.registerTool(
    "childpilot_list_daily_summaries",
    {
      title: "Daily summaries",
      description: "Per-day, per-child summaries (check-in/out times, meals, naps, activity counts, photo count, entry lines) built from the activity feed, the same way the portal's Daily Summary view is.",
      inputSchema: { days: z.number().int().min(1).max(120).optional().describe("Number of most recent days with activity (default 7)"), since: date("Earliest day"), until: date("Latest day"), view },
      annotations: RO,
    },
    wrap(async ({ view, ...a }: Any) => {
      const d = await api.dailySummaries(a);
      return view === "brief" ? brief.summaries(d) : d;
    }),
  );

  server.registerTool(
    "childpilot_list_photos",
    { title: "List photos", description: "Photo URLs from the activity feed and from messages, for all children, newest first.", inputSchema: { limit: limit(50), since: date("Earliest day"), until: date("Latest day"), view }, annotations: RO },
    wrap(async ({ view, ...a }: Any) => {
      const d = await api.listPhotos(a);
      return view === "brief" ? brief.photos(d) : d;
    }),
  );

  server.registerTool(
    "childpilot_list_events",
    { title: "List events", description: "School calendar events (holidays, closures, events) for all children, sorted by start date.", inputSchema: { start: date("Earliest day"), end: date("Latest day"), view }, annotations: RO },
    wrap(async ({ view, ...a }: Any) => {
      const d = await api.listEvents(a);
      return view === "brief" ? brief.events(d) : d;
    }),
  );

  server.registerTool(
    "childpilot_get_ical_feed_url",
    { title: "Get iCal feed URL", description: "The family's iCal subscription URL for the school calendar (Cloud Function getIcalFeedUrl). The URL contains a secret token.", inputSchema: {}, annotations: RO },
    wrap(async () => api.icalFeedUrl()),
  );

  server.registerTool(
    "childpilot_get_billing_summary",
    { title: "Billing summary", description: "Family balance and open invoice totals for the whole family.", inputSchema: {}, annotations: RO },
    wrap(async () => api.billingSummary()),
  );

  server.registerTool(
    "childpilot_list_invoices",
    { title: "List invoices", description: "Family invoices, newest first, with amounts, balances, due dates, line items and the child each invoice is for.", inputSchema: { limit: limit(100, 1000), unpaidOnly: z.boolean().optional(), view }, annotations: RO },
    wrap(async ({ view, ...a }: Any) => {
      const d = await api.listInvoices(a);
      return view === "brief" ? brief.invoices(d) : d;
    }),
  );

  server.registerTool(
    "childpilot_list_payments",
    { title: "List payments", description: "Family payments, newest first (amount, fee, method, confirmation number). Card/bank tokens are never returned.", inputSchema: { limit: limit(50, 1000), view }, annotations: RO },
    wrap(async ({ view, ...a }: Any) => {
      const d = await api.listPayments(a);
      return view === "brief" ? brief.payments(d) : d;
    }),
  );

  server.registerTool(
    "childpilot_list_documents",
    {
      title: "Documents and forms",
      description: "School documents and forms grouped like the portal: required, optional, and resources (download-only), with completion state, submissions and the children each applies to, plus other family uploads.",
      inputSchema: { group: z.enum(["all", "required", "optional", "resources"]).optional(), view },
      annotations: RO,
    },
    wrap(async ({ view, ...a }: Any) => {
      const d = await api.listDocuments(a);
      return view === "brief" ? brief.documents(d) : d;
    }),
  );

  server.registerTool(
    "childpilot_get_family_profile",
    { title: "Child and family profile", description: "All children (status, birth date, allergies), guardians, authorized pickups, emergency contacts and the family check-in code.", inputSchema: {}, annotations: RO },
    wrap(async () => api.familyProfile()),
  );
}
