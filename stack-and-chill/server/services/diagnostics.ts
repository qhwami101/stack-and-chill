/**
 * Site audit engine. Rules (from the product spec):
 *  - Checks are EXECUTED against this application only (own HTTP origin, own DB, own files). No external target is ever scanned.
 *  - Every finding says what it is: pass / fail / manual (needs a human) / unsupported (cannot be measured here) / error.
 *  - A completed scan never yields an overall "secure". The summary lists counts and what was NOT checked.
 */
import { existsSync, readFileSync, readdirSync, statSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Core } from "../core";
import { newId, nowIso, jsonOrNull, HOUR } from "../lib/util";
import { sessionCookie } from "../http/cookies";
import { sniff } from "./uploads";
import { SETTINGS } from "./settings";

export type Status = "pass" | "fail" | "manual" | "unsupported" | "error";
export type Severity = "critical" | "high" | "medium" | "low" | "info";
export interface Finding { checkId: string; category: "Security" | "Performance" | "Accessibility" | "SEO" | "Health"; name: string; severity: Severity; status: Status; component: string; evidence: string; remediation: string; simulated?: boolean }

type Probe = (path: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; headers: Headers; text: string }>;
export interface ScanEnv { probe: Probe }

const prod = (core: Core) => core.cfg.env === "production";

function lum(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
export const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };

function cssVars(css: string, selectorRe: RegExp): Record<string, string> {
  const m = selectorRe.exec(css); if (!m) return {};
  const start = css.indexOf("{", m.index); const end = css.indexOf("}", start);
  const out: Record<string, string> = {};
  for (const v of css.slice(start + 1, end).matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)) out[v[1]!] = v[2]!;
  return out;
}

async function safe(id: Finding["checkId"], base: Pick<Finding, "category" | "name" | "component" | "severity" | "remediation">, fn: () => Promise<Omit<Finding, "checkId" | "category" | "name" | "component" | "remediation"> & { remediation?: string }>): Promise<Finding> {
  try { const r = await fn(); return { checkId: id, category: base.category, name: base.name, component: base.component, remediation: r.remediation ?? base.remediation, severity: r.severity, status: r.status, evidence: r.evidence, ...(r.simulated ? { simulated: true } : {}) }; }
  catch (e) { return { checkId: id, ...base, status: "error", evidence: `Check crashed: ${e instanceof Error ? e.message : String(e)}` }; }
}

