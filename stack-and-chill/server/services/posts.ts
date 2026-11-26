/** Posts, code snippets, memes, projects, comments, reactions, bookmarks, reposts, drafts, feed and trending. */
import { z } from "zod";
import type { Core } from "../core";
import type { Db, Param } from "../db";
import { HttpError, DAY, MIN, badRequest, conflict, forbidden, jsonOrNull, newId, notFound, nowIso, sha256 } from "../lib/util";
import type { Authed } from "./auth";
import { assertCanWrite } from "./guards";
import { postVisible } from "./visibility";
import { liteMap, GONE } from "./users";
import { indexPost } from "./search";
import { notify } from "./notifications";
import { LIMITS, POST_KINDS, cleanTags, validateNewPost, type NewPostInput } from "../../src/lib/postRules";
import { extractTags } from "../../src/lib/format";
import type { Comment, FeedFilter, Page, Post, PostKind, ReactionKind, UserLite } from "../../src/data/types";

const ph = (n: number) => Array.from({ length: n }, () => "?").join(",");
const REACTIONS: readonly ReactionKind[] = ["like", "fire", "mind", "bug"];

/* ───────────── cursors ───────────── */
export const encodeCursor = (v: (string | number)[]) => Buffer.from(JSON.stringify(v)).toString("base64url");
export function decodeCursor(c: string | null | undefined, shape: ("s" | "n")[]): (string | number)[] | null {
  if (!c) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    if (!Array.isArray(v) || v.length !== shape.length) throw new Error();
    v.forEach((x, i) => { if (typeof x !== (shape[i] === "s" ? "string" : "number") || (typeof x === "string" && x.length > 80)) throw new Error(); });
    return v as (string | number)[];
  } catch { throw badRequest("Invalid cursor.", "bad_cursor"); }
}

/* ───────────── stats ───────────── */
export function refreshStats(db: Db, postId: string) {
  const r = db.all<{ kind: ReactionKind; c: number }>("SELECT kind, COUNT(*) AS c FROM reactions WHERE post_id = ? GROUP BY kind", postId);
  const n = (k: ReactionKind) => r.find((x) => x.kind === k)?.c ?? 0;
  const comments = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM comments WHERE post_id = ? AND removed_at IS NULL", postId)?.c ?? 0;
  const reposts = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM reposts WHERE post_id = ?", postId)?.c ?? 0;
  const bookmarks = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM bookmarks WHERE post_id = ?", postId)?.c ?? 0;
  const score = n("like") + n("fire") * 2 + n("mind") * 2 + n("bug") + comments * 3 + reposts * 2;
  db.run(`INSERT INTO post_stats(post_id, like, fire, mind, bug, comments, reposts, bookmarks, score) VALUES (?,?,?,?,?,?,?,?,?)
          ON CONFLICT(post_id) DO UPDATE SET like=excluded.like, fire=excluded.fire, mind=excluded.mind, bug=excluded.bug, comments=excluded.comments, reposts=excluded.reposts, bookmarks=excluded.bookmarks, score=excluded.score`,
    postId, n("like"), n("fire"), n("mind"), n("bug"), comments, reposts, bookmarks, score);
}

/* ───────────── hydration ───────────── */
interface PostRow { id: string; author_id: string; kind: PostKind; body: string; visibility: "public" | "followers"; community_id: string | null; created_at: string; edited_at: string | null }

