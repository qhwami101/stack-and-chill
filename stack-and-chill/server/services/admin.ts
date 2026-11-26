/**
 * Administration. Every exported function takes the server-loaded `Actor` and checks permission itself (defence in depth: the
 * route layer checks too). Each state change records an audit event INSIDE the same transaction, so an action cannot commit
 * without its audit row. Private messages are never readable here; reports carry a snapshot of only the reported content.
 */
import { z } from "zod";
import type { Core, Client } from "../core";
import { DAY, HOUR, HttpError, badRequest, conflict, forbidden, jsonOrNull, newId, newToken, notFound, nowIso, sha256, addMs } from "../lib/util";
import { actorFromRole, canGrantRole, can, requirePermission, ROLES, roleById, PERMISSIONS, type Actor, type Permission } from "../security/rbac";
import { emailSchema, revokeAllSessions } from "./auth";
import { assertNotLastSuperAdmin } from "./adminGuards";
import { notify } from "./notifications";
import { eraseUser, pendingDeletion } from "./accounts";
import { indexPost } from "./search";
import { refreshStats } from "./posts";
import { liteMap } from "./users";

interface Ctx { core: Core; actor: Actor; client: Client }
const label = (c: Ctx) => `admin:${c.actor.userId.slice(0, 8)}`;
const audit = (c: Ctx, action: string, target: { type?: string; id?: string } | null, detail: Record<string, unknown> = {}) =>
  c.core.audit.record({ actorId: c.actor.userId, actorLabel: label(c), action, ...(target?.type ? { targetType: target.type } : {}), ...(target?.id ? { targetId: target.id } : {}), detail, ip: c.client.ip });

const reasonSchema = z.string().trim().min(5, "Give a reason of at least 5 characters.").max(500);
const maskEmail = (e: string | null) => (e ? e.replace(/^(.{1,2}).*(@.*)$/, "$1***$2") : null);

/* ───────────── analytics (all computed from real rows) ───────────── */

const dayStr = (t: number) => new Date(t).toISOString().slice(0, 10);

export function overview(c: Ctx) {
  requirePermission(c.actor, "analytics.read");
  const db = c.core.db; const now = Date.now();
  const n = (sql: string, ...p: (string | number)[]) => db.get<{ c: number }>(sql, ...p)?.c ?? 0;
  const dau = n("SELECT COUNT(DISTINCT user_id) AS c FROM user_activity WHERE day >= ?", dayStr(now));
  const wau = n("SELECT COUNT(DISTINCT user_id) AS c FROM user_activity WHERE day >= ?", dayStr(now - 6 * DAY));
  const mau = n("SELECT COUNT(DISTINCT user_id) AS c FROM user_activity WHERE day >= ?", dayStr(now - 29 * DAY));
  // Retention: of users who joined 7+ days (resp. 30+) ago, the share active on or after day N since signup.
  const ret = (days: number) => {
    const cohort = n("SELECT COUNT(*) AS c FROM users WHERE status <> 'deleted' AND created_at <= ?", new Date(now - days * DAY).toISOString());
    const kept = n(`SELECT COUNT(DISTINCT u.id) AS c FROM users u JOIN user_activity a ON a.user_id = u.id WHERE u.status <> 'deleted' AND u.created_at <= ? AND a.day >= date(u.created_at, '+${days} day')`, new Date(now - days * DAY).toISOString());
    return { cohort, kept, rate: cohort ? Math.round((kept / cohort) * 1000) / 10 : null };
  };
  const logs = db.get<{ c: number; e: number; p95: number | null }>(
    "SELECT COUNT(*) AS c, SUM(status >= 500) AS e, NULL AS p95 FROM request_log WHERE at > ?", new Date(now - 24 * HOUR).toISOString());
  const lat = db.all<{ ms: number }>("SELECT ms FROM request_log WHERE at > ? ORDER BY ms", new Date(now - 24 * HOUR).toISOString());
  const p95 = lat.length ? lat[Math.min(lat.length - 1, Math.floor(lat.length * 0.95))]!.ms : null;
  const storage = n("SELECT COALESCE(SUM(bytes),0) AS c FROM post_media WHERE removed_at IS NULL");
  return {
    generatedAt: nowIso(),
    users: { total: n("SELECT COUNT(*) AS c FROM users WHERE status <> 'deleted'"), newToday: n("SELECT COUNT(*) AS c FROM users WHERE created_at >= ?", dayStr(now)), new7d: n("SELECT COUNT(*) AS c FROM users WHERE created_at >= ?", dayStr(now - 6 * DAY)), new30d: n("SELECT COUNT(*) AS c FROM users WHERE created_at >= ?", dayStr(now - 29 * DAY)), dau, wau, mau, suspended: n("SELECT COUNT(*) AS c FROM users WHERE status = 'suspended'"), restricted: n("SELECT COUNT(*) AS c FROM users WHERE status = 'restricted'"), verified: n("SELECT COUNT(*) AS c FROM users WHERE verified = 1 AND status <> 'deleted'") },
    retention: { day7: ret(7), day30: ret(30) },
    content: { posts: n("SELECT COUNT(*) AS c FROM posts WHERE removed_at IS NULL"), comments: n("SELECT COUNT(*) AS c FROM comments WHERE removed_at IS NULL"), reactions: n("SELECT COUNT(*) AS c FROM reactions"), snippets: n("SELECT COUNT(*) AS c FROM posts WHERE kind = 'code' AND removed_at IS NULL"), memes: n("SELECT COUNT(*) AS c FROM posts WHERE kind = 'meme' AND removed_at IS NULL"), media: n("SELECT COUNT(*) AS c FROM post_media WHERE removed_at IS NULL"), communities: n("SELECT COUNT(*) AS c FROM communities WHERE status = 'active'") },
    moderation: { openReports: n("SELECT COUNT(*) AS c FROM reports WHERE status = 'open'"), openAppeals: n("SELECT COUNT(*) AS c FROM appeals WHERE status = 'open'"), pendingDeletions: n("SELECT COUNT(*) AS c FROM deletion_requests WHERE status = 'pending'") },
    storage: { uploadBytes: storage },
    api: { requests24h: logs?.c ?? 0, errors24h: logs?.e ?? 0, errorRatePct: logs?.c ? Math.round(((logs.e ?? 0) / logs.c) * 10000) / 100 : null, p95Ms: p95 === null ? null : Math.round(p95 * 10) / 10 },
    chainOk: c.actor.permissions.has("audit.read") ? c.core.audit.verifyChain().ok : null,
  };
}

