import type { Config } from "../config";

export const sessionCookieName = (cfg: Config) => (cfg.cookieSecure ? "__Host-stackchill_sid" : "stackchill_sid");

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header || header.length > 4096) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim(); const v = part.slice(i + 1).trim();
    if (k && !(k in out)) { try { out[k] = decodeURIComponent(v); } catch { /* skip malformed */ } }
  }
  return out;
}

/** HttpOnly (no JS access), SameSite=Lax, Secure over HTTPS, path-wide; the __Host- prefix pins it to this host in production. */
export function sessionCookie(cfg: Config, token: string, maxAgeSec: number): string {
  return `${sessionCookieName(cfg)}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${cfg.cookieSecure ? "; Secure" : ""}`;
}
export function clearCookie(cfg: Config): string {
  return `${sessionCookieName(cfg)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cfg.cookieSecure ? "; Secure" : ""}`;
}
