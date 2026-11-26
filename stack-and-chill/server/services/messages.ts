/**
 * Direct messages and group chats. Access is by conversation membership only; there is deliberately no admin or public read path
 * (staff see a message only through a report snapshot).
 *  - Direct chats: exactly two people, one conversation per pair (UNIQUE pair_key).
 *  - Groups: up to MAX_GROUP members; admins add/remove people and rename; anyone can leave. New members don't see earlier history.
 *  - Messages can quote another message (reply), carry one image, and take one reaction per person.
 *  - Blocks: you can't start a chat with, or add, someone who blocked you or whom you blocked. In groups, messages from people you
 *    blocked are hidden from you.
 */
import { z } from "zod";
import { maybeBotReply } from "./bot";
import type { Core } from "../core";
import type { Db } from "../db";
import { MIN, badRequest, conflict, forbidden, newId, notFound, nowIso } from "../lib/util";
import type { ChatMessage, ChatReactions, Conversation, ReactionKind } from "../../src/data/types";
import type { Authed } from "./auth";
import { assertCanWrite } from "./guards";
import { activeTarget, liteMap } from "./users";
import { isBlockedEitherWay } from "./relations";

export const MAX_GROUP = 25;
const KINDS: readonly ReactionKind[] = ["like", "fire", "mind", "bug"];
const pairKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

interface Part { kind: "direct" | "group"; others: string[]; lastRead: number; hiddenBefore: number; role: "admin" | "member"; title: string | null }

/** Same 404 for "doesn't exist" and "not yours". */
export function assertParticipant(db: Db, convId: string, userId: string): Part {
  const me = db.get<{ last_read_seq: number; hidden_before_seq: number; role: "admin" | "member"; kind: "direct" | "group"; title: string | null }>(
    `SELECT p.last_read_seq, p.hidden_before_seq, p.role, c.kind, c.title FROM conversation_participants p JOIN conversations c ON c.id = p.conversation_id WHERE p.conversation_id = ? AND p.user_id = ?`, convId, userId);
  if (!me) throw notFound("Conversation not found.");
  const others = db.all<{ user_id: string }>("SELECT user_id FROM conversation_participants WHERE conversation_id = ? AND user_id <> ? ORDER BY rowid", convId, userId).map((r) => r.user_id);
  if (me.kind === "direct" && others.length !== 1) throw notFound("Conversation not found.");
  return { kind: me.kind, others, lastRead: me.last_read_seq, hiddenBefore: me.hidden_before_seq, role: me.role, title: me.title };
}
const flagOn = (core: Core) => { if (!core.settings.flag("messaging")) throw forbidden("Messaging is switched off."); };

export function openConversation(core: Core, authed: Authed, targetId: unknown): { id: string } {
  assertCanWrite(core, authed); flagOn(core);
  if (typeof targetId !== "string") throw badRequest("Choose someone to message.");
  const me = authed.user.id;
  if (targetId === me) throw badRequest("You can't message yourself.");
  core.limiter.enforce(`conv:${me}`, 30, 60 * 60_000, "You're starting too many conversations.");
  activeTarget(core.db, targetId);
  if (isBlockedEitherWay(core.db, me, targetId)) throw forbidden("You can't message this person.");
  return core.db.tx(() => {
    const key = pairKey(me, targetId);
    const ex = core.db.get<{ id: string }>("SELECT id FROM conversations WHERE pair_key = ?", key);
    if (ex) return { id: ex.id };
    const id = newId(); const now = nowIso();
    core.db.run("INSERT INTO conversations(id, pair_key, created_at, kind, created_by) VALUES (?,?,?, 'direct', ?)", id, key, now, me);
    for (const u of [me, targetId]) core.db.run("INSERT INTO conversation_participants(conversation_id, user_id, joined_at) VALUES (?,?,?)", id, u, now);
    return { id };
  });
}

const groupSchema = z.object({ title: z.string().trim().min(1).max(60), memberIds: z.array(z.string().max(64)).min(1).max(MAX_GROUP - 1) });

function assertAddable(core: Core, me: string, ids: string[]) {
  for (const id of ids) {
    if (id === me) throw badRequest("You're already in this chat.");
    activeTarget(core.db, id);
    if (isBlockedEitherWay(core.db, me, id)) throw forbidden("You can't add one of those people.");
  }
}

