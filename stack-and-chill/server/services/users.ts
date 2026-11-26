/** Users, Tech Names, profiles, follows, blocks, onboarding. Public DTOs are built here and never include e-mail. */
import { z } from "zod";
import type { Core } from "../core";
import type { Db, Param } from "../db";
import { HttpError, badRequest, conflict, forbidden, jsonOrNull, newId, notFound, nowIso, DAY } from "../lib/util";
import { normalizeTechName, techNameSkeleton, validateTechName } from "../../src/lib/techName";
import { defaultsFor, sanitizeAvatar } from "../../src/lib/avatarParts";
import { safeHref } from "../../src/lib/format";
import type { Achievement, AvatarConfig, User, UserLite } from "../../src/data/types";
import { getAvatar } from "./avatar";
import { indexUser } from "./search";
import { notify } from "./notifications";
import { isBlockedEitherWay } from "./relations";

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(",");
const LITE_FALLBACK: AvatarConfig = defaultsFor("neutral");

/** Batch-load public identities. Unknown, deleted and suspended users are simply absent from the map. */
export function liteMap(db: Db, ids: string[]): Map<string, UserLite> {
  const uniq = [...new Set(ids)];
  const out = new Map<string, UserLite>();
  for (let i = 0; i < uniq.length; i += 500) {
    const chunk = uniq.slice(i, i + 500);
    const rows = db.all<{ id: string; tech_name: string | null; display_name: string | null; config: string | null; verified: number; status: string; is_virtual: number; is_bot: number }>(
      `SELECT u.id, u.tech_name, p.display_name, a.config, u.verified, u.status, u.is_virtual, u.is_bot FROM users u
         LEFT JOIN profiles p ON p.user_id = u.id LEFT JOIN avatar_configs a ON a.user_id = u.id WHERE u.id IN (${placeholders(chunk.length)})`, ...chunk);
    for (const r of rows) {
      if (r.status === "deleted" || !r.tech_name) continue;
      out.set(r.id, { id: r.id, techName: r.tech_name, displayName: r.display_name || r.tech_name, avatar: r.config ? sanitizeAvatar(jsonOrNull(r.config, null)) : LITE_FALLBACK, verified: r.verified === 1, ...(r.is_virtual ? { virtual: true } : {}), ...(r.is_bot ? { bot: true } : {}) });
    }
  }
  return out;
}
/** Deleted/anonymous author placeholder so old comments render safely instead of crashing. */
export const GONE: UserLite = { id: "gone", techName: "deleted_user", displayName: "Deleted user", avatar: LITE_FALLBACK, verified: false };

/* ───────────── Tech Names ───────────── */

export function techNameAvailability(core: Core, userId: string | null, input: string): { ok: boolean; reason?: string; normalized?: string } {
  const v = validateTechName(input);
  if (!v.valid) return { ok: false, reason: v.reason ?? "Invalid name." };
  if (core.settings.get("extra_reserved_names").includes(v.normalized)) return { ok: false, reason: "That name is reserved." };
  const takenBy = core.db.get<{ id: string }>("SELECT id FROM users WHERE tech_name_norm = ?", v.normalized);
  if (takenBy && takenBy.id !== userId) return { ok: false, reason: "That Tech Name is taken." };
  const skel = techNameSkeleton(input);
  const lookalike = core.db.get<{ id: string }>("SELECT id FROM users WHERE tech_name_skel = ? AND id <> ?", skel, userId ?? "");
  if (lookalike) return { ok: false, reason: "That name is too similar to an existing Tech Name." };
  const holdDays = core.settings.get("tech_name_hold_days");
  if (holdDays > 0) {
    const cutoff = new Date(Date.now() - holdDays * DAY).toISOString();
    const held = core.db.get<{ user_id: string }>("SELECT user_id FROM tech_name_history WHERE tech_name_norm = ? AND released_at > ? AND user_id <> ?", v.normalized, cutoff, userId ?? "");
    if (held) return { ok: false, reason: "That name was recently released and is held for its previous owner." };
  }
  return { ok: true, normalized: v.normalized };
}

/**
 * Claim or change a Tech Name. Availability is re-checked inside a write transaction and the UNIQUE indexes on
 * tech_name_norm / tech_name_skel are the final arbiter, so concurrent claims can never both succeed.
 */