/** Turn post ids into DTOs, preserving order. Ids the viewer can't see should never reach here; visibility is enforced in the query that produced them. */
export function hydratePosts(core: Core, viewerId: string | null, ids: string[]): Post[] {
  if (!ids.length) return [];
  const db = core.db; const v = viewerId ?? "";
  const rows = new Map<string, PostRow>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    for (const r of db.all<PostRow>(`SELECT id, author_id, kind, body, visibility, community_id, created_at, edited_at FROM posts WHERE id IN (${ph(chunk.length)})`, ...chunk)) rows.set(r.id, r);
  }
  const list = ids.filter((i) => rows.has(i));
  const L = ph(list.length);
  if (!list.length) return [];
  const authors = liteMap(db, [...rows.values()].map((r) => r.author_id));
  const stats = new Map(db.all<{ post_id: string; like: number; fire: number; mind: number; bug: number; comments: number; reposts: number }>(`SELECT post_id, like, fire, mind, bug, comments, reposts FROM post_stats WHERE post_id IN (${L})`, ...list).map((s) => [s.post_id, s]));
  const tags = db.all<{ post_id: string; name: string }>(`SELECT pt.post_id, t.name FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id IN (${L}) ORDER BY t.name`, ...list);
  const code = new Map(db.all<{ post_id: string; title: string; language: string; source: string; description: string; revision: number }>(`SELECT * FROM code_snippets WHERE post_id IN (${L})`, ...list).map((c) => [c.post_id, c]));
  const memes = new Map(db.all<{ post_id: string; alt: string }>(`SELECT post_id, alt FROM post_memes WHERE post_id IN (${L})`, ...list).map((m) => [m.post_id, m.alt]));
  const panels = db.all<{ post_id: string; caption: string; mood: "calm" | "panic" | "smug" | "tired" }>(`SELECT post_id, caption, mood FROM meme_panels WHERE post_id IN (${L}) ORDER BY post_id, position`, ...list);
  const media = db.all<{ id: string; post_id: string; width: number; height: number; alt: string }>(`SELECT id, post_id, width, height, alt FROM post_media WHERE post_id IN (${L}) AND removed_at IS NULL ORDER BY created_at`, ...list);
  const projects = new Map(db.all<{ id: string; post_id: string; name: string; summary: string; repo_url: string | null }>(`SELECT id, post_id, name, summary, repo_url FROM projects WHERE post_id IN (${L})`, ...list).map((p) => [p.post_id, p]));
  const stacks = db.all<{ project_id: string; name: string }>(`SELECT pt.project_id, t.name FROM project_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.project_id IN (SELECT id FROM projects WHERE post_id IN (${L}))`, ...list);
  const links = new Map(db.all<{ post_id: string; url: string; title: string }>(`SELECT post_id, url, title FROM post_links WHERE post_id IN (${L})`, ...list).map((l) => [l.post_id, l]));
  const mine = new Map(db.all<{ post_id: string; kind: ReactionKind }>(`SELECT post_id, kind FROM reactions WHERE user_id = ? AND post_id IN (${L})`, v, ...list).map((r) => [r.post_id, r.kind]));
  const bm = new Set(db.all<{ post_id: string }>(`SELECT post_id FROM bookmarks WHERE user_id = ? AND post_id IN (${L})`, v, ...list).map((r) => r.post_id));
  const rp = new Set(db.all<{ post_id: string }>(`SELECT post_id FROM reposts WHERE user_id = ? AND post_id IN (${L})`, v, ...list).map((r) => r.post_id));
  const commIds = [...new Set([...rows.values()].map((r) => r.community_id).filter((x): x is string => !!x))];
  const comms = new Map(commIds.length ? db.all<{ id: string; slug: string; name: string }>(`SELECT id, slug, name FROM communities WHERE id IN (${ph(commIds.length)})`, ...commIds).map((c) => [c.id, c]) : []);

  return list.map((id): Post => {
    const r = rows.get(id)!; const s = stats.get(id);
    const post: Post = {
      id, author: authors.get(r.author_id) ?? GONE, kind: r.kind, createdAt: r.created_at, body: r.body,
      tags: tags.filter((t) => t.post_id === id).map((t) => t.name), visibility: r.visibility,
      reactions: { like: s?.like ?? 0, fire: s?.fire ?? 0, mind: s?.mind ?? 0, bug: s?.bug ?? 0 },
      myReaction: mine.get(id) ?? null, comments: s?.comments ?? 0, reposts: s?.reposts ?? 0, bookmarked: bm.has(id), reposted: rp.has(id), mine: r.author_id === viewerId,
      media: media.filter((m) => m.post_id === id).map((m) => ({ id: m.id, url: `/media/${m.id}`, width: m.width, height: m.height, alt: m.alt })),
    };
    if (r.edited_at) post.editedAt = r.edited_at;
    const c = r.community_id ? comms.get(r.community_id) : undefined;
    if (c) post.community = { slug: c.slug, name: c.name };
    const cd = code.get(id);
    if (cd) post.code = { title: cd.title, language: cd.language, source: cd.source, ...(cd.description ? { description: cd.description } : {}), revision: cd.revision };
    if (memes.has(id)) post.meme = { alt: memes.get(id)!, panels: panels.filter((p) => p.post_id === id).map((p) => ({ caption: p.caption, mood: p.mood })) };
    const pr = projects.get(id);
    if (pr) post.project = { name: pr.name, summary: pr.summary, stack: stacks.filter((x) => x.project_id === pr.id).map((x) => x.name), ...(pr.repo_url ? { repo: pr.repo_url } : {}) };
    const lk = links.get(id);
    if (lk) post.link = { url: lk.url, title: lk.title };
    return post;
  });
}

/** Look up one post the viewer is allowed to see, or 404 (never reveals that a hidden post exists). */
export function visiblePostRow(core: Core, viewerId: string | null, id: string): { id: string; author_id: string; kind: PostKind; community_id: string | null } {
  const vis = postVisible(viewerId);
  const row = core.db.get<{ id: string; author_id: string; kind: PostKind; community_id: string | null }>(
    `SELECT p.id, p.author_id, p.kind, p.community_id FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ? AND ${vis.sql}`, id, ...vis.params);
  if (!row) throw notFound("That post isn't available.");
  return row;
}

export function getPost(core: Core, viewerId: string | null, id: string): Post {
  visiblePostRow(core, viewerId, id);
  const p = hydratePosts(core, viewerId, [id])[0];
  if (!p) throw notFound("That post isn't available.");
  return p;
}

