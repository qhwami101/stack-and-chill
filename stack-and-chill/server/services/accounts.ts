/** Self-service account lifecycle: data export, deletion request with grace period, and erasure (anonymisation). */
import type { Core } from "../core";
import { DAY, badRequest, conflict, jsonOrNull, newId, nowIso, sha256, HttpError } from "../lib/util";
import type { Authed } from "./auth";
import { revokeAllSessions } from "./auth";
import { verifyPassword } from "../security/password";
import { getAvatar } from "./avatar";
import { assertNotLastSuperAdmin } from "./adminGuards";

export async function requestDeletion(core: Core, authed: Authed, password: unknown): Promise<{ processAfter: string }> {
  if (typeof password !== "string") throw badRequest("Enter your password to confirm.");
  core.limiter.enforce(`delete:${authed.user.id}`, 5, 15 * 60_000, "Too many attempts. Try again later.");
  const row = core.db.get<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = ?", authed.user.id);
  if (!row?.password_hash || !(await verifyPassword(password, row.password_hash))) throw new HttpError(401, "Incorrect password.", "bad_credentials");
  const after = new Date(Date.now() + core.settings.get("deletion_grace_days") * DAY).toISOString();
  try { core.db.run("INSERT INTO deletion_requests(id, user_id, requested_at, process_after) VALUES (?,?,?,?)", newId(), authed.user.id, nowIso(), after); }
  catch (e) { if (e instanceof Error && /UNIQUE/.test(e.message)) throw conflict("A deletion request is already pending."); throw e; }
  return { processAfter: after };
}
export function cancelDeletion(core: Core, userId: string): void {
  core.db.run("UPDATE deletion_requests SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'", userId);
}
export const pendingDeletion = (core: Core, userId: string): string | null =>
  core.db.get<{ process_after: string }>("SELECT process_after FROM deletion_requests WHERE user_id = ? AND status = 'pending'", userId)?.process_after ?? null;

/** Everything we hold about the user that is theirs to take. E-mail is included here (it's their own session). Never includes other people's private data. */
export function exportMyData(core: Core, userId: string) {
  const db = core.db;
  const u = db.get<Record<string, unknown>>("SELECT id, email, email_verified_at, tech_name, status, created_at FROM users WHERE id = ?", userId);
  return {
    exportedAt: nowIso(), account: u,
    profile: db.get("SELECT display_name, bio, location, experience_level FROM profiles WHERE user_id = ?", userId),
    tags: db.all("SELECT kind, tag FROM user_tags WHERE user_id = ?", userId), links: db.all("SELECT label, url FROM profile_links WHERE user_id = ?", userId),
    avatar: getAvatar(db, userId),
    posts: db.all("SELECT id, kind, body, visibility, created_at, edited_at FROM posts WHERE author_id = ? AND removed_at IS NULL", userId),
    snippets: db.all("SELECT c.post_id, c.title, c.language, c.source FROM code_snippets c JOIN posts p ON p.id = c.post_id WHERE p.author_id = ?", userId),
    comments: db.all("SELECT id, post_id, body, created_at FROM comments WHERE author_id = ? AND removed_at IS NULL", userId),
    reactions: db.all("SELECT post_id, kind, created_at FROM reactions WHERE user_id = ?", userId),
    bookmarks: db.all("SELECT post_id, created_at FROM bookmarks WHERE user_id = ?", userId),
    following: db.all("SELECT followee_id, created_at FROM follows WHERE follower_id = ?", userId),
    messagesSent: db.all("SELECT conversation_id, body, created_at FROM messages WHERE sender_id = ? ORDER BY seq", userId),
    sessions: db.all("SELECT created_at, last_seen_at, ip, user_agent FROM sessions WHERE user_id = ? AND revoked_at IS NULL", userId),
    moderationNotices: db.all("SELECT action, reason, created_at FROM moderation_actions WHERE target_user_id = ?", userId),
  };
}

/** Irreversibly anonymise an account. Audit and moderation rows keep the (now meaningless) user id so the trail stays intact. */
export function eraseUser(core: Core, userId: string, processedBy: string | null): void {
  const db = core.db;
  db.tx(() => {
    const u = db.get<{ status: string }>("SELECT status FROM users WHERE id = ?", userId);
    if (!u || u.status === "deleted") return;
    assertNotLastSuperAdmin(db, userId);
    const alias = `deleted_${sha256(userId).slice(0, 8)}`;
    revokeAllSessions(core, userId);
    db.run("UPDATE users SET status='deleted', deleted_at=?, email=NULL, password_hash=NULL, email_verified_at=NULL, tech_name=?, tech_name_norm=?, tech_name_skel=?, verified=0 WHERE id=?", nowIso(), alias, alias, `erased${sha256(userId).slice(0, 12)}`, userId);
    db.run("UPDATE profiles SET display_name='', bio='', location='' WHERE user_id = ?", userId);
    for (const t of ["user_tags", "profile_links", "avatar_configs", "avatar_presets", "bookmarks", "post_drafts", "notifications", "recent_searches", "community_members", "email_tokens", "auth_identities", "notification_prefs", "tech_name_history"]) db.run(`DELETE FROM ${t} WHERE user_id = ?`, userId);
    db.run("DELETE FROM follows WHERE follower_id = ? OR followee_id = ?", userId, userId);
    db.run("DELETE FROM user_blocks WHERE blocker_id = ? OR blocked_id = ?", userId, userId);
    db.run("DELETE FROM reactions WHERE user_id = ?", userId);
    db.run("DELETE FROM reposts WHERE user_id = ?", userId);
    db.run("UPDATE posts SET removed_at = COALESCE(removed_at, ?), removed_reason = COALESCE(removed_reason, 'account_deleted') WHERE author_id = ?", nowIso(), userId);
    db.run("UPDATE comments SET removed_at = COALESCE(removed_at, ?), removed_reason = COALESCE(removed_reason, 'account_deleted') WHERE author_id = ?", nowIso(), userId);
    db.run("UPDATE post_media SET removed_at = COALESCE(removed_at, ?) WHERE owner_id = ?", nowIso(), userId);
    db.run("DELETE FROM fts_users WHERE user_id = ?", userId);
    db.run("DELETE FROM fts_posts WHERE post_id IN (SELECT id FROM posts WHERE author_id = ?)", userId);
    db.run("UPDATE deletion_requests SET status='processed', processed_by=?, processed_at=? WHERE user_id = ? AND status='pending'", processedBy, nowIso(), userId);
    db.run("UPDATE admin_profiles SET status='disabled', disabled_at=? WHERE user_id = ?", nowIso(), userId);
  });
  core.realtime.closeUser(userId);
}

export { jsonOrNull };
