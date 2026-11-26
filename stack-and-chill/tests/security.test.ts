/** Regression tests for findings from the independent security review (docs/SECURITY_REVIEW.md). Each failed before its fix. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdirSync } from "node:fs";
import { boot, signup, PW, type Harness, type TestClient } from "./helpers";
import { promoteToSuperAdmin } from "../server/services/bootstrap";
import { newId, nowIso } from "../server/lib/util";

let h: Harness;
before(async () => { h = await boot(); });
after(async () => { await h.close(); });

/** Test-only: give an account an admin role directly in the DB (the product has no such backdoor), then step up. */
async function adminWith(name: string, role: string) {
  const u = await signup(h, name);
  const now = nowIso();
  h.app.core.db.run("INSERT INTO admin_profiles(user_id, status, description, created_by, created_at) VALUES (?, 'active', 'test', 'test', ?)", u.id, now);
  h.app.core.db.run("INSERT INTO admin_role_assignments(id, user_id, role_id, granted_by, granted_at) VALUES (?,?,?,?,?)", newId(), u.id, role, "test", now);
  assert.equal((await u.c.post("/api/admin/elevate", { password: PW })).status, 200);
  return u;
}
const superAdmin = async (name: string) => { const u = await signup(h, name); promoteToSuperAdmin(h.app.core, u.email, { force: true }); await u.c.post("/api/admin/elevate", { password: PW }); return u; };

describe("admin scope (F1, F2, F3)", () => {
  test("F1: community moderators cannot read or decide appeals", async () => {
    const sa = await superAdmin("zed_sa1"); const cm = await adminWith("zed_cm1", "community_moderator"); const v = await signup(h, "zed_vic1");
    assert.equal((await sa.c.post(`/api/admin/users/${v.id}/moderate`, { action: "suspend", reason: "test suspension" })).status, 200);
    const li = await v.c.post("/api/auth/login", { email: v.email, password: PW }); assert.equal(li.status, 200, li.text); await v.c.refreshCsrf();
    const me = await v.c.get("/api/me/moderation"); assert.equal(me.status, 200, me.text); const actionId = me.json[0].id;
    assert.equal((await v.c.post("/api/appeals", { actionId, message: "please review this decision" })).status, 200);
    assert.equal((await cm.c.get("/api/admin/appeals")).status, 403);
    const list = (await sa.c.get("/api/admin/appeals")).json; assert.equal(list.length, 1);
    assert.equal((await cm.c.post(`/api/admin/appeals/${list[0].id}/decide`, { decision: "overturned", note: "not allowed" })).status, 403);
    assert.equal(h.app.core.db.get<{ status: string }>("SELECT status FROM users WHERE id = ?", v.id)?.status, "suspended");
  });
  test("F2: content.remove cannot delete communities and is scoped for community moderators", async () => {
    const owner = await signup(h, "zed_own2");
    const com = await owner.c.post("/api/communities", { name: "Scope Test", description: "x", visibility: "public" }); assert.equal(com.status, 200, com.text);
    const post = (await owner.c.post("/api/posts", { kind: "text", body: "a platform-wide post" })).json;
    const cm = await adminWith("zed_cm2", "community_moderator");
    assert.ok((await cm.c.post(`/api/admin/content/community/${com.json.id}/remove`, { reason: "just because" })).status >= 400);
    assert.equal(h.app.core.db.get<{ status: string }>("SELECT status FROM communities WHERE id = ?", com.json.id)?.status, "active");
    assert.equal((await cm.c.post(`/api/admin/content/post/${post.id}/remove`, { reason: "out of scope" })).status, 403);
  });
  test("F3: an invitation cannot be used to demote or replace the last super admin", async () => {
    h.app.core.db.run("UPDATE admin_profiles SET status = 'disabled'");
    const sa = await superAdmin("zed_sa3");
    const inv = await sa.c.post("/api/admin/invitations", { email: sa.email, role: "analytics_viewer", description: "self" });
    if (inv.status === 200) {
      const mail = h.app.core.mailer.readOutbox(50).find((m) => m.to === sa.email && m.kind === "invite");
      const token = /token=([\w-]+)/.exec(mail?.text ?? "")?.[1];
      await sa.c.post("/api/admin/invitations/accept", { token });
    }
    const supers = h.app.core.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM admin_role_assignments a JOIN admin_profiles p ON p.user_id = a.user_id WHERE a.role_id='super_admin' AND a.revoked_at IS NULL AND p.status='active'")?.c;
    assert.equal(supers, 1);
  });
});

