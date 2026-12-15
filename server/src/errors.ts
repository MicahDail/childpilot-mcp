/**
 * Typed errors. Every error the server surfaces names the step that failed and a stable `cause` code,
 * and messages are redacted so passwords, ID tokens, refresh tokens and feed tokens never appear.
 */

export type ErrorCause =
  | "credential_missing"
  | "credential_rejected"
  | "login_backoff"
  | "rate_limited"
  | "timeout"
  | "network_error"
  | "session_expired"
  | "permission_denied"
  | "not_found"
  | "http_error"
  | "parse_error"
  | "unknown";

export class ChildPilotError extends Error {
  constructor(
    message: string,
    public readonly cause: ErrorCause,
    public readonly step: string,
    public readonly fix?: string,
  ) {
    super(redact(message));
    this.name = new.target.name;
  }
  toJSON() {
    return { error: this.name, cause: this.cause, step: this.step, message: this.message, ...(this.fix ? { fix: this.fix } : {}) };
  }
}

export class AuthError extends ChildPilotError {
  constructor(message: string, cause: ErrorCause = "session_expired", step = "authentication", fix?: string) {
    super(message, cause, step, fix);
  }
}
export class RateLimitedError extends ChildPilotError {
  constructor(message: string, public readonly retryAfterMs: number | null, step = "request") {
    super(message, "rate_limited", step, "The API asked to slow down (HTTP 429). Retry after the indicated delay.");
  }
}
export class TimeoutError extends ChildPilotError {
  constructor(message: string, step = "request") {
    super(message, "timeout", step, "The request timed out. Check the network and retry.");
  }
}
export class NetworkError extends ChildPilotError {
  constructor(message: string, step = "request") {
    super(message, "network_error", step, "Could not reach the ChildPilot / Firebase backend. Check the network connection.");
  }
}
export class HttpError extends ChildPilotError {
  constructor(message: string, public readonly status: number, step = "request", cause: ErrorCause = "http_error") {
    super(message, cause, step, "ChildPilot's private API may have changed (unofficial API).");
  }
}
export class ParseError extends ChildPilotError {
  constructor(message: string, step = "parse response") {
    super(message, "parse_error", step, "ChildPilot's response format may have changed (unofficial private API).");
  }
}

/** Secrets registered at runtime (the configured password, cached tokens) plus generic token patterns. */
const secrets = new Set<string>();
export function registerSecret(value: string | undefined | null) {
  if (value && value.length >= 4) secrets.add(value);
}

export function redact(input: string): string {
  let s = String(input ?? "");
  for (const v of secrets) if (v) s = s.split(v).join("[redacted]");
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]");
  s = s.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted-jwt]");
  s = s.replace(/((?:refresh_?[Tt]oken|id_?[Tt]oken|idToken|refreshToken)"?\s*[:=]\s*"?)([^"'&\s,}]+)/g, "$1[redacted]");
  s = s.replace(/([?&](?:token|key|access_token)=)[^&\s"']+/gi, "$1[redacted]");
  s = s.replace(/("password"\s*:\s*")[^"]*/gi, "$1[redacted]");
  return s;
}

export function describeError(e: unknown): { error: string; cause: ErrorCause; step: string; message: string; fix?: string } {
  if (e instanceof ChildPilotError) return e.toJSON() as any;
  const msg = redact((e as any)?.message || String(e));
  return { error: (e as any)?.name || "Error", cause: "unknown", step: "tool call", message: msg };
}
