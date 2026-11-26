/** Unified search over FTS5 indexes, always filtered through the same visibility rules as the feed. */
import type { Core } from "../core";
import type { Db, Param } from "../db";
import { nowIso } from "../lib/util";
import type { Community, Post, User, UserLite } from "../../src/data/types";
import { postVisible } from "./visibility";
import { hydratePosts } from "./posts";
import { buildUsers } from "./users";
import { listCommunitiesByIds } from "./communities";

/** Quote every token so FTS operators in user input (AND, OR, NEAR, ", *, -) are inert; add a prefix star for autocomplete. */
export function ftsQuery(q: string): string | null {
  const toks = q.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean).slice(0, 6);
  if (!toks.length) return null;
  return toks.map((t) => `"${t.replace(/"/g, '""')}"*`).join(" ");
}

export function indexPost(db: Db, postId: string) {
  db.run("DELETE FROM fts_posts WHERE post_id = ?", postId);
  const p = db.get<{ body: string; kind: string; removed_at: string | null }>("SELECT body, kind, removed_at FROM posts WHERE id = ?", postId);
  if (!p || p.removed_at) return;
  const code = db.get<{ title: string; language: string; description: string }>("SELECT title, language, description FROM code_snippets WHERE post_id = ?", postId);
  const proj = db.get<{ name: string; summary: string }>("SELECT name, summary FROM projects WHERE post_id = ?", postId);
  const tags = db.all<{ name: string }>("SELECT t.name FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id = ?", postId).map((t) => t.name);
  const text = [p.body, code?.title, code?.language, code?.description, proj?.name, proj?.summary, ...tags.map((t) => `#${t}`), ...tags].filter(Boolean).join(" ");
  db.run("INSERT INTO fts_posts(post_id, text) VALUES (?,?)", postId, text);
}

export function indexUser(db: Db, userId: string) {
  db.run("DELETE FROM fts_users WHERE user_id = ?", userId);
  const u = db.get<{ tech_name: string | null; display_name: string | null; status: string }>("SELECT u.tech_name, p.display_name, u.status FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = ?", userId);
  if (!u?.tech_name || u.status === "deleted") return;
  const tags = db.all<{ tag: string }>("SELECT tag FROM user_tags WHERE user_id = ? AND kind IN ('skill','language','technology','interest')", userId).map((t) => t.tag);
  db.run("INSERT INTO fts_users(user_id, text) VALUES (?,?)", userId, [u.tech_name, u.display_name ?? "", ...tags].join(" "));
}

export function indexCommunity(db: Db, id: string) {
  db.run("DELETE FROM fts_communities WHERE community_id = ?", id);
  const c = db.get<{ name: string; description: string; slug: string; status: string }>("SELECT name, description, slug, status FROM communities WHERE id = ?", id);
  if (!c || c.status !== "active") return;
  db.run("INSERT INTO fts_communities(community_id, text) VALUES (?,?)", id, `${c.name} ${c.slug} ${c.description}`);
}

export interface SearchResults { users: User[]; posts: Post[]; tags: { tag: string; posts: number }[]; communities: Community[] }
export type SearchType = "all" | "users" | "posts" | "code" | "tags" | "communities";