/* ───────────── create / edit / delete ───────────── */
const codeSchema = z.object({ title: z.string().max(200), language: z.string().max(20), source: z.string().max(LIMITS.code + 1000), description: z.string().max(LIMITS.body + 100).optional() });
export const newPostSchema = z.object({
  kind: z.enum(POST_KINDS as unknown as [PostKind, ...PostKind[]]),
  body: z.string().max(LIMITS.body + 100).default(""),
  tags: z.array(z.string().max(60)).max(20).default([]),
  visibility: z.enum(["public", "followers"]).default("public"),
  community: z.string().max(60).optional(),
  mediaIds: z.array(z.string().max(64)).max(LIMITS.images).default([]),
  code: codeSchema.optional(),
  project: z.object({ name: z.string().max(200), summary: z.string().max(LIMITS.project + 100).default(""), stack: z.array(z.string().max(40)).max(12).default([]), repo: z.string().max(LIMITS.url + 10).optional() }).optional(),
  link: z.object({ url: z.string().max(LIMITS.url + 10), title: z.string().max(400).default("") }).optional(),
  meme: z.object({ alt: z.string().max(LIMITS.alt + 50), panels: z.array(z.object({ caption: z.string().max(LIMITS.caption + 50), mood: z.enum(["calm", "panic", "smug", "tired"]) })).max(LIMITS.panels + 2) }).optional(),
});

function upsertTags(db: Db, names: string[]): number[] {
  return names.map((n) => {
    db.run("INSERT OR IGNORE INTO tags(name) VALUES (?)", n);
    return db.get<{ id: number }>("SELECT id FROM tags WHERE name = ?", n)!.id;
  });
}

const MENTION_RE = /(?:^|[^\w@])@([A-Za-z][A-Za-z0-9_]{2,19})/g;
export function notifyMentions(core: Core, actorId: string, text: string, postId: string | null, exceptUserIds: string[] = []) {
  const names = [...new Set([...text.matchAll(MENTION_RE)].map((m) => (m[1] ?? "").toLowerCase()))].slice(0, 10);
  for (const n of names) {
    const u = core.db.get<{ id: string }>("SELECT id FROM users WHERE tech_name_norm = ? AND status IN ('active','restricted')", n);
    if (u && u.id !== actorId && !exceptUserIds.includes(u.id)) notify(core, { userId: u.id, kind: "mention", actorId, postId, text: text.slice(0, 120) });
  }
}

