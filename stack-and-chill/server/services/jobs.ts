/** Background maintenance. Every run is recorded in `jobs` so Operations can show status and failures. */
import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Core } from "../core";
import { DAY, HOUR, newId, nowIso } from "../lib/util";
import { eraseUser } from "./accounts";
import { purgeMediaFiles } from "./uploads";

export async function runJob<T>(core: Core, kind: string, fn: () => T | Promise<T>): Promise<T | undefined> {
  const id = newId();
  core.db.run("INSERT INTO jobs(id, kind, status, started_at) VALUES (?,?, 'running', ?)", id, kind, nowIso());
  try {
    const r = await fn();
    core.db.run("UPDATE jobs SET status='succeeded', finished_at=?, detail=? WHERE id=?", nowIso(), JSON.stringify(r ?? {}).slice(0, 1000), id);
    return r;
  } catch (e) {
    core.db.run("UPDATE jobs SET status='failed', finished_at=?, last_error=? WHERE id=?", nowIso(), (e instanceof Error ? e.message : String(e)).slice(0, 500), id);
    return undefined;
  }
}

export function maintenance(core: Core) {
  const db = core.db; const now = Date.now(); const iso = (ms: number) => new Date(ms).toISOString();
  const out: Record<string, number> = {};
  out.sessions = db.run("DELETE FROM sessions WHERE expires_at < ? OR revoked_at < ?", nowIso(), iso(now - 7 * DAY)).changes;
  out.emailTokens = db.run("DELETE FROM email_tokens WHERE expires_at < ?", iso(now - DAY)).changes;
  out.throttle = db.run("DELETE FROM login_throttle WHERE window_start < ? AND (locked_until IS NULL OR locked_until < ?)", iso(now - DAY), nowIso()).changes;
  out.rateLimits = core.limiter.purge();
  out.requestLog = db.run("DELETE FROM request_log WHERE at < ?", iso(now - core.settings.get("retention_request_log_days") * DAY)).changes;
  // Soft-deleted content is purged after the retention window.
  const cutoff = iso(now - core.settings.get("retention_deleted_content_days") * DAY);
  const media = db.all<{ storage_key: string }>("SELECT storage_key FROM post_media WHERE (removed_at IS NOT NULL AND removed_at < ?) OR (post_id IS NULL AND purpose = 'post' AND created_at < ? AND id NOT IN (SELECT media_id FROM message_media) AND id NOT IN (SELECT media_id FROM avatar_photos))", cutoff, iso(now - DAY));
  purgeMediaFiles(core, media);
  out.media = db.run("DELETE FROM post_media WHERE (removed_at IS NOT NULL AND removed_at < ?) OR (post_id IS NULL AND purpose = 'post' AND created_at < ? AND id NOT IN (SELECT media_id FROM message_media) AND id NOT IN (SELECT media_id FROM avatar_photos))", cutoff, iso(now - DAY)).changes;
  out.emptyConversations = db.run("DELETE FROM conversations WHERE NOT EXISTS (SELECT 1 FROM conversation_participants p WHERE p.conversation_id = conversations.id)").changes;
  out.posts = db.run("DELETE FROM posts WHERE removed_at IS NOT NULL AND removed_at < ?", cutoff).changes;
  out.comments = db.run("DELETE FROM comments WHERE removed_at IS NOT NULL AND removed_at < ?", cutoff).changes;
  out.drafts = db.run("DELETE FROM post_drafts WHERE updated_at < ?", iso(now - 90 * DAY)).changes;
  out.techNameHistory = db.run("DELETE FROM tech_name_history WHERE released_at < ?", iso(now - 400 * DAY)).changes;
  // Account deletions whose grace period has ended.
  let erased = 0;
  for (const r of db.all<{ user_id: string }>("SELECT user_id FROM deletion_requests WHERE status = 'pending' AND process_after <= ?", nowIso())) {
    try { db.tx(() => { eraseUser(core, r.user_id, null); core.audit.record({ actorId: null, actorLabel: "system:scheduler", action: "account.erase", targetType: "user", targetId: r.user_id, detail: { scheduled: true } }); }); erased++; } catch { /* e.g. last super admin: left pending for a human */ }
  }
  out.erased = erased;
  return out;
}

/** Consistent online backup using VACUUM INTO. Keeps the newest 7. Copy these off-host: same-disk backups don't survive disk loss. */
export function backup(core: Core): string | null {
  if (core.cfg.dbPath === ":memory:") return null;
  mkdirSync(core.cfg.backupDir, { recursive: true, mode: 0o700 });
  const name = `stackchill-${new Date().toISOString().replace(/[:.]/g, "-")}.db`;
  const dest = join(core.cfg.backupDir, name);
  core.db.raw.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  const files = readdirSync(core.cfg.backupDir).filter((f) => f.endsWith(".db")).sort();
  for (const f of files.slice(0, Math.max(0, files.length - 7))) { try { unlinkSync(join(core.cfg.backupDir, f)); } catch { /* ignore */ } }
  return dest;
}

export function startJobs(core: Core): () => void {
  if (!core.cfg.runJobs) return () => {};
  const timers = [
    setInterval(() => { void runJob(core, "maintenance", () => maintenance(core)); }, HOUR),
    setInterval(() => { void runJob(core, "backup", () => backup(core)); }, 24 * HOUR),
  ];
  timers.forEach((t) => t.unref());
  void runJob(core, "maintenance", () => maintenance(core));
  if (!existsSync(core.cfg.backupDir)) void runJob(core, "backup", () => backup(core));
  return () => timers.forEach(clearInterval);
}
export { copyFileSync };