export function createGroup(core: Core, authed: Authed, input: unknown): { id: string } {
  assertCanWrite(core, authed); flagOn(core);
  const parsed = groupSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Give the group a name (up to 60 characters) and choose between 1 and 24 people.");
  const me = authed.user.id; const members = [...new Set(parsed.data.memberIds)];
  core.limiter.enforce(`group:${me}`, 10, 60 * 60_000, "You're creating too many groups.");
  assertAddable(core, me, members);
  return core.db.tx(() => {
    const id = newId(); const now = nowIso();
    core.db.run("INSERT INTO conversations(id, pair_key, created_at, kind, title, created_by) VALUES (?,?,?, 'group', ?, ?)", id, `g:${id}`, now, parsed.data.title, me);
    core.db.run("INSERT INTO conversation_participants(conversation_id, user_id, role, joined_at) VALUES (?,?, 'admin', ?)", id, me, now);
    for (const u of members) core.db.run("INSERT INTO conversation_participants(conversation_id, user_id, role, joined_at) VALUES (?,?, 'member', ?)", id, u, now);
    for (const u of members) core.realtime.toUser(u, { type: "conversation", conversationId: id });
    return { id };
  });
}

function assertGroupAdmin(db: Db, convId: string, userId: string): Part {
  const p = assertParticipant(db, convId, userId);
  if (p.kind !== "group") throw badRequest("That only works in group chats.");
  if (p.role !== "admin") throw forbidden("Only group admins can do that.");
  return p;
}
const maxSeq = (db: Db, convId: string) => db.get<{ m: number | null }>("SELECT MAX(seq) AS m FROM messages WHERE conversation_id = ?", convId)?.m ?? 0;

export function addMembers(core: Core, authed: Authed, convId: string, userIds: unknown): void {
  assertCanWrite(core, authed); flagOn(core);
  const ids = z.array(z.string().max(64)).min(1).max(MAX_GROUP).safeParse(userIds);
  if (!ids.success) throw badRequest("Choose who to add.");
  const me = authed.user.id; const p = assertGroupAdmin(core.db, convId, me);
  const fresh = [...new Set(ids.data)].filter((u) => !p.others.includes(u) && u !== me);
  if (fresh.length === 0) throw conflict("They're already in this chat.", "already_member");
  if (p.others.length + 1 + fresh.length > MAX_GROUP) throw badRequest(`Groups can have at most ${MAX_GROUP} people.`);
  assertAddable(core, me, fresh);
  const now = nowIso(); const seq = maxSeq(core.db, convId);
  core.db.tx(() => { for (const u of fresh) core.db.run("INSERT INTO conversation_participants(conversation_id, user_id, role, joined_at, hidden_before_seq, last_read_seq) VALUES (?,?, 'member', ?, ?, ?)", convId, u, now, seq, seq); });
  for (const u of [...p.others, ...fresh]) core.realtime.toUser(u, { type: "conversation", conversationId: convId });
}

/** Leave (userId = yourself) or, as an admin, remove someone. If the last admin leaves, the longest-standing member is promoted. */
export function removeMember(core: Core, authed: Authed, convId: string, userId: string): void {
  const me = authed.user.id; const p = assertParticipant(core.db, convId, me);
  if (p.kind !== "group") throw badRequest("That only works in group chats.");
  if (userId !== me) { if (p.role !== "admin") throw forbidden("Only group admins can remove people."); if (!p.others.includes(userId)) throw notFound("They aren't in this chat."); }
  core.db.tx(() => {
    core.db.run("DELETE FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", convId, userId);
    const admins = core.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM conversation_participants WHERE conversation_id = ? AND role = 'admin'", convId)?.c ?? 0;
    if (admins === 0) core.db.run("UPDATE conversation_participants SET role = 'admin' WHERE rowid = (SELECT MIN(rowid) FROM conversation_participants WHERE conversation_id = ?)", convId);
  });
  for (const u of [...p.others.filter((x) => x !== userId), userId]) core.realtime.toUser(u, { type: "conversation", conversationId: convId });
}

export function renameGroup(core: Core, authed: Authed, convId: string, title: unknown): void {
  const t = z.string().trim().min(1).max(60).safeParse(title);
  if (!t.success) throw badRequest("Give the group a name (up to 60 characters).");
  const p = assertGroupAdmin(core.db, convId, authed.user.id);
  core.db.run("UPDATE conversations SET title = ? WHERE id = ?", t.data, convId);
  for (const u of [...p.others, authed.user.id]) core.realtime.toUser(u, { type: "conversation", conversationId: convId });
}

export function listMembers(db: Db, userId: string, convId: string) {
  assertParticipant(db, convId, userId);
  const rows = db.all<{ user_id: string; role: "admin" | "member" }>("SELECT user_id, role FROM conversation_participants WHERE conversation_id = ? ORDER BY rowid", convId);
  const people = liteMap(db, rows.map((r) => r.user_id));
  return rows.flatMap((r) => { const u = people.get(r.user_id); return u ? [{ user: u, role: r.role }] : []; });
}