const METRICS = {
  registrations: "SELECT substr(created_at,1,10) AS day, COUNT(*) AS v FROM users WHERE status <> 'deleted' AND created_at >= ? GROUP BY day",
  posts: "SELECT substr(created_at,1,10) AS day, COUNT(*) AS v FROM posts WHERE created_at >= ? GROUP BY day",
  comments: "SELECT substr(created_at,1,10) AS day, COUNT(*) AS v FROM comments WHERE created_at >= ? GROUP BY day",
  reactions: "SELECT substr(created_at,1,10) AS day, COUNT(*) AS v FROM reactions WHERE created_at >= ? GROUP BY day",
  active_users: "SELECT day, COUNT(DISTINCT user_id) AS v FROM user_activity WHERE day >= ? GROUP BY day",
  reports: "SELECT substr(created_at,1,10) AS day, COUNT(*) AS v FROM reports WHERE created_at >= ? GROUP BY day",
} as const;
export type Metric = keyof typeof METRICS;
export const METRIC_NAMES = Object.keys(METRICS) as Metric[];

/** Daily series with zero-filled gaps. `days` is clamped to 7..180. */
export function timeseries(c: Ctx, metric: string, days: number) {
  requirePermission(c.actor, "analytics.read");
  if (!(metric in METRICS)) throw badRequest("Unknown metric.");
  const d = Math.min(180, Math.max(7, Math.floor(days) || 30));
  const from = dayStr(Date.now() - (d - 1) * DAY);
  const rows = new Map(c.core.db.all<{ day: string; v: number }>(METRICS[metric as Metric], metric === "active_users" ? from : `${from}T00:00:00.000Z`).map((r) => [r.day, r.v]));
  return { metric, days: d, points: Array.from({ length: d }, (_, i) => { const day = dayStr(Date.now() - (d - 1 - i) * DAY); return { day, value: rows.get(day) ?? 0 }; }) };
}

/** Drill-down for one day: counts by content kind and (for registrations) the new accounts, masked. */
export function dayDetail(c: Ctx, day: string) {
  requirePermission(c.actor, "analytics.read");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest("Invalid day.");
  const db = c.core.db; const lo = `${day}T00:00:00.000Z`; const hi = `${day}T23:59:59.999Z`;
  const out: Record<string, unknown> = {
    day,
    postsByKind: db.all("SELECT kind, COUNT(*) AS count FROM posts WHERE created_at BETWEEN ? AND ? GROUP BY kind ORDER BY count DESC", lo, hi),
    reactionsByKind: db.all("SELECT kind, COUNT(*) AS count FROM reactions WHERE created_at BETWEEN ? AND ? GROUP BY kind ORDER BY count DESC", lo, hi),
    reportsByReason: db.all("SELECT reason, COUNT(*) AS count FROM reports WHERE created_at BETWEEN ? AND ? GROUP BY reason ORDER BY count DESC", lo, hi),
  };
  if (can(c.actor, "users.read")) out.newUsers = db.all<{ id: string; tech_name: string | null; created_at: string }>("SELECT id, tech_name, created_at FROM users WHERE created_at BETWEEN ? AND ? ORDER BY created_at LIMIT 100", lo, hi).map((u) => ({ id: u.id, techName: u.tech_name, at: u.created_at }));
  return out;
}

/* ───────────── users ───────────── */

export function listUsers(c: Ctx, q: { search?: string; status?: string; cursor?: string | null; limit?: number }) {
  requirePermission(c.actor, "users.read");
  const limit = Math.min(50, q.limit ?? 25); const where: string[] = ["1=1"]; const params: (string | number)[] = [];
  if (q.status) { if (!["active", "restricted", "suspended", "deleted"].includes(q.status)) throw badRequest("Unknown status."); where.push("u.status = ?"); params.push(q.status); }
  if (q.search) { const s = q.search.toLowerCase().slice(0, 40).replace(/[\\%_]/g, (m) => `\\${m}`); where.push("(u.tech_name_norm LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\' OR u.id = ?)"); params.push(`${s}%`, `%${s}%`, q.search.slice(0, 64)); }
  if (q.cursor) { where.push("u.created_at < ?"); params.push(q.cursor.slice(0, 40)); }
  const rows = c.core.db.all<{ id: string; tech_name: string | null; email: string | null; status: string; verified: number; created_at: string; last_seen_at: string | null; display_name: string | null; admin: number }>(
    `SELECT u.id, u.tech_name, u.email, u.status, u.verified, u.created_at, u.last_seen_at, p.display_name, EXISTS (SELECT 1 FROM admin_profiles a WHERE a.user_id = u.id AND a.status = 'active') AS admin
       FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE ${where.join(" AND ")} ORDER BY u.created_at DESC LIMIT ?`, ...params, limit + 1);
  const page = rows.slice(0, limit);
  return { items: page.map((r) => ({ id: r.id, techName: r.tech_name, displayName: r.display_name, emailMasked: maskEmail(r.email), status: r.status, verified: r.verified === 1, joined: r.created_at, lastSeen: r.last_seen_at, isAdmin: r.admin === 1 })), next: rows.length > limit ? page[page.length - 1]!.created_at : null };
}

