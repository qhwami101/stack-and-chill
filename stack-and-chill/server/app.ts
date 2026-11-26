import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Config } from "./config";
import type { Core, Client } from "./core";
import { Db, migrate } from "./db";
import { Settings } from "./services/settings";
import { AdminAudit } from "./services/adminAudit";
import { Mailer } from "./services/mailer";
import { Push } from "./services/push";
import { RateLimiter } from "./security/ratelimit";
import { Realtime } from "./realtime";
import { syncRoles } from "./security/rbac";
import { HttpError, MIN, nowIso, tooMany } from "./lib/util";
import { resolveSession, loadAdminActor, type Authed } from "./services/auth";
import { HSTS, SECURITY_HEADERS, clientIp, originAllowed } from "./http/security";
import { parseCookies, sessionCookieName } from "./http/cookies";
import { Router, type Ctx } from "./http/router";
import { registerRoutes } from "./routes";
import { ensureCategories } from "./services/communities";
import { startJobs } from "./services/jobs";
import { runScan, type ScanEnv } from "./services/diagnostics";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".map": "application/json", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".png": "image/png" };

/** Resolve a request path inside `root`, or null if it escapes (traversal) or is malformed. */
export function safeResolve(urlPath: string, root: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(urlPath.split("?")[0] ?? "/"); } catch { return null; }
  if (decoded.includes("\0")) return null;
  const base = resolve(root);
  const full = resolve(join(base, normalize(decoded)));
  return full === base || full.startsWith(base + sep) ? full : null;
}
export const isAdminChunk = (p: string) => {
  let d: string;
  try { d = decodeURIComponent(p.split("?")[0] ?? ""); } catch { return true; } // undecodable paths are never served anyway; fail closed
  return /^\/+chunks\/+(?:\.\/)*admin-/i.test(normalize("/" + d).replace(/\\/g, "/")) || /^\/chunks\/admin-/i.test(d);
};

export interface App { server: Server; core: Core; listen(port?: number, host?: string): Promise<number>; close(): Promise<void>; scanEnv(): ScanEnv; baseUrl(): string }

