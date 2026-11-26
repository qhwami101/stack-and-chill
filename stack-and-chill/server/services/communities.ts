/** Topic communities: membership, roles, private visibility, pinned posts, member-moderation. Categories are data, not code. */
import { z } from "zod";
import type { Core } from "../core";
import type { Db, Param } from "../db";
import { DAY, HOUR, badRequest, conflict, forbidden, newId, notFound, nowIso } from "../lib/util";
import type { Community, CommunityLite, Page, Post, User } from "../../src/data/types";
import type { Authed } from "./auth";
import { assertCanWrite } from "./guards";
import { indexCommunity } from "./search";
import { notify } from "./notifications";
import { buildUsers, decodeTimeCursor, encodeTimeCursor, activeTarget } from "./users";
import { decodeCursor, encodeCursor, hydratePosts } from "./posts";
import { postVisible } from "./visibility";
import { isBlockedEitherWay } from "./relations";

export const DEFAULT_CATEGORIES = [
  ["frontend", "Frontend Development"], ["backend", "Backend Engineering"], ["ai", "Artificial Intelligence"], ["security", "Cybersecurity"],
  ["design", "UI/UX Design"], ["cloud", "Cloud Computing"], ["mobile", "Mobile Development"], ["data", "Data Science"],
  ["open-source", "Open Source"], ["it-support", "IT Support"], ["robotics", "Robotics"], ["gaming", "Gaming Technology"],
] as const;

export function ensureCategories(db: Db) {
  DEFAULT_CATEGORIES.forEach(([slug, name], i) => db.run("INSERT OR IGNORE INTO community_categories(id, slug, name, position) VALUES (?,?,?,?)", slug, slug, name, i));
}
export const listCategories = (db: Db) => db.all<{ id: string; slug: string; name: string }>("SELECT id, slug, name FROM community_categories ORDER BY position, name");

type Role = "member" | "moderator" | "owner";
const roleOf = (db: Db, communityId: string, userId: string | null): Role | null =>
  userId ? (db.get<{ role: Role }>("SELECT role FROM community_members WHERE community_id = ? AND user_id = ?", communityId, userId)?.role ?? null) : null;

export function listCommunitiesByIds(db: Db, viewerId: string | null, ids: string[]): CommunityLite[] {
  if (!ids.length) return [];
  const L = ids.map(() => "?").join(",");
  const rows = db.all<{ id: string; slug: string; name: string; description: string; rules: string; visibility: "public" | "private"; created_at: string; category: string | null; members: number }>(
    `SELECT c.id, c.slug, c.name, c.description, c.rules, c.visibility, c.created_at, k.name AS category, (SELECT COUNT(*) FROM community_members m WHERE m.community_id = c.id) AS members
       FROM communities c LEFT JOIN community_categories k ON k.id = c.category_id WHERE c.id IN (${L}) AND c.status = 'active'`, ...ids);
  const mine = new Map(db.all<{ community_id: string; role: Role }>(`SELECT community_id, role FROM community_members WHERE user_id = ? AND community_id IN (${L})`, viewerId ?? "", ...ids).map((m) => [m.community_id, m.role]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r).map((r) => ({
    id: r.id, slug: r.slug, name: r.name, description: r.description, category: r.category, visibility: r.visibility, members: r.members,
    joined: mine.has(r.id), role: mine.get(r.id) ?? null, rules: r.rules, createdAt: r.created_at,
  }) as Community);
}

export function listCommunities(core: Core, viewerId: string | null, opts: { category?: string; mine?: boolean; cursor?: string | null; limit?: number }): Page<CommunityLite> {
  const limit = opts.limit ?? 20; const v = viewerId ?? "";
  const where = ["c.status = 'active'", "(c.visibility = 'public' OR EXISTS (SELECT 1 FROM community_members vm WHERE vm.community_id = c.id AND vm.user_id = ?))"]; const params: Param[] = [v];
  if (opts.category) { where.push("c.category_id = ?"); params.push(opts.category); }
  if (opts.mine) { where.push("EXISTS (SELECT 1 FROM community_members mm WHERE mm.community_id = c.id AND mm.user_id = ?)"); params.push(v); }
  const cur = decodeCursor(opts.cursor, ["n", "s"]);
  if (cur) { where.push("((SELECT COUNT(*) FROM community_members x WHERE x.community_id = c.id) < ? OR ((SELECT COUNT(*) FROM community_members x WHERE x.community_id = c.id) = ? AND c.id > ?))"); params.push(cur[0] as number, cur[0] as number, cur[1] as string); }
  const rows = core.db.all<{ id: string; n: number }>(`SELECT c.id, (SELECT COUNT(*) FROM community_members x WHERE x.community_id = c.id) AS n FROM communities c WHERE ${where.join(" AND ")} ORDER BY n DESC, c.id ASC LIMIT ?`, ...params, limit + 1);
  const page = rows.slice(0, limit); const last = page[page.length - 1];
  return { items: listCommunitiesByIds(core.db, viewerId, page.map((r) => r.id)), next: rows.length > limit && last ? encodeCursor([last.n, last.id]) : null };
}

function communityBySlug(core: Core, viewerId: string | null, slug: string): { id: string; visibility: "public" | "private"; role: Role | null } {
  const c = core.db.get<{ id: string; visibility: "public" | "private"; status: string }>("SELECT id, visibility, status FROM communities WHERE slug = ?", slug.toLowerCase());
  if (!c || c.status !== "active") throw notFound("Community not found.");
  const role = roleOf(core.db, c.id, viewerId);
  if (c.visibility === "private" && !role) throw notFound("Community not found."); // existence of private communities isn't revealed
  return { id: c.id, visibility: c.visibility, role };
}

export function getCommunity(core: Core, viewerId: string | null, slug: string): Community {
  const c = communityBySlug(core, viewerId, slug);
  return listCommunitiesByIds(core.db, viewerId, [c.id])[0] as Community;
}

const createSchema = z.object({
  name: z.string().trim().min(3).max(50),
  slug: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9-]{2,29}$/, "Use 3–30 lowercase letters, numbers or hyphens.").optional(),
  description: z.string().trim().max(300).default(""),
  rules: z.string().trim().max(1500).default(""),
  category: z.string().max(40).optional(),
  visibility: z.enum(["public", "private"]).default("public"),
});
const RESERVED_SLUGS = new Set(["new", "mine", "categories", "admin", "api", "search", "explore"]);

