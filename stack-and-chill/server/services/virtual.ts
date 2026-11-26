/**
 * Simulated ("virtual") accounts for demos and testing. Rules that keep this honest and safe:
 *  - They have no e-mail and no password, so no one can sign in as them; they act only when an admin drives them here.
 *  - Everything they do is publicly labelled "Simulated" (the flag travels with the public user DTO).
 *  - They interact ONLY with each other. Following, commenting, reacting and messaging a real person is refused, so
 *    admins can neither fake engagement on real users' content nor read or write real users' private messages.
 *  - Every operation goes through the same services real users use (validation, rate limits, visibility), and is audited.
 */
import { z } from "zod";
import type { Core, Client } from "../core";
import type { Actor } from "../security/rbac";
import { requirePermission } from "../security/rbac";
import { badRequest, forbidden, newId, nowIso } from "../lib/util";
import { randomAvatar } from "../../src/lib/avatarParts";
import type { Authed } from "./auth";
import { saveAvatar, createDefaultAvatar } from "./avatar";
import { claimTechName, setFollow, techNameAvailability, updateProfile, refreshIndex } from "./users";
import { createPost, addComment, react } from "./posts";
import { createGroup, openConversation, sendMessage } from "./messages";
import { eraseUser } from "./accounts";

interface Ctx { core: Core; actor: Actor; client: Client }
export const MAX_BATCH = 5; export const MAX_VIRTUAL = 5;
const audit = (c: Ctx, action: string, id: string | null, detail: Record<string, unknown>) =>
  c.core.audit.record({ actorId: c.actor.userId, actorLabel: `admin:${c.actor.userId.slice(0, 8)}`, action, ...(id ? { targetType: "user", targetId: id } : {}), detail, ip: c.client.ip });

const ADJ = ["swift", "quiet", "lucky", "brave", "clever", "rusty", "cosmic", "amber", "pixel", "turbo", "mellow", "nimble", "stellar", "gentle", "cyber", "sunny"];
const NOUN = ["otter", "falcon", "kernel", "compiler", "panda", "socket", "lynx", "binary", "badger", "thread", "mango", "cache", "fox", "daemon", "koala", "vector"];
const BIOS = ["Synthetic test account. Loves tidy diffs.", "Simulated profile for demos. Coffee, then code.", "Test persona. Here to try the platform.", "Simulated account. Ships small, often."];
const SKILLS = ["TypeScript", "Rust", "Go", "Python", "React", "Postgres", "Kubernetes", "SQL", "Swift", "Kotlin"];
const POSTS = ["Just wrapped a tiny refactor and the diff is almost all deletions. Best feeling.", "Hot take: naming things is still the hardest problem, and tests are the second.", "Anyone else keep a scratch file open 'just for today' for three weeks?", "Shipped a small feature behind a flag today. Boring release = good release.", "Reminder to take a break from the screen. The bug will still be there.", "Reading about CRDTs again. Every time I think I get it, I don't."];
const COMMENTS = ["Same here, honestly.", "This is the way.", "Great point, I hadn't thought about it like that.", "Saving this for later.", "Ha, felt that.", "Nice one!"];
const CHAT = ["Hey! How's the project going?", "Pretty good, just fixing a flaky test.", "Classic. Want a second pair of eyes?", "Sure, I'll push the branch in a bit.", "Sounds good. Ping me.", "Will do 👍"];
const pick = <T,>(a: readonly T[], i: number): T => a[i % a.length] as T;
const rnd = (n: number) => Math.floor(Math.random() * n);