export async function runChecks(core: Core, env: ScanEnv): Promise<Finding[]> {
  const out: Promise<Finding>[] = [];
  const db = core.db; const pub = core.cfg.publicDir;
  const readPub = (f: string) => { try { return readFileSync(join(pub, f), "utf8"); } catch { return null; } };
  const home = env.probe("/").catch(() => null);

  /* ── Security ── */
  const hdr = (id: string, name: string, header: string, test: (v: string) => boolean, sev: Severity, fix: string) =>
    out.push(safe(id, { category: "Security", name, component: "HTTP response headers", severity: sev, remediation: fix }, async () => {
      const r = await home; if (!r) return { severity: sev, status: "error", evidence: "Could not request / from the running server." };
      const v = r.headers.get(header);
      return v && test(v) ? { severity: sev, status: "pass", evidence: `${header}: ${v.slice(0, 160)}` } : { severity: sev, status: "fail", evidence: v ? `${header} present but weak: ${v.slice(0, 160)}` : `${header} header is missing.` };
    }));
  hdr("sec.hdr.csp", "Content-Security-Policy restricts scripts", "content-security-policy", (v) => /script-src\s+'self'/.test(v) && !/script-src[^;]*('unsafe-inline'|'unsafe-eval'|\*)/.test(v), "high", "Serve a CSP with script-src 'self' and no unsafe-inline/unsafe-eval.");
  hdr("sec.hdr.nosniff", "X-Content-Type-Options: nosniff", "x-content-type-options", (v) => v.toLowerCase() === "nosniff", "medium", "Send X-Content-Type-Options: nosniff.");
  hdr("sec.hdr.frame", "Clickjacking protection", "content-security-policy", (v) => /frame-ancestors\s+'none'/.test(v), "medium", "Add frame-ancestors 'none' to the CSP.");
  hdr("sec.hdr.referrer", "Referrer-Policy", "referrer-policy", (v) => /(strict-origin|no-referrer|same-origin)/.test(v), "low", "Send a restrictive Referrer-Policy.");
  out.push(safe("sec.hdr.hsts", { category: "Security", name: "Strict-Transport-Security", component: "HTTP response headers", severity: "high", remediation: "Terminate TLS in front of the app and send HSTS (the app does so automatically when ASCEND cookies are Secure)." }, async () => {
    const r = await home; const v = r?.headers.get("strict-transport-security");
    if (v) return { severity: "high", status: "pass", evidence: `Strict-Transport-Security: ${v}` };
    return prod(core) ? { severity: "high", status: "fail", evidence: "No HSTS header in production." } : { severity: "info", status: "unsupported", evidence: "Not applicable to plain-HTTP development. Re-run on the HTTPS deployment." };
  }));
  out.push(safe("sec.cookie", { category: "Security", name: "Session cookie attributes", component: "Session management", severity: "high", remediation: "Run behind HTTPS and set NODE_ENV=production so cookies are Secure and __Host- prefixed." }, async () => {
    const c = sessionCookie(core.cfg, "x", 60);
    const ok = /HttpOnly/.test(c) && /SameSite=Lax/.test(c) && (core.cfg.cookieSecure ? /Secure/.test(c) && c.startsWith("__Host-") : true);
    return core.cfg.cookieSecure ? { severity: "high", status: ok ? "pass" : "fail", evidence: `Generated: ${c.replace("x;", "<token>;")}` } : { severity: prod(core) ? "high" : "low", status: "fail", evidence: `Secure flag is OFF (development over HTTP). Generated: ${c.replace("x;", "<token>;")}` };
  }));
  out.push(safe("sec.authz.probe", { category: "Security", name: "Protected endpoints reject anonymous requests", component: "Authorization", severity: "critical", remediation: "Every non-public route must call the session guard before doing any work." }, async () => {
    const targets: [string, string][] = [["GET", "/api/feed"], ["GET", "/api/conversations"], ["GET", "/api/admin/overview"], ["GET", "/api/admin/users"], ["GET", "/api/admin/audit"], ["GET", "/api/notifications"], ["GET", "/api/me/export"]];
    const res: string[] = []; let bad = 0;
    for (const [method, p] of targets) { const r = await env.probe(p, { method }); const ok = r.status === 401 || r.status === 403 || r.status === 404; if (!ok) bad++; res.push(`${method} ${p} → ${r.status}${ok ? "" : "  ✗"}`); }
    const chunk = readdirSync(join(pub, "chunks")).find((f) => f.startsWith("admin-"));
    if (chunk) { const r = await env.probe(`/chunks/${chunk}`); if (r.status !== 404) bad++; res.push(`GET /chunks/${chunk.slice(0, 18)}… → ${r.status} (expect 404 anonymously)`); }
    return { severity: "critical", status: bad ? "fail" : "pass", evidence: res.join("\n") + "\nScope: a sample of anonymous requests, not an exhaustive access-control test." };
  }));
  out.push(safe("sec.csrf.probe", { category: "Security", name: "State-changing requests require a same-origin Origin header", component: "CSRF protection", severity: "high", remediation: "Reject unsafe methods whose Origin doesn't match the Host." }, async () => {
    const r = await env.probe("/api/auth/logout", { method: "POST", headers: { Origin: "https://evil.example" } });
    return { severity: "high", status: r.status === 403 ? "pass" : "fail", evidence: `POST /api/auth/logout with Origin: https://evil.example → ${r.status} (expected 403)` };
  }));
  out.push(safe("sec.ratelimit", { category: "Security", name: "Rate limiting configured", component: "Rate limiting", severity: "medium", remediation: "Set sensible per-route limits in Settings." }, async () => {
    const s = core.settings; const ev = `auth ${s.get("rate_auth_per_15min")}/15min/IP, API ${s.get("rate_api_per_min")}/min/client, posts ${s.get("rate_post_per_10min")}/10min/user, messages ${s.get("rate_message_per_min")}/min/user; failed logins lock out with backoff.`;
    return { severity: "medium", status: s.get("rate_api_per_min") > 0 ? "pass" : "fail", evidence: `${ev}\nConfiguration check only: effectiveness under real load has not been measured.` };
  }));
  out.push(safe("sec.session.store", { category: "Security", name: "Session tokens are stored hashed", component: "Session management", severity: "high", remediation: "Store only a SHA-256 of the session token." }, async () => {
    const rows = db.all<{ id: string }>("SELECT id FROM sessions LIMIT 500");
    const bad = rows.filter((r) => !/^[0-9a-f]{64}$/.test(r.id)).length;
    return { severity: "high", status: bad ? "fail" : "pass", evidence: `${rows.length} stored session ids inspected; ${bad} not in SHA-256 hex form. Idle timeout ${core.settings.get("session_idle_hours")}h, absolute ${core.settings.get("session_max_days")}d.` };
  }));
  out.push(safe("sec.password.policy", { category: "Security", name: "Password policy and hashing", component: "Authentication", severity: "medium", remediation: "Require ≥10 characters and scrypt N≥32768 in production." }, async () => {
    const hashes = db.all<{ password_hash: string }>("SELECT password_hash FROM users WHERE password_hash IS NOT NULL LIMIT 200").map((r) => Number(r.password_hash.split("$")[1] ?? 0));
    const weak = hashes.filter((n) => n < 32768).length; const min = core.settings.get("password_min_length");
    const ok = min >= 10 && (core.cfg.scrypt.N >= 32768 || !prod(core));
    return { severity: "medium", status: ok ? (weak && prod(core) ? "fail" : "pass") : "fail", evidence: `Minimum length ${min}; scrypt N=${core.cfg.scrypt.N}; ${weak} of ${hashes.length} sampled hashes use N<32768 (rehashed on next login).` };
  }));
  out.push(safe("sec.mfa", { category: "Security", name: "Second factor for administrators", component: "Authentication", severity: "medium", remediation: "Add TOTP or WebAuthn for administrator accounts." }, async () =>
    ({ severity: "medium", status: "fail", evidence: "Not implemented. Admin access uses password + session step-up (re-enter password) only." })));
  out.push(safe("sec.audit.chain", { category: "Security", name: "Admin audit log integrity", component: "Audit log", severity: "critical", remediation: "Investigate immediately: a row was modified, removed or reordered." }, async () => {
    const v = core.audit.verifyChain();
    return { severity: "critical", status: v.ok ? "pass" : "fail", evidence: v.ok ? `${v.checked} events verified (HMAC chain intact).` : `Chain broken at seq ${v.brokenAtSeq}: ${v.reason}` };
  }));
  out.push(safe("sec.upload", { category: "Security", name: "Upload restrictions", component: "File uploads", severity: "high", remediation: "Keep type sniffing, re-encoding and size caps." }, async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'); const html = Buffer.from("<html><script>1</script>");
    const rejects = sniff(svg) === null && sniff(html) === null && sniff(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) === "image/png";
    return { severity: "high", status: rejects ? "pass" : "fail", evidence: `Executed type sniffing: SVG and HTML payloads rejected, PNG signature accepted. Max size ${core.settings.get("upload_max_bytes")} bytes; allowed: ${core.settings.get("upload_allowed_types").join(", ")}. Images are re-encoded to WebP.` };
  }));
  out.push(safe("sec.secrets", { category: "Security", name: "Secrets not exposed to the browser", component: "Configuration", severity: "critical", remediation: "Remove the secret from client bundles and rotate it." }, async () => {
    const needles = [core.cfg.auditKey.toString("hex"), "BEGIN PRIVATE KEY", "STACKCHILL_AUDIT_KEY", core.cfg.dbPath.length > 8 ? core.cfg.dbPath : "\u0000"];
    const hits: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(js|css|html|map)$/.test(f)) { const t = readFileSync(p, "utf8"); for (const n of needles) if (n && t.includes(n)) hits.push(`${f} contains a sensitive value`); } } };
    walk(pub);
    let keyMode = "n/a"; const kf = join(core.cfg.dataDir, ".audit-key");
    if (existsSync(kf)) { keyMode = (statSync(kf).mode & 0o777).toString(8); if ((statSync(kf).mode & 0o077) !== 0) hits.push(`.audit-key is group/world readable (${keyMode})`); }
    return { severity: "critical", status: hits.length ? "fail" : "pass", evidence: hits.length ? hits.join("; ") : `Scanned files in public/ for the audit key, private-key markers, env names and the DB path: none found. Key file mode: ${keyMode}.` };
  }));
  out.push(safe("sec.deps", { category: "Security", name: "Dependency vulnerabilities", component: "Dependencies", severity: "medium", remediation: "Run `npm audit` in CI with registry access." }, async () =>
    ({ severity: "medium", status: "unsupported", evidence: "The npm registry/advisory database is not reachable from this environment, so no vulnerability data was gathered. This is NOT a clean result." })));
  out.push(safe("sec.xss.output", { category: "Security", name: "Input validation and output encoding", component: "Frontend rendering", severity: "high", remediation: "Never use dangerouslySetInnerHTML; render user content as text nodes." }, async () => {
    const dir = join(process.cwd(), "src"); const bad: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f) && /dangerouslySetInnerHTML|\.innerHTML\s*=|eval\(|new Function\(/.test(readFileSync(p, "utf8"))) bad.push(p.replace(process.cwd() + "/", "")); } };
    if (existsSync(dir)) walk(dir);
    return { severity: "high", status: bad.length ? "fail" : "pass", evidence: bad.length ? `Dangerous sinks in: ${bad.join(", ")}` : "Static scan of src/: no dangerouslySetInnerHTML, innerHTML assignment, eval or Function constructor. Static check only; it does not prove absence of XSS." };
  }));
  out.push(safe("sec.mail", { category: "Security", name: "E-mail delivery for verification and reset", component: "Mail", severity: "high", remediation: "Configure a real mail transport before launch." }, async () => {
    const s = core.mailer.status();
    return { severity: "high", status: s.transport === "smtp" ? "manual" : s.transport === "outbox" && !prod(core) ? "manual" : "fail", evidence: s.transport === "smtp" ? "SMTP submission is configured. This scan does not send mail, so deliverability (SPF/DKIM/DMARC, spam placement) is NOT verified." : s.transport === "outbox" ? "Development outbox active: messages are written to disk, never delivered." : `Transport: ${s.transport}. Verification and password-reset e-mails cannot be delivered.` };
  }));

  /* ── Performance ── */
  out.push(safe("perf.api.latency", { category: "Performance", name: "API latency (last 24h)", component: "API", severity: "medium", remediation: "Profile slow routes (see request log) and add indexes or caching." }, async () => {
    const rows = db.all<{ ms: number }>("SELECT ms FROM request_log WHERE at > ? ORDER BY ms", new Date(Date.now() - 24 * HOUR).toISOString());
    if (rows.length < 20) return { severity: "info", status: "unsupported", evidence: `Only ${rows.length} requests logged in the last 24h; not enough data for a percentile.` };
    const p = (q: number) => rows[Math.min(rows.length - 1, Math.floor(rows.length * q))]!.ms;
    return { severity: "medium", status: p(0.95) < 300 ? "pass" : "fail", evidence: `n=${rows.length}  p50=${p(0.5).toFixed(1)}ms  p95=${p(0.95).toFixed(1)}ms  p99=${p(0.99).toFixed(1)}ms (threshold p95<300ms)` };
  }));
  out.push(safe("perf.slow.routes", { category: "Performance", name: "Slow endpoints and error rates", component: "API", severity: "medium", remediation: "Investigate routes with high p95 or 5xx counts." }, async () => {
    const rows = db.all<{ route: string; c: number; avg: number; mx: number; e: number }>("SELECT route, COUNT(*) AS c, AVG(ms) AS avg, MAX(ms) AS mx, SUM(status >= 500) AS e FROM request_log WHERE at > ? GROUP BY route HAVING c >= 5 ORDER BY avg DESC LIMIT 5", new Date(Date.now() - 24 * HOUR).toISOString());
    if (!rows.length) return { severity: "info", status: "unsupported", evidence: "No route has ≥5 logged requests in 24h." };
    const bad = rows.filter((r) => r.avg > 200 || r.e > 0);
    return { severity: "medium", status: bad.length ? "fail" : "pass", evidence: rows.map((r) => `${r.route}: n=${r.c} avg=${r.avg.toFixed(1)}ms max=${r.mx.toFixed(0)}ms 5xx=${r.e}`).join("\n") };
  }));
  out.push(safe("perf.db.plan", { category: "Performance", name: "Database query plans use indexes", component: "Database", severity: "medium", remediation: "Add an index for the scanned table." }, async () => {
    const plans: [string, string][] = [
      ["latest feed", "SELECT id FROM posts WHERE removed_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 10"],
      ["post comments", "SELECT id FROM comments WHERE post_id = 'x' ORDER BY created_at"],
      ["follower lookup", "SELECT follower_id FROM follows WHERE followee_id = 'x'"],
      ["conversation messages", "SELECT seq FROM messages WHERE conversation_id = 'x' ORDER BY seq DESC LIMIT 30"],
      ["notifications", "SELECT id FROM notifications WHERE user_id = 'x' ORDER BY created_at DESC LIMIT 50"],
      ["tech name lookup", "SELECT id FROM users WHERE tech_name_norm = 'x'"],
    ];
    const lines: string[] = []; let scans = 0;
    for (const [n, sql] of plans) { const detail = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`).map((r) => r.detail).join(" | "); const scan = /\bSCAN (?!.*USING)/.test(detail) && !/USING (COVERING )?INDEX/.test(detail); if (scan) scans++; lines.push(`${n}: ${detail}`); }
    return { severity: "medium", status: scans ? "fail" : "pass", evidence: lines.join("\n") };
  }));
  out.push(safe("perf.db.timing", { category: "Performance", name: "Database query timing", component: "Database", severity: "low", remediation: "Review indexes and consider PostgreSQL at scale." }, async () => {
    const t0 = performance.now(); db.all("SELECT p.id FROM posts p JOIN post_stats s ON s.post_id = p.id WHERE p.removed_at IS NULL ORDER BY s.score DESC LIMIT 20"); const ms = performance.now() - t0;
    const rows = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM posts")?.c ?? 0;
    return { severity: "low", status: ms < 50 ? "pass" : "fail", evidence: `Ranked-feed query took ${ms.toFixed(2)}ms on ${rows} posts.${rows < 1000 ? " Small dataset: this does not predict behaviour at scale." : ""}` };
  }));
  out.push(safe("perf.assets", { category: "Performance", name: "Asset and bundle size", component: "Frontend build", severity: "low", remediation: "Split large chunks and lazy-load routes." }, async () => {
    const files = ["app.js", "app.css"].filter((f) => existsSync(join(pub, f)));
    const chunks = existsSync(join(pub, "chunks")) ? readdirSync(join(pub, "chunks")).map((f) => `chunks/${f}`) : [];
    const sizes = [...files, ...chunks].map((f) => { const b = readFileSync(join(pub, f)); return { f, raw: b.length, gz: gzipSync(b).length }; });
    const entry = sizes.filter((s) => !s.f.startsWith("chunks/")).reduce((a, s) => a + s.gz, 0);
    return { severity: "low", status: entry < 250_000 ? "pass" : "fail", evidence: sizes.map((s) => `${s.f}: ${(s.raw / 1024).toFixed(1)} KB raw, ${(s.gz / 1024).toFixed(1)} KB gzip`).join("\n") + `\nEntry (initial) gzip total ${(entry / 1024).toFixed(1)} KB (budget 250 KB).` };
  }));
  out.push(safe("perf.images", { category: "Performance", name: "Uploaded image optimisation", component: "Media", severity: "low", remediation: "Re-encode all uploads to WebP." }, async () => {
    const r = db.get<{ n: number; other: number; avg: number | null }>("SELECT COUNT(*) AS n, SUM(mime <> 'image/webp') AS other, AVG(bytes) AS avg FROM post_media WHERE removed_at IS NULL");
    return !r?.n ? { severity: "info", status: "unsupported", evidence: "No uploads stored yet." } : { severity: "low", status: r.other ? "fail" : "pass", evidence: `${r.n} images, ${r.other} not WebP, average ${(Number(r.avg) / 1024).toFixed(0)} KB.` };
  }));
  out.push(safe("perf.cwv", { category: "Performance", name: "Core Web Vitals", component: "Frontend", severity: "info", remediation: "Add real-user monitoring or run Lighthouse in CI." }, async () =>
    ({ severity: "info", status: "unsupported", evidence: "Core Web Vitals need a browser or real-user telemetry. Neither is collected, so no values are reported." })));

  /* ── Accessibility (static; browser-level checks are manual) ── */
  const css = (readPub("app.css") ?? "") + "\n" + (existsSync(join(process.cwd(), "src/styles/tokens.css")) ? readFileSync(join(process.cwd(), "src/styles/tokens.css"), "utf8") : "");
  const tokens = existsSync(join(process.cwd(), "src/styles/tokens.css")) ? readFileSync(join(process.cwd(), "src/styles/tokens.css"), "utf8") : "";
  out.push(safe("a11y.contrast", { category: "Accessibility", name: "Colour contrast of text tokens", component: "Design tokens", severity: "medium", remediation: "Darken secondary text or lighten the surface until the ratio is ≥ 4.5:1." }, async () => {
    if (!tokens) return { severity: "info", status: "unsupported", evidence: "Token source not available in this deployment." };
    const themes: [string, Record<string, string>][] = [["light", cssVars(tokens, /:root,\s*:root\[data-theme="light"\]/)], ["dark", cssVars(tokens, /:root\[data-theme="dark"\]/)]];
    const pairs: [string, string, string][] = [["--text", "--bg", "text on background"], ["--text-2", "--surface", "secondary text on surface"], ["--text-3", "--bg", "tertiary text on background"]];
    const lines: string[] = []; let fails = 0;
    for (const [tn, v] of themes) for (const [fg, bg, label] of pairs) { if (!v[fg] || !v[bg]) { lines.push(`${tn} ${label}: tokens not found`); continue; } const r = contrast(v[fg], v[bg]); if (r < 4.5) fails++; lines.push(`${tn} ${label}: ${r.toFixed(2)}:1${r < 4.5 ? " ✗" : ""}`); }
    return { severity: "medium", status: fails ? "fail" : "pass", evidence: lines.join("\n") + "\nOnly declared text/background token pairs are measured, not every rendered combination." };
  }));
  out.push(safe("a11y.motion", { category: "Accessibility", name: "Reduced-motion support", component: "Stylesheets", severity: "medium", remediation: "Add a prefers-reduced-motion block that disables animation." }, async () =>
    ({ severity: "medium", status: /prefers-reduced-motion:\s*reduce/.test(css) ? "pass" : "fail", evidence: /prefers-reduced-motion:\s*reduce/.test(css) ? "Stylesheet contains a prefers-reduced-motion: reduce rule." : "No prefers-reduced-motion rule found." })));
  out.push(safe("a11y.focus", { category: "Accessibility", name: "Visible focus indicator", component: "Stylesheets", severity: "medium", remediation: "Style :focus-visible." }, async () =>
    ({ severity: "medium", status: /:focus-visible\s*\{[^}]*outline/.test(css) ? "pass" : "fail", evidence: /:focus-visible\s*\{[^}]*outline/.test(css) ? "A global :focus-visible outline rule exists." : "No :focus-visible outline rule found." })));
  out.push(safe("a11y.doc", { category: "Accessibility", name: "Document language and viewport", component: "index.html", severity: "low", remediation: "Set <html lang> and a viewport meta." }, async () => {
    const h = readPub("index.html") ?? ""; const ok = /<html[^>]*\blang="/.test(h) && /name="viewport"/.test(h);
    return { severity: "low", status: ok ? "pass" : "fail", evidence: ok ? "<html lang> and viewport meta present." : "Missing lang or viewport." };
  }));
  for (const [id, name] of [["a11y.keyboard", "Keyboard navigation end to end"], ["a11y.names", "Accessible names for controls"], ["a11y.labels", "Form labels"], ["a11y.semantics", "Semantic structure"]] as const)
    out.push(safe(id, { category: "Accessibility", name, component: "Rendered pages", severity: "info", remediation: "Run axe-core or a manual keyboard/screen-reader pass." }, async () =>
      ({ severity: "info", status: "manual", evidence: "Needs a rendered browser session (axe-core / assistive technology). Not executed by this server." })));

  /* ── SEO ── */
  out.push(safe("seo.meta", { category: "SEO", name: "Title, description and social metadata", component: "index.html", severity: "low", remediation: "Add title, description and Open Graph tags." }, async () => {
    const h = readPub("index.html") ?? ""; const has = (re: RegExp) => re.test(h);
    const miss = [!has(/<title>[^<]+<\/title>/) && "title", !has(/name="description"/) && "description", !has(/property="og:title"/) && "og:title", !has(/property="og:description"/) && "og:description"].filter(Boolean);
    return { severity: "low", status: miss.length ? "fail" : "pass", evidence: miss.length ? `Missing: ${miss.join(", ")}` : "title, description, og:title and og:description present in the HTML shell." };
  }));
  out.push(safe("seo.robots", { category: "SEO", name: "robots.txt and sitemap.xml", component: "Crawlers", severity: "low", remediation: "Serve both files." }, async () => {
    const r = await env.probe("/robots.txt"); const s = await env.probe("/sitemap.xml");
    const ok = r.status === 200 && /Sitemap:/i.test(r.text) && /Disallow:\s*\/admin/.test(r.text) && s.status === 200 && /<urlset/.test(s.text);
    return { severity: "low", status: ok ? "pass" : "fail", evidence: `/robots.txt → ${r.status}; /sitemap.xml → ${s.status}` };
  }));
  out.push(safe("seo.canonical", { category: "SEO", name: "Canonical URLs and structured data", component: "Rendering", severity: "low", remediation: "Server-render public pages (needs a framework migration) or prerender." }, async () =>
    ({ severity: "low", status: "unsupported", evidence: "Public pages are client-rendered (SPA); crawlers that don't run JavaScript see only the shell, so per-page canonical URLs and JSON-LD can't be served. Needs SSR or prerendering." })));
  out.push(safe("seo.links", { category: "SEO", name: "Broken internal links", component: "Rendering", severity: "info", remediation: "Run a crawler against the deployed site." }, async () =>
    ({ severity: "info", status: "unsupported", evidence: "Links are generated client-side; a server-side crawl can't enumerate them." })));

  /* ── Health ── */
  out.push(safe("health.api", { category: "Health", name: "API availability", component: "HTTP server", severity: "critical", remediation: "Check process logs." }, async () => {
    const r = await env.probe("/api/health"); return { severity: "critical", status: r.status === 200 ? "pass" : "fail", evidence: `GET /api/health → ${r.status}` };
  }));
  out.push(safe("health.db", { category: "Health", name: "Database connectivity and integrity", component: "Database", severity: "critical", remediation: "Restore from the latest backup." }, async () => {
    const ic = db.get<{ integrity_check: string }>("PRAGMA integrity_check")?.integrity_check; const fk = db.all("PRAGMA foreign_key_check");
    return { severity: "critical", status: ic === "ok" && fk.length === 0 ? "pass" : "fail", evidence: `integrity_check: ${ic}; foreign_key_check violations: ${fk.length}` };
  }));
  out.push(safe("health.jobs", { category: "Health", name: "Background jobs", component: "Job runner", severity: "medium", remediation: "Inspect failed jobs in Operations." }, async () => {
    const failed = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM jobs WHERE status = 'failed' AND started_at > ?", new Date(Date.now() - 24 * HOUR).toISOString())?.c ?? 0;
    const last = db.get<{ started_at: string }>("SELECT started_at FROM jobs WHERE kind = 'maintenance' ORDER BY started_at DESC LIMIT 1");
    if (!core.cfg.runJobs) return { severity: "info", status: "unsupported", evidence: "Job scheduler is disabled in this process." };
    const stale = !last || Date.now() - Date.parse(last.started_at) > 3 * HOUR;
    return { severity: "medium", status: failed || stale ? "fail" : "pass", evidence: `Failed jobs (24h): ${failed}. Last maintenance run: ${last?.started_at ?? "never"}.` };
  }));
  out.push(safe("health.errors", { category: "Health", name: "Server error rate (24h)", component: "API", severity: "medium", remediation: "Inspect logs for 5xx responses." }, async () => {
    const r = db.get<{ c: number; e: number }>("SELECT COUNT(*) AS c, SUM(status >= 500) AS e FROM request_log WHERE at > ?", new Date(Date.now() - 24 * HOUR).toISOString());
    if (!r || r.c < 20) return { severity: "info", status: "unsupported", evidence: `Only ${r?.c ?? 0} requests logged; no meaningful rate.` };
    const rate = ((r.e ?? 0) / r.c) * 100; return { severity: "medium", status: rate < 1 ? "pass" : "fail", evidence: `${r.e ?? 0} 5xx of ${r.c} requests (${rate.toFixed(2)}%).` };
  }));
  out.push(safe("health.storage", { category: "Health", name: "Storage capacity", component: "Disk", severity: "high", remediation: "Free disk space or move uploads to object storage." }, async () => {
    const s = statfsSync(core.cfg.dataDir); const free = Number(s.bavail) * Number(s.bsize); const total = Number(s.blocks) * Number(s.bsize); const pct = total ? (free / total) * 100 : 0;
    return { severity: "high", status: pct > 15 ? "pass" : "fail", evidence: `${(free / 1e9).toFixed(1)} GB free of ${(total / 1e9).toFixed(1)} GB (${pct.toFixed(0)}% free) on the data volume.` };
  }));
  out.push(safe("health.backup", { category: "Health", name: "Backups", component: "Backups", severity: "high", remediation: "Schedule `npm run backup` and copy backups off-host." }, async () => {
    if (core.cfg.dbPath === ":memory:") return { severity: "info", status: "unsupported", evidence: "In-memory database." };
    const files = existsSync(core.cfg.backupDir) ? readdirSync(core.cfg.backupDir).filter((f) => f.endsWith(".db")).sort() : [];
    if (!files.length) return { severity: "high", status: "fail", evidence: "No backup files found." };
    const newest = statSync(join(core.cfg.backupDir, files[files.length - 1]!)); const age = (Date.now() - newest.mtimeMs) / HOUR;
    return { severity: "high", status: age < 36 ? "pass" : "fail", evidence: `${files.length} local backups; newest ${files[files.length - 1]} is ${age.toFixed(1)}h old. Backups are on the SAME host; off-host copies are not verified.` };
  }));
  out.push(safe("health.external", { category: "Health", name: "External services", component: "Integrations", severity: "info", remediation: "Configure integrations in the deployment." }, async () =>
    ({ severity: "info", status: "manual", evidence: "No external services are connected (mail is a dev outbox; storage is local disk; database is embedded SQLite). Nothing to probe." })));

  return Promise.all(out);
}

export async function runScan(core: Core, env: ScanEnv, startedBy: string | null): Promise<{ id: string; summary: ReturnType<typeof summarize> }> {
  const id = newId(); const started = nowIso();
  core.db.run("INSERT INTO audit_scans(id, started_at, started_by, status, target) VALUES (?,?,?, 'running', 'self')", id, started, startedBy);
  try {
    const findings = await runChecks(core, env); const at = nowIso();
    core.db.tx(() => {
      for (const f of findings) core.db.run("INSERT INTO audit_findings(id, scan_id, check_id, category, name, severity, status, component, evidence, remediation, simulated, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", newId(), id, f.checkId, f.category, f.name, f.severity, f.status, f.component, f.evidence.slice(0, 4000), f.remediation, f.simulated ? 1 : 0, at);
      core.db.run("UPDATE audit_scans SET status='completed', finished_at=? WHERE id=?", at, id);
    });
  } catch (e) { core.db.run("UPDATE audit_scans SET status='failed', finished_at=? WHERE id=?", nowIso(), id); throw e; }
  return { id, summary: summarize(core, id) };
}

export function summarize(core: Core, scanId: string) {
  const rows = core.db.all<{ status: Status; severity: Severity; c: number }>("SELECT status, severity, COUNT(*) AS c FROM audit_findings WHERE scan_id = ? GROUP BY status, severity", scanId);
  const by = (s: Status) => rows.filter((r) => r.status === s).reduce((a, r) => a + r.c, 0);
  return { pass: by("pass"), fail: by("fail"), manual: by("manual"), unsupported: by("unsupported"), error: by("error"), failBySeverity: Object.fromEntries(["critical", "high", "medium", "low", "info"].map((s) => [s, rows.filter((r) => r.status === "fail" && r.severity === s).reduce((a, r) => a + r.c, 0)])), disclaimer: "A completed scan is not a statement that the site is secure. Passed checks are narrow; unsupported and manual items were not verified." };
}

export function listScans(core: Core) {
  return core.db.all<{ id: string; started_at: string; finished_at: string | null; status: string; started_by: string | null }>("SELECT id, started_at, finished_at, status, started_by FROM audit_scans ORDER BY started_at DESC LIMIT 30")
    .map((s) => ({ ...s, summary: summarize(core, s.id) }));
}
export function getScan(core: Core, id: string) {
  const s = core.db.get<{ id: string; started_at: string; finished_at: string | null; status: string }>("SELECT id, started_at, finished_at, status FROM audit_scans WHERE id = ?", id);
  if (!s) return null;
  return { ...s, summary: summarize(core, id), findings: core.db.all("SELECT check_id AS checkId, category, name, severity, status, component, evidence, remediation, simulated, at FROM audit_findings WHERE scan_id = ? ORDER BY CASE status WHEN 'fail' THEN 0 WHEN 'error' THEN 1 WHEN 'manual' THEN 2 WHEN 'unsupported' THEN 3 ELSE 4 END, CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END", id) };
}
export function findingHistory(core: Core, checkId: string) {
  return core.db.all("SELECT f.at, f.status, f.severity, f.scan_id AS scanId FROM audit_findings f WHERE f.check_id = ? ORDER BY f.at DESC LIMIT 30", checkId);
}
export const _unused = { SETTINGS, jsonOrNull };