export function userDetail(c: Ctx, userId: string) {
  requirePermission(c.actor, "users.read");
  const db = c.core.db;
  const u = db.get<{ id: string; tech_name: string | null; email: string | null; email_verified_at: string | null; status: string; restricted_until: string | null; verified: number; created_at: string; last_seen_at: string | null }>("SELECT id, tech_name, email, email_verified_at, status, restricted_until, verified, created_at, last_seen_at FROM users WHERE id = ?", userId);
  if (!u) throw notFound("User not found.");
  return {
    id: u.id, techName: u.tech_name, emailMasked: maskEmail(u.email), emailVerified: !!u.email_verified_at, status: u.status, restrictedUntil: u.restricted_until, verified: u.verified === 1, joined: u.created_at, lastSeen: u.last_seen_at,
    counts: { posts: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM posts WHERE author_id = ? AND removed_at IS NULL", userId)?.c ?? 0, comments: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM comments WHERE author_id = ? AND removed_at IS NULL", userId)?.c ?? 0, reportsAgainst: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM reports WHERE target_user_id = ?", userId)?.c ?? 0 },
    history: db.all<{ id: string; action: string; reason: string; created_at: string; actor_id: string | null; expires_at: string | null }>("SELECT id, action, reason, created_at, actor_id, expires_at FROM moderation_actions WHERE target_user_id = ? ORDER BY created_at DESC LIMIT 50", userId).map((h) => ({ id: h.id, action: h.action, reason: h.reason, at: h.created_at, by: h.actor_id?.slice(0, 8) ?? null, expiresAt: h.expires_at })),
    auditEvents: can(c.actor, "audit.read") ? db.all("SELECT seq, at, action, actor_label FROM admin_audit_events WHERE target_type = 'user' AND target_id = ? ORDER BY seq DESC LIMIT 30", userId) : undefined,
    deletionPending: pendingDeletion(c.core, userId),
  };
}

/** You can never act on yourself, and you can't moderate an active administrator unless you outrank them and hold admins.manage. */
function assertMayModerate(c: Ctx, targetId: string) {
  if (targetId === c.actor.userId) throw forbidden("You can't take moderation actions on your own account.");
  const t = c.core.db.get<{ role_id: string }>("SELECT a.role_id FROM admin_profiles p JOIN admin_role_assignments a ON a.user_id = p.user_id AND a.revoked_at IS NULL WHERE p.user_id = ? AND p.status = 'active'", targetId);
  if (t) {
    const tr = roleById(t.role_id);
    if (!can(c.actor, "admins.manage") || !tr || tr.rank < c.actor.rank) throw forbidden("You can't take moderation actions on this administrator.");
  }
}

const modSchema = z.object({ action: z.enum(["warn", "restrict", "suspend", "reinstate"]), reason: reasonSchema, days: z.number().int().min(1).max(90).optional() });

export function moderateUser(c: Ctx, userId: string, input: unknown): { status: string } {
  requirePermission(c.actor, "users.moderate");
  const parsed = modSchema.safeParse(input);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request.");
  const d = parsed.data; const db = c.core.db;
  assertMayModerate(c, userId);
  if (d.action === "restrict" && !d.days) throw badRequest("Choose how many days (1–90) the restriction lasts.");
  const res = db.tx(() => {
    const u = db.get<{ status: string }>("SELECT status FROM users WHERE id = ?", userId);
    if (!u || u.status === "deleted") throw notFound("User not found.");
    const at = nowIso(); let expires: string | null = null; let status = u.status;
    if (d.action === "restrict") { expires = addMs(Date.now(), d.days! * DAY); status = "restricted"; db.run("UPDATE users SET status='restricted', restricted_until=? WHERE id=?", expires, userId); }
    if (d.action === "suspend") { status = "suspended"; db.run("UPDATE users SET status='suspended', restricted_until=NULL WHERE id=?", userId); revokeAllSessions(c.core, userId); }
    if (d.action === "reinstate") { if (u.status !== "restricted" && u.status !== "suspended") throw conflict("That account isn't restricted or suspended."); status = "active"; db.run("UPDATE users SET status='active', restricted_until=NULL WHERE id=?", userId); }
    const aid = newId();
    db.run("INSERT INTO moderation_actions(id, target_user_id, target_type, target_id, action, reason, actor_id, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)", aid, userId, "user", userId, d.action, d.reason, c.actor.userId, at, expires);
    audit(c, `user.${d.action}`, { type: "user", id: userId }, { reason: d.reason, from: u.status, to: status, ...(d.days ? { days: d.days } : {}) });
    notify(c.core, { userId, kind: "moderation", actorId: null, text: d.action === "reinstate" ? "Your account has been reinstated." : `Moderation notice (${d.action}): ${d.reason}` });
    return { status };
  });
  if (d.action === "suspend") c.core.realtime.closeUser(userId);
  return res;
}

export function setVerified(c: Ctx, userId: string, on: unknown, reason: unknown) {
  requirePermission(c.actor, "users.verify");
  const why = reasonSchema.safeParse(reason);
  if (!why.success || typeof on !== "boolean") throw badRequest("Provide a reason and a true/false value.");
  c.core.db.tx(() => {
    const r = c.core.db.run("UPDATE users SET verified = ? WHERE id = ? AND status = 'active'", on ? 1 : 0, userId);
    if (r.changes === 0) throw notFound("User not found or not active.");
    c.core.db.run("INSERT INTO moderation_actions(id, target_user_id, target_type, target_id, action, reason, actor_id, created_at) VALUES (?,?,?,?,?,?,?,?)", newId(), userId, "user", userId, on ? "verify" : "unverify", why.data, c.actor.userId, nowIso());
    audit(c, on ? "user.verify" : "user.unverify", { type: "user", id: userId }, { reason: why.data });
  });
}

/* ───────────── reports, content, appeals ───────────── */

export function listReports(c: Ctx, q: { status?: string; cursor?: string | null; limit?: number }) {
  requirePermission(c.actor, "reports.read");
  const limit = Math.min(50, q.limit ?? 25); const where = ["1=1"]; const params: (string | number)[] = [];
  if (q.status) { if (!["open", "actioned", "dismissed"].includes(q.status)) throw badRequest("Unknown status."); where.push("r.status = ?"); params.push(q.status); }
  // Community Moderators only see reports raised inside communities.
  if (c.actor.roleId === "community_moderator") where.push("r.community_id IS NOT NULL");
  if (q.cursor) { where.push("r.created_at < ?"); params.push(q.cursor.slice(0, 40)); }
  const rows = c.core.db.all<{ id: string; target_type: string; target_id: string; target_user_id: string | null; reason: string; details: string; snapshot: string; status: string; created_at: string; community_id: string | null; resolution_note: string | null }>(
    `SELECT r.id, r.target_type, r.target_id, r.target_user_id, r.reason, r.details, r.snapshot, r.status, r.created_at, r.community_id, r.resolution_note FROM reports r WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC LIMIT ?`, ...params, limit + 1);
  const page = rows.slice(0, limit);
  const people = liteMap(c.core.db, page.map((r) => r.target_user_id).filter((x): x is string => !!x));
  return { items: page.map((r) => ({ id: r.id, targetType: r.target_type, targetId: r.target_id, targetUser: r.target_user_id ? { id: r.target_user_id, techName: people.get(r.target_user_id)?.techName ?? null } : null, reason: r.reason, details: r.details, snapshot: jsonOrNull(r.snapshot, {}), status: r.status, at: r.created_at, inCommunity: !!r.community_id, note: r.resolution_note })), next: rows.length > limit ? page[page.length - 1]!.created_at : null };
}