describe("network and sessions (F4, F5, F6)", () => {
  test("F4: only the proxy-appended (rightmost) X-Forwarded-For entry is trusted", async () => {
    let limited = 0;
    for (let i = 0; i < 14; i++) {
      const c = h.client(); c.ip = `9.9.${i}.1, 10.77.0.1`; // attacker rotates the left entry; the proxy appended 10.77.0.1
      const r = await c.post("/api/auth/register", { email: `xff${i}@example.com`, password: PW });
      if (r.status === 429) limited++;
    }
    assert.ok(limited >= 3, `expected rate limiting, got ${limited}`);
  });
  test("F5: open WebSockets close when their session is revoked", async () => {
    const a = await signup(h, "ws_user");
    const WS = createRequire(import.meta.url)("ws");
    const cookie = [...a.c.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const sock = new WS(h.base.replace("http", "ws") + "/ws", { headers: { origin: h.base, cookie } });
    await new Promise<void>((ok, bad) => { sock.on("open", () => ok()); sock.on("error", bad); });
    const closed = new Promise<boolean>((ok) => { sock.on("close", () => ok(true)); setTimeout(() => ok(false), 1500); });
    // Change the password from a second session of the same account.
    const b = h.client(); assert.equal((await b.post("/api/auth/login", { email: a.email, password: PW })).status, 200); await b.refreshCsrf();
    assert.equal((await b.post("/api/auth/change-password", { current: PW, next: "another long passphrase 42 ok" })).status, 200);
    assert.equal(await closed, true, "socket should be closed after the password change");
  });
  test("F6: password sign-in is refused until the e-mail is verified", async () => {
    const c = h.client();
    await c.post("/api/auth/register", { email: "unver@example.com", password: PW });
    const r = await c.post("/api/auth/login", { email: "unver@example.com", password: PW });
    assert.ok(r.status === 403 || r.status === 401);
    assert.equal(c.cookies.size, 0);
  });
});

describe("content exposure (F8, F9, F10)", () => {
  test("F8: media of a followers-only post is not served to strangers", async () => {
    const a = await signup(h, "media_a"); const s = await signup(h, "media_s");
    // 1x1 PNG
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const up = await a.c.req("POST", "/api/uploads?alt=pixel", undefined, { raw: png, headers: { "content-type": "image/png" } }); assert.equal(up.status, 200, up.text);
    const p = await a.c.post("/api/posts", { kind: "text", body: "followers only with image", visibility: "followers", mediaIds: [up.json.id] }); assert.equal(p.status, 200, p.text);
    assert.equal((await a.c.get(up.json.url)).status, 200);
    assert.equal((await h.client().get(up.json.url)).status, 404);
    assert.equal((await s.c.get(up.json.url)).status, 404);
  });
  test("F9: admin chunks stay private even when percent-encoded", async () => {
    const dir = new URL("../public/chunks/", import.meta.url); const f = readdirSync(dir).find((x) => x.startsWith("admin-"));
    if (!f) return;
    const enc = "/chunks/%61" + f.slice(1);
    assert.equal((await h.client().get(enc)).status, 404);
    assert.equal((await h.client().get("/chunks/" + f)).status, 404);
  });
  test("F10: payloads that don't match the post kind are rejected", async () => {
    const a = await signup(h, "kind_user");
    const r = await a.c.post("/api/posts", { kind: "text", body: "hi there", link: { url: "javascript:alert(1)", title: "x" } });
    if (r.status === 200) assert.equal(r.json.link, undefined);
    else assert.equal(r.status, 400);
  });
});
void (null as unknown as TestClient);

describe("lockout scoping (F7)", () => {
  test("F7: failed logins from another IP don't lock the owner out", async () => {
    const v = await signup(h, "zed_lock7");
    for (let i = 0; i < 12; i++) { const a = h.client(); a.ip = `7.7.7.${i}`; await a.post("/api/auth/login", { email: v.email, password: "wrong-password-1" }); }
    const own = h.client(); own.ip = "8.8.8.8";
    assert.equal((await own.post("/api/auth/login", { email: v.email, password: PW })).status, 200);
  });
});

describe("admin route gating", () => {
  test("metrics list is not reachable by non-admins", async () => {
    const u = await signup(h, "zed_plain9");
    assert.equal((await u.c.get("/api/admin/metrics")).status, 404);
    assert.equal((await h.client().get("/api/admin/metrics")).status, 401);
  });
});

describe("report brigading (sybil guard)", () => {
  test("reports from brand-new accounts don't auto-hide a post", async () => {
    h.app.core.settings.set("reports_auto_hide_threshold", 2, null);
    const a = await signup(h, "zed_tgt11"); const post = (await a.c.post("/api/posts", { kind: "text", body: "a perfectly fine post" })).json;
    for (const n of ["zed_rp11", "zed_rp12", "zed_rp13"]) { const r = await signup(h, n); assert.equal((await r.c.post("/api/reports", { targetType: "post", targetId: post.id, reason: "spam", details: "x" })).status, 200); }
    assert.equal(h.app.core.db.get<{ removed_at: string | null }>("SELECT removed_at FROM posts WHERE id = ?", post.id)?.removed_at, null);
    h.app.core.settings.set("reports_auto_hide_threshold", 0, null);
  });
});

describe("closing review items", () => {
  test("community post removal is written to the hash-chained audit log", async () => {
    const owner = await signup(h, "zed_cown1"); const m = await signup(h, "zed_cmem1");
    const com = (await owner.c.post("/api/communities", { name: "Audit Com", description: "x", visibility: "public" })).json;
    assert.equal((await m.c.put(`/api/communities/${com.slug}/membership`, {})).status, 200);
    const post = await m.c.post("/api/posts", { kind: "text", body: "to be removed by mod", community: com.slug }); assert.equal(post.status, 200, post.text);
    const rm = await owner.c.post(`/api/communities/${com.slug}/posts/${post.json.id}/remove`, { reason: "off topic" }); assert.equal(rm.status, 200, rm.text);
    assert.ok(h.app.core.db.get("SELECT 1 AS x FROM admin_audit_events WHERE action = 'community.post_remove' AND target_id = ?", post.json.id));
    assert.equal(h.app.core.audit.verifyChain().ok, true);
  });
  test("branding uploads are refused on the public upload route and for non-admins", async () => {
    const u = await signup(h, "zed_brand1");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const viaPublic = await u.c.req("POST", "/api/uploads?purpose=branding&alt=x", undefined, { raw: png, headers: { "content-type": "image/png" } });
    assert.equal(h.app.core.db.get<{ purpose: string }>("SELECT purpose FROM post_media WHERE id = ?", viaPublic.json?.id)?.purpose ?? "post", "post");
    const viaAdmin = await u.c.req("POST", "/api/admin/branding?alt=x", undefined, { raw: png, headers: { "content-type": "image/png" } });
    assert.equal(viaAdmin.status, 404);
  });
});