function authedFor(core: Core, id: string): Authed {
  const r = core.db.get<{ id: string; tech_name: string | null; status: "active" | "restricted" | "suspended" | "deleted"; restricted_until: string | null; verified: number }>("SELECT id, tech_name, status, restricted_until, verified FROM users WHERE id = ? AND is_virtual = 1", id);
  if (!r || r.status === "deleted") throw badRequest("That isn't a simulated account.");
  return { user: { id: r.id, email: null, emailVerified: true, techName: r.tech_name, status: r.status, restrictedUntil: r.restricted_until, verified: r.verified === 1, onboardingStep: 8, onboardingDone: true }, session: { id: "virtual", csrf: "", elevatedAt: null, createdAt: nowIso() } };
}
function assertAllVirtual(core: Core, ids: string[]) {
  const uniq = [...new Set(ids)];
  const n = core.db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM users WHERE is_virtual = 1 AND status <> 'deleted' AND id IN (${uniq.map(() => "?").join(",")})`, ...uniq)?.c ?? 0;
  if (n !== uniq.length) throw forbidden("Simulated accounts can only interact with other simulated accounts.");
}

export function listVirtual(c: Ctx) {
  requirePermission(c.actor, "users.virtual");
  return c.core.db.all<{ id: string; tech_name: string | null; display_name: string | null; created_at: string; posts: number }>(
    `SELECT u.id, u.tech_name, p.display_name, u.created_at, (SELECT COUNT(*) FROM posts x WHERE x.author_id = u.id AND x.removed_at IS NULL) AS posts
       FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.is_virtual = 1 AND u.status <> 'deleted' ORDER BY u.created_at DESC LIMIT 200`)
    .map((r) => ({ id: r.id, techName: r.tech_name, displayName: r.display_name || r.tech_name, created: r.created_at, posts: r.posts }));
}

const createSchema = z.object({ count: z.number().int().min(1).max(MAX_BATCH) });
export function createVirtual(c: Ctx, input: unknown) {
  requirePermission(c.actor, "users.virtual");
  const p = createSchema.safeParse(input); if (!p.success) throw badRequest(`Choose between 1 and ${MAX_BATCH} accounts.`);
  const db = c.core.db;
  const have = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE is_virtual = 1 AND status <> 'deleted'")?.c ?? 0;
  if (have + p.data.count > MAX_VIRTUAL) throw badRequest(`At most ${MAX_VIRTUAL} simulated accounts can exist at once.`);
  const made: { id: string; techName: string }[] = [];
  for (let i = 0; i < p.data.count; i++) {
    let name = "";
    for (let t = 0; t < 60 && !name; t++) { const cand = `${pick(ADJ, rnd(99))}_${pick(NOUN, rnd(99))}${10 + rnd(90)}`; if (techNameAvailability(c.core, null, cand).ok) name = cand; }
    if (!name) throw badRequest("Couldn't find free names right now. Try a smaller batch.");
    const id = newId(); const now = nowIso();
    db.tx(() => {
      db.run("INSERT INTO users(id, email, password_hash, created_at, is_virtual, virtual_created_by) VALUES (?,NULL,NULL,?,1,?)", id, now, c.actor.userId);
      db.run("INSERT INTO profiles(user_id, updated_at) VALUES (?,?)", id, now);
      createDefaultAvatar(db, id);
      claimTechName(c.core, id, name);
      saveAvatar(db, id, randomAvatar());
      updateProfile(c.core, id, { displayName: name.split("_").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ").replace(/\d+$/, ""), bio: pick(BIOS, rnd(9)), skills: [pick(SKILLS, rnd(99)), pick(SKILLS, rnd(99))].filter((v, k, a) => a.indexOf(v) === k) });
      db.run("UPDATE users SET onboarding_step = 8, onboarding_done_at = ? WHERE id = ?", now, id);
      refreshIndex(c.core, id);
    });
    made.push({ id, techName: name });
  }
  audit(c, "virtual.create", null, { count: made.length, ids: made.map((m) => m.id) });
  return made;
}

export function deleteVirtual(c: Ctx, id: string) {
  requirePermission(c.actor, "users.virtual");
  assertAllVirtual(c.core, [id]);
  eraseUser(c.core, id, c.actor.userId);
  audit(c, "virtual.delete", id, {});
  return { ok: true };
}

const actSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("follow"), as: z.string().max(64), target: z.string().max(64), on: z.boolean().default(true) }),
  z.object({ action: z.literal("post"), as: z.string().max(64), body: z.string().trim().min(1).max(2000) }),
  z.object({ action: z.literal("comment"), as: z.string().max(64), postId: z.string().max(64), body: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal("react"), as: z.string().max(64), postId: z.string().max(64), kind: z.enum(["like", "fire", "mind", "bug"]) }),
  z.object({ action: z.literal("message"), as: z.string().max(64), to: z.array(z.string().max(64)).min(1).max(24), title: z.string().trim().max(60).optional(), body: z.string().trim().min(1).max(2000) }),
]);

export function act(c: Ctx, input: unknown): { ok: true; id?: string } {
  requirePermission(c.actor, "users.virtual");
  const p = actSchema.safeParse(input); if (!p.success) throw badRequest("That action isn't valid.");
  const d = p.data; const core = c.core;
  core.limiter.enforce(`virt:${c.actor.userId}`, 300, 60 * 60_000, "Slow down: too many simulated actions this hour.");
  const me = authedFor(core, d.as);
  let id: string | undefined;
  if (d.action === "follow") { assertAllVirtual(core, [d.target]); setFollow(core, me.user.id, d.target, d.on); }
  else if (d.action === "post") { id = createPost(core, me, { kind: "text", body: d.body }).id; }
  else if (d.action === "comment" || d.action === "react") {
    const author = core.db.get<{ author_id: string }>("SELECT author_id FROM posts WHERE id = ?", d.postId);
    if (!author) throw badRequest("Post not found.");
    assertAllVirtual(core, [author.author_id]);
    if (d.action === "comment") id = addComment(core, me, d.postId, d.body, null).id; else react(core, me, d.postId, d.kind);
  } else {
    assertAllVirtual(core, d.to);
    const conv = d.to.length === 1 && !d.title ? openConversation(core, me, d.to[0]) : createGroup(core, me, { title: d.title || "Group chat", memberIds: d.to });
    sendMessage(core, me, conv.id, { body: d.body }); id = conv.id;
  }
  audit(c, "virtual.act", d.as, { action: d.action, ...(id ? { ref: id } : {}) });
  return { ok: true, ...(id ? { id } : {}) };
}

/** Runs a scripted burst of activity among the chosen accounts using the real services. Content is generic filler. */
export function simulate(c: Ctx, input: unknown) {
  requirePermission(c.actor, "users.virtual");
  const p = z.object({ ids: z.array(z.string().max(64)).min(2).max(MAX_BATCH) }).safeParse(input);
  if (!p.success) throw badRequest(`Choose between 2 and ${MAX_BATCH} simulated accounts.`);
  const ids = [...new Set(p.data.ids)]; if (ids.length < 2) throw badRequest("Choose at least two different accounts.");
  assertAllVirtual(c.core, ids);
  const core = c.core; const out = { follows: 0, posts: 0, comments: 0, reactions: 0, messages: 0, groups: 0 };
  const as = ids.map((id) => authedFor(core, id));
  const tryIt = (f: () => void, k: keyof typeof out) => { try { f(); out[k]++; } catch { /* a rate limit or duplicate-post rule is fine: skip it */ } };
  as.forEach((a, i) => { for (let k = 1; k <= Math.min(2, ids.length - 1); k++) tryIt(() => setFollow(core, a.user.id, ids[(i + k) % ids.length]!, true), "follows"); });
  const posted: { id: string; by: number }[] = [];
  as.forEach((a, i) => tryIt(() => { posted.push({ id: createPost(core, a, { kind: "text", body: `${pick(POSTS, rnd(99))} (simulated)` }).id, by: i }); }, "posts"));
  as.forEach((a, i) => { const t = posted.find((x) => x.by !== i); if (!t) return; tryIt(() => { addComment(core, a, t.id, pick(COMMENTS, rnd(99)), null); }, "comments"); tryIt(() => { react(core, a, t.id, pick(["like", "fire", "mind", "bug"] as const, rnd(99))); }, "reactions"); });
  for (let i = 0; i + 1 < as.length; i += 2) tryIt(() => { const cv = openConversation(core, as[i]!, ids[i + 1]); for (let m = 0; m < 4; m++) { sendMessage(core, as[m % 2 === 0 ? i : i + 1]!, cv.id, { body: pick(CHAT, m + rnd(2)) }); out.messages++; } }, "groups");
  if (ids.length >= 3) tryIt(() => { const g = createGroup(core, as[0]!, { title: "Simulated crew", memberIds: ids.slice(1) }); for (let m = 0; m < Math.min(5, as.length); m++) { sendMessage(core, as[m]!, g.id, { body: pick(CHAT, m + 1) }); out.messages++; } }, "groups");
  audit(c, "virtual.simulate", null, { accounts: ids.length, ...out });
  return out;
}