const resolveSchema = z.object({ resolution: z.enum(["dismiss", "remove_content", "warn", "restrict", "suspend"]), note: reasonSchema, days: z.number().int().min(1).max(90).optional() });

export function resolveReport(c: Ctx, reportId: string, input: unknown) {
  requirePermission(c.actor, "reports.resolve");
  const parsed = resolveSchema.safeParse(input);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request.");
  const d = parsed.data; const db = c.core.db;
  const r = db.get<{ id: string; target_type: string; target_id: string; target_user_id: string | null; status: string; community_id: string | null }>("SELECT id, target_type, target_id, target_user_id, status, community_id FROM reports WHERE id = ?", reportId);
  if (!r) throw notFound("Report not found.");
  if (c.actor.roleId === "community_moderator" && !r.community_id) throw forbidden();
  if (r.status !== "open") throw conflict("That report was already handled.");
  if ((d.resolution === "warn" || d.resolution === "restrict" || d.resolution === "suspend") && !can(c.actor, "users.moderate")) throw forbidden();
  if (d.resolution === "remove_content" && !can(c.actor, "content.remove")) throw forbidden();
  if (d.resolution !== "dismiss" && d.resolution !== "remove_content" && !r.target_user_id) throw badRequest("This report has no user to act on.");
  db.tx(() => {
    if (d.resolution === "remove_content") removeContentInner(c, r.target_type, r.target_id, d.note, r.target_user_id);
    else if (d.resolution !== "dismiss") moderateUser(c, r.target_user_id!, { action: d.resolution, reason: d.note, ...(d.days ? { days: d.days } : {}) });
    db.run("UPDATE reports SET status = ?, resolved_by = ?, resolved_at = ?, resolution_note = ? WHERE id = ?", d.resolution === "dismiss" ? "dismissed" : "actioned", c.actor.userId, nowIso(), d.note, reportId);
    db.run("INSERT INTO moderation_actions(id, report_id, target_user_id, target_type, target_id, action, reason, actor_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)", newId(), reportId, r.target_user_id, r.target_type, r.target_id, d.resolution === "dismiss" ? "dismiss" : d.resolution, d.note, c.actor.userId, nowIso());
    audit(c, "report.resolve", { type: "report", id: reportId }, { resolution: d.resolution, targetType: r.target_type, targetId: r.target_id, note: d.note });
  });
}

function removeContentInner(c: Ctx, type: string, id: string, reason: string, authorHint: string | null) {
  const db = c.core.db; const at = nowIso();
  if (type === "post") {
    const p = db.get<{ author_id: string }>("SELECT author_id FROM posts WHERE id = ? AND removed_at IS NULL", id);
    if (!p) throw notFound("That post is already removed or missing.");
    db.run("UPDATE posts SET removed_at = ?, removed_reason = ? WHERE id = ?", at, `moderation: ${reason}`, id);
    db.run("DELETE FROM fts_posts WHERE post_id = ?", id);
    db.run("INSERT INTO moderation_actions(id, target_user_id, target_type, target_id, action, reason, actor_id, created_at) VALUES (?,?,?,?,?,?,?,?)", newId(), p.author_id, "post", id, "remove_content", reason, c.actor.userId, at);
    notify(c.core, { userId: p.author_id, kind: "moderation", actorId: null, text: `A post of yours was removed: ${reason}` });
  } else if (type === "comment") {
    const m = db.get<{ author_id: string; post_id: string }>("SELECT author_id, post_id FROM comments WHERE id = ? AND removed_at IS NULL", id);
    if (!m) throw notFound("That comment is already removed or missing.");
    db.run("UPDATE comments SET removed_at = ?, removed_reason = ? WHERE id = ?", at, `moderation: ${reason}`, id);
    refreshStats(db, m.post_id);
    db.run("INSERT INTO moderation_actions(id, target_user_id, target_type, target_id, action, reason, actor_id, created_at) VALUES (?,?,?,?,?,?,?,?)", newId(), m.author_id, "comment", id, "remove_content", reason, c.actor.userId, at);
    notify(c.core, { userId: m.author_id, kind: "moderation", actorId: null, text: `A comment of yours was removed: ${reason}` });
  } else if (type === "message" || type === "user") {
    if (!authorHint) throw badRequest("Nothing removable here. Use a user action instead.");
    // Messages are never deleted by staff (private); the report is resolved via a user-level action instead.
    throw badRequest("Private messages can't be removed by staff. Warn, restrict or suspend the sender instead.");
  } else throw badRequest("Unsupported content type.");
}

/** Community moderators act only inside communities; content owned by another administrator needs outranking them. */
function assertContentScope(c: Ctx, type: string, id: string) {
  const row = type === "post" ? c.core.db.get<{ author_id: string; community_id: string | null }>("SELECT author_id, community_id FROM posts WHERE id = ?", id)
    : type === "comment" ? c.core.db.get<{ author_id: string; community_id: string | null }>("SELECT c.author_id, p.community_id FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ?", id) : undefined;
  if (!row) return;
  if (c.actor.roleId === "community_moderator" && !row.community_id) throw forbidden("You can only act on content inside communities.");
  const t = c.core.db.get<{ role_id: string }>("SELECT a.role_id FROM admin_profiles p JOIN admin_role_assignments a ON a.user_id = p.user_id AND a.revoked_at IS NULL WHERE p.user_id = ? AND p.status = 'active'", row.author_id);
  const tr = t ? roleById(t.role_id) : undefined;
  if (tr && tr.rank < c.actor.rank) throw forbidden("You can't act on content owned by an administrator who outranks you.");
}

export function removeContent(c: Ctx, type: string, id: string, reason: unknown) {
  requirePermission(c.actor, "content.remove");
  assertContentScope(c, type, id);
  const why = reasonSchema.safeParse(reason);
  if (!why.success) throw badRequest(why.error.issues[0]?.message ?? "Give a reason.");
  c.core.db.tx(() => { removeContentInner(c, type, id, why.data, null); audit(c, "content.remove", { type, id }, { reason: why.data }); });
}