export function claimTechName(core: Core, userId: string, input: unknown): string {
  if (typeof input !== "string") throw badRequest("Enter a Tech Name.");
  const name = input.normalize("NFKC").trim();
  return core.db.tx(() => {
    const cur = core.db.get<{ tech_name: string | null; tech_name_norm: string | null; tech_name_changed_at: string | null }>("SELECT tech_name, tech_name_norm, tech_name_changed_at FROM users WHERE id = ?", userId);
    if (!cur) throw notFound();
    const norm = normalizeTechName(name);
    if (cur.tech_name_norm === norm && cur.tech_name === name) return name;
    const avail = techNameAvailability(core, userId, name);
    if (!avail.ok) throw conflict(avail.reason ?? "That Tech Name isn't available.", "tech_name_unavailable");
    const isCaseOnly = cur.tech_name_norm === norm; // changing capitalisation of your own name doesn't need a cooldown
    if (cur.tech_name_norm && !isCaseOnly) {
      const cd = core.settings.get("tech_name_change_cooldown_days");
      if (cd > 0 && cur.tech_name_changed_at && Date.now() - Date.parse(cur.tech_name_changed_at) < cd * DAY) {
        const days = Math.ceil((Date.parse(cur.tech_name_changed_at) + cd * DAY - Date.now()) / DAY);
        throw new HttpError(429, `You can change your Tech Name again in ${days} day${days === 1 ? "" : "s"}.`, "cooldown");
      }
      core.db.run("INSERT INTO tech_name_history(user_id, tech_name_norm, released_at) VALUES (?,?,?)", userId, cur.tech_name_norm, nowIso());
    }
    try {
      core.db.run("UPDATE users SET tech_name = ?, tech_name_norm = ?, tech_name_skel = ?, tech_name_changed_at = ? WHERE id = ?", name, norm, techNameSkeleton(name), isCaseOnly ? cur.tech_name_changed_at : nowIso(), userId);
    } catch (e) {
      if (e instanceof Error && /UNIQUE/.test(e.message)) throw conflict("That Tech Name is taken.", "tech_name_unavailable");
      throw e;
    }
    const p = core.db.get<{ display_name: string }>("SELECT display_name FROM profiles WHERE user_id = ?", userId);
    if (p && !p.display_name) core.db.run("UPDATE profiles SET display_name = ? WHERE user_id = ?", name, userId);
    indexUser(core.db, userId);
    return name;
  });
}

/* ───────────── profile ───────────── */