export function createCommunity(core: Core, authed: Authed, input: unknown): Community {
  assertCanWrite(core, authed);
  if (!core.settings.flag("communities")) throw forbidden("Communities are switched off.");
  const policy = core.settings.get("community_creation");
  if (policy === "admins") throw forbidden("Only administrators can create communities right now.");
  if (policy === "verified" && !authed.user.verified) throw forbidden("Only verified members can create communities right now.");
  const minAge = core.settings.get("community_min_account_age_days");
  const created = core.db.get<{ created_at: string }>("SELECT created_at FROM users WHERE id = ?", authed.user.id)!.created_at;
  if (minAge > 0 && Date.now() - Date.parse(created) < minAge * DAY) throw forbidden(`Your account needs to be ${minAge} days old to create a community.`);
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid community.");
  const d = parsed.data;
  const slug = d.slug ?? d.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
  if (!/^[a-z][a-z0-9-]{2,29}$/.test(slug) || RESERVED_SLUGS.has(slug)) throw badRequest("Choose a different community URL name.");
  core.limiter.enforce(`community:${authed.user.id}`, 3, 24 * HOUR, "You can create up to 3 communities per day.");
  if (d.category && !core.db.get("SELECT 1 AS x FROM community_categories WHERE id = ?", d.category)) throw badRequest("Unknown category.");
  const id = newId();
  core.db.tx(() => {
    try { core.db.run("INSERT INTO communities(id, slug, name, description, rules, category_id, visibility, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)", id, slug, d.name, d.description, d.rules, d.category ?? null, d.visibility, authed.user.id, nowIso()); }
    catch (e) { if (e instanceof Error && /UNIQUE/.test(e.message)) throw conflict("That community URL name is taken.", "slug_taken"); throw e; }
    core.db.run("INSERT INTO community_members(community_id, user_id, role, joined_at) VALUES (?,?, 'owner', ?)", id, authed.user.id, nowIso());
    indexCommunity(core.db, id);
  });
  return listCommunitiesByIds(core.db, authed.user.id, [id])[0] as Community;
}

