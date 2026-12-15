/**
 * Firebase Authentication for ChildPilot (email/password -> ID token + refresh token).
 *
 * - signInWithPassword: POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<web api key>
 * - refresh:            POST https://securetoken.googleapis.com/v1/token?key=<web api key>  (grant_type=refresh_token)
 *
 * The refresh token is cached (mode 600) so the password is only used when there is no usable refresh token.
 * Failed password logins are throttled with a persisted backoff so a bad password cannot hammer Firebase.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  AuthError,
  HttpError,
  NetworkError,
  RateLimitedError,
  TimeoutError,
  ParseError,
  registerSecret,
} from "./errors.js";

/**
 * ChildPilot's Firebase *web* API key. It ships in the portal's public JavaScript bundle and only
 * identifies the Firebase project; it grants no access by itself (Firestore rules still require a user token).
 */
export const DEFAULT_FIREBASE_API_KEY = "AIzaSyCmQLcEaZUYUr4upoY4oBsoMTfBxtqnBPc";
export const FIREBASE_PROJECT = process.env.CHILDPILOT_FIREBASE_PROJECT || "quickkidz-c0638";

export function cacheDir(): string {
  return process.env.CHILDPILOT_CACHE_DIR || path.join(os.homedir(), ".cache", "childpilot-mcp");
}
export const tokenCachePath = () => process.env.CHILDPILOT_TOKEN_FILE || path.join(cacheDir(), "session.json");
const guardPath = () => path.join(cacheDir(), "login-guard.json");

export function readJson<T>(p: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as T;
  } catch {
    return null;
  }
}
export function writePrivate(p: string, data: unknown) {
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, p);
  try {
    fs.chmodSync(p, 0o600);
  } catch {}
}

interface TokenCache {
  version: 1;
  email: string;
  uid: string;
  refreshToken: string;
  idToken: string;
  expiresAt: number;
}
interface Guard {
  failures: number;
  nextAllowedAt: number;
}

export interface AuthState {
  uid: string;
  idToken: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function timeoutMs(): number {
  const v = Number(process.env.CHILDPILOT_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : 20_000;
}

/** fetch with timeout, retry on network errors / 5xx / 429 (bounded, honours Retry-After). */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  step: string,
  fetchImpl: typeof fetch = fetch,
  retries = 2,
): Promise<Response> {
  let attempt = 0;
  for (;;) {
    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs()) });
    } catch (e: any) {
      const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
      if (attempt < retries) {
        attempt++;
        await sleep(300 * 2 ** attempt);
        continue;
      }
      if (timedOut) throw new TimeoutError(`${step} timed out after ${timeoutMs()} ms`, step);
      throw new NetworkError(`${step} failed: ${e?.cause?.code || e?.message || e}`, step);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const ra = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 10_000) : 500 * 2 ** attempt;
      attempt++;
      await sleep(wait);
      continue;
    }
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after"));
      throw new RateLimitedError(`${step}: HTTP 429`, Number.isFinite(ra) && ra > 0 ? ra * 1000 : null, step);
    }
    return res;
  }
}

export class FirebaseAuth {
  private mem: TokenCache | null = null;
  private inflight: Promise<AuthState> | null = null;
  /** counters for healthcheck / live test */
  stats = { passwordLogins: 0, refreshes: 0 };

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  private get apiKey() {
    return process.env.CHILDPILOT_FIREBASE_API_KEY || DEFAULT_FIREBASE_API_KEY;
  }

  credentialsConfigured() {
    return !!(process.env.CHILDPILOT_EMAIL && process.env.CHILDPILOT_PASSWORD);
  }

  /** Return a valid ID token, refreshing or signing in as needed. */
  async getToken(forceRefresh = false): Promise<AuthState> {
    if (this.inflight) return this.inflight;
    this.inflight = this.resolve(forceRefresh).finally(() => (this.inflight = null));
    return this.inflight;
  }

  private loadCache(): TokenCache | null {
    if (this.mem) return this.mem;
    const c = readJson<TokenCache>(tokenCachePath());
    if (c && c.refreshToken && c.uid) {
      registerSecret(c.refreshToken);
      registerSecret(c.idToken);
      this.mem = c;
    }
    return this.mem;
  }

  private async resolve(forceRefresh: boolean): Promise<AuthState> {
    const email = (process.env.CHILDPILOT_EMAIL || "").trim();
    const c = this.loadCache();
    const sameAccount = !!c && (!email || c.email.toLowerCase() === email.toLowerCase());
    if (c && sameAccount && !forceRefresh && c.idToken && c.expiresAt - 60_000 > Date.now()) return { uid: c.uid, idToken: c.idToken };
    if (c && sameAccount) {
      try {
        return await this.refresh(c);
      } catch (e) {
        if (!(e instanceof AuthError)) throw e;
        // refresh token revoked/expired: fall through to password login
      }
    }
    return this.signIn();
  }