const preview = (body: string, hasMedia: boolean) => (body ? body : hasMedia ? "Photo" : "");

export function listConversations(db: Db, userId: string): Conversation[] {
  const rows = db.all<{ id: string; kind: "direct" | "group"; title: string | null; role: "admin" | "member"; last_read: number; hidden: number; created_at: string }>(
    `SELECT c.id, c.kind, c.title, p.role, p.last_read_seq AS last_read, p.hidden_before_seq AS hidden, c.created_at
       FROM conversation_participants p JOIN conversations c ON c.id = p.conversation_id WHERE p.user_id = ?`, userId);
  const blocked = new Set(db.all<{ id: string }>("SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = ? UNION SELECT blocker_id FROM user_blocks WHERE blocked_id = ?", userId, userId).map((r) => r.id));
  const out: Conversation[] = [];
  for (const r of rows) {
    const mem = db.all<{ user_id: string }>("SELECT user_id FROM conversation_participants WHERE conversation_id = ? AND user_id <> ? ORDER BY rowid", r.id, userId).map((x) => x.user_id);
    let who: Conversation["with"] = null; let members: Conversation["members"] = [];
    if (r.kind === "direct") {
      const o = mem[0]; if (!o || blocked.has(o)) continue;
      who = liteMap(db, [o]).get(o) ?? null; if (!who) continue;
    } else members = [...liteMap(db, mem.slice(0, 4)).values()];
    const last = db.get<{ body: string; created_at: string; sender_id: string; has_media: number }>(
      "SELECT m.body, m.created_at, m.sender_id, EXISTS(SELECT 1 FROM message_media mm WHERE mm.message_id = m.id) AS has_media FROM messages m WHERE m.conversation_id = ? AND m.seq > ? ORDER BY m.seq DESC LIMIT 1", r.id, r.hidden);
    const unread = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ? AND seq > ? AND seq > ? AND sender_id <> ?", r.id, r.last_read, r.hidden, userId)?.c ?? 0;
    if (!last && r.kind === "direct") continue; // empty or fully-deleted direct threads stay out of the list; a new group shows immediately
    out.push({ id: r.id, kind: r.kind, title: r.title, with: who, members, memberCount: mem.length + 1, myRole: r.role, unread,
      last: last ? { body: preview(last.body, !!last.has_media), at: last.created_at, fromMe: last.sender_id === userId } : null, updatedAt: last?.created_at ?? r.created_at });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export const unreadMessages = (db: Db, userId: string): number =>
  db.get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM messages m JOIN conversation_participants p ON p.conversation_id = m.conversation_id AND p.user_id = ?
      WHERE m.sender_id <> ? AND m.seq > p.last_read_seq AND m.seq > p.hidden_before_seq
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = m.sender_id) OR (b.blocker_id = m.sender_id AND b.blocked_id = ?))`, userId, userId, userId, userId)?.c ?? 0;

export function getConversation(db: Db, userId: string, convId: string): Conversation {
  assertParticipant(db, convId, userId);
  const c = listConversations(db, userId).find((x) => x.id === convId);
  if (c) return c;
  // A direct chat with no messages yet: build it directly so the thread page can open it.
  const p = assertParticipant(db, convId, userId); const o = p.others[0]; const who = o ? liteMap(db, [o]).get(o) ?? null : null;
  if (!who) throw notFound("Conversation not found.");
  return { id: convId, kind: "direct", title: null, with: who, members: [], memberCount: 2, myRole: p.role, unread: 0, last: null, updatedAt: nowIso() };
}

const zero = (): ChatReactions => ({ like: 0, fire: 0, mind: 0, bug: 0 });

function hydrate(db: Db, viewerId: string, convId: string, rows: { seq: number; id: string; sender_id: string; body: string; created_at: string; reply_to_id: string | null }[]): ChatMessage[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id); const ph = ids.map(() => "?").join(",");
  const people = liteMap(db, rows.map((r) => r.sender_id));
  const media = new Map(db.all<{ message_id: string; id: string; width: number; height: number }>(`SELECT mm.message_id, m.id, m.width, m.height FROM message_media mm JOIN post_media m ON m.id = mm.media_id WHERE mm.message_id IN (${ph}) AND m.removed_at IS NULL`, ...ids).map((m) => [m.message_id, m]));
  const counts = new Map<string, ChatReactions>(); const mine = new Map<string, ReactionKind>();
  for (const r of db.all<{ message_id: string; kind: ReactionKind; user_id: string }>(`SELECT message_id, kind, user_id FROM message_reactions WHERE message_id IN (${ph})`, ...ids)) {
    const c = counts.get(r.message_id) ?? zero(); c[r.kind]++; counts.set(r.message_id, c); if (r.user_id === viewerId) mine.set(r.message_id, r.kind);
  }
  const replyIds = [...new Set(rows.map((r) => r.reply_to_id).filter((x): x is string => !!x))];
  const replies = new Map<string, { id: string; sender_id: string; body: string; has_media: number }>();
  if (replyIds.length) for (const r of db.all<{ id: string; sender_id: string; body: string; has_media: number }>(`SELECT m.id, m.sender_id, m.body, EXISTS(SELECT 1 FROM message_media mm WHERE mm.message_id = m.id) AS has_media FROM messages m WHERE m.conversation_id = ? AND m.id IN (${replyIds.map(() => "?").join(",")})`, convId, ...replyIds)) replies.set(r.id, r);
  const names = liteMap(db, [...replies.values()].map((r) => r.sender_id));
  return rows.map((m) => {
    const rp = m.reply_to_id ? replies.get(m.reply_to_id) : undefined;
    const md = media.get(m.id);
    return {
      id: m.id, seq: m.seq, fromMe: m.sender_id === viewerId, body: m.body, at: m.created_at, sender: people.get(m.sender_id) ?? null,
      replyTo: rp ? { id: rp.id, body: rp.body.slice(0, 140), senderName: names.get(rp.sender_id)?.displayName ?? "Someone", hasImage: !!rp.has_media } : null,
      media: md ? { id: md.id, url: `/media/${md.id}`, width: md.width, height: md.height } : null,
      reactions: counts.get(m.id) ?? zero(), myReaction: mine.get(m.id) ?? null,
    };
  });
}

export function listMessages(db: Db, userId: string, convId: string, before: string | null, limit = 30): { items: ChatMessage[]; next: string | null; readSeqs: number[] } {
  const { hiddenBefore, others } = assertParticipant(db, convId, userId);
  const b = before === null ? Number.MAX_SAFE_INTEGER : Number(before);
  if (!Number.isInteger(b) || b < 0) throw badRequest("Invalid cursor.");
  const rows = db.all<{ seq: number; id: string; sender_id: string; body: string; created_at: string; reply_to_id: string | null }>(
    `SELECT seq, id, sender_id, body, created_at, reply_to_id FROM messages m WHERE conversation_id = ? AND seq < ? AND seq > ?
       AND NOT EXISTS (SELECT 1 FROM user_blocks k WHERE k.blocker_id = ? AND k.blocked_id = m.sender_id) ORDER BY seq DESC LIMIT ?`, convId, b, hiddenBefore, userId, limit + 1);
  const page = rows.slice(0, limit).reverse();
  const readSeqs = others.map((o) => db.get<{ last_read_seq: number }>("SELECT last_read_seq FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", convId, o)?.last_read_seq ?? 0);
  return { items: hydrate(db, userId, convId, page), next: rows.length > limit ? String(page[0]?.seq ?? 0) : null, readSeqs };
}

const sendSchema = z.object({ body: z.string().max(2000).optional(), replyTo: z.string().max(64).optional(), mediaId: z.string().max(64).optional() });

export function sendMessage(core: Core, authed: Authed, convId: string, input: unknown): ChatMessage {
  assertCanWrite(core, authed); flagOn(core);
  const parsed = sendSchema.safeParse(typeof input === "string" ? { body: input } : input);
  if (!parsed.success) throw badRequest("Message is too long (max 2000 characters).");
  const text = (parsed.data.body ?? "").trim();
  if (!text && !parsed.data.mediaId) throw badRequest("Message can't be empty.");
  const me = authed.user.id;
  const p = assertParticipant(core.db, convId, me);
  if (p.kind === "direct") {
    const other = p.others[0]!;
    const u = core.db.get<{ status: string }>("SELECT status FROM users WHERE id = ?", other);
    if (!u || u.status === "deleted") throw forbidden("You can't message this person.");
    if (isBlockedEitherWay(core.db, me, other)) throw forbidden("You can't message this person.");
  }
  core.limiter.enforce(`msg:${me}`, core.settings.get("rate_message_per_min"), MIN, "You're sending messages very quickly.");
  let replyTo: string | null = null;
  if (parsed.data.replyTo) {
    const r = core.db.get<{ id: string }>("SELECT id FROM messages WHERE id = ? AND conversation_id = ? AND seq > ?", parsed.data.replyTo, convId, p.hiddenBefore);
    if (!r) throw badRequest("The message you're replying to isn't available.");
    replyTo = r.id;
  }
  if (parsed.data.mediaId) {
    const m = core.db.get<{ id: string }>("SELECT id FROM post_media WHERE id = ? AND owner_id = ? AND post_id IS NULL AND purpose = 'post' AND removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM message_media WHERE media_id = post_media.id)", parsed.data.mediaId, me);
    if (!m) throw badRequest("That image isn't available. Upload it again.");
  }
  const id = newId(); const at = nowIso();
  const seq = core.db.tx(() => {
    const r = core.db.run("INSERT INTO messages(id, conversation_id, sender_id, body, created_at, reply_to_id) VALUES (?,?,?,?,?,?)", id, convId, me, text, at, replyTo);
    if (parsed.data.mediaId) core.db.run("INSERT INTO message_media(media_id, message_id) VALUES (?,?)", parsed.data.mediaId, id);
    return Number(r.lastInsertRowid);
  });
  const mine = hydrate(core.db, me, convId, [{ seq, id, sender_id: me, body: text, created_at: at, reply_to_id: replyTo }])[0]!;
  for (const o of p.others) {
    const theirs = hydrate(core.db, o, convId, [{ seq, id, sender_id: me, body: text, created_at: at, reply_to_id: replyTo }])[0]!;
    core.realtime.toUser(o, { type: "message", conversationId: convId, message: theirs, unread: unreadMessages(core.db, o) });
    core.push?.notifyMessage(o, authed.user.id, convId, text || "Photo");
  }
  maybeBotReply(core, convId, me, text);
  return mine;
}

/** One reaction per person per message; sending the same kind again, or null, removes it. */
export function reactToMessage(core: Core, authed: Authed, messageId: string, kind: unknown): { reactions: ChatReactions; myReaction: ReactionKind | null } {
  assertCanWrite(core, authed); flagOn(core);
  if (kind !== null && !KINDS.includes(kind as ReactionKind)) throw badRequest("Unknown reaction.");
  const me = authed.user.id;
  const m = core.db.get<{ conversation_id: string; seq: number }>("SELECT conversation_id, seq FROM messages WHERE id = ?", messageId);
  if (!m) throw notFound("Message not found.");
  const p = assertParticipant(core.db, m.conversation_id, me);
  if (m.seq <= p.hiddenBefore) throw notFound("Message not found.");
  core.limiter.enforce(`mreact:${me}`, 120, MIN, "You're reacting very quickly.");
  const cur = core.db.get<{ kind: ReactionKind }>("SELECT kind FROM message_reactions WHERE message_id = ? AND user_id = ?", messageId, me)?.kind ?? null;
  if (kind === null || kind === cur) core.db.run("DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?", messageId, me);
  else core.db.run("INSERT INTO message_reactions(message_id, user_id, kind, created_at) VALUES (?,?,?,?) ON CONFLICT(message_id, user_id) DO UPDATE SET kind = excluded.kind, created_at = excluded.created_at", messageId, me, kind as string, nowIso());
  const reactions = zero();
  for (const r of core.db.all<{ kind: ReactionKind; c: number }>("SELECT kind, COUNT(*) AS c FROM message_reactions WHERE message_id = ? GROUP BY kind", messageId)) reactions[r.kind] = r.c;
  for (const o of p.others) core.realtime.toUser(o, { type: "reaction", conversationId: m.conversation_id, messageId, reactions });
  return { reactions, myReaction: kind === null || kind === cur ? null : (kind as ReactionKind) };
}

export function markRead(core: Core, userId: string, convId: string): void {
  const p = assertParticipant(core.db, convId, userId);
  const max = maxSeq(core.db, convId);
  core.db.run("UPDATE conversation_participants SET last_read_seq = MAX(last_read_seq, ?) WHERE conversation_id = ? AND user_id = ?", max, convId, userId);
  for (const o of p.others) core.realtime.toUser(o, { type: "read", conversationId: convId, seq: max });
}

/** "Delete conversation" hides history for this participant only. Others keep their copy. In a group, use "leave" to stop receiving messages. */
export function hideConversation(db: Db, userId: string, convId: string): void {
  assertParticipant(db, convId, userId);
  const max = db.get<{ m: number | null }>("SELECT MAX(seq) AS m FROM messages WHERE conversation_id = ?", convId)?.m ?? 0;
  db.run("UPDATE conversation_participants SET hidden_before_seq = ?, last_read_seq = MAX(last_read_seq, ?) WHERE conversation_id = ? AND user_id = ?", max, max, convId, userId);
}

export const typingSchema = z.object({ conversationId: z.string().max(64) });