export function createPost(core: Core, authed: Authed, input: unknown): Post {
  assertCanWrite(core, authed);
  const parsed = newPostSchema.safeParse(input);
  if (!parsed.success) throw badRequest("That post isn't valid.");
  const d = parsed.data; const me = authed.user.id;
  // A payload that doesn't belong to this post kind is an error, not silently stored: it would skip kind-specific validation.
  const stray = (d.code && d.kind !== "code") || (d.link && d.kind !== "link") || (d.project && d.kind !== "project") || (d.meme && d.kind !== "meme");
  if (stray) throw badRequest("That post has content that doesn't match its type.", "invalid_post");
  const bodyTags = extractTags(d.body);
  const tags = cleanTags([...d.tags, ...bodyTags]).slice(0, LIMITS.tags);
  const err = validateNewPost({
    kind: d.kind, body: d.body, tags: cleanTags([...d.tags, ...bodyTags]),
    ...(d.code ? { code: d.code } : {}), ...(d.project ? { project: { ...d.project, ...(d.project.repo ? { repo: d.project.repo } : {}) } } : {}),
    ...(d.link ? { link: d.link } : {}), ...(d.meme ? { meme: d.meme } : {}), mediaCount: d.mediaIds.length,
  } as NewPostInput);
  if (err) throw badRequest(err, "invalid_post");
  if (d.kind === "code" && !core.settings.flag("code_sharing")) throw forbidden("Code sharing is switched off.");
  if (d.mediaIds.length && !core.settings.flag("uploads")) throw forbidden("Uploads are switched off.");
  core.limiter.enforce(`post:${me}`, core.settings.get("rate_post_per_10min"), 10 * MIN, "You're posting very quickly. Take a short break and try again.");

  // Anti-spam: identical content from the same author within 10 minutes is rejected.
  const fingerprint = sha256(JSON.stringify([d.kind, d.body.trim(), d.code?.source ?? "", d.link?.url ?? ""]));
  const dupeKey = `dupe:${me}:${fingerprint.slice(0, 32)}`;
  if (!core.limiter.hit(dupeKey, 1, 10 * MIN).ok) throw conflict("You already posted that a moment ago.", "duplicate");

  return core.db.tx(() => {
    let communityId: string | null = null;
    if (d.community) {
      if (!core.settings.flag("communities")) throw forbidden("Communities are switched off.");
      const c = core.db.get<{ id: string; status: string }>("SELECT id, status FROM communities WHERE slug = ?", d.community.toLowerCase());
      if (!c || c.status !== "active") throw notFound("Community not found.");
      const m = core.db.get("SELECT 1 AS x FROM community_members WHERE community_id = ? AND user_id = ?", c.id, me);
      if (!m) throw forbidden("Join the community to post in it.");
      if (d.visibility !== "public") throw badRequest("Community posts are visible to the whole community.");
      communityId = c.id;
    }
    const media = d.mediaIds.map((mid) => {
      const m = core.db.get<{ id: string }>("SELECT id FROM post_media WHERE id = ? AND owner_id = ? AND post_id IS NULL AND removed_at IS NULL AND purpose = 'post'", mid, me);
      if (!m) throw badRequest("One of the attached images is missing or already used.", "bad_media");
      return m.id;
    });
    const id = newId(); const now = nowIso();
    core.db.run("INSERT INTO posts(id, author_id, kind, body, visibility, community_id, status, created_at) VALUES (?,?,?,?,?,?, 'published', ?)", id, me, d.kind, d.body.trim(), d.visibility, communityId, now);
    core.db.run("INSERT INTO post_stats(post_id) VALUES (?)", id);
    if (d.code) {
      const c = d.code;
      core.db.run("INSERT INTO code_snippets(post_id, title, language, source, description, revision) VALUES (?,?,?,?,?,1)", id, c.title.trim(), c.language, c.source, (c.description ?? "").trim());
      core.db.run("INSERT INTO code_revisions(post_id, revision, title, language, source, description, created_at) VALUES (?,?,?,?,?,?,?)", id, 1, c.title.trim(), c.language, c.source, (c.description ?? "").trim(), now);
    }
    if (d.meme) {
      core.db.run("INSERT INTO post_memes(post_id, alt) VALUES (?,?)", id, d.meme.alt.trim());
      d.meme.panels.forEach((p, i) => core.db.run("INSERT INTO meme_panels(post_id, position, caption, mood) VALUES (?,?,?,?)", id, i, p.caption.trim(), p.mood));
    }
    if (d.project) {
      const pid = newId();
      core.db.run("INSERT INTO projects(id, owner_id, post_id, name, summary, repo_url, created_at) VALUES (?,?,?,?,?,?,?)", pid, me, id, d.project.name.trim(), d.project.summary.trim(), d.project.repo?.trim() || null, now);
      for (const tid of upsertTags(core.db, cleanTags(d.project.stack).slice(0, 8))) core.db.run("INSERT OR IGNORE INTO project_tags(project_id, tag_id) VALUES (?,?)", pid, tid);
    }
    if (d.link) core.db.run("INSERT INTO post_links(post_id, url, title) VALUES (?,?,?)", id, d.link.url.trim(), d.link.title.trim());
    for (const tid of upsertTags(core.db, tags)) core.db.run("INSERT OR IGNORE INTO post_tags(post_id, tag_id) VALUES (?,?)", id, tid);
    for (const mid of media) core.db.run("UPDATE post_media SET post_id = ? WHERE id = ?", id, mid);
    core.db.run("DELETE FROM post_drafts WHERE user_id = ? AND kind = ?", me, d.kind);
    indexPost(core.db, id);
    notifyMentions(core, me, d.body, id);
    return hydratePosts(core, me, [id])[0]!;
  });
}

export const editPostSchema = z.object({
  body: z.string().max(LIMITS.body + 100).optional(),
  tags: z.array(z.string().max(60)).max(20).optional(),
  code: codeSchema.partial().optional(),
  project: z.object({ name: z.string().max(200), summary: z.string().max(LIMITS.project + 100), stack: z.array(z.string().max(40)).max(12), repo: z.string().max(LIMITS.url + 10).optional() }).partial().optional(),
});