export function restoreContent(c: Ctx, type: string, id: string, reason: unknown) {
  requirePermission(c.actor, "content.remove");
  assertContentScope(c, type, id);
  const why = reasonSchema.safeParse(reason);
  if (!why.success) throw badRequest(why.error.issues[0]?.message ?? "Give a reason.");
  const db = c.core.db;
  db.tx(() => {
    if (type === "post") {
      const r = db.run("UPDATE posts SET removed_at = NULL, removed_reason = NULL WHERE id = ? AND removed_reason LIKE 'moderation:%' OR (id = ? AND removed_reason = 'auto_hidden_pending_review')", id, id);
      if (r.changes === 0) throw notFound("Only moderator-removed posts can be restored.");
      indexPost(db, id);
    } else if (type === "comment") {
      const m = db.get<{ post_id: string }>("SELECT post_id FROM comments WHERE id = ? AND removed_reason LIKE 'moderation:%'", id);
      if (!m) throw notFound("Only moderator-removed comments can be restored.");
      db.run("UPDATE comments SET removed_at = NULL, removed_reason = NULL WHERE id = ?", id); refreshStats(db, m.post_id);
    } else throw badRequest("Unsupported content type.");
    audit(c, "content.restore", { type, id }, { reason: why.data });
  });
}

/** Appeals review decisions made by staff, so they are limited to roles that can make such decisions platform-wide (not community-scoped moderators). */
function assertMayReviewAppeals(c: Ctx) {
  requirePermission(c.actor, "reports.resolve");
  if (c.actor.roleId === "community_moderator") throw forbidden("Community moderators can't review appeals.");
}
export function listAppeals(c: Ctx, status = "open") {
  assertMayReviewAppeals(c);
  return c.core.db.all<{ id: string; action_id: string; user_id: string; message: string; status: string; created_at: string; action: string; reason: string }>(
    "SELECT a.id, a.action_id, a.user_id, a.message, a.status, a.created_at, m.action, m.reason FROM appeals a JOIN moderation_actions m ON m.id = a.action_id WHERE a.status = ? ORDER BY a.created_at LIMIT 100", status)
    .map((a) => ({ id: a.id, userId: a.user_id, message: a.message, status: a.status, at: a.created_at, action: a.action, originalReason: a.reason }));
}

export function decideAppeal(c: Ctx, appealId: string, input: unknown) {
  assertMayReviewAppeals(c);
  const parsed = z.object({ decision: z.enum(["upheld", "overturned"]), note: reasonSchema }).safeParse(input);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request.");
  const db = c.core.db;
  db.tx(() => {
    const a = db.get<{ id: string; action_id: string; user_id: string; status: string }>("SELECT id, action_id, user_id, status FROM appeals WHERE id = ?", appealId);
    if (!a) throw notFound("Appeal not found.");
    if (a.status !== "open") throw conflict("That appeal was already decided.");
    const m = db.get<{ action: string; target_type: string; target_id: string; actor_id: string | null }>("SELECT action, target_type, target_id, actor_id FROM moderation_actions WHERE id = ?", a.action_id)!;
    if (m.actor_id === c.actor.userId && !can(c.actor, "admins.manage")) throw forbidden("A different moderator must review an appeal of your own decision.");
    // You may not overturn a decision made by someone who outranks you.
    const orig = m.actor_id ? db.get<{ role_id: string }>("SELECT a.role_id FROM admin_role_assignments a WHERE a.user_id = ? ORDER BY a.granted_at DESC LIMIT 1", m.actor_id) : undefined;
    const origRole = orig ? roleById(orig.role_id) : undefined;
    if (origRole && origRole.rank < c.actor.rank) throw forbidden("This decision was made by an administrator who outranks you.");
    db.run("UPDATE appeals SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?", parsed.data.decision, c.actor.userId, nowIso(), parsed.data.note, appealId);
    if (parsed.data.decision === "overturned") {
      if (m.action === "suspend" || m.action === "restrict") db.run("UPDATE users SET status='active', restricted_until=NULL WHERE id = ? AND status IN ('restricted','suspended')", a.user_id);
      if (m.action === "remove_content" && m.target_type === "post") { db.run("UPDATE posts SET removed_at=NULL, removed_reason=NULL WHERE id = ?", m.target_id); indexPost(db, m.target_id); }
      if (m.action === "remove_content" && m.target_type === "comment") { const cm = db.get<{ post_id: string }>("SELECT post_id FROM comments WHERE id = ?", m.target_id); db.run("UPDATE comments SET removed_at=NULL, removed_reason=NULL WHERE id = ?", m.target_id); if (cm) refreshStats(db, cm.post_id); }
      if (m.action === "unverify") db.run("UPDATE users SET verified = 1 WHERE id = ?", a.user_id);
    }
    notify(c.core, { userId: a.user_id, kind: "moderation", actorId: null, text: `Your appeal was ${parsed.data.decision === "overturned" ? "accepted" : "reviewed and the decision stands"}: ${parsed.data.note}` });
    audit(c, "appeal.decide", { type: "appeal", id: appealId }, { decision: parsed.data.decision, note: parsed.data.note, originalAction: m.action });
  });
}

/* ───────────── deletion requests ───────────── */
export function listDeletionRequests(c: Ctx) {
  requirePermission(c.actor, "users.deletion");
  return c.core.db.all<{ id: string; user_id: string; requested_at: string; process_after: string; tech_name: string | null }>("SELECT d.id, d.user_id, d.requested_at, d.process_after, u.tech_name FROM deletion_requests d JOIN users u ON u.id = d.user_id WHERE d.status = 'pending' ORDER BY d.requested_at LIMIT 100")
    .map((r) => ({ id: r.id, userId: r.user_id, techName: r.tech_name, requestedAt: r.requested_at, processAfter: r.process_after }));
}
export function processDeletion(c: Ctx, requestId: string, confirm: unknown) {
  requirePermission(c.actor, "users.deletion");
  if (confirm !== "ERASE") throw badRequest('Type ERASE to confirm. This permanently anonymises the account.');
  const r = c.core.db.get<{ user_id: string; status: string }>("SELECT user_id, status FROM deletion_requests WHERE id = ?", requestId);
  if (!r || r.status !== "pending") throw notFound("No pending request with that id.");
  assertMayModerate(c, r.user_id);
  c.core.db.tx(() => { eraseUser(c.core, r.user_id, c.actor.userId); audit(c, "account.erase", { type: "user", id: r.user_id }, { requestId }); });
}

