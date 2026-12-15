/**
 * Roster cache: maps the signed-in Firebase user to the daycare + family, and lists the family's children.
 * Stored at ~/.cache/childpilot-mcp/roster.json (mode 600), keyed by the Firebase uid.
 * Every tool tags items with the children they concern using this roster, so callers never pass a child.
 */
import path from "node:path";
import { cacheDir, readJson, writePrivate } from "./auth.js";

export interface ChildRef {
  guid: string;
  name: string;
  status: string | null;
}

export interface RosterEntry {
  uid: string;
  daycareName: string;
  daycareAlias: string | null;
  familyGUID: string;
  guardianGUID: string | null;
  familyCheckInCode: string | null;
  children: ChildRef[];
  fetchedAt: string;
}

interface RosterFile {
  version: 1;
  entries: Record<string, RosterEntry>;
}

export const rosterPath = () => process.env.CHILDPILOT_ROSTER_FILE || path.join(cacheDir(), "roster.json");

export function rosterMaxAgeMs(): number {
  const v = Number(process.env.CHILDPILOT_ROSTER_MAX_AGE_HOURS);
  return (Number.isFinite(v) && v > 0 ? v : 24) * 3_600_000;
}

export function loadRoster(uid: string): RosterEntry | null {
  const f = readJson<RosterFile>(rosterPath());
  return f?.entries?.[uid] ?? null;
}

export function saveRoster(entry: RosterEntry) {
  const f = readJson<RosterFile>(rosterPath()) || { version: 1, entries: {} };
  f.entries = f.entries || {};
  f.entries[entry.uid] = entry;
  writePrivate(rosterPath(), f);
}

export const isStale = (e: RosterEntry, now = Date.now()) => now - Date.parse(e.fetchedAt) > rosterMaxAgeMs();

export interface ChildTag {
  guid: string;
  name: string;
}

export class Roster {
  private byGuid = new Map<string, ChildRef>();
  constructor(public readonly entry: RosterEntry) {
    for (const c of entry.children) this.byGuid.set(c.guid, c);
  }
  get children() {
    return this.entry.children;
  }
  get activeChildren() {
    return this.entry.children.filter((c) => !c.status || (c.status !== "inactive" && c.status !== "graduated"));
  }
  ref(guid: string): ChildTag {
    const c = this.byGuid.get(guid);
    return { guid, name: c ? c.name : "(not in family roster)" };
  }
  /** True if the id belongs to one of the family's children. */
  has(guid: string) {
    return this.byGuid.has(guid);
  }
  /**
   * Tag by the child ids on a document, keeping only this family's children.
   * Broadcast posts (school- or class-wide) list many other families' children; those are dropped.
   */
  tagIds(ids: (string | null | undefined)[] | null | undefined): ChildTag[] {
    const out: ChildTag[] = [];
    for (const id of ids || []) if (id && this.byGuid.has(id) && !out.some((o) => o.guid === id)) out.push(this.ref(id));
    return out;
  }
  /** Family children among ids, or all family children when the document names none of them. */
  tagIdsOrAll(ids: (string | null | undefined)[] | null | undefined): { children: ChildTag[]; scope: "tagged" | "family" } {
    const t = this.tagIds(ids);
    return t.length ? { children: t, scope: "tagged" } : { children: this.all(), scope: "family" };
  }
  all(): ChildTag[] {
    return this.entry.children.map((c) => ({ guid: c.guid, name: c.name }));
  }
  names(): string[] {
    return this.entry.children.map((c) => c.name);
  }
}