/** Ownership is enforced in the SQL WHERE (author_id = session user), not from any client-supplied field. */
export function updatePost(core: Core, authed: Authed, postId: string, input: unknown): Post {
  assertCanWrite(core, authed);
  const parsed = editPostSchema.safeParse(input);
  if (!parsed.success) throw badRequest("That edit isn't valid.");
  const patch = parsed.data; const me = authed.user.id;
  return core.db.tx(() => {
    const cur = core.db.get<PostRow & { removed_at: string | null }>("SELECT id, author_id, kind, body, visibility, community_id, created_at, edited_at, removed_at FROM posts WHERE id = ? AND author_id = ? AND removed_at IS NULL", postId, me);
    if (!cur) {
      const exists = core.db.get("SELECT 1 AS x FROM posts WHERE id = ? AND removed_at IS NULL", postId);
      throw exists ? forbidden("You can only edit your own posts.") : notFound("That post isn't available.");
    }
    const existing = hydratePosts(core, me, [postId])[0]!;
    const nextBody = patch.body ?? existing.body;
    const nextTags = patch.tags ? cleanTags(patch.tags) : existing.tags;
    const nextCode = existing.code ? { ...existing.code, ...patch.code } : undefined;
    const nextProject = existing.project ? { ...existing.project, ...patch.project } : undefined;
    const err = validateNewPost({
      kind: existing.kind, body: nextBody, tags: nextTags, ...(nextCode ? { code: nextCode } : {}), ...(nextProject ? { project: nextProject } : {}),
      ...(existing.link ? { link: existing.link } : {}), ...(existing.meme ? { meme: existing.meme } : {}), mediaCount: existing.media.length,
    });
    if (err) throw badRequest(err, "invalid_post");
    const now = nowIso();
    core.db.run("UPDATE posts SET body = ?, edited_at = ? WHERE id = ?", nextBody.trim(), now, postId);
    if (patch.tags) {
      core.db.run("DELETE FROM post_tags WHERE post_id = ?", postId);
      for (const tid of upsertTags(core.db, nextTags.slice(0, LIMITS.tags))) core.db.run("INSERT OR IGNORE INTO post_tags(post_id, tag_id) VALUES (?,?)", postId, tid);
    }
    if (existing.code && nextCode && patch.code) {
      const changed = nextCode.source !== existing.code.source || nextCode.title !== existing.code.title || nextCode.language !== existing.code.language || (nextCode.description ?? "") !== (existing.code.description ?? "");
      if (changed) {
        const rev = existing.code.revision + 1;
        core.db.run("UPDATE code_snippets SET title=?, language=?, source=?, description=?, revision=? WHERE post_id=?", nextCode.title.trim(), nextCode.language, nextCode.source, (nextCode.description ?? "").trim(), rev, postId);
        core.db.run("INSERT INTO code_revisions(post_id, revision, title, language, source, description, created_at) VALUES (?,?,?,?,?,?,?)", postId, rev, nextCode.title.trim(), nextCode.language, nextCode.source, (nextCode.description ?? "").trim(), now);
      }
    }
    if (existing.project && nextProject && patch.project) {
      const pr = core.db.get<{ id: string }>("SELECT id FROM projects WHERE post_id = ?", postId);
      if (pr) {
        core.db.run("UPDATE projects SET name=?, summary=?, repo_url=? WHERE id=?", nextProject.name.trim(), nextProject.summary.trim(), nextProject.repo?.trim() || null, pr.id);
        if (patch.project.stack) {
          core.db.run("DELETE FROM project_tags WHERE project_id = ?", pr.id);
          for (const tid of upsertTags(core.db, cleanTags(nextProject.stack).slice(0, 8))) core.db.run("INSERT OR IGNORE INTO project_tags(project_id, tag_id) VALUES (?,?)", pr.id, tid);
        }
      }
    }
    indexPost(core.db, postId);
    return hydratePosts(core, me, [postId])[0]!;
  });
}

export function deletePost(core: Core, authed: Authed, postId: string): void {
  // Deleting your own content stays allowed for restricted users; suspended/deleted accounts can't act.
  if (authed.user.status === "suspended") throw forbidden("Your account is suspended.");
  const r = core.db.run("UPDATE posts SET removed_at = ?, removed_reason = 'author' WHERE id = ? AND author_id = ? AND removed_at IS NULL", nowIso(), postId, authed.user.id);
  if (r.changes === 0) {
    const exists = core.db.get("SELECT 1 AS x FROM posts WHERE id = ? AND removed_at IS NULL", postId);
    throw exists ? forbidden("You can only delete your own posts.") : notFound("That post isn't available.");
  }
  core.db.run("DELETE FROM fts_posts WHERE post_id = ?", postId);
}

export function codeRevisions(core: Core, viewerId: string | null, postId: string) {
  visiblePostRow(core, viewerId, postId);
  return core.db.all<{ revision: number; title: string; language: string; created_at: string; source: string }>("SELECT revision, title, language, source, created_at FROM code_revisions WHERE post_id = ? ORDER BY revision DESC LIMIT 50", postId)
    .map((r) => ({ revision: r.revision, title: r.title, language: r.language, source: r.source, at: r.created_at }));
}

/* ───────────── reactions, bookmarks, reposts ───────────── */
export function react(core: Core, authed: Authed, postId: string, kind: unknown): Post {
  assertCanWrite(core, authed);
  if (typeof kind !== "string" || !(REACTIONS as readonly string[]).includes(kind)) throw badRequest("Unknown reaction.");
  const me = authed.user.id;
  const row = visiblePostRow(core, me, postId);
  core.limiter.enforce(`react:${me}`, 300, 10 * MIN);
  core.db.tx(() => {
    const cur = core.db.get<{ kind: ReactionKind }>("SELECT kind FROM reactions WHERE user_id = ? AND post_id = ?", me, postId);
    if (cur?.kind === kind) core.db.run("DELETE FROM reactions WHERE user_id = ? AND post_id = ?", me, postId);
    else {
      core.db.run("INSERT INTO reactions(user_id, post_id, kind, created_at) VALUES (?,?,?,?) ON CONFLICT(user_id, post_id) DO UPDATE SET kind = excluded.kind", me, postId, kind, nowIso());
      if (!cur) notify(core, { userId: row.author_id, kind: "reaction", actorId: me, postId, text: kind });
    }
    refreshStats(core.db, postId);
  });
  return hydratePosts(core, me, [postId])[0]!;
}