export function joinCommunity(core: Core, authed: Authed, slug: string, on: boolean): Community {
  assertCanWrite(core, authed);
  const row = core.db.get<{ id: string; visibility: string; status: string }>("SELECT id, visibility, status FROM communities WHERE slug = ?", slug.toLowerCase());
  if (!row || row.status !== "active") throw notFound("Community not found.");
  const role = roleOf(core.db, row.id, authed.user.id);
  if (on) {
    if (row.visibility === "private" && !role) throw notFound("Community not found."); // private: only added by a moderator
    core.db.run("INSERT OR IGNORE INTO community_members(community_id, user_id, role, joined_at) VALUES (?,?, 'member', ?)", row.id, authed.user.id, nowIso());
  } else {
    if (role === "owner") throw badRequest("Owners can't leave. Transfer ownership first or archive the community.");
    core.db.run("DELETE FROM community_members WHERE community_id = ? AND user_id = ?", row.id, authed.user.id);
  }
  return listCommunitiesByIds(core.db, authed.user.id, [row.id])[0] as Community;
}

export function listMembers(core: Core, viewerId: string, slug: string, cursor: string | null, limit = 30): Page<User & { role: Role }> {
  const c = communityBySlug(core, viewerId, slug);
  const cur = cursor ? decodeTimeCursor(cursor) : null;
  const rows = core.db.all<{ user_id: string; role: Role; joined_at: string }>(
    `SELECT m.user_id, m.role, m.joined_at FROM community_members m JOIN users u ON u.id = m.user_id WHERE m.community_id = ? AND u.status IN ('active','restricted') AND u.tech_name IS NOT NULL
       ${cur ? "AND (m.joined_at > ? OR (m.joined_at = ? AND m.user_id > ?))" : ""} ORDER BY m.joined_at ASC, m.user_id ASC LIMIT ?`, c.id, ...(cur ? [cur.at, cur.at, cur.id] : []), limit + 1);
  const page = rows.slice(0, limit); const last = page[page.length - 1];
  const users = new Map(buildUsers(core.db, viewerId, page.map((r) => r.user_id)).map((u) => [u.id, u]));
  return { items: page.map((r) => users.get(r.user_id) ? { ...users.get(r.user_id)!, role: r.role } : null).filter((x): x is User & { role: Role } => !!x), next: rows.length > limit && last ? encodeTimeCursor(last.joined_at, last.user_id) : null };
}

const isMod = (r: Role | null) => r === "moderator" || r === "owner";

/** Owner assigns roles; moderators/owner can add members to (private) communities and remove members. All checks use the DB role, not client input. */
export function manageMember(core: Core, authed: Authed, slug: string, input: unknown): void {
  assertCanWrite(core, authed);
  const parsed = z.object({ techName: z.string().max(30), action: z.enum(["add", "remove", "promote", "demote"]) }).safeParse(input);
  if (!parsed.success) throw badRequest("Invalid request.");
  const c = communityBySlug(core, authed.user.id, slug);
  const actorRole = c.role;
  if (!isMod(actorRole)) throw forbidden("Only moderators can manage members.");
  const target = core.db.get<{ id: string }>("SELECT id FROM users WHERE tech_name_norm = ?", parsed.data.techName.toLowerCase());
  if (!target) throw notFound("User not found.");
  activeTarget(core.db, target.id);
  const targetRole = roleOf(core.db, c.id, target.id);
  if (target.id === authed.user.id) throw badRequest("You can't change your own membership here.");
  switch (parsed.data.action) {
    case "add":
      if (isBlockedEitherWay(core.db, authed.user.id, target.id)) throw forbidden("You can't add this person.");
      core.db.run("INSERT OR IGNORE INTO community_members(community_id, user_id, role, joined_at) VALUES (?,?, 'member', ?)", c.id, target.id, nowIso());
      notify(core, { userId: target.id, kind: "community", actorId: authed.user.id, text: `You were added to a community` });
      break;
    case "remove":
      if (!targetRole) throw notFound("They aren't a member.");
      if (targetRole === "owner" || (targetRole === "moderator" && actorRole !== "owner")) throw forbidden("You can't remove them.");
      core.db.run("DELETE FROM community_members WHERE community_id = ? AND user_id = ?", c.id, target.id);
      break;
    case "promote":
      if (actorRole !== "owner") throw forbidden("Only the owner can appoint moderators.");
      if (targetRole !== "member") throw badRequest("Only members can be promoted.");
      core.db.run("UPDATE community_members SET role = 'moderator' WHERE community_id = ? AND user_id = ?", c.id, target.id);
      notify(core, { userId: target.id, kind: "community", actorId: authed.user.id, text: "You are now a moderator" });
      break;
    case "demote":
      if (actorRole !== "owner") throw forbidden("Only the owner can remove moderators.");
      if (targetRole !== "moderator") throw badRequest("They aren't a moderator.");
      core.db.run("UPDATE community_members SET role = 'member' WHERE community_id = ? AND user_id = ?", c.id, target.id);
      break;
  }
}