const tagList = z.array(z.string().trim().min(1).max(30).regex(/^[\p{L}\p{N} .+#_\-/]+$/u, "Letters, numbers and . + # _ - / only")).max(20);
export const profileSchema = z.object({
  displayName: z.string().trim().min(1).max(50),
  bio: z.string().trim().max(280),
  location: z.string().trim().max(60),
  experience: z.enum(["", "student", "junior", "mid", "senior", "lead"]),
  skills: tagList, languages: tagList, technologies: tagList, interests: tagList, learning: tagList, career: tagList,
  links: z.array(z.object({ label: z.string().trim().min(1).max(30), url: z.string().trim().max(300) })).max(6),
}).partial();

const TAG_KINDS = ["skill", "language", "technology", "interest", "learning", "career"] as const;
const KEY_FOR: Record<(typeof TAG_KINDS)[number], "skills" | "languages" | "technologies" | "interests" | "learning" | "career"> = { skill: "skills", language: "languages", technology: "technologies", interest: "interests", learning: "learning", career: "career" };

export function updateProfile(core: Core, userId: string, input: unknown) {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid profile.");
  const p = parsed.data;
  for (const l of p.links ?? []) if (safeHref(l.url) === null) throw badRequest(`"${l.label}" needs a valid http(s) link.`);
  core.db.tx(() => {
    const cur = core.db.get<{ display_name: string; bio: string; location: string; experience_level: string }>("SELECT display_name, bio, location, experience_level FROM profiles WHERE user_id = ?", userId);
    if (!cur) throw notFound();
    core.db.run("UPDATE profiles SET display_name=?, bio=?, location=?, experience_level=?, updated_at=? WHERE user_id=?",
      p.displayName ?? cur.display_name, p.bio ?? cur.bio, p.location ?? cur.location, p.experience ?? cur.experience_level, nowIso(), userId);
    for (const kind of TAG_KINDS) {
      const list = p[KEY_FOR[kind]];
      if (!list) continue;
      core.db.run("DELETE FROM user_tags WHERE user_id = ? AND kind = ?", userId, kind);
      [...new Set(list.map((t) => t.trim()))].forEach((t, i) => core.db.run("INSERT OR IGNORE INTO user_tags(user_id, kind, tag, position) VALUES (?,?,?,?)", userId, kind, t, i));
    }
    if (p.links) {
      core.db.run("DELETE FROM profile_links WHERE user_id = ?", userId);
      p.links.forEach((l, i) => core.db.run("INSERT INTO profile_links(id, user_id, label, url, position) VALUES (?,?,?,?,?)", newId(), userId, l.label, safeHref(l.url) ?? l.url, i));
    }
    indexUser(core.db, userId);
  });
}

function achievements(counts: { posts: number; snippets: number; followers: number; comments: number }, verified: boolean, joined: string): Achievement[] {
  const a: Achievement[] = [];
  if (counts.posts >= 1) a.push({ key: "first-post", label: "First post" });
  if (counts.snippets >= 1) a.push({ key: "first-snippet", label: "Shared a snippet" });
  if (counts.snippets >= 10) a.push({ key: "snippets-10", label: "10 snippets" });
  if (counts.comments >= 10) a.push({ key: "conversationalist", label: "10 comments" });
  if (counts.followers >= 10) a.push({ key: "followers-10", label: "10 followers" });
  if (counts.followers >= 100) a.push({ key: "followers-100", label: "100 followers" });
  if (verified) a.push({ key: "verified", label: "Verified" });
  if (Date.now() - Date.parse(joined) > 365 * DAY) a.push({ key: "one-year", label: "One year on Stack & Chill" });
  return a; // all derived from real rows; nothing is stored or invented
}

/** Build full profile DTOs for many users in a few queries. */
export function buildUsers(db: Db, viewerId: string | null, ids: string[]): User[] {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return [];
  const ph = placeholders(uniq.length);
  const base = db.all<{ id: string; tech_name: string | null; created_at: string; verified: number; status: string; display_name: string | null; bio: string | null; location: string | null; experience_level: string | null; config: string | null; is_virtual: number; is_bot: number }>(
    `SELECT u.id, u.tech_name, u.created_at, u.verified, u.status, u.is_virtual, u.is_bot, p.display_name, p.bio, p.location, p.experience_level, a.config
       FROM users u LEFT JOIN profiles p ON p.user_id = u.id LEFT JOIN avatar_configs a ON a.user_id = u.id WHERE u.id IN (${ph})`, ...uniq);
  const tags = db.all<{ user_id: string; kind: (typeof TAG_KINDS)[number]; tag: string }>(`SELECT user_id, kind, tag FROM user_tags WHERE user_id IN (${ph}) ORDER BY position`, ...uniq);
  const links = db.all<{ user_id: string; label: string; url: string }>(`SELECT user_id, label, url FROM profile_links WHERE user_id IN (${ph}) ORDER BY position`, ...uniq);
  const followers = new Map(db.all<{ id: string; c: number }>(`SELECT followee_id AS id, COUNT(*) AS c FROM follows WHERE followee_id IN (${ph}) GROUP BY followee_id`, ...uniq).map((r) => [r.id, r.c]));
  const following = new Map(db.all<{ id: string; c: number }>(`SELECT follower_id AS id, COUNT(*) AS c FROM follows WHERE follower_id IN (${ph}) GROUP BY follower_id`, ...uniq).map((r) => [r.id, r.c]));
  const posts = new Map(db.all<{ id: string; c: number; s: number }>(`SELECT author_id AS id, COUNT(*) AS c, SUM(kind = 'code') AS s FROM posts WHERE author_id IN (${ph}) AND removed_at IS NULL GROUP BY author_id`, ...uniq).map((r) => [r.id, r]));
  const comments = new Map(db.all<{ id: string; c: number }>(`SELECT author_id AS id, COUNT(*) AS c FROM comments WHERE author_id IN (${ph}) AND removed_at IS NULL GROUP BY author_id`, ...uniq).map((r) => [r.id, r.c]));
  const mine = new Set(viewerId ? db.all<{ followee_id: string }>(`SELECT followee_id FROM follows WHERE follower_id = ? AND followee_id IN (${ph})`, viewerId, ...uniq).map((r) => r.followee_id) : []);
  const blocked = new Set(viewerId ? db.all<{ blocked_id: string }>(`SELECT blocked_id FROM user_blocks WHERE blocker_id = ? AND blocked_id IN (${ph})`, viewerId, ...uniq).map((r) => r.blocked_id) : []);
  const out: User[] = [];
  for (const r of base) {
    if (!r.tech_name || r.status === "deleted") continue;
    const t = (k: (typeof TAG_KINDS)[number]) => tags.filter((x) => x.user_id === r.id && x.kind === k).map((x) => x.tag);
    const postRow = posts.get(r.id);
    const fc = followers.get(r.id) ?? 0;
    out.push({
      id: r.id, techName: r.tech_name, displayName: r.display_name || r.tech_name, avatar: sanitizeAvatar(jsonOrNull(r.config, null)), verified: r.verified === 1, ...(r.is_virtual ? { virtual: true } : {}), ...(r.is_bot ? { bot: true } : {}),
      bio: r.bio ?? "", location: r.location ?? "", experience: r.experience_level ?? "",
      skills: t("skill"), languages: t("language"), technologies: t("technology"), interests: t("interest"), learning: t("learning"), career: t("career"),
      links: links.filter((l) => l.user_id === r.id).map((l) => ({ label: l.label, url: l.url })),
      followers: fc, following: following.get(r.id) ?? 0, posts: postRow?.c ?? 0, joined: r.created_at,
      followedByMe: mine.has(r.id), blockedByMe: blocked.has(r.id), isMe: r.id === viewerId,
      achievements: achievements({ posts: postRow?.c ?? 0, snippets: postRow?.s ?? 0, followers: fc, comments: comments.get(r.id) ?? 0 }, r.verified === 1, r.created_at),
    });
  }
  return out;
}

/** Public profile by Tech Name. Suspended/deleted users and users in a block relationship with the viewer are "not found". */
export function profileByTechName(core: Core, viewerId: string | null, techName: string): User {
  const row = core.db.get<{ id: string; status: string }>("SELECT id, status FROM users WHERE tech_name_norm = ?", normalizeTechName(techName));
  if (!row || row.status === "deleted" || row.status === "suspended") throw notFound("No one with that Tech Name.");
  if (viewerId && viewerId !== row.id && isBlockedEitherWay(core.db, viewerId, row.id)) throw notFound("No one with that Tech Name.");
  const u = buildUsers(core.db, viewerId, [row.id])[0];
  if (!u) throw notFound("No one with that Tech Name.");
  return u;
}

/* ───────────── follows & blocks ───────────── */

export function activeTarget(db: Db, id: string): { id: string; status: string } {
  const t = db.get<{ id: string; status: string; tech_name: string | null }>("SELECT id, status, tech_name FROM users WHERE id = ?", id);
  if (!t || t.status === "deleted" || t.status === "suspended" || !t.tech_name) throw notFound("User not found.");
  return t;
}

export function setFollow(core: Core, meId: string, targetId: string, on: boolean): User {
  if (meId === targetId) throw badRequest("You can't follow yourself.");
  activeTarget(core.db, targetId);
  if (isBlockedEitherWay(core.db, meId, targetId)) throw forbidden("You can't follow this person.");
  core.db.tx(() => {
    if (on) {
      const r = core.db.run("INSERT OR IGNORE INTO follows(follower_id, followee_id, created_at) VALUES (?,?,?)", meId, targetId, nowIso());
      if (r.changes === 1) notify(core, { userId: targetId, kind: "follow", actorId: meId });
    } else core.db.run("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", meId, targetId);
  });
  return buildUsers(core.db, meId, [targetId])[0]!;
}

export function setBlock(core: Core, meId: string, targetId: string, on: boolean) {
  if (meId === targetId) throw badRequest("You can't block yourself.");
  const t = core.db.get<{ id: string; status: string }>("SELECT id, status FROM users WHERE id = ?", targetId);
  if (!t || t.status === "deleted") throw notFound("User not found.");
  core.db.tx(() => {
    if (on) {
      core.db.run("INSERT OR IGNORE INTO user_blocks(blocker_id, blocked_id, created_at) VALUES (?,?,?)", meId, targetId, nowIso());
      core.db.run("DELETE FROM follows WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)", meId, targetId, targetId, meId);
    } else core.db.run("DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?", meId, targetId);
  });
}

export function listBlocked(db: Db, meId: string): UserLite[] {
  const ids = db.all<{ blocked_id: string }>("SELECT blocked_id FROM user_blocks WHERE blocker_id = ? ORDER BY created_at DESC LIMIT 200", meId).map((r) => r.blocked_id);
  const m = liteMap(db, ids);
  return ids.map((i) => m.get(i)).filter((x): x is UserLite => !!x);
}

export function listFollowPage(db: Db, viewerId: string | null, userId: string, dir: "followers" | "following", cursor: string | null, limit = 20) {
  const col = dir === "followers" ? "follower_id" : "followee_id"; const where = dir === "followers" ? "followee_id" : "follower_id";
  const before = cursor ? decodeTimeCursor(cursor) : null;
  const rows = db.all<{ uid: string; created_at: string }>(
    `SELECT f.${col} AS uid, f.created_at FROM follows f JOIN users u ON u.id = f.${col} WHERE f.${where} = ? AND u.status IN ('active','restricted') AND u.tech_name IS NOT NULL
       ${before ? "AND (f.created_at < ? OR (f.created_at = ? AND f.${col} < ?))" : ""} ORDER BY f.created_at DESC, f.${col} DESC LIMIT ?`,
    ...([userId, ...(before ? [before.at, before.at, before.id] : []), limit + 1] as Param[]));
  const page = rows.slice(0, limit);
  const blockedFor = viewerId ? new Set(db.all<{ id: string }>("SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = ? UNION SELECT blocker_id FROM user_blocks WHERE blocked_id = ?", viewerId, viewerId).map((r) => r.id)) : new Set<string>();
  const users = buildUsers(db, viewerId, page.map((r) => r.uid).filter((i) => !blockedFor.has(i)));
  const byId = new Map(users.map((u) => [u.id, u]));
  const last = page[page.length - 1];
  return { items: page.map((r) => byId.get(r.uid)).filter((u): u is User => !!u), next: rows.length > limit && last ? encodeTimeCursor(last.created_at, last.uid) : null };
}

export const encodeTimeCursor = (at: string, id: string) => Buffer.from(JSON.stringify([at, id])).toString("base64url");
export function decodeTimeCursor(c: string): { at: string; id: string } | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    return Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string" && v[0].length < 40 && v[1].length < 80 ? { at: v[0], id: v[1] } : null;
  } catch { return null; }
}

/** People you may know: shared interests/skills first, then popularity. Excludes self, followed, blocked, inactive. */
export function suggestUsers(db: Db, meId: string, limit = 6): User[] {
  const rows = db.all<{ id: string }>(
    `SELECT u.id,
            (SELECT COUNT(*) FROM user_tags t1 JOIN user_tags t2 ON t1.tag = t2.tag AND t1.kind IN ('interest','skill','language','technology') WHERE t1.user_id = ? AND t2.user_id = u.id) AS shared,
            (SELECT COUNT(*) FROM follows f WHERE f.followee_id = u.id) AS pop
       FROM users u
      WHERE u.id <> ? AND u.status = 'active' AND u.tech_name IS NOT NULL AND u.onboarding_done_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.followee_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?))
      ORDER BY shared DESC, pop DESC, u.created_at DESC LIMIT ?`, meId, meId, meId, meId, meId, limit);
  return buildUsers(db, meId, rows.map((r) => r.id)).sort((a, b) => rows.findIndex((r) => r.id === a.id) - rows.findIndex((r) => r.id === b.id));
}

/* ───────────── onboarding ───────────── */

export function setOnboarding(core: Core, userId: string, input: unknown): { step: number; done: boolean } {
  const parsed = z.object({ step: z.number().int().min(0).max(8), complete: z.boolean().optional() }).safeParse(input);
  if (!parsed.success) throw badRequest("Invalid onboarding step.");
  const u = core.db.get<{ tech_name: string | null; onboarding_done_at: string | null; onboarding_step: number }>("SELECT tech_name, onboarding_done_at, onboarding_step FROM users WHERE id = ?", userId);
  if (!u) throw notFound();
  if ((parsed.data.step > 0 || parsed.data.complete) && !u.tech_name) throw badRequest("Choose a Tech Name first.", "needs_tech_name");
  if (parsed.data.complete) {
    core.db.run("UPDATE users SET onboarding_step = 8, onboarding_done_at = COALESCE(onboarding_done_at, ?) WHERE id = ?", nowIso(), userId);
    indexUser(core.db, userId);
    return { step: 8, done: true };
  }
  core.db.run("UPDATE users SET onboarding_step = MAX(onboarding_step, ?) WHERE id = ?", parsed.data.step, userId);
  return { step: Math.max(u.onboarding_step, parsed.data.step), done: !!u.onboarding_done_at };
}

export { getAvatar };

export function refreshIndex(core: Core, userId: string) { indexUser(core.db, userId); }