/* ───────────── administrators ───────────── */

export function listRoles(c: Ctx) {
  requirePermission(c.actor, "admins.read");
  return ROLES.map((r) => ({ id: r.id, name: r.name, description: r.description, rank: r.rank, permissions: r.permissions, grantable: canGrantRole(c.actor, r.id) }));
}
export const permissionCatalog = () => Object.entries(PERMISSIONS).map(([key, description]) => ({ key, description }));

export function listAdmins(c: Ctx) {
  requirePermission(c.actor, "admins.read");
  const db = c.core.db;
  const rows = db.all<{ user_id: string; status: string; description: string; last_login_at: string | null; created_at: string; role_id: string; tech_name: string | null; email: string | null; display_name: string | null }>(
    `SELECT p.user_id, p.status, p.description, p.last_login_at, p.created_at, a.role_id, u.tech_name, u.email, pr.display_name FROM admin_profiles p
       JOIN admin_role_assignments a ON a.user_id = p.user_id AND a.revoked_at IS NULL JOIN users u ON u.id = p.user_id LEFT JOIN profiles pr ON pr.user_id = p.user_id ORDER BY p.created_at`);
  const lite = liteMap(db, rows.map((r) => r.user_id));
  return rows.map((r) => ({ userId: r.user_id, techName: r.tech_name, displayName: r.display_name || r.tech_name, avatar: lite.get(r.user_id)?.avatar ?? null, emailMasked: maskEmail(r.email), role: r.role_id, roleName: roleById(r.role_id)?.name ?? r.role_id, permissions: roleById(r.role_id)?.permissions ?? [], status: r.status, description: r.description, lastLogin: r.last_login_at, created: r.created_at, isSelf: r.user_id === c.actor.userId }));
}

export function listInvitations(c: Ctx) {
  requirePermission(c.actor, "admins.manage");
  return c.core.db.all<{ id: string; email: string; role_id: string; created_at: string; expires_at: string; accepted_at: string | null; revoked_at: string | null }>("SELECT id, email, role_id, created_at, expires_at, accepted_at, revoked_at FROM admin_invitations ORDER BY created_at DESC LIMIT 50")
    .map((i) => ({ id: i.id, emailMasked: maskEmail(i.email), role: i.role_id, createdAt: i.created_at, expiresAt: i.expires_at, status: i.revoked_at ? "revoked" : i.accepted_at ? "accepted" : Date.parse(i.expires_at) < Date.now() ? "expired" : "pending" }));
}

const inviteSchema = z.object({ email: emailSchema, role: z.string().max(40), description: z.string().trim().max(200).default("") });
export async function inviteAdmin(c: Ctx, input: unknown): Promise<{ id: string }> {
  requirePermission(c.actor, "admins.manage");
  const parsed = inviteSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Enter a valid e-mail address and choose a role.");
  const d = parsed.data;
  if (!canGrantRole(c.actor, d.role)) throw forbidden("You can't grant that role.");
  // Invitations are for NEW administrators. Changing an existing administrator's role goes through changeAdminRole, which has the
  // self-change and last-super-admin guards. Allowing it here would bypass both.
  const existing = c.core.db.get("SELECT 1 AS x FROM users u JOIN admin_profiles p ON p.user_id = u.id WHERE u.email = ?", d.email);
  if (existing) throw conflict("That person is already an administrator. Change their role instead.", "already_admin");
  const token = newToken(); const id = newId();
  c.core.db.tx(() => {
    c.core.db.run("UPDATE admin_invitations SET revoked_at = ? WHERE email = ? AND accepted_at IS NULL AND revoked_at IS NULL", nowIso(), d.email);
    c.core.db.run("INSERT INTO admin_invitations(id, email, role_id, description, token_hash, invited_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)", id, d.email, d.role, d.description, sha256(token), c.actor.userId, nowIso(), addMs(Date.now(), 3 * DAY));
    audit(c, "admin.invite", { type: "invitation", id }, { role: d.role, emailHash: sha256(d.email).slice(0, 12) });
  });
  await c.core.mailer.send({ to: d.email, kind: "invite", subject: `You're invited to administer ${c.core.settings.get("app_name")}`, text: `Sign in with this e-mail address, then open:\n${c.core.cfg.publicUrl}/admin/accept?token=${token}\n\nThe invitation expires in 3 days.` });
  return { id };
}

export function revokeInvitation(c: Ctx, id: string) {
  requirePermission(c.actor, "admins.manage");
  c.core.db.tx(() => {
    const r = c.core.db.run("UPDATE admin_invitations SET revoked_at = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL", nowIso(), id);
    if (r.changes === 0) throw notFound("No pending invitation with that id.");
    audit(c, "admin.invite_revoke", { type: "invitation", id });
  });
}

