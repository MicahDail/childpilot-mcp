/**
 * ChildPilot data access (read-only) on top of Firebase Auth + Firestore REST.
 * Each tool call makes as few requests as possible; the roster is cached on disk.
 */
import { FirebaseAuth, fetchWithRetry } from "./auth.js";
import { FirestoreClient, type Doc, type QuerySpec } from "./firestore.js";
import { HttpError, ParseError } from "./errors.js";
import { Roster, loadRoster, saveRoster, isStale, type ChildTag, type RosterEntry } from "./roster.js";

type Any = Record<string, any>;

export const TIMEZONE = () => process.env.CHILDPILOT_TIMEZONE || "America/Chicago";

export function localDay(iso: unknown, tz = TIMEZONE()): string | null {
  if (!iso) return null;
  const d = new Date(String(iso));
  if (isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
export function localTime(iso: unknown, tz = TIMEZONE()): string | null {
  if (!iso) return null;
  const d = new Date(String(iso));
  if (isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

/** Activity type labels, from the portal bundle's getActivityName(). */
export function activityName(a: Any, custom: Any[] = []): string {
  const t = Number(a.activityType);
  const fixed: Record<number, string> = { 0: "photo", 1: "video", 2: "meal", 3: "nap", 4: "reminder", 5: "potty", 6: "medicine", 7: "incident" };
  if (t in fixed) return fixed[t];
  if (t === 8) {
    const m = String(a.message || "").toLowerCase();
    if (m.includes("checked in")) return "check_in";
    if (m.includes("checked out")) return "check_out";
    return "curriculum";
  }
  const c = custom.find((x) => Number(x?.activityType) === t || Number(x?.id) === t);
  return c?.name ? String(c.name) : `custom_${t}`;
}

const GUARDIAN_TYPES: Record<number, string> = { 0: "guardian", 1: "authorized_pickup", 2: "emergency_contact" };

const stripHtml = (s: unknown) =>
  String(s ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();

const num = (v: unknown) => (typeof v === "number" ? v : v == null || v === "" ? null : Number(v));
const inRange = (day: string | null, from?: string, to?: string) => !!day && (!from || day >= from) && (!to || day <= to);

function imagesOf(d: Any): { url: string; thumbnailUrl: string | null }[] {
  const out: { url: string; thumbnailUrl: string | null }[] = [];
  for (const im of Array.isArray(d.images) ? d.images : []) {
    if (typeof im === "string") out.push({ url: im, thumbnailUrl: null });
    else if (im?.imageUrl) out.push({ url: im.imageUrl, thumbnailUrl: im.smallImageUrl || null });
  }
  if (!out.length && d.imageUrl) out.push({ url: d.imageUrl, thumbnailUrl: d.smallImageUrl || null });
  return out;
}
function filesOf(d: Any): { name: string | null; url: string }[] {
  return (Array.isArray(d.files) ? d.files : [])
    .map((f: any) => (typeof f === "string" ? { name: null, url: f } : { name: f?.name || f?.fileName || null, url: f?.url || f?.fileUrl || "" }))
    .filter((f: any) => f.url);
}

export class ChildPilotApi {
  readonly auth: FirebaseAuth;
  readonly fs: FirestoreClient;
  private rosterMem: Roster | null = null;
  private rosterInflight: Promise<Roster> | null = null;
  private daycareDoc: Doc | null = null;
  private familyDoc: Doc | null = null;
  calls = 0;

  constructor(auth = new FirebaseAuth(), fs?: FirestoreClient, private readonly fetchImpl: typeof fetch = fetch) {
    this.auth = auth;
    this.fs = fs ?? new FirestoreClient(auth);
  }

  beginCall() {
    this.calls++;
  }

  // ---------- roster ----------

  async roster(refresh = false): Promise<Roster> {
    if (this.rosterMem && !refresh && !isStale(this.rosterMem.entry)) return this.rosterMem;
    if (this.rosterInflight) return this.rosterInflight;
    this.rosterInflight = this.loadRoster(refresh).finally(() => (this.rosterInflight = null));
    return this.rosterInflight;
  }

  private async loadRoster(refresh: boolean): Promise<Roster> {
    const { uid } = await this.auth.getToken();
    if (!refresh) {
      const cached = loadRoster(uid);
      if (cached && !isStale(cached)) return (this.rosterMem = new Roster(cached));
    }
    const user = await this.fs.getDoc(`users/${uid}`);
    if (!user) throw new ParseError("No users/{uid} profile document for the signed-in account", "load roster");
    const alias = process.env.CHILDPILOT_DAYCARE_ALIAS || user.daycareAlias || null;
    const schools: Any[] = Array.isArray(user.daycares) ? user.daycares : [];
    const school = schools.find((d) => alias && d.alias === alias) || schools[0];
    const daycareName = school?.name;
    const familyGUID = school?.familyGUID || user.familyGUID;
    if (!daycareName || !familyGUID) throw new ParseError("Profile document has no daycare name or familyGUID", "load roster");
    const kids = await this.fs.runQuery({
      parent: `daycares/${daycareName}`,
      collection: "children",
      where: [
        { field: "familyGUID", op: "EQUAL", value: familyGUID },
        { field: "isDeleted", op: "EQUAL", value: false },
      ],
    });
    const entry: RosterEntry = {
      uid,
      daycareName,
      daycareAlias: school?.alias || alias,
      familyGUID,
      guardianGUID: school?.guardianGUID || user.guardianGUID || null,
      familyCheckInCode: user.familyCheckInCode ?? null,
      children: kids.map((k) => ({
        guid: k.GUID || k._id!,
        name: [k.fName, k.lName].filter(Boolean).join(" ").replace(/\s+/g, " ").trim() || String(k._id),
        status: k.status ?? null,
      })),
      fetchedAt: new Date().toISOString(),
    };
    saveRoster(entry);
    this.familyDoc = null;
    return (this.rosterMem = new Roster(entry));
  }

  private async dc(): Promise<string> {
    return `daycares/${(await this.roster()).entry.daycareName}`;
  }

  private async family(): Promise<Doc | null> {
    if (this.familyDoc) return this.familyDoc;
    const r = await this.roster();
    this.familyDoc = await this.fs.getDoc(`daycares/${r.entry.daycareName}/families/${r.entry.familyGUID}`);
    return this.familyDoc;
  }

  private async daycare(): Promise<Doc | null> {
    if (this.daycareDoc) return this.daycareDoc;
    this.daycareDoc = await this.fs.getDoc(await this.dc());
    return this.daycareDoc;
  }

  // ---------- health ----------

  async healthcheck() {
    const r = await this.roster();
    return {
      ok: true,
      daycare: r.entry.daycareName,
      daycareAlias: r.entry.daycareAlias,
      children: r.children.map((c) => ({ name: c.name, status: c.status })),
      rosterFetchedAt: r.entry.fetchedAt,
      token: this.auth.cachedSummary(),
      authStats: this.auth.stats,
      firestoreRequests: this.fs.requests,
      credentialsConfigured: this.auth.credentialsConfigured(),
      timezone: TIMEZONE(),
    };
  }

  // ---------- messages ----------

  async listMessages(a: { tab?: "teachers_and_admins" | "admins_only" | "all"; limit?: number; since?: string; until?: string }) {
    const r = await this.roster();
    const tab = a.tab || "all";
    const limit = a.limit ?? 50;
    const docs = await this.fs.runQuery({
      parent: await this.dc(),
      collection: "messages",
      where: [
        { field: "familyGUIDs", op: "ARRAY_CONTAINS", value: r.entry.familyGUID },
        { field: "isDeleted", op: "EQUAL", value: false },
      ],
      orderBy: [{ field: "date", direction: "DESCENDING" }],
      limit: Math.max(limit * (tab === "all" ? 1 : 2), 40),
    });
    const all = docs.map((m) => ({
      id: m.GUID || m._id,
      tab: m.isPrivateMessage ? "admins_only" : "teachers_and_admins",
      date: m.date ?? null,
      day: localDay(m.date),
      fromParent: !!m.fromParent,
      sender: m.fromParent ? "parent" : m.senderName || null,
      message: stripHtml(m.message),
      images: imagesOf(m),
      files: filesOf(m),
      ...(({ children, scope }) => ({ children, childrenScope: scope, ...((m.familyGUIDs || []).length > 1 ? { broadcast: true } : {}) }))(r.tagIdsOrAll(m.childGUIDs)),
    }));
    const filtered = all
      .filter((m) => tab === "all" || m.tab === tab)
      .filter((m) => (!a.since && !a.until) || inRange(m.day, a.since, a.until))
      .slice(0, limit);
    return {
      tab,
      count: filtered.length,
      countsByTab: {
        teachers_and_admins: all.filter((m) => m.tab === "teachers_and_admins").length,
        admins_only: all.filter((m) => m.tab === "admins_only").length,
      },
      messages: filtered,
    };
  }

  // ---------- activity ----------

  private async activityDocs(limit: number, since?: string): Promise<Doc[]> {
    const r = await this.roster();
    const where: QuerySpec["where"] = [
      { field: "familyGUIDs", op: "ARRAY_CONTAINS", value: r.entry.familyGUID },
      { field: "isDeleted", op: "EQUAL", value: false },
    ];
    if (since) where.push({ field: "date", op: "GREATER_THAN_OR_EQUAL", value: { __ts: `${since}T00:00:00Z` } });
    return this.fs.runQuery({
      parent: await this.dc(),
      collection: "activityFeed",
      where,
      orderBy: [{ field: "date", direction: "DESCENDING" }],
      limit,
    });
  }

  private async mapActivity(docs: Doc[]) {
    const r = await this.roster();
    const custom = ((await this.daycare())?.customActivities as Any[]) || [];
    return docs
      .filter((a) => !a.hiddenFromParentPortal)
      .map((a) => {
        const type = activityName(a, custom);
        return {
          id: a.GUID || a._id,
          type,
          date: a.date ?? null,
          day: localDay(a.date),
          time: a.time || localTime(a.date),
          message: stripHtml(a.message),
          ...(a.mealType ? { mealType: a.mealType } : {}),
          ...(a.potty || a.pottyType ? { potty: a.potty ?? a.pottyType } : {}),
          ...(type === "nap" ? { napStart: a.napStartTime || null, napEnd: a.napEndTime || null } : {}),
          images: imagesOf(a),
          files: filesOf(a),
          children: r.tagIds(a.childGUIDs),
          ...((a.familyGUIDs || []).length > 1 ? { sharedWithClass: true } : {}),
        };
      });
  }

  async listActivity(a: { limit?: number; since?: string; until?: string; type?: string }) {
    const limit = a.limit ?? 50;
    const docs = await this.activityDocs(a.type || a.since || a.until ? Math.max(limit * 3, 150) : limit, a.since);
    let items = await this.mapActivity(docs);
    if (a.type) items = items.filter((x) => x.type === a.type || (a.type === "photos" && x.images.length > 0));
    if (a.since || a.until) items = items.filter((x) => inRange(x.day, a.since, a.until));
    items = items.slice(0, limit);
    return { count: items.length, fetched: docs.length, activities: items };
  }

  async listPhotos(a: { limit?: number; since?: string; until?: string }) {
    const limit = a.limit ?? 50;
    const docs = await this.activityDocs(Math.max(limit * 4, 200), a.since);
    const msgs = await this.fs.runQuery({
      parent: await this.dc(),
      collection: "messages",
      where: [
        { field: "familyGUIDs", op: "ARRAY_CONTAINS", value: (await this.roster()).entry.familyGUID },
        { field: "isDeleted", op: "EQUAL", value: false },
      ],
      orderBy: [{ field: "date", direction: "DESCENDING" }],
      limit: 100,
    });
    const r = await this.roster();
    const photos: Any[] = [];
    for (const x of await this.mapActivity(docs))
      for (const im of x.images) photos.push({ source: "activity", activityId: x.id, type: x.type, date: x.date, day: x.day, url: im.url, thumbnailUrl: im.thumbnailUrl, caption: x.message, children: x.children });
    for (const m of msgs)
      for (const im of imagesOf(m))
        photos.push({ source: "message", messageId: m.GUID || m._id, date: m.date ?? null, day: localDay(m.date), url: im.url, thumbnailUrl: im.thumbnailUrl, caption: stripHtml(m.message), children: r.tagIdsOrAll(m.childGUIDs).children });
    const out = photos.filter((p) => (!a.since && !a.until) || inRange(p.day, a.since, a.until)).sort((x, y) => String(y.date).localeCompare(String(x.date))).slice(0, limit);
    return { count: out.length, photos: out };
  }

  /** Daily summaries: the portal builds these client-side from each day's activity entries for one child. */
  async dailySummaries(a: { since?: string; until?: string; days?: number }) {
    const r = await this.roster();
    const days = a.days ?? 7;
    const docs = await this.activityDocs(a.since ? 1000 : Math.max(days * 40, 200), a.since);
    const items = await this.mapActivity(docs);
    const raw = new Map<any, any[]>(docs.map((d) => [d.GUID || d._id, d.childGUIDs || []]));
    const groups = new Map<string, Any>();
    for (const it of items) {
      if (!it.day) continue;
      if ((a.since || a.until) && !inRange(it.day, a.since, a.until)) continue;
      if (!it.children.length && (raw.get(it.id) || []).length) continue;
      const kids = it.children.length ? it.children : r.all();
      for (const c of kids) {
        const key = `${it.day}|${c.guid}`;
        if (!groups.has(key)) groups.set(key, { day: it.day, child: c, counts: {}, checkIn: null, checkOut: null, meals: [], naps: [], photos: 0, entries: [] });
        const g = groups.get(key)!;
        g.counts[it.type] = (g.counts[it.type] || 0) + 1;
        if (it.type === "check_in") g.checkIn = g.checkIn && g.checkIn < it.time! ? g.checkIn : it.time;
        if (it.type === "check_out" && (!g.checkOut || g.checkOut < it.time!)) g.checkOut = it.time;
        if (it.type === "meal") g.meals.push({ time: it.time, mealType: (it as any).mealType ?? null, message: it.message });
        if (it.type === "nap") g.naps.push({ start: (it as any).napStart, end: (it as any).napEnd, message: it.message });
        g.photos += it.images.length;
        g.entries.push([it.time, it.type, it.message].filter(Boolean).join(" | "));
      }
    }
    let summaries = [...groups.values()].sort((x, y) => y.day.localeCompare(x.day) || x.child.name.localeCompare(y.child.name));
    if (!a.since && !a.until) {
      const keep = new Set([...new Set(summaries.map((s) => s.day))].slice(0, days));
      summaries = summaries.filter((s) => keep.has(s.day));
    }
    return { count: summaries.length, timezone: TIMEZONE(), note: "Derived by grouping the activity feed per local day and child, as the portal's Daily Summary view does.", summaries };
  }

  // ---------- events ----------

  async listEvents(a: { start?: string; end?: string }) {
    const r = await this.roster();
    const docs = await this.fs.runQuery({
      parent: await this.dc(),
      collection: "events",
      where: [{ field: "isDeleted", op: "EQUAL", value: false }],
    });
    const events = docs
      .map((e) => {
        const start = e.startDateString && /^\d+\/\d+\/\d{4}$/.test(e.startDateString) ? isoFromMDY(e.startDateString) : localDay(e.startDate);
        const end = e.endDateString && /^\d+\/\d+\/\d{4}$/.test(e.endDateString) ? isoFromMDY(e.endDateString) : localDay(e.endDate) || start;
        return {
          id: e.GUID || e._id,
          name: e.name ?? null,
          start,
          end,
          startTime: e.startTime || null,
          endTime: e.endTime || null,
          holiday: !!e.isHoliday,
          blackout: !!e.isBlackout,
          children: r.all(),
        };
      })
      .filter((e) => !a.start || (e.end || e.start || "") >= a.start)
      .filter((e) => !a.end || (e.start || "") <= a.end)
      .sort((x, y) => String(x.start).localeCompare(String(y.start)));
    return { count: events.length, events };
  }

  async icalFeedUrl() {
    const r = await this.roster();
    const res = await fetchWithRetry(
      "https://us-central1-quickkidz-c0638.cloudfunctions.net/getIcalFeedUrl",
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${(await this.auth.getToken()).idToken}` },
        body: JSON.stringify({ data: { daycareAlias: r.entry.daycareAlias, familyGUID: r.entry.familyGUID } }),
      },
      "get iCal feed URL",
      this.fetchImpl,
    );
    const j: any = await res.json().catch(() => null);
    if (!res.ok) throw new HttpError(`getIcalFeedUrl: HTTP ${res.status}`, res.status, "get iCal feed URL");
    const url: string | undefined = j?.result?.url;
    if (!url) throw new ParseError("getIcalFeedUrl returned no url", "get iCal feed URL");
    return { url, note: "Subscribe to this URL from a calendar app. It contains a secret token; treat it like a password." };
  }

  // ---------- billing ----------

  async listInvoices(a: { limit?: number; unpaidOnly?: boolean }) {
    const r = await this.roster();
    const docs = await this.fs.runQuery({
      parent: await this.dc(),
      collection: "invoices",
      where: [
        { field: "familyGUID", op: "EQUAL", value: r.entry.familyGUID },
        { field: "isDeleted", op: "EQUAL", value: false },
      ],
      orderBy: [{ field: "date", direction: "DESCENDING" }],
    });
    let invoices = docs.map((i) => ({
      id: i.GUID || i._id,
      date: i.date ?? null,
      day: localDay(i.date),
      dueDay: localDay(i.dueDate),
      description: i.description || (Array.isArray(i.items) ? i.items.map((x: Any) => x?.name).filter(Boolean).join("; ") : null) || null,
      type: i.type || null,
      amount: num(i.amount),
      balance: num(i.balance),
      paid: !!i.paid,
      discountAmount: num(i.discountAmount),
      lateFee: num(i.lateFee),
      items: (Array.isArray(i.items) ? i.items : []).map((x: Any) => ({ name: x?.name ?? null, ...(x?.debit != null ? { debit: num(x.debit) } : {}) })),
      memo: i.memo || null,
      children: r.tagIds([i.childGUID]).length ? r.tagIds([i.childGUID]) : i.childName ? [{ guid: "", name: i.childName }] : r.all(),
    }));
    if (a.unpaidOnly) invoices = invoices.filter((i) => !i.paid || (i.balance ?? 0) > 0);
    if (a.limit) invoices = invoices.slice(0, a.limit);
    return { count: invoices.length, currency: "USD (amounts in dollars)", invoices };
  }

  async listPayments(a: { limit?: number }) {
    const r = await this.roster();
    const docs = await this.fs.runQuery({
      parent: await this.dc(),
      collection: "payments",
      where: [
        { field: "familyGUID", op: "EQUAL", value: r.entry.familyGUID },
        { field: "isDeleted", op: "EQUAL", value: false },
      ],
      orderBy: [{ field: "date", direction: "DESCENDING" }],
      ...(a.limit ? { limit: a.limit } : {}),
    });
    const payments = docs.map((p) => ({
      id: p.GUID || p._id,
      date: p.date ?? null,
      day: localDay(p.date),
      amount: num(p.amount),
      fee: num(p.fee),
      method: p.paymentMethodName || p.paymentMethod || null,
      confirmationNumber: p.confirmationNumber ?? null,
      payer: p.payerName || null,
      description: p.description || p.memo || null,
      invoicesApplied: Array.isArray(p.paidInvoiceGUIDs) ? p.paidInvoiceGUIDs.length : null,
      children: r.all(),
      childrenScope: "family",
    }));
    return { count: payments.length, currency: "USD (amounts in dollars)", payments };
  }

  async billingSummary() {
    const r = await this.roster();
    const fam = await this.family();
    const inv = await this.listInvoices({});
    const open = inv.invoices.filter((i) => (i.balance ?? 0) !== 0);
    return {
      familyBalance: num(fam?.balance),
      familyBalanceV2: num(fam?.balanceV2),
      openInvoiceBalanceSum: Math.round(inv.invoices.reduce((s, i) => s + (i.balance ?? 0), 0) * 100) / 100,
      openInvoices: open.length,
      invoiceCount: inv.count,
      currency: "USD (amounts in dollars)",
      children: r.all(),
    };
  }

  // ---------- documents ----------

  async listDocuments(a: { group?: "all" | "required" | "optional" | "resources" }) {
    const r = await this.roster();
    const parent = await this.dc();
    const school = await this.fs.runQuery({
      parent,
      collection: "documents",
      where: [{ field: "isDeleted", op: "EQUAL", value: false }],
      orderBy: [{ field: "createdDate", direction: "DESCENDING" }],
    });
    const fam = await this.fs.runQuery({
      parent,
      collection: "docs",
      where: [
        { field: "familyGUID", op: "EQUAL", value: r.entry.familyGUID },
        { field: "isDeleted", op: "EQUAL", value: false },
      ],
      orderBy: [{ field: "createdDate", direction: "DESCENDING" }],
    });
    const active = r.activeChildren;
    const childDocs = new Map<string, Any>();
    for (const c of r.children) {
      const d = await this.fs.getDoc(`${parent}/children/${c.guid}`);
      if (d) childDocs.set(c.guid, d);
    }
    const ids = (arr: any) => (Array.isArray(arr) ? arr.map((x: any) => (typeof x === "string" ? x : x?.GUID)).filter(Boolean) : []);
    const visible = fam.filter((d) => !d.hideFromParents);
    const submissionsFor = (s: Any) =>
      visible.filter((d) => (s.isFillablePDF ? d.schoolDocGUID === s.GUID : d.formID ? d.formID === s.formID || d.schoolDocGUID === s.GUID : d.schoolDocGUID === s.GUID));
    const out: Any[] = [];
    for (const s of school) {
      if (s.hideFromParents) continue;
      const accessible = ids(s.accessibleForClasses);
      const accessibleKids = accessible.length ? active.filter((c) => ids(childDocs.get(c.guid)?.classGUID).some((g) => accessible.includes(g))) : active;
      const reqClasses = ids(s.requiredByClasses);
      const reqChildren = ids(s.requiredForChildren);
      const requiredFor = s.downloadOnly
        ? []
        : active.filter(
            (c) =>
              ids(childDocs.get(c.guid)?.classGUID).some((g) => reqClasses.includes(g)) ||
              (s.isRequiredForEachChild && reqChildren.includes(c.guid)) ||
              (!reqClasses.length && !reqChildren.length && (s.isRequired || s.isPreRegRequired || s.requiresParentAndTeacherCompletion)),
          );
      if (accessible.length && !accessibleKids.length && !requiredFor.length) continue;
      const subs = submissionsFor(s);
      let completed = s.isFillablePDF
        ? subs.some((d) => d.schoolDocGUID === s.GUID)
        : s.formID
          ? visible.some((d) => d.formID === s.formID && (!s.requiresParentAndTeacherCompletion || d.hasParentCompleted))
          : subs.length > 0;
      const group = s.downloadOnly ? "resources" : (s.isRequired || s.isPreRegRequired || s.requiresParentAndTeacherCompletion) && requiredFor.length ? "required" : "optional";
      out.push({
        id: s.GUID || s._id,
        name: s.name ?? null,
        description: stripHtml(s.description) || null,
        group,
        groupName: s.groupName || null,
        completed,
        requiredFor: requiredFor.map((c) => ({ guid: c.guid, name: c.name })),
        isForm: !!s.formID,
        fillablePdf: !!s.isFillablePDF,
        url: s.url || null,
        createdDate: s.createdDate ?? null,
        submissions: subs.map((d) => ({
          id: d.GUID || d._id,
          name: d.name ?? null,
          date: d.createdDate ?? null,
          url: d.url || null,
          child: d.childGUID ? r.ref(d.childGUID) : null,
          parentCompleted: d.hasParentCompleted ?? null,
          teacherCompleted: d.hasTeacherCompleted ?? null,
        })),
        children: requiredFor.length ? requiredFor.map((c) => ({ guid: c.guid, name: c.name })) : accessibleKids.map((c) => ({ guid: c.guid, name: c.name })),
      });
    }
    const g = a.group || "all";
    const docs = g === "all" ? out : out.filter((d) => d.group === g);
    const known = new Set(school.map((s) => s.GUID || s._id));
    const otherUploads = visible
      .filter((d) => !d.schoolDocGUID || !known.has(d.schoolDocGUID))
      .filter((d) => !school.some((s) => s.formID && s.formID === d.formID))
      .map((d) => ({ id: d.GUID || d._id, name: d.name ?? null, date: d.createdDate ?? null, url: d.url || null, child: d.childGUID ? r.ref(d.childGUID) : null }));
    return {
      count: docs.length,
      countsByGroup: { required: out.filter((d) => d.group === "required").length, optional: out.filter((d) => d.group === "optional").length, resources: out.filter((d) => d.group === "resources").length },
      incompleteRequired: out.filter((d) => d.group === "required" && !d.completed).length,
      documents: docs,
      otherFamilyUploads: otherUploads,
    };
  }

  // ---------- profile ----------

  async familyProfile() {
    const r = await this.roster();
    const parent = await this.dc();
    const fam = await this.family();
    const kids: Doc[] = [];
    for (const c of r.children) {
      const d = await this.fs.getDoc(`${parent}/children/${c.guid}`);
      if (d) kids.push(d);
    }
    const people = await this.fs.runQuery({
      parent,
      collection: "guardians",
      where: [
        { field: "familyGUID", op: "EQUAL", value: r.entry.familyGUID },
        { field: "isDeleted", op: "EQUAL", value: false },
      ],
    });
    const person = (g: Doc) => ({
      id: g.GUID || g._id,
      name: g.name || [g.fName, g.lName].filter(Boolean).join(" "),
      relationship: g.relationship || null,
      email: g.email || null,
      primaryPhone: g.primaryPhone || null,
      alternatePhone: g.alternatePhone || null,
      address: [g.address, g.address2, g.city, g.state, g.zip].filter(Boolean).join(", ") || null,
      children: Array.isArray(g.childrenInfo) ? g.childrenInfo.map((c: Any) => r.ref(c?.GUID || c?.childGUID)).filter((c: ChildTag) => c.guid) : r.all(),
    });
    const byType = (t: number) => people.filter((g) => Number(g.guardianType ?? 0) === t).map(person);
    return {
      family: { name: fam?.name ?? null, status: fam?.status ?? null, checkInCode: fam?.checkInCode ?? r.entry.familyCheckInCode ?? null },
      daycare: r.entry.daycareName,
      children: kids.map((k) => ({
        id: k.GUID || k._id,
        name: [k.fName, k.lName].filter(Boolean).join(" "),
        status: k.status ?? null,
        dateOfBirth: k.dateOfBirthString || (k.dateOfBirth ? String(k.dateOfBirth).slice(0, 10) : null),
        gender: k.gender || null,
        enrollmentDate: k.enrollmentDateString || (k.enrollmentDate ? String(k.enrollmentDate).slice(0, 10) : null),
        allergies: k.allergies || null,
        photoUrl: k.imageUrl || null,
        checkInCode: k.familyInfo?.checkInCode ?? null,
      })),
      guardians: byType(0),
      authorizedPickups: byType(1),
      emergencyContacts: byType(2),
      otherContacts: people.filter((g) => !(Number(g.guardianType ?? 0) in GUARDIAN_TYPES)).map(person),
    };
  }
}

function isoFromMDY(s: string): string {
  const [m, d, y] = s.split("/").map(Number);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
