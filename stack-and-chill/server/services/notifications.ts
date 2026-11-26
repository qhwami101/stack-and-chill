import type { Core } from "../core";
import type { Db } from "../db";
import { badRequest, newId, nowIso } from "../lib/util";
import type { NotificationItem } from "../../src/data/types";
import { liteMap } from "./users";
import { isBlockedEitherWay } from "./relations";

export type NotifKind = "follow" | "reaction" | "comment" | "mention" | "message" | "community" | "moderation";
export const USER_PREF_KINDS: NotifKind[] = ["follow", "reaction", "comment", "mention", "message", "community"]; // moderation notices can't be turned off

function prefEnabled(core: Core, userId: string, kind: NotifKind): boolean {
  if (kind === "moderation") return true;
  const r = core.db.get<{ enabled: number }>("SELECT enabled FROM notification_prefs WHERE user_id = ? AND kind = ?", userId, kind);
  if (r) return r.enabled === 1;
  return (core.settings.get("notify_defaults") as Record<string, boolean>)[kind] ?? true;
}

/** Create a notification (never for your own actions, blocked pairs, or kinds the recipient disabled). Pushes it live if they're connected. */
export function notify(core: Core, n: { userId: string; kind: NotifKind; actorId?: string | null; postId?: string | null; text?: string }) {
  if (n.actorId && n.actorId === n.userId) return;
  if (n.actorId && isBlockedEitherWay(core.db, n.userId, n.actorId)) return;
  if (!prefEnabled(core, n.userId, n.kind)) return;
  const id = newId();
  const r = core.db.run("INSERT OR IGNORE INTO notifications(id, user_id, kind, actor_id, post_id, text, created_at) VALUES (?,?,?,?,?,?,?)", id, n.userId, n.kind, n.actorId ?? null, n.postId ?? null, (n.text ?? "").slice(0, 300), nowIso());
  if (r.changes === 1) {
    core.realtime.toUser(n.userId, { type: "notification", unread: unreadNotifications(core.db, n.userId) });
    // Offline? Wake their devices. Same wording as the in-app list, but no post text.
    const actor = n.actorId ? liteMap(core.db, [n.actorId]).get(n.actorId) : undefined;
    const verb: Record<NotifKind, string> = { follow: "started following you", reaction: "reacted to your post", comment: "commented on your post", mention: "mentioned you", message: "sent you a message", community: "posted in your community", moderation: "A moderation notice needs your attention" };
    core.push?.notifyUser(n.userId, { title: actor?.displayName ?? "Notification", body: n.kind === "moderation" ? verb.moderation : verb[n.kind], url: n.postId ? `/post/${n.postId}` : "/notifications", tag: `n-${n.kind}-${n.postId ?? n.actorId ?? id}` });
  }
}

export const unreadNotifications = (db: Db, userId: string): number =>
  (db.get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM notifications n WHERE n.user_id = ? AND n.read_at IS NULL
        AND (n.actor_id IS NULL OR NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = n.user_id AND b.blocked_id = n.actor_id) OR (b.blocker_id = n.actor_id AND b.blocked_id = n.user_id)))`, userId)?.c ?? 0)
  + (db.get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM announcements a WHERE a.withdrawn_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > ?)
        AND NOT EXISTS (SELECT 1 FROM announcement_reads r WHERE r.announcement_id = a.id AND r.user_id = ?)`, nowIso(), userId)?.c ?? 0);

export function listNotifications(db: Db, userId: string, limit = 50): NotificationItem[] {
  const rows = db.all<{ id: string; kind: NotificationItem["kind"]; actor_id: string | null; post_id: string | null; text: string; created_at: string; read_at: string | null }>(
    `SELECT n.id, n.kind, n.actor_id, n.post_id, n.text, n.created_at, n.read_at FROM notifications n
      WHERE n.user_id = ? AND (n.actor_id IS NULL OR NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = n.user_id AND b.blocked_id = n.actor_id) OR (b.blocker_id = n.actor_id AND b.blocked_id = n.user_id)))
      ORDER BY n.created_at DESC LIMIT ?`, userId, limit);
  const actors = liteMap(db, rows.map((r) => r.actor_id).filter((x): x is string => !!x));
  const items: NotificationItem[] = rows.map((r) => ({
    id: r.id, kind: r.kind, ...(r.actor_id && actors.get(r.actor_id) ? { actor: actors.get(r.actor_id)! } : {}), ...(r.post_id ? { postId: r.post_id } : {}),
    text: r.text, at: r.created_at, read: r.read_at !== null,
  }));
  const ann = db.all<{ id: string; title: string; body: string; created_at: string; seen: number }>(
    `SELECT a.id, a.title, a.body, a.created_at, EXISTS (SELECT 1 FROM announcement_reads r WHERE r.announcement_id = a.id AND r.user_id = ?) AS seen
       FROM announcements a WHERE a.withdrawn_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > ?) ORDER BY a.created_at DESC LIMIT 10`, userId, nowIso());
  for (const a of ann) items.push({ id: `ann:${a.id}`, kind: "announcement", text: `${a.title}: ${a.body}`, at: a.created_at, read: a.seen === 1 });
  return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

export function markRead(db: Db, userId: string, ids: string[] | "all") {
  const at = nowIso();
  if (ids === "all") {
    db.run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", at, userId);
    db.run("INSERT OR IGNORE INTO announcement_reads(user_id, announcement_id) SELECT ?, id FROM announcements", userId);
    return;
  }
  if (ids.length > 200) throw badRequest("Too many ids.");
  for (const id of ids) {
    if (id.startsWith("ann:")) db.run("INSERT OR IGNORE INTO announcement_reads(user_id, announcement_id) SELECT ?, id FROM announcements WHERE id = ?", userId, id.slice(4));
    else db.run("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL", at, id, userId); // user_id in WHERE: can't mark someone else's
  }
}

export function getPrefs(core: Core, userId: string): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const k of USER_PREF_KINDS) out[k] = prefEnabled(core, userId, k);
  return out;
}
export function setPrefs(core: Core, userId: string, input: unknown) {
  if (typeof input !== "object" || input === null) throw badRequest("Invalid preferences.");
  for (const [k, v] of Object.entries(input)) {
    if (!(USER_PREF_KINDS as string[]).includes(k) || typeof v !== "boolean") throw badRequest("Invalid preference.");
    core.db.run("INSERT INTO notification_prefs(user_id, kind, enabled) VALUES (?,?,?) ON CONFLICT(user_id, kind) DO UPDATE SET enabled=excluded.enabled", userId, k, v ? 1 : 0);
  }
}
