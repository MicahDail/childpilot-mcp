/** Offline test harness: a fake fetch that serves scrubbed Firestore fixtures plus fake Firebase Auth. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FirebaseAuth } from "../src/auth.js";
import { FirestoreClient, toValue, type Doc } from "../src/firestore.js";
import { ChildPilotApi } from "../src/api.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES: Record<string, Doc> = JSON.parse(fs.readFileSync(path.join(here, "..", "fixtures", "docs.json"), "utf8"));
export const UID = Object.keys(FIXTURES).find((p) => p.startsWith("users/"))!.split("/")[1];
export const DAYCARE = "daycares/Example Daycare";

export function toDoc(p: string, fields: Doc) {
  const f: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k === "_id") continue;
    f[k] = typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && /date|Date$/.test(k) ? { timestampValue: v } : toValue(v);
  }
  return { name: "projects/quickkidz-c0638/databases/(default)/documents/" + p, fields: f };
}

function cmp(a: any, b: any) {
  if (a === b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return a < b ? -1 : 1;
}

function matches(doc: Doc, w: any): boolean {
  if (!w) return true;
  if (w.compositeFilter) return w.compositeFilter.filters.every((f: any) => matches(doc, f));
  const ff = w.fieldFilter;
  const v = doc[ff.field.fieldPath];
  const q = ff.value.stringValue ?? ff.value.booleanValue ?? (ff.value.integerValue != null ? Number(ff.value.integerValue) : undefined) ?? ff.value.timestampValue;
  switch (ff.op) {
    case "EQUAL":
      return v === q;
    case "ARRAY_CONTAINS":
      return Array.isArray(v) && v.includes(q);
    case "GREATER_THAN_OR_EQUAL":
      return v != null && String(v) >= String(q);
    case "LESS_THAN_OR_EQUAL":
      return v != null && String(v) <= String(q);
    default:
      return false;
  }
}

export interface FakeOpts {
  signInStatus?: number;
  signInError?: string;
  refreshStatus?: number;
  firestoreStatus?: number;
  fail429Times?: number;
  networkError?: boolean;
  icalStatus?: number;
}

export function makeFakeFetch(opts: FakeOpts = {}) {
  const log: { url: string; body?: any; auth?: string }[] = [];
  let n429 = opts.fail429Times ?? 0;
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const fake = (async (input: any, init: any = {}) => {
    const url = String(input);
    const headers = (init.headers || {}) as Record<string, string>;
    const body = typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : init.body;
    log.push({ url, body, auth: headers.authorization });
    if (opts.networkError) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    if (url.includes("accounts:signInWithPassword")) {
      if (opts.signInStatus) return json(opts.signInStatus, { error: { message: opts.signInError || "INVALID_LOGIN_CREDENTIALS" } });
      return json(200, { idToken: "id-token-1", refreshToken: "refresh-token-1", expiresIn: "3600", localId: UID, email: "parent@example.com" });
    }
    if (url.includes("securetoken.googleapis.com")) {
      if (opts.refreshStatus) return json(opts.refreshStatus, { error: { message: "TOKEN_EXPIRED" } });
      return json(200, { id_token: "id-token-2", refresh_token: "refresh-token-2", expires_in: "3600", user_id: UID });
    }
    if (url.includes("getIcalFeedUrl")) {
      if (!String(headers.authorization || "").startsWith("Bearer ")) return json(401, { error: "unauthenticated" });
      if (opts.icalStatus) return json(opts.icalStatus, {});
      return json(200, { result: { url: "https://us-central1-quickkidz-c0638.cloudfunctions.net/getIcalFeed?token=fake" } });
    }
    if (url.includes("firestore.googleapis.com")) {
      if (n429 > 0) {
        n429--;
        return json(429, { error: { message: "quota" } }, { "retry-after": "0" });
      }
      if (opts.firestoreStatus) return json(opts.firestoreStatus, { error: { message: "denied" } });
      if (!String(headers.authorization || "").startsWith("Bearer ")) return json(401, { error: { message: "unauthenticated" } });
      const u = new URL(url);
      const rest = decodeURIComponent(u.pathname.replace(/^\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents\/?/, ""));
      if (u.pathname.endsWith(":runQuery")) {
        const parent = rest.replace(/:runQuery$/, "");
        const sq = body.structuredQuery;
        const col = sq.from[0].collectionId;
        const prefix = [parent, col].filter(Boolean).join("/") + "/";
        let rows = Object.entries(FIXTURES)
          .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
          .map(([p, d]) => ({ ...d, _id: p.slice(prefix.length) }))
          .filter((d) => matches(d, sq.where));
        for (const o of [...(sq.orderBy || [])].reverse()) {
          if (o.field.fieldPath === "__name__") continue;
          rows.sort((a, b) => cmp(a[o.field.fieldPath], b[o.field.fieldPath]) * (o.direction === "DESCENDING" ? -1 : 1));
        }
        if (sq.limit) rows = rows.slice(0, sq.limit);
        return json(200, rows.length ? rows.map((d) => ({ document: toDoc(prefix + d._id, d) })) : [{ readTime: "now" }]);
      }
      const d = FIXTURES[rest];
      if (!d) return json(404, { error: { code: 404, message: "not found" } });
      return json(200, toDoc(rest, d));
    }
    return json(500, { error: "unexpected " + url });
  }) as unknown as typeof fetch;
  return { fake, log };
}

let counter = 0;
export function tempCache() {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "cp-test-" + counter++ + "-"));
  process.env.CHILDPILOT_CACHE_DIR = dir;
  process.env.CHILDPILOT_EMAIL = "parent@example.com";
  process.env.CHILDPILOT_PASSWORD = "test-password";
  process.env.CHILDPILOT_TIMEZONE = "America/Chicago";
  delete process.env.CHILDPILOT_DAYCARE_ALIAS;
  return dir;
}

export function makeApi(opts: FakeOpts = {}) {
  const { fake, log } = makeFakeFetch(opts);
  const auth = new FirebaseAuth(fake);
  const fsClient = new FirestoreClient(auth, fake);
  return { api: new ChildPilotApi(auth, fsClient, fake), log, auth, fsClient };
}
