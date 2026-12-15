import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { tempCache, makeApi, FIXTURES, DAYCARE } from "./helpers.js";
import { tokenCachePath } from "../src/auth.js";
import { rosterPath } from "../src/roster.js";
import { activityName, localDay } from "../src/api.js";
import { fromValue, toValue, buildStructuredQuery } from "../src/firestore.js";
import { redact, registerSecret, describeError } from "../src/errors.js";

beforeEach(() => tempCache());

describe("auth + roster", () => {
  it("signs in once, caches tokens privately, and builds the roster", async () => {
    const { api, auth } = makeApi();
    const h = await api.healthcheck();
    expect(h.ok).toBe(true);
    expect(h.daycare).toBe("Example Daycare");
    expect(h.children.length).toBe(4);
    expect(auth.stats.passwordLogins).toBe(1);
    expect(fs.statSync(tokenCachePath()).mode & 0o777).toBe(0o600);
    expect(fs.existsSync(rosterPath())).toBe(true);
    // second call reuses memory; a fresh instance reuses the disk caches
    await api.healthcheck();
    expect(auth.stats.passwordLogins).toBe(1);
    const again = makeApi();
    await again.api.healthcheck();
    expect(again.auth.stats.passwordLogins).toBe(0);
    expect(again.log.filter((l) => l.url.includes("firestore")).length).toBe(0);
  });

  it("refreshes an expired cached ID token instead of signing in again", async () => {
    const { api } = makeApi();
    await api.healthcheck();
    const c = JSON.parse(fs.readFileSync(tokenCachePath(), "utf8"));
    c.expiresAt = Date.now() - 1000;
    fs.writeFileSync(tokenCachePath(), JSON.stringify(c));
    const next = makeApi();
    await next.api.healthcheck();
    expect(next.auth.stats.refreshes).toBe(1);
    expect(next.auth.stats.passwordLogins).toBe(0);
  });

  it("falls back to password login when the refresh token is rejected", async () => {
    const { api } = makeApi();
    await api.healthcheck();
    const c = JSON.parse(fs.readFileSync(tokenCachePath(), "utf8"));
    c.expiresAt = 0;
    fs.writeFileSync(tokenCachePath(), JSON.stringify(c));
    const next = makeApi({ refreshStatus: 400 });
    await next.api.healthcheck();
    expect(next.auth.stats.passwordLogins).toBe(1);
  });

  it("reports missing credentials", async () => {
    delete process.env.CHILDPILOT_PASSWORD;
    const { api } = makeApi();
    await expect(api.healthcheck()).rejects.toMatchObject({ cause: "credential_missing" });
  });

  it("backs off after a rejected password", async () => {
    const { api } = makeApi({ signInStatus: 400 });
    await expect(api.healthcheck()).rejects.toMatchObject({ cause: "credential_rejected" });
    await expect(api.healthcheck()).rejects.toMatchObject({ cause: "login_backoff" });
  });
});

describe("errors and retries", () => {
  it("retries HTTP 429 then succeeds", async () => {
    const { api } = makeApi({ fail429Times: 2 });
    const h = await api.healthcheck();
    expect(h.ok).toBe(true);
  });
  it("maps permission denied", async () => {
    const { api } = makeApi({ firestoreStatus: 403 });
    await expect(api.healthcheck()).rejects.toMatchObject({ cause: "permission_denied" });
  });
  it("maps network errors", async () => {
    const { api } = makeApi({ networkError: true });
    await expect(api.healthcheck()).rejects.toMatchObject({ cause: "network_error" });
  });
  it("redacts secrets", () => {
    registerSecret("supersecretpw");
    const s = redact("pw supersecretpw Bearer abc.def.ghi refreshToken=xyz https://x/?token=abc&key=AIza");
    expect(s).not.toContain("supersecretpw");
    expect(s).not.toContain("abc.def.ghi");
    expect(s).not.toContain("xyz");
    expect(describeError(new Error("boom")).cause).toBe("unknown");
  });
});

describe("firestore value conversion", () => {
  it("round-trips typed values", () => {
    const v = { a: 1, b: "x", c: [true, null], d: { e: 2.5 }, t: { __ts: "2026-01-01T00:00:00Z" } };
    const enc = toValue(v) as any;
    const dec = fromValue(enc);
    expect(dec.a).toBe(1);
    expect(dec.c).toEqual([true, null]);
    expect(dec.d.e).toBe(2.5);
    expect(fromValue({ timestampValue: "2026-01-01T00:00:00Z" })).toBe("2026-01-01T00:00:00Z");
    expect(fromValue({ referenceValue: "projects/p/databases/(default)/documents/a/b" })).toBe("a/b");
    const q = buildStructuredQuery({ collection: "c", where: [{ field: "x", op: "EQUAL", value: 1 }, { field: "y", op: "ARRAY_CONTAINS", value: "z" }], limit: 3 });
    expect(q.where.compositeFilter.filters.length).toBe(2);
  });
  it("labels activity types and local days", () => {
    expect(activityName({ activityType: 0 })).toBe("photo");
    expect(activityName({ activityType: 8, message: "KidA checked in by X" })).toBe("check_in");
    expect(activityName({ activityType: 8, message: "KidA checked out" })).toBe("check_out");
    expect(activityName({ activityType: 8, message: "Lesson" })).toBe("curriculum");
    expect(activityName({ activityType: 12 }, [{ activityType: 12, name: "Custom" }])).toBe("Custom");
    expect(activityName({ activityType: 12 })).toBe("custom_12");
    expect(localDay("2026-12-12T03:00:00Z", "America/Chicago")).toBe("2026-12-11");
  });
});