/** Accepting is done by the signed-in invitee (not by an admin): their verified e-mail must match the invitation. */
export function acceptInvitation(core: Core, userId: string, token: unknown, client: Client) {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) throw badRequest("That invitation is invalid or has expired.");
  core.limiter.enforce(`invite-accept:${client.ip}`, 10, 15 * 60_000);
  core.db.tx(() => {
    const inv = core.db.get<{ id: string; email: string; role_id: string; description: string; invited_by: string; expires_at: string; accepted_at: string | null; revoked_at: string | null }>("SELECT * FROM admin_invitations WHERE token_hash = ?", sha256(token));
    const u = core.db.get<{ email: string | null; email_verified_at: string | null; status: string }>("SELECT email, email_verified_at, status FROM users WHERE id = ?", userId);
    if (!inv || inv.accepted_at || inv.revoked_at || Date.parse(inv.expires_at) < Date.now() || !u || u.status !== "active" || !u.email || u.email.toLowerCase() !== inv.email.toLowerCase() || !u.email_verified_at) throw badRequest("That invitation is invalid, expired, or for a different verified e-mail.");
    if (inv.invited_by === userId) throw forbidden("You can't accept an invitation you sent yourself.");
    assertNotLastSuperAdmin(core.db, userId);
    // The inviter must still be allowed to grant this role (they may have been demoted since).
    const inviter = core.db.get<{ role_id: string }>("SELECT a.role_id FROM admin_profiles p JOIN admin_role_assignments a ON a.user_id = p.user_id AND a.revoked_at IS NULL WHERE p.user_id = ? AND p.status = 'active'", inv.invited_by);
    const inviterActor = inviter ? actorFromRole(inv.invited_by, inviter.role_id) : null;
    if (!inviterActor || !canGrantRole(inviterActor, inv.role_id)) throw forbidden("The person who invited you can no longer grant that role.");
    const now = nowIso();
    core.db.run("INSERT INTO admin_profiles(user_id, status, description, created_by, created_at) VALUES (?, 'active', ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET status='active', disabled_at=NULL, description=excluded.description", userId, inv.description, inv.invited_by, now);
    core.db.run("UPDATE admin_role_assignments SET revoked_at = ?, revoked_by = ? WHERE user_id = ? AND revoked_at IS NULL", now, inv.invited_by, userId);
    core.db.run("INSERT INTO admin_role_assignments(id, user_id, role_id, granted_by, granted_at) VALUES (?,?,?,?,?)", newId(), userId, inv.role_id, inv.invited_by, now);
    core.db.run("UPDATE admin_invitations SET accepted_at = ?, accepted_by = ? WHERE id = ?", now, userId, inv.id);
    core.audit.record({ actorId: userId, actorLabel: `admin:${userId.slice(0, 8)}`, action: "admin.invite_accept", targetType: "user", targetId: userId, detail: { role: inv.role_id, invitedBy: inv.invited_by }, ip: client.ip });
  });
}

const roleChangeSchema = z.object({ role: z.string().max(40), reason: reasonSchema });
export function changeAdminRole(c: Ctx, targetId: string, input: unknown) {
  requirePermission(c.actor, "admins.manage");
  const parsed = roleChangeSchema.safeParse(input);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request.");
  if (targetId === c.actor.userId) throw forbidden("You can't change your own role.");
  if (!canGrantRole(c.actor, parsed.data.role)) throw forbidden("You can't grant that role.");
  const db = c.core.db;
  db.tx(() => {
    const cur = db.get<{ role_id: string }>("SELECT a.role_id FROM admin_profiles p JOIN admin_role_assignments a ON a.user_id = p.user_id AND a.revoked_at IS NULL WHERE p.user_id = ? AND p.status = 'active'", targetId);
    if (!cur) throw notFound("Administrator not found or disabled.");
    const curRole = roleById(cur.role_id);
    if (!curRole || curRole.rank < c.actor.rank) throw forbidden("You can't change an administrator who outranks you.");
    assertNotLastSuperAdmin(db, targetId); // only matters when demoting a super admin; it throws only if they'd be the last
    if (cur.role_id === parsed.data.role) return;
    const now = nowIso();
    db.run("UPDATE admin_role_assignments SET revoked_at = ?, revoked_by = ? WHERE user_id = ? AND revoked_at IS NULL", now, c.actor.userId, targetId);
    db.run("INSERT INTO admin_role_assignments(id, user_id, role_id, granted_by, granted_at) VALUES (?,?,?,?,?)", newId(), targetId, parsed.data.role, c.actor.userId, now);
    db.run("UPDATE sessions SET elevated_at = NULL WHERE user_id = ?", targetId); // force re-authentication under the new role
    audit(c, "admin.role_change", { type: "user", id: targetId }, { from: cur.role_id, to: parsed.data.role, reason: parsed.data.reason });
  });
}

const statusSchema = z.object({ reason: reasonSchema });
/** Disable (keeps history, blocks admin access) or re-enable an administrator. Revoking = disabling + clearing the role assignment. */
export function setAdminStatus(c: Ctx, targetId: string, action: "disable" | "enable" | "revoke", input: unknown) {
  requirePermission(c.actor, "admins.manage");
  const parsed = statusSchema.safeParse(input);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Give a reason.");
  if (targetId === c.actor.userId) throw forbidden("You can't disable or revoke your own administrator access.");
  const db = c.core.db;
  db.tx(() => {
    const p = db.get<{ status: string; role_id: string | null }>("SELECT p.status, (SELECT role_id FROM admin_role_assignments a WHERE a.user_id = p.user_id AND a.revoked_at IS NULL) AS role_id FROM admin_profiles p WHERE p.user_id = ?", targetId);
    if (!p) throw notFound("Administrator not found.");
    const role = p.role_id ? roleById(p.role_id) : undefined;
    if (role && role.rank < c.actor.rank) throw forbidden("You can't change an administrator who outranks you.");
    if (action === "enable") {
      if (p.status === "active") throw conflict("Already active.");
      if (!p.role_id) throw conflict("This administrator has no role. Invite them again.");
      db.run("UPDATE admin_profiles SET status='active', disabled_at=NULL WHERE user_id = ?", targetId);
    } else {
      assertNotLastSuperAdmin(db, targetId);
      db.run("UPDATE admin_profiles SET status='disabled', disabled_at=? WHERE user_id = ?", nowIso(), targetId);
      if (action === "revoke") db.run("UPDATE admin_role_assignments SET revoked_at=?, revoked_by=? WHERE user_id = ? AND revoked_at IS NULL", nowIso(), c.actor.userId, targetId);
      db.run("UPDATE sessions SET elevated_at = NULL WHERE user_id = ?", targetId);
    }
    audit(c, `admin.${action}`, { type: "user", id: targetId }, { reason: parsed.data.reason });
  });
}

export function adminSessions(c: Ctx, userId: string) {
  if (userId !== c.actor.userId) requirePermission(c.actor, "admins.manage");
  return c.core.db.all<{ id: string; created_at: string; last_seen_at: string; ip: string | null; user_agent: string | null; elevated_at: string | null }>(
    "SELECT id, created_at, last_seen_at, ip, user_agent, elevated_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC", userId, nowIso())
    .map((s) => ({ ref: s.id.slice(0, 16), createdAt: s.created_at, lastSeenAt: s.last_seen_at, ip: s.ip, userAgent: s.user_agent, elevated: !!s.elevated_at }));
}
export function revokeAdminSessions(c: Ctx, userId: string) {
  if (userId !== c.actor.userId) requirePermission(c.actor, "admins.manage");
  c.core.db.tx(() => { const n = revokeAllSessions(c.core, userId); audit(c, "admin.sessions_revoke", { type: "user", id: userId }, { count: n }); });
  c.core.realtime.closeUser(userId);
}