export function createApp(cfg: Config): App {
  const db = new Db(cfg.dbPath);
  migrate(db);
  const settings = new Settings(db);
  const realtime = new Realtime();
  const core: Core = { cfg, db, settings, audit: new AdminAudit(db, cfg.auditKey), mailer: new Mailer(cfg), limiter: new RateLimiter(db), realtime };
  core.push = new Push(core);
  realtime.bind(core);
  syncRoles(db);
  ensureCategories(db);
  const router = new Router();
  registerRoutes(router, { selfScanEnv: () => scanEnv() });
  const seenActive = new Set<string>();
  let stopJobs: () => void = () => {};

  const server = createServer((req, res) => { void handle(req, res).catch((e) => fail(res, e)); });
  realtime.attach(server);

  const baseUrl = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const scanEnv = (): ScanEnv => ({
    probe: async (path, init) => {
      const r = await fetch(baseUrl() + path, { method: init?.method ?? "GET", headers: init?.headers ?? {}, ...(init?.body ? { body: init.body } : {}), redirect: "manual" });
      return { status: r.status, headers: r.headers, text: (await r.text()).slice(0, 20000) };
    },
  });

  function fail(res: ServerResponse, e: unknown) {
    if (res.headersSent) { res.destroy(); return; }
    if (e instanceof HttpError) return send(res, e.status, { error: { message: e.message, code: e.code, ...(e.extra ?? {}) } }, e.status === 429 && e.extra?.retryAfterSec ? { "Retry-After": String(e.extra.retryAfterSec) } : {});
    console.error("[error]", e instanceof Error ? e.stack : e); // full detail stays in the server log only
    send(res, 500, { error: { message: "Something went wrong on our side. Please try again.", code: "internal" } });
  }
  function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
    const data = JSON.stringify(body);
    res.writeHead(status, { ...baseHeaders(), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra });
    res.end(data);
  }
  const baseHeaders = () => (cfg.cookieSecure ? { ...SECURITY_HEADERS, "Strict-Transport-Security": HSTS } : { ...SECURITY_HEADERS });

  async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
    const len = Number(req.headers["content-length"] ?? 0);
    if (len > max) throw new HttpError(413, "That request is too large.", "too_large");
    const chunks: Buffer[] = []; let n = 0;
    for await (const ch of req) { const b = ch as Buffer; n += b.length; if (n > max) throw new HttpError(413, "That request is too large.", "too_large"); chunks.push(b); }
    return Buffer.concat(chunks);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const t0 = performance.now();
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname;
    const method = req.method ?? "GET";
    const client: Client = { ip: clientIp(req, cfg), userAgent: String(req.headers["user-agent"] ?? "") };
    if (path.startsWith("/api/")) return handleApi(req, res, url, method, client, t0);
    if (path.startsWith("/media/")) return handleMedia(req, res, path, client);
    return handleStatic(req, res, path, method);
  }

  async function handleMedia(req: IncomingMessage, res: ServerResponse, path: string, client: Client) {
    const { readMedia } = await import("./services/uploads");
    try {
      core.limiter.enforce(`media:${client.ip}`, 600, MIN);
      const authed = resolveSession(core, parseCookies(req.headers.cookie)[sessionCookieName(cfg)]);
      const m = readMedia(core, authed?.user.id ?? null, path.slice(7));
      res.writeHead(200, { ...baseHeaders(), "Content-Type": m.mime, "Content-Length": m.data.length, "Cache-Control": "private, max-age=3600", "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; sandbox" });
      res.end(req.method === "HEAD" ? undefined : m.data);
    } catch (e) { if (e instanceof HttpError && e.status === 404) { res.writeHead(404, baseHeaders()).end("Not found"); } else fail(res, e); }
  }

  async function handleStatic(req: IncomingMessage, res: ServerResponse, path: string, method: string) {
    const h = baseHeaders();
    if (method !== "GET" && method !== "HEAD") { res.writeHead(405, { ...h, Allow: "GET, HEAD" }).end(); return; }
    if (path === "/manifest.webmanifest") {
      const name = String(core.settings.get("app_name"));
      const icons = [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }, { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }];
      res.writeHead(200, { ...h, "Content-Type": TYPES[".webmanifest"]!, "Cache-Control": "no-cache" }).end(JSON.stringify({ name, short_name: name.slice(0, 14), description: String(core.settings.get("tagline")), start_url: "/", scope: "/", display: "standalone", orientation: "portrait-primary", background_color: "#f4f3f0", theme_color: "#4f46e5", icons }));
      return;
    }
    if (path === "/robots.txt") { res.writeHead(200, { ...h, "Content-Type": TYPES[".txt"]! }).end(`User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /media/\nSitemap: ${cfg.publicUrl}/sitemap.xml\n`); return; }
    if (path === "/sitemap.xml") {
      const users = db.all<{ tech_name: string }>("SELECT tech_name FROM users WHERE status = 'active' AND tech_name IS NOT NULL AND onboarding_done_at IS NOT NULL ORDER BY created_at DESC LIMIT 5000");
      const posts = db.all<{ id: string }>("SELECT p.id FROM posts p JOIN users u ON u.id = p.author_id WHERE p.removed_at IS NULL AND p.visibility = 'public' AND p.community_id IS NULL AND u.status = 'active' ORDER BY p.created_at DESC LIMIT 5000");
      const urls = ["/", "/explore", ...users.map((u) => `/u/${u.tech_name}`), ...posts.map((p) => `/post/${p.id}`)];
      res.writeHead(200, { ...h, "Content-Type": TYPES[".xml"]! }).end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${cfg.publicUrl}${u}</loc></url>`).join("\n")}\n</urlset>\n`);
      return;
    }
    // The admin console's code is only sent to an active administrator's session. (The API enforces authorization either way.)
    if (isAdminChunk(path)) {
      const authed = resolveSession(core, parseCookies(req.headers.cookie)[sessionCookieName(cfg)]);
      if (!authed || !loadAdminActor(core, authed.user.id)) { res.writeHead(404, h).end("Not found"); return; }
    }
    let file = safeResolve(path, cfg.publicDir);
    if (!file) { res.writeHead(400, h).end("Bad request"); return; }
    try { const s = await stat(file); if (s.isDirectory()) file = join(file, "index.html"); }
    catch { if (extname(file)) { res.writeHead(404, h).end("Not found"); return; } file = join(cfg.publicDir, "index.html"); }
    try {
      const body = await readFile(file);
      res.writeHead(200, { ...h, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": file.endsWith("index.html") || file.endsWith("sw.js") || isAdminChunk(path) ? "no-cache" : "public, max-age=300", ...(file.endsWith("sw.js") ? { "Service-Worker-Allowed": "/" } : {}) });
      res.end(method === "HEAD" ? undefined : body);
    } catch { res.writeHead(404, h).end("Not found"); }
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL, method: string, client: Client, t0: number) {
    const path = url.pathname;
    let routeLabel = "unmatched"; let status = 500;
    const logIt = () => { if (path !== "/api/health") try { db.run("INSERT INTO request_log(at, method, route, status, ms) VALUES (?,?,?,?,?)", nowIso(), method, routeLabel, status, performance.now() - t0); } catch { /* logging must never break a request */ } };
    res.on("finish", () => { status = res.statusCode; logIt(); });
    try {
      core.limiter.enforce(`api:${client.ip}`, settings.get("rate_api_per_min"), MIN, "You're sending requests too quickly. Slow down for a moment.");
      const m = router.match(method, path);
      if (m === null) throw new HttpError(404, "Not found.", "not_found");
      if (m === "method") throw new HttpError(405, "Method not allowed.", "method_not_allowed");
      const { route, params } = m; routeLabel = `${route.method} ${route.pattern}`;
      const authed: Authed | null = resolveSession(core, parseCookies(req.headers.cookie)[sessionCookieName(cfg)]);
      const unsafe = method !== "GET" && method !== "HEAD";
      if (unsafe) {
        if (!originAllowed(cfg, req.headers.origin as string | undefined, req.headers.host)) throw new HttpError(403, "Cross-origin request blocked.", "bad_origin");
        const sfs = req.headers["sec-fetch-site"]; if (sfs === "cross-site") throw new HttpError(403, "Cross-origin request blocked.", "bad_origin");
        if (authed && route.csrf) {
          const sent = String(req.headers["x-csrf-token"] ?? ""); const want = authed.session.csrf;
          if (sent.length !== want.length || !timingSafeEqual(Buffer.from(sent), Buffer.from(want))) throw new HttpError(403, "Your session needs a refresh. Reload the page and try again.", "bad_csrf");
        }
      }
      if (route.auth === "user" && !authed) throw new HttpError(401, "Sign in required.", "unauthenticated");
      const needsAdmin = path.startsWith("/api/admin");
      const admin = authed && (needsAdmin || path === "/api/me") ? loadAdminActor(core, authed.user.id) : null;
      if (unsafe && settings.get("maintenance_mode") && !admin && !/^\/api\/auth\/(login|logout)$/.test(path)) {
        const am = authed ? loadAdminActor(core, authed.user.id) : null;
        if (!am) throw new HttpError(503, settings.get("maintenance_message"), "maintenance");
      }
      if (authed) {
        const day = nowIso().slice(0, 10); const k = `${authed.user.id}:${day}`;
        if (!seenActive.has(k)) { if (seenActive.size > 50_000) seenActive.clear(); seenActive.add(k); db.run("INSERT OR IGNORE INTO user_activity(user_id, day) VALUES (?,?)", authed.user.id, day); }
      }
      const cookies: string[] = [];
      const ctx: Ctx = {
        core, req, res, client, url, params, authed, admin,
        raw: (max) => readBody(req, max),
        async json(max = 64 * 1024) {
          const ct = String(req.headers["content-type"] ?? "");
          if (!/^application\/json\b/i.test(ct)) throw new HttpError(415, "Send JSON.", "bad_content_type");
          const b = await readBody(req, max);
          if (!b.length) return {};
          try { return JSON.parse(b.toString("utf8")); } catch { throw new HttpError(400, "That request isn't valid JSON.", "bad_json"); }
        },
        setCookie: (v) => { cookies.push(v); },
      };
      const result = await route.handler(ctx);
      if (res.headersSent) return;
      const extra: Record<string, string | string[]> = cookies.length ? { "Set-Cookie": cookies } : {};
      if (result === undefined) { res.writeHead(204, { ...baseHeaders(), "Cache-Control": "no-store", ...extra }).end(); return; }
      const data = JSON.stringify(result);
      res.writeHead(res.statusCode && res.statusCode !== 200 ? res.statusCode : 200, { ...baseHeaders(), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra });
      res.end(data);
    } catch (e) { fail(res, e); }
  }

  return {
    server, core, scanEnv, baseUrl,
    listen: (port = cfg.port, host = cfg.host) => new Promise((ok) => { server.listen(port, host, () => { stopJobs = startJobs(core); ok((server.address() as AddressInfo).port); }); }),
    close: () => new Promise((ok) => { stopJobs(); realtime.close(); server.close(() => { try { db.close(); } catch { /* already closed */ } ok(); }); server.closeAllConnections(); }),
  };
}
export { tooMany };
export { runScan };