export function setBookmark(core: Core, authed: Authed, postId: string, on: boolean): void {
  if (authed.user.status === "suspended") throw forbidden("Your account is suspended.");
  visiblePostRow(core, authed.user.id, postId);
  core.db.tx(() => {
    if (on) core.db.run("INSERT OR IGNORE INTO bookmarks(user_id, post_id, created_at) VALUES (?,?,?)", authed.user.id, postId, nowIso());
    else core.db.run("DELETE FROM bookmarks WHERE user_id = ? AND post_id = ?", authed.user.id, postId);
    refreshStats(core.db, postId);
  });
}

export function setRepost(core: Core, authed: Authed, postId: string, on: boolean, comment = ""): Post {
  assertCanWrite(core, authed);
  if (!core.settings.flag("reposts")) throw forbidden("Reposts are switched off.");
  const me = authed.user.id;
  const row = visiblePostRow(core, me, postId);
  if (row.author_id === me) throw badRequest("You can't repost your own post.");
  const c = typeof comment === "string" ? comment.trim() : "";
  if (c.length > 280) throw badRequest("Repost comment is too long (max 280).");
  core.db.tx(() => {
    if (on) core.db.run("INSERT INTO reposts(user_id, post_id, comment, created_at) VALUES (?,?,?,?) ON CONFLICT(user_id, post_id) DO UPDATE SET comment = excluded.comment", me, postId, c, nowIso());
    else core.db.run("DELETE FROM reposts WHERE user_id = ? AND post_id = ?", me, postId);
    refreshStats(core.db, postId);
  });
  return hydratePosts(core, me, [postId])[0]!;
}

/* ───────────── feed & lists ───────────── */
export const FEED_FILTERS: readonly FeedFilter[] = ["for-you", "following", "latest", "code", "memes", "projects", "questions", "tutorials"];
const FOR_YOU_WINDOW_DAYS = 30;
export const PAGE = 10;

export function listFeed(core: Core, viewerId: string, filter: FeedFilter, cursor: string | null, limit = PAGE): Page<Post> {
  const vis = postVisible(viewerId);
  const params: Param[] = []; const where: string[] = [vis.sql]; params.push(...vis.params);
  const kindFilter: Partial<Record<FeedFilter, PostKind>> = { code: "code", memes: "meme", projects: "project", questions: "question" };
  const k = kindFilter[filter];
  if (k) { where.push("p.kind = ?"); params.push(k); }
  if (filter === "following") { where.push("(p.author_id = ? OR EXISTS (SELECT 1 FROM follows ff WHERE ff.follower_id = ? AND ff.followee_id = p.author_id))"); params.push(viewerId, viewerId); }
  if (filter === "tutorials") where.push("EXISTS (SELECT 1 FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id AND t.name IN ('tutorial','tutorials','howto','guide'))");
  const forYou = filter === "for-you";
  // "For you" ranks recent posts by engagement, with a boost for people you follow. Rank is computed in SQL so keyset paging is exact for a given snapshot.
  const rank = forYou ? "(s.score + CASE WHEN EXISTS (SELECT 1 FROM follows rf WHERE rf.follower_id = ? AND rf.followee_id = p.author_id) THEN 10 ELSE 0 END)" : "0";
  const rankParams: Param[] = forYou ? [viewerId] : [];
  if (forYou) { where.push("p.created_at > ?"); params.push(new Date(Date.now() - FOR_YOU_WINDOW_DAYS * DAY).toISOString()); }
  let order = "p.created_at DESC, p.id DESC";
  if (forYou) {
    order = "rank DESC, p.created_at DESC, p.id DESC";
    const c = decodeCursor(cursor, ["n", "s", "s"]);
    if (c) { where.push(`(${rank} < ? OR (${rank} = ? AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))))`); params.push(...rankParams, c[0] as number, ...rankParams, c[0] as number, c[1] as string, c[1] as string, c[2] as string); }
  } else {
    const c = decodeCursor(cursor, ["s", "s"]);
    if (c) { where.push("(p.created_at < ? OR (p.created_at = ? AND p.id < ?))"); params.push(c[0] as string, c[0] as string, c[1] as string); }
  }
  const rows = core.db.all<{ id: string; created_at: string; rank: number }>(
    `SELECT p.id, p.created_at, ${rank} AS rank FROM posts p JOIN users u ON u.id = p.author_id JOIN post_stats s ON s.post_id = p.id
      WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`, ...rankParams, ...params, limit + 1);
  const page = rows.slice(0, limit); const last = page[page.length - 1];
  const next = rows.length > limit && last ? encodeCursor(forYou ? [last.rank, last.created_at, last.id] : [last.created_at, last.id]) : null;
  return { items: hydratePosts(core, viewerId, page.map((r) => r.id)), next };
}