export function listCommunityPosts(core: Core, viewerId: string, slug: string, cursor: string | null, limit = 10): Page<Post> {
  const c = communityBySlug(core, viewerId, slug);
  const vis = postVisible(viewerId);
  const params: Param[] = [c.id, ...vis.params]; const where = ["p.community_id = ?", vis.sql];
  const cur = decodeCursor(cursor, ["s", "s"]);
  if (cur) { where.push("(p.created_at < ? OR (p.created_at = ? AND p.id < ?))"); params.push(cur[0] as string, cur[0] as string, cur[1] as string); }
  // Pinned posts lead the first page only.
  const pinned = !cursor ? core.db.all<{ id: string }>(`SELECT p.id FROM posts p JOIN users u ON u.id = p.author_id WHERE p.community_id = ? AND p.pinned_at IS NOT NULL AND ${vis.sql} ORDER BY p.pinned_at DESC LIMIT 3`, c.id, ...vis.params).map((r) => r.id) : [];
  const rows = core.db.all<{ id: string; created_at: string }>(`SELECT p.id, p.created_at FROM posts p JOIN users u ON u.id = p.author_id WHERE ${where.join(" AND ")} ORDER BY p.created_at DESC, p.id DESC LIMIT ?`, ...params, limit + 1);
  const page = rows.slice(0, limit); const last = page[page.length - 1];
  const ids = [...pinned, ...page.map((r) => r.id).filter((i) => !pinned.includes(i))];
  return { items: hydratePosts(core, viewerId, ids), next: rows.length > limit && last ? encodeCursor([last.created_at, last.id]) : null };
}

export function pinPost(core: Core, authed: Authed, slug: string, postId: string, on: boolean): void {
  const c = communityBySlug(core, authed.user.id, slug);
  if (!isMod(c.role)) throw forbidden("Only moderators can pin posts.");
  const r = core.db.run("UPDATE posts SET pinned_at = ? WHERE id = ? AND community_id = ? AND removed_at IS NULL", on ? nowIso() : null, postId, c.id);
  if (r.changes === 0) throw notFound("That post isn't in this community.");
}

/** Community moderators may remove posts inside their community. Recorded as a moderation action so the author can see and appeal it. */
export function removeCommunityPost(core: Core, authed: Authed, slug: string, postId: string, reason: unknown): void {
  const c = communityBySlug(core, authed.user.id, slug);
  if (!isMod(c.role)) throw forbidden("Only moderators can remove posts.");
  const why = typeof reason === "string" ? reason.trim().slice(0, 300) : "";
  if (!why) throw badRequest("Give a reason so the author understands.");
  const post = core.db.get<{ author_id: string }>("SELECT author_id FROM posts WHERE id = ? AND community_id = ? AND removed_at IS NULL", postId, c.id);
  if (!post) throw notFound("That post isn't in this community.");
  core.db.tx(() => {
    core.db.run("UPDATE posts SET removed_at = ?, removed_reason = ? WHERE id = ?", nowIso(), `community_mod: ${why}`, postId);
    core.db.run("DELETE FROM fts_posts WHERE post_id = ?", postId);
    core.db.run("INSERT INTO moderation_actions(id, target_user_id, target_type, target_id, action, reason, actor_id, created_at) VALUES (?,?,?,?,?,?,?,?)", newId(), post.author_id, "post", postId, "remove_content", `Community moderator: ${why}`, authed.user.id, nowIso());
    core.audit.record({ actorId: authed.user.id, actorLabel: `community_mod:${authed.user.id.slice(0, 8)}`, action: "community.post_remove", targetType: "post", targetId: postId, detail: { community: c.id } });
    notify(core, { userId: post.author_id, kind: "moderation", actorId: null, text: `A community moderator removed your post: ${why}` });
  });
}
