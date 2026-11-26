/** User-facing reporting, moderation notices and appeals. Staff handling lives in admin.ts. */
import { REPORT_REASONS } from "../../src/lib/postRules";
import { z } from "zod";
import type { Core } from "../core";
import { HOUR, badRequest, forbidden, jsonOrNull, newId, notFound, nowIso, conflict } from "../lib/util";
import type { Authed } from "./auth";
import { assertParticipant } from "./messages";
import { visiblePostRow } from "./posts";
import { refreshStats } from "./posts";

export { REPORT_REASONS };
const schema = z.object({
  targetType: z.enum(["post", "comment", "user", "message", "community"]),
  targetId: z.string().min(1).max(64),
  reason: z.enum(REPORT_REASONS),
  details: z.string().trim().max(500).default(""),
});

/**
 * File a report. The reported content is copied into `snapshot` at report time: for private messages this is the ONLY way staff
 * ever see message text (just the reported message, not the conversation). Duplicate open reports by one reporter are idempotent.
 */
export function fileReport(core: Core, authed: Authed, input: unknown): { id: string } {
  if (authed.user.status === "suspended") throw forbidden("Your account is suspended.");
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw badRequest("Choose a reason for the report.");
  const d = parsed.data; const me = authed.user.id;
  core.limiter.enforce(`report:${me}`, 20, HOUR, "You've sent many reports. Please wait a while.");
  let targetUser: string | null = null; let communityId: string | null = null; let snapshot: Record<string, unknown> = {};
  switch (d.targetType) {
    case "post": {
      const row = visiblePostRow(core, me, d.targetId);
      targetUser = row.author_id; communityId = row.community_id;
      const p = core.db.get<{ body: string; kind: string }>("SELECT body, kind FROM posts WHERE id = ?", d.targetId);
      const c = core.db.get<{ title: string; language: string; source: string }>("SELECT title, language, source FROM code_snippets WHERE post_id = ?", d.targetId);
      snapshot = { kind: p?.kind, body: p?.body, ...(c ? { code: { title: c.title, language: c.language, source: c.source.slice(0, 4000) } } : {}) };
      break;
    }
    case "comment": {
      const c = core.db.get<{ post_id: string; author_id: string; body: string }>("SELECT post_id, author_id, body FROM comments WHERE id = ? AND removed_at IS NULL", d.targetId);
      if (!c) throw notFound("That content no longer exists.");
      const post = visiblePostRow(core, me, c.post_id);
      targetUser = c.author_id; communityId = post.community_id; snapshot = { body: c.body, postId: c.post_id };
      break;
    }
    case "user": {
      const u = core.db.get<{ id: string; tech_name: string | null }>("SELECT id, tech_name FROM users WHERE id = ? AND status <> 'deleted'", d.targetId);
      if (!u) throw notFound("That user doesn't exist.");
      if (u.id === me) throw badRequest("You can't report yourself.");
      targetUser = u.id; snapshot = { techName: u.tech_name };
      break;
    }
    case "message": {
      const m = core.db.get<{ conversation_id: string; sender_id: string; body: string; created_at: string }>("SELECT conversation_id, sender_id, body, created_at FROM messages WHERE id = ?", d.targetId);
      if (!m) throw notFound("That message doesn't exist.");
      assertParticipant(core.db, m.conversation_id, me); // you can only report messages from conversations you're in
      if (m.sender_id === me) throw badRequest("You can't report your own message.");
      targetUser = m.sender_id; snapshot = { body: m.body, sentAt: m.created_at };
      break;
    }
    case "community": {
      const c = core.db.get<{ id: string; visibility: string }>("SELECT id, visibility FROM communities WHERE id = ? AND status = 'active'", d.targetId);
      if (!c) throw notFound("That community doesn't exist.");
      communityId = c.id; snapshot = {};
      break;
    }
  }
  const existing = core.db.get<{ id: string }>("SELECT id FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status = 'open'", me, d.targetType, d.targetId);
  if (existing) return { id: existing.id };
  const id = newId();
  core.db.tx(() => {
    core.db.run("INSERT INTO reports(id, reporter_id, target_type, target_id, target_user_id, community_id, reason, details, snapshot, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)", id, me, d.targetType, d.targetId, targetUser, communityId, d.reason, d.details, JSON.stringify(snapshot), nowIso());
    const threshold = core.settings.get("reports_auto_hide_threshold");
    if (threshold > 0 && d.targetType === "post") {
      const n = core.db.get<{ c: number }>("SELECT COUNT(DISTINCT r.reporter_id) AS c FROM reports r JOIN users u ON u.id = r.reporter_id WHERE r.target_type = 'post' AND r.target_id = ? AND r.status = 'open' AND u.status = 'active' AND u.created_at <= ?", d.targetId, new Date(Date.now() - 7 * 86_400_000).toISOString())?.c ?? 0;
      if (n >= threshold) {
        core.db.run("UPDATE posts SET removed_at = ?, removed_reason = 'auto_hidden_pending_review' WHERE id = ? AND removed_at IS NULL", nowIso(), d.targetId);
        core.db.run("DELETE FROM fts_posts WHERE post_id = ?", d.targetId);
      }
    }
  });
  return { id };
}

/** What moderators have done to the signed-in user's account or content, plus appeal status. */
export function myModerationHistory(core: Core, userId: string) {
  return core.db.all<{ id: string; action: string; reason: string; created_at: string; expires_at: string | null; target_type: string; appeal_status: string | null }>(
    `SELECT a.id, a.action, a.reason, a.created_at, a.expires_at, a.target_type, (SELECT status FROM appeals p WHERE p.action_id = a.id AND p.user_id = ?) AS appeal_status
       FROM moderation_actions a WHERE a.target_user_id = ? AND a.action IN ('warn','restrict','suspend','remove_content','unverify') ORDER BY a.created_at DESC LIMIT 50`, userId, userId)
    .map((r) => ({ id: r.id, action: r.action, reason: r.reason, at: r.created_at, expiresAt: r.expires_at, targetType: r.target_type, appeal: r.appeal_status }));
}

export function fileAppeal(core: Core, authed: Authed, input: unknown): { id: string } {
  const parsed = z.object({ actionId: z.string().max(64), message: z.string().trim().min(10).max(1000) }).safeParse(input);
  if (!parsed.success) throw badRequest("Explain your appeal in at least 10 characters.");
  const act = core.db.get<{ id: string }>("SELECT id FROM moderation_actions WHERE id = ? AND target_user_id = ? AND action IN ('warn','restrict','suspend','remove_content','unverify')", parsed.data.actionId, authed.user.id);
  if (!act) throw notFound("That moderation action isn't available.");
  core.limiter.enforce(`appeal:${authed.user.id}`, 5, 24 * HOUR);
  const id = newId();
  try { core.db.run("INSERT INTO appeals(id, action_id, user_id, message, created_at) VALUES (?,?,?,?,?)", id, act.id, authed.user.id, parsed.data.message, nowIso()); }
  catch (e) { if (e instanceof Error && /UNIQUE/.test(e.message)) throw conflict("You've already appealed this decision.", "already_appealed"); throw e; }
  return { id };
}

export { jsonOrNull, refreshStats };
