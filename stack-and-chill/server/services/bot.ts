/**
 * The community bot: ONE clearly labelled automated account ("Bot" badge, bio says it is not a person).
 * Unlike simulated accounts it may talk to real users, but only because it is honest about what it is:
 *  - it only ever REPLIES when a real person messages it first (it never starts conversations or follows anyone),
 *  - its replies are fixed, helpful texts (no pretending to be human, no scraping or reading anyone else's messages),
 *  - an admin can publish announcements from it, and every such post is audited.
 */
import type { Core, Client } from "../core";
import type { Actor } from "../security/rbac";
import { requirePermission } from "../security/rbac";
import { badRequest, conflict, newId, nowIso } from "../lib/util";
import { randomAvatar } from "../../src/lib/avatarParts";
import type { Authed } from "./auth";
import { saveAvatar, createDefaultAvatar } from "./avatar";
import { refreshIndex, updateProfile } from "./users";
import { createPost } from "./posts";
import { sendMessage } from "./messages";

interface Ctx { core: Core; actor: Actor; client: Client }
export const BOT_NAME = "stackchill_bot";

export function botId(core: Core): string | null { return core.db.get<{ id: string }>("SELECT id FROM users WHERE is_bot = 1 AND status <> 'deleted'")?.id ?? null; }
function botAuthed(_core: Core, id: string): Authed {
  return { user: { id, email: null, emailVerified: true, techName: BOT_NAME, status: "active", restrictedUntil: null, verified: true, onboardingStep: 8, onboardingDone: true }, session: { id: "bot", csrf: "", elevatedAt: null, createdAt: nowIso() } };
}

export function createBot(c: Ctx): { id: string } {
  requirePermission(c.actor, "users.virtual");
  const db = c.core.db;
  if (botId(c.core)) throw conflict("The community bot already exists.");
  const id = newId(); const now = nowIso();
  db.tx(() => {
    db.run("INSERT INTO users(id, email, password_hash, created_at, is_bot, verified) VALUES (?,NULL,NULL,?,1,1)", id, now);
    db.run("INSERT INTO profiles(user_id, updated_at) VALUES (?,?)", id, now);
    createDefaultAvatar(db, id);
    db.run("UPDATE users SET tech_name = ?, tech_name_norm = ?, tech_name_skel = ?, onboarding_step = 8, onboarding_done_at = ? WHERE id = ?", BOT_NAME, BOT_NAME, BOT_NAME.replace(/_/g, ""), now, id);
    saveAvatar(db, id, randomAvatar());
    updateProfile(c.core, id, { displayName: "Community Bot", bio: "I'm an automated assistant, not a person. Message me “help” to see what I can do.", skills: [] });
    refreshIndex(c.core, id);
  });
  c.core.audit.record({ actorId: c.actor.userId, actorLabel: `admin:${c.actor.userId.slice(0, 8)}`, action: "bot.create", targetType: "user", targetId: id, detail: {}, ip: c.client.ip });
  return { id };
}

export function botPost(c: Ctx, body: unknown) {
  requirePermission(c.actor, "users.virtual");
  const text = typeof body === "string" ? body.trim() : "";
  if (!text || text.length > 2000) throw badRequest("Write an announcement of up to 2000 characters.");
  const id = botId(c.core); if (!id) throw badRequest("Create the community bot first.");
  const post = createPost(c.core, botAuthed(c.core, id), { kind: "text", body: text });
  c.core.audit.record({ actorId: c.actor.userId, actorLabel: `admin:${c.actor.userId.slice(0, 8)}`, action: "bot.post", targetType: "post", targetId: post.id, detail: {}, ip: c.client.ip });
  return { id: post.id };
}

const HELP = "Hi! I'm the community bot, an automated assistant (not a person). Message me one of these words:\n• help: this list\n• rules: community rules\n• tips: getting the most out of the app\n• safety: how to stay safe and report problems\nA human moderator can't see this chat; I only reply to what you send me.";
const REPLIES: [RegExp, string][] = [
  [/\b(rules?|guidelines?)\b/i, "Be kind, keep code and discussion on topic, no harassment, no spam, no sharing other people's private information. Posts and people can be reported from the “…” menu."],
  [/\b(tips?|how|start|features?)\b/i, "Tips: pick a Tech Name and build your avatar (or upload a photo), share a code snippet or project, join a community, and turn on notifications in Settings → This device."],
  [/\b(safety|safe|report|abuse|block)\b/i, "Use the “…” menu on any post, message or profile to report or block. Never share your password or codes with anyone. Staff will never ask for them."],
  [/\b(help|hi|hello|hey|menu)\b/i, HELP],
];
export function botReplyText(text: string): string { for (const [re, out] of REPLIES) if (re.test(text)) return out; return HELP; }

/** Called after a real person sends a message. Replies only in a one-to-one chat with the bot, and only to a human sender. */
export function maybeBotReply(core: Core, convId: string, senderId: string, text: string) {
  const id = botId(core); if (!id || senderId === id) return;
  const conv = core.db.get<{ kind: string }>("SELECT kind FROM conversations WHERE id = ?", convId);
  const inIt = core.db.get("SELECT 1 AS x FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", convId, id);
  const n = core.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM conversation_participants WHERE conversation_id = ?", convId)?.c ?? 0;
  if (!inIt || conv?.kind === "group" || n !== 2) return;
  const sender = core.db.get<{ is_virtual: number; is_bot: number }>("SELECT is_virtual, is_bot FROM users WHERE id = ?", senderId);
  if (!sender || sender.is_virtual || sender.is_bot) return;
  setTimeout(() => { try { sendMessage(core, botAuthed(core, id), convId, { body: botReplyText(text) }); } catch { /* rate limited or conversation gone: stay quiet */ } }, 600);
}