function tagSearch(db: Db, viewerId: string | null, prefix: string, limit: number) {
  const p = prefix.toLowerCase().replace(/^#/, "").replace(/[^a-z0-9_]/g, "");
  if (!p) return [];
  const vis = postVisible(viewerId);
  return db.all<{ name: string; c: number }>(
    `SELECT t.name, COUNT(*) AS c FROM tags t JOIN post_tags pt ON pt.tag_id = t.id JOIN posts p ON p.id = pt.post_id JOIN users u ON u.id = p.author_id
      WHERE t.name >= ? AND t.name < ? AND ${vis.sql} GROUP BY t.id ORDER BY c DESC, t.name LIMIT ?`, p, p + "￿", ...vis.params, limit).map((r) => ({ tag: r.name, posts: r.c }));
}

export function search(core: Core, viewerId: string | null, raw: string, type: SearchType = "all", record = false): SearchResults {
  const empty: SearchResults = { users: [], posts: [], tags: [], communities: [] };
  const q = raw.normalize("NFKC").trim().slice(0, 80);
  if (q.length < 2) return empty;
  const db = core.db;
  const mode = q.startsWith("@") ? "users" : q.startsWith("#") ? "tags" : type;
  const fq = ftsQuery(q.replace(/^[@#]/, ""));
  if (!fq) return empty;
  const out: SearchResults = { ...empty };
  const v = viewerId ?? "";

  if (mode === "all" || mode === "users") {
    const ids = db.all<{ id: string }>(
      `SELECT u.id FROM fts_users f JOIN users u ON u.id = f.user_id
        WHERE fts_users MATCH ? AND u.status IN ('active','restricted') AND u.tech_name IS NOT NULL AND u.onboarding_done_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?))
        ORDER BY f.rank LIMIT 8`, fq, v, v).map((r) => r.id);
    const users = buildUsers(db, viewerId, ids);
    out.users = ids.map((i) => users.find((u) => u.id === i)).filter((u): u is User => !!u);
  }
  if (mode === "all" || mode === "posts" || mode === "code" || mode === "tags") {
    const vis = postVisible(viewerId);
    const tagFilter = mode === "tags" ? "AND EXISTS (SELECT 1 FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id AND t.name LIKE ? ESCAPE '\\')" : "";
    const params: Param[] = [fq, ...vis.params, ...(mode === "tags" ? [q.replace(/^#/, "").toLowerCase().replace(/[^a-z0-9_]/g, "") + "%"] : [])];
    const ids = db.all<{ id: string }>(
      `SELECT p.id FROM fts_posts f JOIN posts p ON p.id = f.post_id JOIN users u ON u.id = p.author_id
        WHERE fts_posts MATCH ? AND ${vis.sql} ${mode === "code" ? "AND p.kind = 'code'" : ""} ${tagFilter} ORDER BY f.rank, p.created_at DESC LIMIT 12`, ...params).map((r) => r.id);
    out.posts = hydratePosts(core, viewerId, ids);
  }
  if (mode === "all" || mode === "tags") out.tags = tagSearch(db, viewerId, q, 8);
  if (mode === "all" || mode === "communities") {
    const ids = db.all<{ id: string }>(
      `SELECT c.id FROM fts_communities f JOIN communities c ON c.id = f.community_id
        WHERE fts_communities MATCH ? AND c.status = 'active' AND (c.visibility = 'public' OR EXISTS (SELECT 1 FROM community_members m WHERE m.community_id = c.id AND m.user_id = ?))
        ORDER BY f.rank LIMIT 6`, fq, v).map((r) => r.id);
    out.communities = listCommunitiesByIds(db, viewerId, ids) as Community[];
  }
  if (record && viewerId) {
    db.run("INSERT INTO recent_searches(user_id, q, at) VALUES (?,?,?) ON CONFLICT(user_id, q) DO UPDATE SET at = excluded.at", viewerId, q, nowIso());
    db.run("DELETE FROM recent_searches WHERE user_id = ? AND q NOT IN (SELECT q FROM recent_searches WHERE user_id = ? ORDER BY at DESC LIMIT 10)", viewerId, viewerId);
  }
  return out;
}

/** Cheap autocomplete: names, tags and communities only. */
export function suggest(core: Core, viewerId: string | null, raw: string): { users: UserLite[]; tags: string[]; communities: { slug: string; name: string }[] } {
  const q = raw.normalize("NFKC").trim().slice(0, 40);
  const fq = q.length >= 1 ? ftsQuery(q.replace(/^[@#]/, "")) : null;
  if (!fq) return { users: [], tags: [], communities: [] };
  const v = viewerId ?? "";
  const ids = core.db.all<{ id: string }>(
    `SELECT u.id FROM fts_users f JOIN users u ON u.id = f.user_id WHERE fts_users MATCH ? AND u.status IN ('active','restricted') AND u.tech_name IS NOT NULL AND u.onboarding_done_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?)) ORDER BY f.rank LIMIT 5`, fq, v, v).map((r) => r.id);
  const users = buildUsers(core.db, viewerId, ids).map(({ id, techName, displayName, avatar, verified }) => ({ id, techName, displayName, avatar, verified }));
  const comm = core.db.all<{ slug: string; name: string }>(
    `SELECT c.slug, c.name FROM fts_communities f JOIN communities c ON c.id = f.community_id WHERE fts_communities MATCH ? AND c.status = 'active' AND c.visibility = 'public' ORDER BY f.rank LIMIT 3`, fq);
  return { users, tags: tagSearch(core.db, viewerId, q, 5).map((t) => t.tag), communities: comm };
}

export function recentSearches(db: Db, userId: string): string[] {
  return db.all<{ q: string }>("SELECT q FROM recent_searches WHERE user_id = ? ORDER BY at DESC LIMIT 10", userId).map((r) => r.q);
}
export function clearRecentSearches(db: Db, userId: string) { db.run("DELETE FROM recent_searches WHERE user_id = ?", userId); }
