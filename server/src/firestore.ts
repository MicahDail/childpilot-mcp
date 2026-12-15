/**
 * Minimal read-only Firestore REST client (get, list, runQuery) authenticated with a Firebase ID token.
 * The portal itself uses WebChannel Listen streams; REST returns the same documents with far less machinery.
 */
import { FirebaseAuth, FIREBASE_PROJECT, fetchWithRetry } from "./auth.js";
import { AuthError, HttpError, ParseError } from "./errors.js";

export type Doc = Record<string, any> & { _id?: string };

export const DB_ROOT = `projects/${FIREBASE_PROJECT}/databases/(default)/documents`;
const REST = "https://firestore.googleapis.com/v1";

/** Convert a Firestore typed value to plain JSON. */
export function fromValue(v: any): any {
  if (v == null || typeof v !== "object") return v;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("referenceValue" in v) return String(v.referenceValue).split("/documents/")[1] ?? v.referenceValue;
  if ("bytesValue" in v) return v.bytesValue;
  if ("geoPointValue" in v) return v.geoPointValue;
  if ("arrayValue" in v) return (v.arrayValue?.values || []).map(fromValue);
  if ("mapValue" in v) return fromFields(v.mapValue?.fields || {});
  return v;
}
export function fromFields(fields: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = fromValue(v);
  return out;
}
/** Convert a plain JS value to a Firestore typed value (for query filters). */
export function toValue(v: any): any {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "object" && v && typeof v.__ts === "string") return { timestampValue: v.__ts };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === "object") {
    const fields: Record<string, any> = {};
    for (const [k, x] of Object.entries(v)) fields[k] = toValue(x);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

export function decodeDocument(d: any): Doc {
  const name: string = d?.name || "";
  return { _id: name.split("/").pop(), ...fromFields(d?.fields || {}) };
}

const encPath = (p: string) =>
  p
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");

export type Op = "EQUAL" | "ARRAY_CONTAINS" | "LESS_THAN_OR_EQUAL" | "GREATER_THAN_OR_EQUAL" | "IN" | "ARRAY_CONTAINS_ANY";
export interface Where {
  field: string;
  op: Op;
  value: any;
}
export interface QuerySpec {
  /** parent document path relative to the DB root, e.g. "daycares/<name>"; "" for root collections */
  parent?: string;
  collection: string;
  where?: Where[];
  orderBy?: { field: string; direction: "ASCENDING" | "DESCENDING" }[];
  limit?: number;
}

export function buildStructuredQuery(q: QuerySpec) {
  const filters = (q.where || []).map((w) => ({
    fieldFilter: { field: { fieldPath: w.field }, op: w.op, value: toValue(w.value) },
  }));
  const sq: any = { from: [{ collectionId: q.collection }] };
  if (filters.length === 1) sq.where = filters[0];
  else if (filters.length > 1) sq.where = { compositeFilter: { op: "AND", filters } };
  if (q.orderBy?.length) sq.orderBy = q.orderBy.map((o) => ({ field: { fieldPath: o.field }, direction: o.direction }));
  if (q.limit) sq.limit = q.limit;
  return sq;
}

export class FirestoreClient {
  requests = 0;
  constructor(private readonly auth: FirebaseAuth, private readonly fetchImpl: typeof fetch = fetch) {}

  private async call(method: "GET" | "POST", url: string, body: unknown, step: string, retried = false): Promise<any> {
    const { idToken } = await this.auth.getToken(retried);
    this.requests++;
    const res = await fetchWithRetry(
      url,
      {
        method,
        headers: { authorization: `Bearer ${idToken}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      step,
      this.fetchImpl,
    );
    if (res.status === 401 && !retried) return this.call(method, url, body, step, true);
    const text = await res.text();
    let j: any;
    try {
      j = text ? JSON.parse(text) : null;
    } catch {
      throw new ParseError(`${step}: response was not JSON (HTTP ${res.status})`, step);
    }
    if (!res.ok) {
      const err = Array.isArray(j) ? j.find((x) => x?.error)?.error : j?.error;
      const msg = err?.message || `HTTP ${res.status}`;
      if (res.status === 401) throw new AuthError(`${step}: ${msg}`, "session_expired", step);
      if (res.status === 403) throw new HttpError(`${step}: permission denied (${msg})`, 403, step, "permission_denied");
      if (res.status === 404) throw new HttpError(`${step}: not found (${msg})`, 404, step, "not_found");
      throw new HttpError(`${step}: ${msg}`, res.status, step);
    }
    return j;
  }

  /** Get one document; null if it does not exist. */
  async getDoc(docPath: string): Promise<Doc | null> {
    try {
      const j = await this.call("GET", `${REST}/${DB_ROOT}/${encPath(docPath)}`, undefined, `get ${docPath.split("/")[0]}`);
      return decodeDocument(j);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
      throw e;
    }
  }

  /** Run a structured query and return decoded documents. */
  async runQuery(q: QuerySpec): Promise<Doc[]> {
    const parent = q.parent ? `${DB_ROOT}/${encPath(q.parent)}` : DB_ROOT;
    const j = await this.call("POST", `${REST}/${parent}:runQuery`, { structuredQuery: buildStructuredQuery(q) }, `query ${q.collection}`);
    if (!Array.isArray(j)) throw new ParseError(`query ${q.collection}: unexpected response shape`, `query ${q.collection}`);
    return j.filter((r) => r && r.document).map((r) => decodeDocument(r.document));
  }
}