export function listPostsBy(core: Core, viewerId: string | null, authorId: string, kind?: PostKind, cursor: string | null = null, limit = 20): Page<Post> {
  const vis = postVisible(viewerId); const params: Param[] = [authorId, ...vis.params];
  const where = ["p.author_id = ?", vis.sql];
  if (kind) { where.push("p.kind = ?"); params.push(kind); }
  const c = decodeCursor(cursor, ["s", "s"]);
  if (c) { where.push("(p.created_at < ? OR (p.created_at = ? AND p.id < ?))"); params.push(c[0] as string, c[0] as string, c[1] as string); }
  const rows = core.db.all<{ id: string; created_at: string }>(`SELECT p.id, p.created_at FROM posts p JOIN users u ON u.id = p.author_id WHERE ${where.join(" AND ")} ORDER BY p.created_at DESC, p.id DESC LIMIT ?`, ...params, limit + 1);
  const page = rows.slice(0, limit); const last = page[page.length - 1];
  return { items: hydratePosts(core, viewerId, page.map((r) => r.id)), next: rows.length > limit && last ? encodeCursor([last.created_at, last.id]) : null };
}

export function listBookmarks(core: Core, viewerId: string, cursor: string | null, limit = 20): Page<Post> {
  const vis = postVisible(viewerId); const params: Param[] = [viewerId, ...vis.params];
  const where = ["b.user_id = ?", vis.sql];
  const c = decodeCursor(cursor, ["s", "s"]);
  if (c) { where.push("(b.created_at < ? OR (b.created_at = ? AND b.post_id < ?))"); params.push(c[0] as string, c[0] as string, c[1] as string); }
  const rows = core.db.all<{ id: string; at: string }>(`SELECT p.id, b.created_at AS at FROM bookmarks b JOIN posts p ON p.id = b.post_id JOIN users u ON u.id = p.author_id WHERE ${where.join(" AND ")} ORDER BY b.created_at DESC, b.post_id DESC LIMIT ?`, ...params, limit + 1);
  const page = rows.slice(0, limit); const last = page[page.length - 1];
  return { items: hydratePosts(core, viewerId, page.map((r) => r.id)), next: rows.length > limit && last ? encodeCursor([last.at, last.id]) : null };
}

export function listReposts(core: Core, viewerId: string | null, userId: string, limit = 20): Post[] {
  const vis = postVisible(viewerId);
  const ids = core.db.all<{ id: string }>(`SELECT p.id FROM reposts r JOIN posts p ON p.id = r.post_id JOIN users u ON u.id = p.author_id WHERE r.user_id = ? AND ${vis.sql} ORDER BY r.created_at DESC LIMIT ?`, userId, ...vis.params, limit).map((r) => r.id);
  return hydratePosts(core, viewerId, ids);
}

/** Trending hashtags: engagement score summed over public posts from the last 7 days. Nothing is invented; an empty window returns []. */
export function trendingTags(core: Core, viewerId: string | null, limit = 6, windowDays = 7) {
  const vis = postVisible(viewerId);
  return core.db.all<{ tag: string; score: number; posts: number }>(
    `SELECT t.name AS tag, SUM(s.score) AS score, COUNT(*) AS posts FROM post_tags pt JOIN tags t ON t.id = pt.tag_id JOIN posts p ON p.id = pt.post_id
       JOIN users u ON u.id = p.author_id JOIN post_stats s ON s.post_id = p.id
      WHERE p.created_at > ? AND p.visibility = 'public' AND p.community_id IS NULL AND ${vis.sql}
      GROUP BY t.id ORDER BY score DESC, posts DESC, t.name LIMIT ?`, new Date(Date.now() - windowDays * DAY).toISOString(), ...vis.params, limit);
}

/* ───────────── comments ───────────── */
const MAX_DEPTH = 3;

export function listComments(core: Core, viewerId: string | null, postId: string): Comment[] {
  visiblePostRow(core, viewerId, postId);
  const v = viewerId ?? "";
  const rows = core.db.all<{ id: string; author_id: string; parent_id: string | null; body: string; created_at: string; edited_at: string | null }>(
    `SELECT c.id, c.author_id, c.parent_id, c.body, c.created_at, c.edited_at FROM comments c JOIN users u ON u.id = c.author_id
      WHERE c.post_id = ? AND c.removed_at IS NULL AND u.status IN ('active','restricted')
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = c.author_id) OR (b.blocker_id = c.author_id AND b.blocked_id = ?))
      ORDER BY c.created_at ASC, c.id ASC LIMIT 500`, postId, v, v);
  const authors = liteMap(core.db, rows.map((r) => r.author_id));
  const present = new Set(rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id, postId, author: authors.get(r.author_id) ?? GONE, parentId: r.parent_id && present.has(r.parent_id) ? r.parent_id : null,
    body: r.body, createdAt: r.created_at, ...(r.edited_at ? { editedAt: r.edited_at } : {}), mine: r.author_id === viewerId,
  }));
}

