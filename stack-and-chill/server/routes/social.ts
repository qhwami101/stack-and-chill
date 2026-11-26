import type { Router } from "../http/router";
import { needUser } from "./auth";
import * as posts from "../services/posts";
import * as search from "../services/search";
import * as reports from "../services/reports";
import * as notifs from "../services/notifications";
import * as msgs from "../services/messages";
import * as comm from "../services/communities";
import * as uploads from "../services/uploads";
import { badRequest, MIN } from "../lib/util";
import type { FeedFilter, PostKind } from "../../src/data/types";
import { POST_KINDS } from "../../src/lib/postRules";

const viewer = (c: { authed: { user: { id: string } } | null }) => c.authed?.user.id ?? null;
const cursor = (c: { url: URL }) => c.url.searchParams.get("cursor");

export function registerSocialRoutes(r: Router) {
  /* feed & posts */
  r.get("/api/feed", "user", (c) => {
    const f = (c.url.searchParams.get("filter") ?? "for-you") as FeedFilter;
    if (!posts.FEED_FILTERS.includes(f)) throw badRequest("Unknown feed filter.");
    return posts.listFeed(c.core, needUser(c).user.id, f, cursor(c));
  });
  r.get("/api/trending/tags", "none", (c) => posts.trendingTags(c.core, viewer(c)));
  r.post("/api/posts", "user", async (c) => posts.createPost(c.core, needUser(c), await c.json(128 * 1024)));
  r.get("/api/posts/:id", "none", (c) => { c.core.limiter.enforce(`read:${c.client.ip}`, 300, MIN); return posts.getPost(c.core, viewer(c), c.params.id!); });
  r.patch("/api/posts/:id", "user", async (c) => posts.updatePost(c.core, needUser(c), c.params.id!, await c.json(128 * 1024)));
  r.del("/api/posts/:id", "user", (c) => { posts.deletePost(c.core, needUser(c), c.params.id!); return { ok: true }; });
  r.get("/api/posts/:id/revisions", "none", (c) => posts.codeRevisions(c.core, viewer(c), c.params.id!));
  r.put("/api/posts/:id/reaction", "user", async (c) => posts.react(c.core, needUser(c), c.params.id!, ((await c.json()) as { kind?: unknown }).kind));
  r.put("/api/posts/:id/bookmark", "user", (c) => { posts.setBookmark(c.core, needUser(c), c.params.id!, true); return { ok: true }; });
  r.del("/api/posts/:id/bookmark", "user", (c) => { posts.setBookmark(c.core, needUser(c), c.params.id!, false); return { ok: true }; });
  r.put("/api/posts/:id/repost", "user", async (c) => posts.setRepost(c.core, needUser(c), c.params.id!, true, ((await c.json()) as { comment?: string }).comment ?? ""));
  r.del("/api/posts/:id/repost", "user", (c) => posts.setRepost(c.core, needUser(c), c.params.id!, false));
  r.get("/api/users/:id/posts", "none", (c) => {
    const kind = c.url.searchParams.get("kind");
    if (kind && !POST_KINDS.includes(kind as PostKind)) throw badRequest("Unknown post type.");
    return posts.listPostsBy(c.core, viewer(c), c.params.id!, (kind as PostKind | null) ?? undefined, cursor(c));
  });
  r.get("/api/users/:id/reposts", "none", (c) => posts.listReposts(c.core, viewer(c), c.params.id!));
  r.get("/api/me/bookmarks", "user", (c) => posts.listBookmarks(c.core, needUser(c).user.id, cursor(c)));

  /* comments */
  r.get("/api/posts/:id/comments", "none", (c) => posts.listComments(c.core, viewer(c), c.params.id!));
  r.post("/api/posts/:id/comments", "user", async (c) => { const b = (await c.json()) as { body?: unknown; parentId?: unknown }; return posts.addComment(c.core, needUser(c), c.params.id!, b.body, b.parentId ?? null); });
  r.patch("/api/comments/:id", "user", async (c) => { posts.editComment(c.core, needUser(c), c.params.id!, ((await c.json()) as { body?: unknown }).body); return { ok: true }; });
  r.del("/api/comments/:id", "user", (c) => { posts.deleteComment(c.core, needUser(c), c.params.id!); return { ok: true }; });

  /* drafts */
  r.get("/api/drafts/:kind", "user", (c) => posts.getDraft(c.core.db, needUser(c).user.id, c.params.kind!));
  r.put("/api/drafts/:kind", "user", async (c) => { posts.saveDraft(c.core.db, needUser(c).user.id, c.params.kind, await c.json(48 * 1024)); return { ok: true }; });
  r.del("/api/drafts/:kind", "user", (c) => { posts.deleteDraft(c.core.db, needUser(c).user.id, c.params.kind!); return { ok: true }; });

  /* uploads: raw image bytes, alt text in the query string */
  r.post("/api/uploads", "user", async (c) => {
    const a = needUser(c);
    // The declared Content-Type is ignored on purpose (phones often send none); the file's own bytes decide what it is.
    const max = c.core.settings.get("upload_max_bytes");
    const body = await c.raw(max + 1024).catch((e: unknown) => { if (e instanceof Error && /too large/i.test(e.message)) throw badRequest(`That file is too large (max ${Math.floor(max / 1e6)} MB).`, "too_large"); throw e; });
    // Branding images are uploaded through /api/admin/branding only (admin gate, fresh elevation, audited).
    return uploads.saveUpload(c.core, a, body, { alt: c.url.searchParams.get("alt") ?? "", purpose: "post", forMessage: c.url.searchParams.get("for") === "message" });
  });
  r.del("/api/uploads/:id", "user", (c) => { uploads.removeMedia(c.core, needUser(c), c.params.id!); return { ok: true }; });

  /* search */
  r.get("/api/search", "none", (c) => {
    c.core.limiter.enforce(`search:${c.client.ip}`, 120, MIN, "Too many searches. Slow down a little.");
    const type = (c.url.searchParams.get("type") ?? "all") as search.SearchType;
    if (!["all", "users", "posts", "code", "tags", "communities"].includes(type)) throw badRequest("Unknown search type.");
    return search.search(c.core, viewer(c), c.url.searchParams.get("q") ?? "", type, c.url.searchParams.get("record") === "1");
  });
  r.get("/api/search/suggest", "none", (c) => { c.core.limiter.enforce(`suggest:${c.client.ip}`, 240, MIN); return search.suggest(c.core, viewer(c), c.url.searchParams.get("q") ?? ""); });
  r.get("/api/search/recent", "user", (c) => search.recentSearches(c.core.db, needUser(c).user.id));
  r.del("/api/search/recent", "user", (c) => { search.clearRecentSearches(c.core.db, needUser(c).user.id); return { ok: true }; });

  /* reports & appeals */
  r.post("/api/reports", "user", async (c) => reports.fileReport(c.core, needUser(c), await c.json()));
  r.get("/api/me/moderation", "user", (c) => reports.myModerationHistory(c.core, needUser(c).user.id));
  r.post("/api/appeals", "user", async (c) => reports.fileAppeal(c.core, needUser(c), await c.json()));

  /* notifications */
  r.get("/api/notifications", "user", (c) => notifs.listNotifications(c.core.db, needUser(c).user.id));
  r.post("/api/notifications/read", "user", async (c) => {
    const b = (await c.json()) as { ids?: unknown };
    const ids = b.ids === "all" ? "all" : Array.isArray(b.ids) && b.ids.every((x) => typeof x === "string") ? (b.ids as string[]) : null;
    if (ids === null) throw badRequest("Provide ids or \"all\".");
    notifs.markRead(c.core.db, needUser(c).user.id, ids);
    return { unread: notifs.unreadNotifications(c.core.db, needUser(c).user.id) };
  });

  /* push */
  r.get("/api/push/key", "user", (c) => ({ publicKey: c.core.push!.publicKey }));
  r.post("/api/push/subscribe", "user", async (c) => { c.core.push!.subscribe(needUser(c).user.id, ((await c.json()) as { endpoint?: unknown }).endpoint); return { ok: true }; });
  r.post("/api/push/unsubscribe", "user", async (c) => { c.core.push!.unsubscribe(needUser(c).user.id, ((await c.json()) as { endpoint?: unknown }).endpoint); return { ok: true }; });
  r.get("/api/push/pending", "user", (c) => c.core.push!.takePending(needUser(c).user.id));
  /* messages */
  r.post("/api/conversations", "user", async (c) => msgs.openConversation(c.core, needUser(c), ((await c.json()) as { userId?: unknown }).userId));
  r.get("/api/conversations", "user", (c) => msgs.listConversations(c.core.db, needUser(c).user.id));
  r.get("/api/conversations/:id", "user", (c) => msgs.getConversation(c.core.db, needUser(c).user.id, c.params.id!));
  r.get("/api/conversations/:id/messages", "user", (c) => msgs.listMessages(c.core.db, needUser(c).user.id, c.params.id!, c.url.searchParams.get("before")));
  r.post("/api/conversations/:id/messages", "user", async (c) => msgs.sendMessage(c.core, needUser(c), c.params.id!, await c.json()));
  r.post("/api/conversations/group", "user", async (c) => msgs.createGroup(c.core, needUser(c), await c.json()));
  r.get("/api/conversations/:id/members", "user", (c) => msgs.listMembers(c.core.db, needUser(c).user.id, c.params.id!));
  r.post("/api/conversations/:id/members", "user", async (c) => { msgs.addMembers(c.core, needUser(c), c.params.id!, ((await c.json()) as { userIds?: unknown }).userIds); return { ok: true }; });
  r.del("/api/conversations/:id/members/:userId", "user", (c) => { msgs.removeMember(c.core, needUser(c), c.params.id!, c.params.userId!); return { ok: true }; });
  r.patch("/api/conversations/:id", "user", async (c) => { msgs.renameGroup(c.core, needUser(c), c.params.id!, ((await c.json()) as { title?: unknown }).title); return { ok: true }; });
  r.put("/api/messages/:id/reaction", "user", async (c) => msgs.reactToMessage(c.core, needUser(c), c.params.id!, ((await c.json()) as { kind?: unknown }).kind ?? null));
  r.post("/api/conversations/:id/read", "user", (c) => { msgs.markRead(c.core, needUser(c).user.id, c.params.id!); return { ok: true }; });
  r.del("/api/conversations/:id", "user", (c) => { msgs.hideConversation(c.core.db, needUser(c).user.id, c.params.id!); return { ok: true }; });

  /* communities */
  r.get("/api/communities/categories", "none", (c) => comm.listCategories(c.core.db));
  r.get("/api/communities", "none", (c) => comm.listCommunities(c.core, viewer(c), { ...(c.url.searchParams.get("category") ? { category: c.url.searchParams.get("category")! } : {}), mine: c.url.searchParams.get("mine") === "1" && !!c.authed, cursor: cursor(c) }));
  r.post("/api/communities", "user", async (c) => comm.createCommunity(c.core, needUser(c), await c.json()));
  r.get("/api/communities/:slug", "none", (c) => comm.getCommunity(c.core, viewer(c), c.params.slug!));
  r.put("/api/communities/:slug/membership", "user", (c) => comm.joinCommunity(c.core, needUser(c), c.params.slug!, true));
  r.del("/api/communities/:slug/membership", "user", (c) => comm.joinCommunity(c.core, needUser(c), c.params.slug!, false));
  r.get("/api/communities/:slug/members", "user", (c) => comm.listMembers(c.core, needUser(c).user.id, c.params.slug!, cursor(c)));
  r.post("/api/communities/:slug/members", "user", async (c) => { comm.manageMember(c.core, needUser(c), c.params.slug!, await c.json()); return { ok: true }; });
  r.get("/api/communities/:slug/posts", "user", (c) => comm.listCommunityPosts(c.core, needUser(c).user.id, c.params.slug!, cursor(c)));
  r.put("/api/communities/:slug/pins/:postId", "user", (c) => { comm.pinPost(c.core, needUser(c), c.params.slug!, c.params.postId!, true); return { ok: true }; });
  r.del("/api/communities/:slug/pins/:postId", "user", (c) => { comm.pinPost(c.core, needUser(c), c.params.slug!, c.params.postId!, false); return { ok: true }; });
  r.post("/api/communities/:slug/posts/:postId/remove", "user", async (c) => { comm.removeCommunityPost(c.core, needUser(c), c.params.slug!, c.params.postId!, ((await c.json()) as { reason?: unknown }).reason); return { ok: true }; });
}
