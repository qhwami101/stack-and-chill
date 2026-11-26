import { createHash, randomBytes, randomUUID } from "node:crypto";

export const nowIso = () => new Date().toISOString();
export const newId = () => randomUUID();
export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
/** 256-bit opaque token, URL-safe. */
export const newToken = () => randomBytes(32).toString("base64url");
export const addMs = (iso: string | number, ms: number) => new Date((typeof iso === "number" ? iso : Date.parse(iso)) + ms).toISOString();
export const MIN = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

/** Typed application error. `status` becomes the HTTP status; `message` is safe to show to users. */
export class HttpError extends Error {
  constructor(public status: number, message: string, public code = "error", public extra?: Record<string, unknown>) { super(message); }
}
export const badRequest = (m: string, code = "bad_request") => new HttpError(400, m, code);
export const unauthorized = (m = "Sign in required.") => new HttpError(401, m, "unauthenticated");
export const forbidden = (m = "You don't have permission to do that.") => new HttpError(403, m, "forbidden");
export const notFound = (m = "Not found.") => new HttpError(404, m, "not_found");
export const conflict = (m: string, code = "conflict") => new HttpError(409, m, code);
export const tooMany = (m = "Too many requests. Try again shortly.", retryAfterSec = 60) => new HttpError(429, m, "rate_limited", { retryAfterSec });

/** Escape LIKE wildcards so user text is matched literally. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function jsonOrNull<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}