  private async refresh(c: TokenCache): Promise<AuthState> {
    const res = await fetchWithRetry(
      `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: c.refreshToken }).toString(),
      },
      "token refresh",
      this.fetchImpl,
    );
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = j?.error?.message || `HTTP ${res.status}`;
      if (res.status === 400 || res.status === 401 || res.status === 403)
        throw new AuthError(`Refresh token rejected (${code})`, "session_expired", "token refresh");
      throw new HttpError(`Token refresh failed (${code})`, res.status, "token refresh");
    }
    if (!j.id_token || !j.user_id) throw new ParseError("Token refresh response missing id_token", "token refresh");
    this.stats.refreshes++;
    return this.store({
      version: 1,
      email: c.email,
      uid: j.user_id,
      refreshToken: j.refresh_token || c.refreshToken,
      idToken: j.id_token,
      expiresAt: Date.now() + Number(j.expires_in || 3600) * 1000,
    });
  }

  private async signIn(): Promise<AuthState> {
    const email = (process.env.CHILDPILOT_EMAIL || "").trim();
    const password = process.env.CHILDPILOT_PASSWORD || "";
    registerSecret(password);
    if (!email || !password)
      throw new AuthError(
        "No valid cached session and CHILDPILOT_EMAIL / CHILDPILOT_PASSWORD are not both set",
        "credential_missing",
        "sign in",
        "Set CHILDPILOT_EMAIL and CHILDPILOT_PASSWORD in the environment or in a .env file next to the server.",
      );
    const guard = readJson<Guard>(guardPath());
    if (guard && guard.nextAllowedAt > Date.now())
      throw new AuthError(
        `Password login paused for ${Math.ceil((guard.nextAllowedAt - Date.now()) / 1000)} s after ${guard.failures} failed attempt(s)`,
        "login_backoff",
        "sign in",
        "Check CHILDPILOT_EMAIL / CHILDPILOT_PASSWORD, then wait for the backoff to expire.",
      );
    const res = await fetchWithRetry(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, returnSecureToken: true, clientType: "CLIENT_TYPE_WEB" }),
      },
      "sign in",
      this.fetchImpl,
    );
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = String(j?.error?.message || `HTTP ${res.status}`);
      if (/INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_LOGIN_CREDENTIALS|INVALID_EMAIL|USER_DISABLED/.test(code)) {
        const failures = (guard?.failures || 0) + 1;
        writePrivate(guardPath(), { failures, nextAllowedAt: Date.now() + Math.min(60_000 * 2 ** (failures - 1), 3_600_000) });
        throw new AuthError(`Firebase rejected the login (${code})`, "credential_rejected", "sign in", "Check CHILDPILOT_EMAIL and CHILDPILOT_PASSWORD.");
      }
      if (/TOO_MANY_ATTEMPTS/.test(code)) throw new RateLimitedError(`Firebase: ${code}`, null, "sign in");
      throw new HttpError(`Sign-in failed (${code})`, res.status, "sign in");
    }
    if (!j.idToken || !j.refreshToken || !j.localId) throw new ParseError("Sign-in response missing tokens", "sign in");
    try {
      fs.rmSync(guardPath(), { force: true });
    } catch {}
    this.stats.passwordLogins++;
    return this.store({
      version: 1,
      email: j.email || email,
      uid: j.localId,
      refreshToken: j.refreshToken,
      idToken: j.idToken,
      expiresAt: Date.now() + Number(j.expiresIn || 3600) * 1000,
    });
  }

  private store(c: TokenCache): AuthState {
    registerSecret(c.refreshToken);
    registerSecret(c.idToken);
    this.mem = c;
    if (process.env.CHILDPILOT_NO_TOKEN_CACHE !== "1") writePrivate(tokenCachePath(), c);
    return { uid: c.uid, idToken: c.idToken };
  }

  /** Forget the cached tokens (used by tests and when the account changes). */
  clearCache() {
    this.mem = null;
    try {
      fs.rmSync(tokenCachePath(), { force: true });
    } catch {}
  }

  cachedSummary() {
    const c = this.loadCache();
    return c ? { cached: true, idTokenExpiresAt: new Date(c.expiresAt).toISOString(), idTokenValid: c.expiresAt > Date.now() } : { cached: false };
  }
}