export function addComment(core: Core, authed: Authed, postId: string, body: unknown, parentId: unknown): Comment {
  assertCanWrite(core, authed);
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) throw badRequest("Comment can't be empty.");
  if (text.length > 1000) throw badRequest("Comment is too long (max 1000 characters).");
  if (parentId !== null && parentId !== undefined && typeof parentId !== "string") throw badRequest("Invalid reply target.");
  const me = authed.user.id;
  const post = visiblePostRow(core, me, postId);
  core.limiter.enforce(`comment:${me}`, core.settings.get("rate_comment_per_10min"), 10 * MIN, "You're commenting very quickly. Take a short break.");
  return core.db.tx(() => {
    let parentAuthor: string | null = null;
    if (parentId) {
      const p = core.db.get<{ id: string; post_id: string; author_id: string; parent_id: string | null; removed_at: string | null }>("SELECT id, post_id, author_id, parent_id, removed_at FROM comments WHERE id = ?", parentId);
      if (!p || p.post_id !== postId || p.removed_at) throw badRequest("That reply target doesn't exist on this post.");
      let depth = 1; let cur: string | null = p.parent_id;
      while (cur) { depth++; cur = core.db.get<{ parent_id: string | null }>("SELECT parent_id FROM comments WHERE id = ?", cur)?.parent_id ?? null; }
      if (depth >= MAX_DEPTH) throw badRequest("Replies can only go three levels deep.");
      if (p.author_id !== me && core.db.get("SELECT 1 AS x FROM user_blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)", me, p.author_id, p.author_id, me)) throw forbidden("You can't reply to this comment.");
      parentAuthor = p.author_id;
    }
    const id = newId(); const now = nowIso();
    core.db.run("INSERT INTO comments(id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)", id, postId, me, parentId ?? null, text, now);
    refreshStats(core.db, postId);
    const told: string[] = [];
    notify(core, { userId: post.author_id, kind: "comment", actorId: me, postId, text: text.slice(0, 120) }); told.push(post.author_id);
    if (parentAuthor && parentAuthor !== post.author_id) { notify(core, { userId: parentAuthor, kind: "comment", actorId: me, postId, text: text.slice(0, 120) }); told.push(parentAuthor); }
    notifyMentions(core, me, text, postId, told);
    const author = liteMap(core.db, [me]).get(me) as UserLite;
    return { id, postId, author, parentId: (parentId as string | null) ?? null, body: text, createdAt: now, mine: true };
  });
}

/** Comment author or the post's author may delete (soft delete). */
export function deleteComment(core: Core, authed: Authed, commentId: string): void {
  if (authed.user.status === "suspended") throw forbidden("Your account is suspended.");
  const c = core.db.get<{ post_id: string; author_id: string; post_author: string }>("SELECT c.post_id, c.author_id, p.author_id AS post_author FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ? AND c.removed_at IS NULL", commentId);
  if (!c) throw notFound("That comment isn't available.");
  if (c.author_id !== authed.user.id && c.post_author !== authed.user.id) throw forbidden("You can only delete your own comments, or comments on your own posts.");
  core.db.tx(() => {
    core.db.run("UPDATE comments SET removed_at = ?, removed_reason = ? WHERE id = ?", nowIso(), c.author_id === authed.user.id ? "author" : "post_author", commentId);
    refreshStats(core.db, c.post_id);
  });
}

export function editComment(core: Core, authed: Authed, commentId: string, body: unknown): void {
  assertCanWrite(core, authed);
  const text = typeof body === "string" ? body.trim() : "";
  if (!text || text.length > 1000) throw badRequest("Comment must be 1 to 1000 characters.");
  const r = core.db.run("UPDATE comments SET body = ?, edited_at = ? WHERE id = ? AND author_id = ? AND removed_at IS NULL", text, nowIso(), commentId, authed.user.id);
  if (r.changes === 0) throw forbidden("You can only edit your own comments.");
}

/* ───────────── drafts ───────────── */
export function saveDraft(db: Db, userId: string, kind: unknown, payload: unknown) {
  if (typeof kind !== "string" || !(POST_KINDS as readonly string[]).includes(kind)) throw badRequest("Unknown draft type.");
  const json = JSON.stringify(payload ?? {});
  if (typeof payload !== "object" || payload === null || Array.isArray(payload) || json.length > 40_000) throw badRequest("Draft is too large.");
  db.run("INSERT INTO post_drafts(user_id, kind, payload, updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id, kind) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at", userId, kind, json, nowIso());
}
export const getDraft = (db: Db, userId: string, kind: string) => {
  const r = db.get<{ payload: string; updated_at: string }>("SELECT payload, updated_at FROM post_drafts WHERE user_id = ? AND kind = ?", userId, kind);
  return r ? { payload: jsonOrNull<Record<string, unknown>>(r.payload, {}), updatedAt: r.updated_at } : null;
};
export const deleteDraft = (db: Db, userId: string, kind: string) => { db.run("DELETE FROM post_drafts WHERE user_id = ? AND kind = ?", userId, kind); };

export { HttpError };
