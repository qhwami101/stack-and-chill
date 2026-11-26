import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import type { Config } from "../config";

/** CSP has no 'unsafe-inline' for scripts. Styles need inline for React style props; images allow same-origin uploads and data: avatars/previews. */
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; " +
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};
export const HSTS = "max-age=31536000; includeSubDomains";

export function clientIp(req: IncomingMessage, cfg: Config): string {
  if (cfg.trustProxy) {
    const xff = req.headers["x-forwarded-for"];
    // Proxies APPEND the address they saw to whatever the client sent, so the left-most entries are attacker-controlled.
    // With STACKCHILL_TRUST_PROXY=1 exactly one trusted proxy hop is assumed, and its (right-most) entry is used.
    const parts = (Array.isArray(xff) ? xff.join(",") : xff)?.split(",").map((x) => x.trim()).filter(Boolean) ?? [];
    const last = parts[parts.length - 1];
    if (last && isIP(last)) return last;
  }
  return req.socket.remoteAddress ?? "unknown";
}

/** Origin check for state-changing requests and WebSocket upgrades. The request's own Host is always allowed. */
export function originAllowed(cfg: Config, origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return false;
  let o: URL;
  try { o = new URL(origin); } catch { return false; }
  if (host && o.host === host) return true;
  return cfg.allowedOrigins.includes(o.origin);
}