/* ───────────── settings, flags, announcements, communities ───────────── */
export function getSettings(c: Ctx) { requirePermission(c.actor, "settings.read"); return { settings: c.core.settings.describe(), flags: c.core.settings.allFlags(), integrations: integrations(c.core) }; }

/** Integrations are reported as configured/not; secret values are never returned or editable here. */
export function integrations(core: Core) {
  const m = core.mailer.status();
  return [
    { key: "mail", label: "E-mail delivery", status: m.transport === "outbox" ? "dev-outbox" : m.transport === "none" ? "not-configured" : "smtp-configured", note: m.transport === "outbox" ? "Development outbox only: nothing is actually sent." : m.transport === "smtp" ? "SMTP submission is configured. Delivery to real inboxes (SPF/DKIM/DMARC) is not verified here." : "Set STACKCHILL_SMTP_URL and STACKCHILL_MAIL_FROM before launch." },
    { key: "database", label: "Database", status: "sqlite", note: "Embedded SQLite (node:sqlite). PostgreSQL is not connected." },
    { key: "object-storage", label: "Object storage", status: "local-disk", note: "Uploads are stored on local disk; S3-compatible storage needs credentials and an adapter." },
    { key: "oauth", label: "OAuth sign-in", status: "not-built", note: "Identity table exists; no provider is wired." },
  ];
}

export function updateSetting(c: Ctx, key: string, value: unknown) {
  requirePermission(c.actor, "settings.write");
  c.core.db.tx(() => {
    let res;
    try { res = c.core.settings.set(key, value, c.actor.userId); } catch (e) { throw badRequest(e instanceof Error ? e.message : "Invalid setting."); }
    audit(c, "settings.update", { type: "setting", id: key }, { before: res.before, after: res.after });
  });
}
export function updateFlag(c: Ctx, key: string, enabled: unknown) {
  requirePermission(c.actor, "settings.write");
  if (typeof enabled !== "boolean") throw badRequest("Flag value must be true or false.");
  c.core.db.tx(() => {
    let res;
    try { res = c.core.settings.setFlag(key, enabled, c.actor.userId); } catch (e) { throw badRequest(e instanceof Error ? e.message : "Invalid flag."); }
    audit(c, "flag.update", { type: "flag", id: key }, res);
  });
}

export function listAnnouncements(c: Ctx) {
  requirePermission(c.actor, "announcements.manage");
  return c.core.db.all("SELECT id, title, body, created_at AS createdAt, expires_at AS expiresAt, withdrawn_at AS withdrawnAt FROM announcements ORDER BY created_at DESC LIMIT 50");
}
export function createAnnouncement(c: Ctx, input: unknown) {
  requirePermission(c.actor, "announcements.manage");
  const p = z.object({ title: z.string().trim().min(3).max(80), body: z.string().trim().min(3).max(500), days: z.number().int().min(1).max(90).default(14) }).safeParse(input);
  if (!p.success) throw badRequest("Enter a title (3+ chars), a message, and a duration of 1–90 days.");
  const id = newId();
  c.core.db.tx(() => { c.core.db.run("INSERT INTO announcements(id, title, body, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?)", id, p.data.title, p.data.body, c.actor.userId, nowIso(), addMs(Date.now(), p.data.days * DAY)); audit(c, "announcement.create", { type: "announcement", id }, { title: p.data.title }); });
  return { id };
}
export function withdrawAnnouncement(c: Ctx, id: string) {
  requirePermission(c.actor, "announcements.manage");
  c.core.db.tx(() => { const r = c.core.db.run("UPDATE announcements SET withdrawn_at = ? WHERE id = ? AND withdrawn_at IS NULL", nowIso(), id); if (!r.changes) throw notFound("Announcement not found."); audit(c, "announcement.withdraw", { type: "announcement", id }); });
}

export function listCommunitiesAdmin(c: Ctx) {
  requirePermission(c.actor, "communities.manage");
  return c.core.db.all("SELECT c.id, c.slug, c.name, c.status, c.visibility, c.created_at AS createdAt, (SELECT COUNT(*) FROM community_members m WHERE m.community_id = c.id) AS members, (SELECT COUNT(*) FROM posts p WHERE p.community_id = c.id AND p.removed_at IS NULL) AS posts FROM communities c ORDER BY c.created_at DESC LIMIT 100");
}
export function setCommunityStatus(c: Ctx, id: string, status: unknown, reason: unknown) {
  requirePermission(c.actor, "communities.manage");
  const why = reasonSchema.safeParse(reason);
  if (!why.success || (status !== "active" && status !== "archived" && status !== "removed")) throw badRequest("Provide a status and a reason.");
  c.core.db.tx(() => {
    const r = c.core.db.run("UPDATE communities SET status = ? WHERE id = ?", status, id);
    if (!r.changes) throw notFound("Community not found.");
    audit(c, "community.status", { type: "community", id }, { status, reason: why.data });
  });
}

/* ───────────── audit log & security events ───────────── */
export function auditLog(c: Ctx, q: { beforeSeq?: number; action?: string; limit?: number }) {
  requirePermission(c.actor, "audit.read");
  const rows = c.core.audit.list({ limit: Math.min(100, q.limit ?? 50), ...(q.beforeSeq ? { beforeSeq: q.beforeSeq } : {}), ...(q.action ? { action: q.action } : {}) });
  return { items: rows.map((r) => ({ seq: r.seq, id: r.id, at: r.at, actor: r.actor_label, actorId: r.actor_id, action: r.action, targetType: r.target_type, targetId: r.target_id, detail: jsonOrNull(r.detail, {}), hash: r.hash.slice(0, 16) })), next: rows.length ? rows[rows.length - 1]!.seq : null, chain: c.core.audit.verifyChain() };
}
export function securityEvents(c: Ctx, limit = 100) {
  requirePermission(c.actor, "audit.read");
  return c.core.db.all("SELECT id, at, user_id AS userId, kind, ip, detail FROM security_events ORDER BY id DESC LIMIT ?", Math.min(300, limit));
}
export { HttpError, HOUR };
export type { Permission };
