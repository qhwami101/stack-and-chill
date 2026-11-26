import * as virtual from "../services/virtual";
import * as bot from "../services/bot";
import type { Router, Ctx } from "../http/router";
import type { RouteDeps } from "./index";
import * as admin from "../services/admin";
import * as diag from "../services/diagnostics";
import * as mfa from "../services/mfa";
import { verifyPassword } from "../security/password";
import * as uploadsSvc from "../services/uploads";
import { backup, maintenance, runJob } from "../services/jobs";
import { acceptInvitation } from "../services/admin";
import { elevate, isElevated } from "../services/auth";
import { needUser } from "./auth";
import { HttpError, MIN, badRequest } from "../lib/util";
import type { Permission } from "../security/rbac";
import { readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Admin gate. Order: signed in → ACTIVE admin profile (else 404 so the console's existence isn't revealed) → step-up elevation
 * (password re-entered recently) → required permission (checked again inside each service). `fresh` demands a very recent step-up
 * for high-impact actions.
 */
function gate(c: Ctx, perm?: Permission, opts: { fresh?: boolean } = {}) {
  const a = needUser(c);
  if (!c.admin) throw new HttpError(404, "Not found.", "not_found");
  if (!isElevated(c.core, a)) throw new HttpError(403, "Confirm your password to continue.", "elevation_required");
  if (opts.fresh && !isElevated(c.core, a, 10 * MIN)) throw new HttpError(403, "Confirm your password again for this action.", "fresh_elevation_required");
  if (perm && !c.admin.permissions.has(perm)) throw new HttpError(403, "You don't have permission to do that.", "forbidden");
  return { core: c.core, actor: c.admin, client: c.client };
}

export function registerAdminRoutes(r: Router, deps: RouteDeps) {
  r.get("/api/admin/session", "user", (c) => {
    const a = needUser(c);
    if (!c.admin) throw new HttpError(404, "Not found.", "not_found");
    return { role: c.admin.roleId, roleName: admin.listRoles({ core: c.core, actor: c.admin, client: c.client }).find((x) => x.id === c.admin!.roleId)?.name ?? c.admin.roleId, permissions: [...c.admin.permissions], elevated: isElevated(c.core, a), elevatedFresh: isElevated(c.core, a, 10 * MIN), elevationMinutes: c.core.settings.get("admin_elevation_minutes") };
  });
  r.post("/api/admin/elevate", "user", async (c) => {
    const a = needUser(c);
    if (!c.admin) throw new HttpError(404, "Not found.", "not_found");
    await elevate(c.core, a, await c.json(), c.client);
    return { ok: true };
  });
  // ── Two-factor authentication (available to any admin with a normal session; not behind elevation, so it can be set up before first elevation).
  const mfaPassword = async (c: Ctx, body: { password?: unknown }) => {
    const a = needUser(c); if (!c.admin) throw new HttpError(404, "Not found.", "not_found");
    c.core.limiter.enforce(`mfa:${a.user.id}`, 10, 15 * MIN, "Too many attempts. Try again later.");
    const row = c.core.db.get<{ password_hash: string | null; email: string | null }>("SELECT password_hash, email FROM users WHERE id = ?", a.user.id);
    if (typeof body.password !== "string" || !row?.password_hash || !(await verifyPassword(body.password, row.password_hash))) throw new HttpError(401, "Incorrect password.", "bad_credentials");
    return { a, email: row.email ?? a.user.id };
  };
  r.get("/api/admin/mfa", "user", (c) => { const a = needUser(c); if (!c.admin) throw new HttpError(404, "Not found.", "not_found"); return mfa.status(c.core, a.user.id); });
  r.post("/api/admin/mfa/begin", "user", async (c) => { const { a, email } = await mfaPassword(c, (await c.json()) as { password?: unknown }); return mfa.begin(c.core, a.user.id, email); });
  r.post("/api/admin/mfa/confirm", "user", async (c) => {
    const a = needUser(c); if (!c.admin) throw new HttpError(404, "Not found.", "not_found");
    c.core.limiter.enforce(`mfa:${a.user.id}`, 10, 15 * MIN, "Too many attempts. Try again later.");
    return mfa.confirm(c.core, a.user.id, ((await c.json()) as { code?: unknown }).code);
  });
  r.post("/api/admin/mfa/disable", "user", async (c) => {
    const body = (await c.json()) as { password?: unknown; code?: unknown };
    const { a } = await mfaPassword(c, body);
    if (mfa.mfaRequiredBySetting(c.core)) throw new HttpError(403, "Two-factor authentication is required for administrators on this platform.", "mfa_required_by_policy");
    if (!mfa.mfaEnabled(c.core, a.user.id)) throw new HttpError(409, "Two-factor authentication is not on.", "conflict");
    mfa.verify(c.core, a.user.id, typeof body.code === "string" ? body.code : "");
    mfa.disable(c.core, a.user.id); return { ok: true };
  });
  r.post("/api/admin/invitations/accept", "user", async (c) => { acceptInvitation(c.core, needUser(c).user.id, ((await c.json()) as { token?: unknown }).token, c.client); return { ok: true }; });

  r.get("/api/admin/overview", "user", (c) => admin.overview(gate(c, "analytics.read")));
  r.get("/api/admin/timeseries", "user", (c) => admin.timeseries(gate(c, "analytics.read"), c.url.searchParams.get("metric") ?? "", Number(c.url.searchParams.get("days") ?? 30)));
  r.post("/api/admin/branding", "user", async (c) => {
    const g = gate(c, "settings.write", { fresh: true });
    if (!/^image\//i.test(String(c.req.headers["content-type"] ?? ""))) throw new HttpError(415, "Upload an image file.", "bad_content_type");
    const body = await c.raw(c.core.settings.get("upload_max_bytes") + 1024);
    const out = await uploadsSvc.saveUpload(c.core, needUser(c), body, { alt: c.url.searchParams.get("alt") ?? "", purpose: "branding" });
    c.core.audit.record({ actorId: g.actor.userId, actorLabel: `admin:${g.actor.userId.slice(0, 8)}`, action: "branding.upload", targetType: "media", targetId: out.id, ip: g.client.ip });
    return out;
  });
  r.get("/api/admin/metrics", "user", (c) => { gate(c, "analytics.read"); return admin.METRIC_NAMES; });
  r.get("/api/admin/day/:day", "user", (c) => admin.dayDetail(gate(c, "analytics.read"), c.params.day!));
  r.get("/api/admin/export/timeseries.csv", "user", (c) => {
    const g = gate(c, "data.export"); const days = Number(c.url.searchParams.get("days") ?? 30);
    const series = admin.METRIC_NAMES.map((m) => admin.timeseries(g, m, days));
    const head = ["day", ...admin.METRIC_NAMES].join(",");
    const rows = series[0]!.points.map((p, i) => [p.day, ...series.map((s) => s.points[i]!.value)].join(","));
    g.core.audit.record({ actorId: g.actor.userId, actorLabel: `admin:${g.actor.userId.slice(0, 8)}`, action: "data.export", targetType: "timeseries", detail: { days }, ip: g.client.ip });
    return { filename: "stackchill-timeseries.csv", csv: [head, ...rows].join("\n") };
  });

  r.get("/api/admin/users", "user", (c) => admin.listUsers(gate(c, "users.read"), { ...(c.url.searchParams.get("q") ? { search: c.url.searchParams.get("q")! } : {}), ...(c.url.searchParams.get("status") ? { status: c.url.searchParams.get("status")! } : {}), cursor: c.url.searchParams.get("cursor") }));
  r.get("/api/admin/users/:id", "user", (c) => admin.userDetail(gate(c, "users.read"), c.params.id!));
  r.post("/api/admin/users/:id/moderate", "user", async (c) => {
    const body = await c.json(); const high = (body as { action?: string }).action === "suspend";
    return admin.moderateUser(gate(c, "users.moderate", { fresh: high }), c.params.id!, body);
  });
  r.put("/api/admin/users/:id/verified", "user", async (c) => { const b = (await c.json()) as { verified?: unknown; reason?: unknown }; admin.setVerified(gate(c, "users.verify"), c.params.id!, b.verified, b.reason); return { ok: true }; });

  r.get("/api/admin/reports", "user", (c) => admin.listReports(gate(c, "reports.read"), { ...(c.url.searchParams.get("status") ? { status: c.url.searchParams.get("status")! } : { status: "open" }), cursor: c.url.searchParams.get("cursor") }));
  r.post("/api/admin/reports/:id/resolve", "user", async (c) => { const body = await c.json(); admin.resolveReport(gate(c, "reports.resolve", { fresh: (body as { resolution?: string }).resolution === "suspend" }), c.params.id!, body); return { ok: true }; });
  r.post("/api/admin/content/:type/:id/remove", "user", async (c) => { admin.removeContent(gate(c, "content.remove"), c.params.type!, c.params.id!, ((await c.json()) as { reason?: unknown }).reason); return { ok: true }; });
  r.post("/api/admin/content/:type/:id/restore", "user", async (c) => { admin.restoreContent(gate(c, "content.remove"), c.params.type!, c.params.id!, ((await c.json()) as { reason?: unknown }).reason); return { ok: true }; });
  r.get("/api/admin/appeals", "user", (c) => admin.listAppeals(gate(c, "reports.resolve"), c.url.searchParams.get("status") ?? "open"));
  r.post("/api/admin/appeals/:id/decide", "user", async (c) => { admin.decideAppeal(gate(c, "reports.resolve"), c.params.id!, await c.json()); return { ok: true }; });
  r.post("/api/admin/bot", "user", (c) => bot.createBot(gate(c, "users.virtual", { fresh: true })));
  r.post("/api/admin/bot/post", "user", async (c) => bot.botPost(gate(c, "users.virtual"), (await c.json() as { body?: string }).body));
  r.get("/api/admin/virtual", "user", (c) => virtual.listVirtual(gate(c, "users.virtual")));
  r.post("/api/admin/virtual", "user", async (c) => virtual.createVirtual(gate(c, "users.virtual", { fresh: true }), await c.json()));
  r.post("/api/admin/virtual/act", "user", async (c) => virtual.act(gate(c, "users.virtual"), await c.json()));
  r.post("/api/admin/virtual/simulate", "user", async (c) => virtual.simulate(gate(c, "users.virtual"), await c.json()));
  r.del("/api/admin/virtual/:id", "user", (c) => virtual.deleteVirtual(gate(c, "users.virtual", { fresh: true }), c.params.id!));
  r.get("/api/admin/deletions", "user", (c) => admin.listDeletionRequests(gate(c, "users.deletion")));
  r.post("/api/admin/deletions/:id/process", "user", async (c) => { admin.processDeletion(gate(c, "users.deletion", { fresh: true }), c.params.id!, ((await c.json()) as { confirm?: unknown }).confirm); return { ok: true }; });

  r.get("/api/admin/roles", "user", (c) => ({ roles: admin.listRoles(gate(c, "admins.read")), permissions: admin.permissionCatalog() }));
  r.get("/api/admin/admins", "user", (c) => admin.listAdmins(gate(c, "admins.read")));
  r.get("/api/admin/invitations", "user", (c) => admin.listInvitations(gate(c, "admins.manage")));
  r.post("/api/admin/invitations", "user", async (c) => admin.inviteAdmin(gate(c, "admins.manage", { fresh: true }), await c.json()));
  r.del("/api/admin/invitations/:id", "user", (c) => { admin.revokeInvitation(gate(c, "admins.manage"), c.params.id!); return { ok: true }; });
  r.post("/api/admin/admins/:id/role", "user", async (c) => { admin.changeAdminRole(gate(c, "admins.manage", { fresh: true }), c.params.id!, await c.json()); return { ok: true }; });
  r.post("/api/admin/admins/:id/status", "user", async (c) => {
    const b = (await c.json()) as { action?: unknown; reason?: unknown };
    if (b.action !== "disable" && b.action !== "enable" && b.action !== "revoke") throw badRequest("Choose disable, enable or revoke.");
    admin.setAdminStatus(gate(c, "admins.manage", { fresh: true }), c.params.id!, b.action, { reason: b.reason }); return { ok: true };
  });
  r.get("/api/admin/admins/:id/sessions", "user", (c) => admin.adminSessions(gate(c), c.params.id!));
  r.post("/api/admin/admins/:id/sessions/revoke", "user", (c) => { admin.revokeAdminSessions(gate(c), c.params.id!); return { ok: true }; });

  r.get("/api/admin/settings", "user", (c) => admin.getSettings(gate(c, "settings.read")));
  r.put("/api/admin/settings/:key", "user", async (c) => { admin.updateSetting(gate(c, "settings.write", { fresh: true }), c.params.key!, ((await c.json()) as { value?: unknown }).value); return { ok: true }; });
  r.put("/api/admin/flags/:key", "user", async (c) => { admin.updateFlag(gate(c, "settings.write"), c.params.key!, ((await c.json()) as { enabled?: unknown }).enabled); return { ok: true }; });
  r.get("/api/admin/announcements", "user", (c) => admin.listAnnouncements(gate(c, "announcements.manage")));
  r.post("/api/admin/announcements", "user", async (c) => admin.createAnnouncement(gate(c, "announcements.manage"), await c.json()));
  r.del("/api/admin/announcements/:id", "user", (c) => { admin.withdrawAnnouncement(gate(c, "announcements.manage"), c.params.id!); return { ok: true }; });
  r.get("/api/admin/communities", "user", (c) => admin.listCommunitiesAdmin(gate(c, "communities.manage")));
  r.put("/api/admin/communities/:id/status", "user", async (c) => { const b = (await c.json()) as { status?: unknown; reason?: unknown }; admin.setCommunityStatus(gate(c, "communities.manage"), c.params.id!, b.status, b.reason); return { ok: true }; });

  r.get("/api/admin/audit", "user", (c) => admin.auditLog(gate(c, "audit.read"), { ...(c.url.searchParams.get("before") ? { beforeSeq: Number(c.url.searchParams.get("before")) || 0 } : {}), ...(c.url.searchParams.get("action") ? { action: c.url.searchParams.get("action")! } : {}) }));
  r.get("/api/admin/security-events", "user", (c) => admin.securityEvents(gate(c, "audit.read")));

  r.get("/api/admin/scans", "user", (c) => { gate(c, "scans.read"); return diag.listScans(c.core); });
  r.get("/api/admin/scans/:id", "user", (c) => { gate(c, "scans.read"); const s = diag.getScan(c.core, c.params.id!); if (!s) throw new HttpError(404, "Scan not found.", "not_found"); return s; });
  r.get("/api/admin/findings/:checkId/history", "user", (c) => { gate(c, "scans.read"); return diag.findingHistory(c.core, c.params.checkId!); });
  r.post("/api/admin/scans", "user", async (c) => {
    const g = gate(c, "scans.run");
    c.core.limiter.enforce("scan", 6, 10 * MIN, "A scan was run very recently. Wait a few minutes.");
    // Scans only ever target THIS application. There is deliberately no "target" parameter: external scanning is not supported.
    const res = await diag.runScan(c.core, deps.selfScanEnv(), g.actor.userId);
    c.core.audit.record({ actorId: g.actor.userId, actorLabel: `admin:${g.actor.userId.slice(0, 8)}`, action: "scan.run", targetType: "scan", targetId: res.id, detail: res.summary as unknown as Record<string, unknown>, ip: g.client.ip });
    return res;
  });

  r.get("/api/admin/ops", "user", (c) => {
    gate(c, "ops.read");
    const jobs = c.core.db.all("SELECT kind, status, started_at AS startedAt, finished_at AS finishedAt, detail, last_error AS lastError FROM jobs ORDER BY started_at DESC LIMIT 20");
    const dir = c.core.cfg.backupDir;
    const backups = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".db")).sort().reverse().map((f) => ({ file: f, bytes: statSync(join(dir, f)).size, at: statSync(join(dir, f)).mtime.toISOString() })) : [];
    return { jobs, backups, schedulerRunning: c.core.cfg.runJobs, realtimeConnections: c.core.realtime.connectionCount(), mail: c.core.mailer.status(), integrations: admin.integrations(c.core) };
  });
  r.post("/api/admin/ops/backup", "user", async (c) => {
    const g = gate(c, "settings.write");
    const f = await runJob(c.core, "backup", () => backup(c.core));
    c.core.audit.record({ actorId: g.actor.userId, actorLabel: `admin:${g.actor.userId.slice(0, 8)}`, action: "ops.backup", detail: { ok: !!f }, ip: g.client.ip });
    return { ok: !!f };
  });
  r.post("/api/admin/ops/maintenance", "user", async (c) => {
    const g = gate(c, "settings.write");
    const res = await runJob(c.core, "maintenance", () => maintenance(c.core));
    c.core.audit.record({ actorId: g.actor.userId, actorLabel: `admin:${g.actor.userId.slice(0, 8)}`, action: "ops.maintenance", detail: (res ?? {}) as Record<string, unknown>, ip: g.client.ip });
    return res ?? {};
  });
}