describe("feature tools", () => {
  it("lists messages from both tabs, tagged with family children only", async () => {
    const { api } = makeApi();
    const all = await api.listMessages({ limit: 500 });
    expect(all.count).toBeGreaterThan(10);
    expect(all.countsByTab.admins_only).toBeGreaterThan(0);
    expect(all.countsByTab.teachers_and_admins).toBeGreaterThan(0);
    const names = new Set((await api.roster()).names());
    for (const m of all.messages) for (const c of m.children) expect(names.has(c.name)).toBe(true);
    const admins = await api.listMessages({ tab: "admins_only", limit: 500 });
    expect(admins.messages.every((m) => m.tab === "admins_only")).toBe(true);
    const staff = await api.listMessages({ tab: "teachers_and_admins", limit: 500 });
    expect(staff.messages.every((m) => m.tab === "teachers_and_admins")).toBe(true);
    const ranged = await api.listMessages({ since: "2026-10-01", until: "2026-10-31", limit: 500 });
    expect(ranged.messages.every((m) => m.day! >= "2026-10-01" && m.day! <= "2026-10-31")).toBe(true);
  });

  it("lists activity, photos and derived daily summaries", async () => {
    const { api } = makeApi();
    const a = await api.listActivity({ limit: 500 });
    expect(a.count).toBeGreaterThan(10);
    const names = new Set((await api.roster()).names());
    for (const x of a.activities) for (const c of x.children) expect(names.has(c.name)).toBe(true);
    const naps = await api.listActivity({ type: "nap", limit: 500 });
    expect(naps.activities.every((x) => x.type === "nap")).toBe(true);
    const p = await api.listPhotos({ limit: 500 });
    expect(p.count).toBeGreaterThan(0);
    const s = await api.dailySummaries({ days: 5 });
    expect(s.count).toBeGreaterThan(0);
    expect(new Set(s.summaries.map((x: any) => x.day)).size).toBeLessThanOrEqual(5);
    for (const x of s.summaries) expect(names.has(x.child.name)).toBe(true);
  });

  it("lists events and the iCal feed URL (with bearer auth)", async () => {
    const { api, log } = makeApi();
    const e = await api.listEvents({});
    expect(e.count).toBe(Object.keys(FIXTURES).filter((p) => p.startsWith(DAYCARE + "/events/")).length);
    expect(e.events[0].start! <= e.events[e.events.length - 1].start!).toBe(true);
    const future = await api.listEvents({ start: "2027-01-01" });
    expect(future.events.every((x) => (x.end || x.start)! >= "2027-01-01")).toBe(true);
    const ical = await api.icalFeedUrl();
    expect(ical.url).toContain("getIcalFeed");
    expect(log.find((l) => l.url.includes("getIcalFeedUrl"))!.auth).toMatch(/^Bearer /);
  });

  it("returns billing data without payment tokens", async () => {
    const { api } = makeApi();
    const b = await api.billingSummary();
    expect(b.invoiceCount).toBeGreaterThan(0);
    const inv = await api.listInvoices({});
    expect(inv.count).toBe(b.invoiceCount);
    expect(inv.invoices[0].day! >= inv.invoices[inv.invoices.length - 1].day!).toBe(true);
    const unpaid = await api.listInvoices({ unpaidOnly: true, limit: 2 });
    expect(unpaid.count).toBeLessThanOrEqual(2);
    const pay = await api.listPayments({});
    expect(pay.count).toBeGreaterThan(0);
    expect(JSON.stringify(pay)).not.toMatch(/"token"/);
  });

  it("groups documents and returns the family profile", async () => {
    const { api } = makeApi();
    const d = await api.listDocuments({});
    expect(d.count).toBeGreaterThan(0);
    expect(d.countsByGroup.required + d.countsByGroup.optional + d.countsByGroup.resources).toBe(d.count);
    const req = await api.listDocuments({ group: "required" });
    expect(req.documents.every((x: any) => x.group === "required")).toBe(true);
    const prof = await api.familyProfile();
    expect(prof.children.length).toBe(4);
    expect(prof.guardians.length).toBeGreaterThan(0);
    expect(prof.authorizedPickups.length).toBeGreaterThan(0);
    expect(prof.emergencyContacts.length).toBeGreaterThan(0);
    expect(prof.family.checkInCode).toBeTruthy();
  });

  it("uses few requests: roster cached, one query per list", async () => {
    const { api, fsClient } = makeApi();
    await api.listMessages({});
    const after = fsClient.requests;
    expect(after).toBeLessThanOrEqual(4); // user doc + children query + messages query
    await api.listMessages({});
    expect(fsClient.requests - after).toBe(1);
  });
});
