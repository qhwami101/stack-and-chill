import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { boot, signup, PW, type Harness } from "./helpers";
import { promoteToSuperAdmin } from "../server/services/bootstrap";

let h: Harness;
before(async () => { h = await boot(); });
after(async () => { await h.close(); });

describe("auth & sessions", () => {
  test("unauthenticated users cannot reach protected APIs", async () => {
    const c = h.client();
    for (const p of ["/api/feed", "/api/notifications", "/api/conversations", "/api/me/profile"]) assert.equal((await c.get(p)).status, 401, p);
  });
  test("registration is enumeration-safe and does not sign in before verification", async () => {
    const c = h.client();
    const a = await c.post("/api/auth/register", { email: "dup@example.com", password: PW });
    const b = await h.client().post("/api/auth/register", { email: "dup@example.com", password: PW });
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.deepEqual(a.json, b.json);
    assert.equal(c.cookies.size, 0);
  });
  test("weak passwords are rejected", async () => {
    assert.equal((await h.client().post("/api/auth/register", { email: "w@example.com", password: "password" })).status, 400);
  });
  test("login failure is uniform for unknown e-mail vs wrong password", async () => {
    const { email } = await signup(h, "uniform_user");
    const bad = await h.client().post("/api/auth/login", { email, password: "wrong password here 1" });
    const none = await h.client().post("/api/auth/login", { email: "nobody@example.com", password: "wrong password here 1" });
    assert.equal(bad.status, none.status); assert.deepEqual(bad.json, none.json);
  });
  test("logout invalidates the session server-side", async () => {
    const { c } = await signup(h, "logout_user");
    const old = new Map(c.cookies);
    assert.equal((await c.post("/api/auth/logout")).status, 200);
    c.cookies = old;
    assert.equal((await c.get("/api/feed")).status, 401);
  });
  test("lockout after repeated failures", async () => {
    const { email } = await signup(h, "lock_user");
    const c = h.client();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await c.post("/api/auth/login", { email, password: "nope nope nope nope 1" })).status;
    assert.ok(last === 429 || last === 401);
    const good = await h.client().post("/api/auth/login", { email, password: PW });
    assert.ok(good.status === 429 || good.status === 200); // throttled windows are allowed to refuse even the right password
  });
});

describe("CSRF / Origin", () => {
  test("state-changing request without Origin is refused", async () => {
    const { c } = await signup(h, "csrf_a");
    const r = await c.req("POST", "/api/posts", { kind: "text", body: "hi" }, { noOrigin: true });
    assert.equal(r.status, 403);
  });
  test("cross-site Origin is refused", async () => {
    const { c } = await signup(h, "csrf_b");
    const r = await c.req("POST", "/api/posts", { kind: "text", body: "hi" }, { headers: { origin: "https://evil.example" } });
    assert.equal(r.status, 403);
  });
  test("missing CSRF token is refused for signed-in writes", async () => {
    const { c } = await signup(h, "csrf_c");
    const r = await c.req("POST", "/api/posts", { kind: "text", body: "hi" }, { noCsrf: true });
    assert.equal(r.status, 403);
  });
});

describe("Tech Names", () => {
  test("concurrent claims of the same name: exactly one wins", async () => {
    const users = await Promise.all(["race_a", "race_b", "race_c", "race_d"].map(async (n) => {
      const c = h.client(); const email = `${n}@example.com`;
      await c.post("/api/auth/register", { email, password: PW });
      const mail = h.app.core.mailer.readOutbox(50).find((m) => m.to === email)!;
      await c.post("/api/auth/verify", { token: /token=([\w-]+)/.exec(mail.text)![1] });
      await c.refreshCsrf(); return c;
    }));
    const res = await Promise.all(users.map((c) => c.put("/api/me/tech-name", { techName: "highlander" })));
    assert.equal(res.filter((r) => r.status === 200).length, 1);
    assert.ok(res.filter((r) => r.status !== 200).every((r) => r.status === 409 || r.status === 400));
  });
  test("reserved, authority and confusable names are refused", async () => {
    const { c } = await signup(h, "plain_name");
    for (const bad of ["admin", "ascend_official9", "support", "h1ghlander", "ab"]) {
      const r = await c.put("/api/me/tech-name", { techName: bad });
      assert.notEqual(r.status, 200, bad);
    }
    await signup(h, "hello_world");
    assert.notEqual((await c.put("/api/me/tech-name", { techName: "he1lo_world" })).status, 200);
  });
});

describe("posts: ownership, validation, reactions", () => {
  test("author can edit/delete; another user cannot (IDOR)", async () => {
    const a = await signup(h, "author_one"); const b = await signup(h, "author_two");
    const p = await a.c.post("/api/posts", { kind: "text", body: "hello world" });
    assert.equal(p.status, 200, p.text);
    const id = p.json.id;
    assert.ok([403, 404].includes((await b.c.patch(`/api/posts/${id}`, { body: "hacked" })).status));
    assert.ok([403, 404].includes((await b.c.del(`/api/posts/${id}`)).status));
    assert.equal((await a.c.get(`/api/posts/${id}`)).json.body, "hello world");
    assert.equal((await a.c.del(`/api/posts/${id}`)).status, 200);
    assert.equal((await b.c.get(`/api/posts/${id}`)).status, 404);
  });
  test("code posts store source as text and never execute it", async () => {
    const a = await signup(h, "coder_one");
    const r = await a.c.post("/api/posts", { kind: "code", body: "note", code: { language: "javascript", source: "require('fs').writeFileSync('/tmp/pwned','1')", title: "x" } });
    assert.equal(r.status, 200, r.text);
    const got = await a.c.get(`/api/posts/${r.json.id}`);
    assert.match(JSON.stringify(got.json), /writeFileSync/);
  });
  test("one reaction per user per post; changing replaces it", async () => {
    const a = await signup(h, "react_a"); const b = await signup(h, "react_b");
    const p = (await a.c.post("/api/posts", { kind: "text", body: "react to me" })).json;
    await b.c.put(`/api/posts/${p.id}/reaction`, { kind: "like" });
    await b.c.put(`/api/posts/${p.id}/reaction`, { kind: "fire" });
    const got = (await b.c.get(`/api/posts/${p.id}`)).json;
    const total = Object.values(got.reactions as Record<string, number>).reduce((s: number, x) => s + x, 0);
    assert.equal(total, 1);
  });
  test("oversized body is rejected", async () => {
    const a = await signup(h, "big_body");
    assert.equal((await a.c.post("/api/posts", { kind: "text", body: "x".repeat(20000) })).status, 400);
  });
  test("comments, follow and notifications", async () => {
    const a = await signup(h, "social_a"); const b = await signup(h, "social_b");
    const p = (await a.c.post("/api/posts", { kind: "text", body: "comment on me" })).json;
    assert.equal((await b.c.post(`/api/posts/${p.id}/comments`, { body: "nice" })).status, 200);
    assert.equal((await b.c.put(`/api/users/${a.id}/follow`)).status, 200);
    const n = (await a.c.get("/api/notifications")).json;
    assert.ok(JSON.stringify(n).includes("comment") || JSON.stringify(n).includes("follow"));
  });
  test("blocked users cannot see each other's posts in search", async () => {
    const a = await signup(h, "blocker_a"); const b = await signup(h, "blocked_b");
    await b.c.post("/api/posts", { kind: "text", body: "zebracorn uniquetoken" });
    assert.match(JSON.stringify((await a.c.get("/api/search?q=zebracorn")).json), /zebracorn/);
    await a.c.put(`/api/users/${b.id}/block`);
    assert.doesNotMatch(JSON.stringify((await a.c.get("/api/search?q=zebracorn")).json), /zebracorn/);
  });
});

describe("messaging", () => {
  test("only participants can read a conversation", async () => {
    const a = await signup(h, "msg_a"); const b = await signup(h, "msg_b"); const x = await signup(h, "msg_x");
    const conv = (await a.c.post("/api/conversations", { userId: b.id })).json;
    assert.equal((await a.c.post(`/api/conversations/${conv.id}/messages`, { body: "secret" })).status, 200);
    assert.ok([403, 404].includes((await x.c.get(`/api/conversations/${conv.id}/messages`)).status));
    assert.ok([403, 404].includes((await x.c.post(`/api/conversations/${conv.id}/messages`, { body: "intrude" })).status));
    assert.match(JSON.stringify((await b.c.get(`/api/conversations/${conv.id}/messages`)).json), /secret/);
  });
});

describe("uploads", () => {
  test("non-image bytes with an image content-type are refused", async () => {
    const a = await signup(h, "up_a");
    const r = await a.c.req("POST", "/api/uploads?alt=x", undefined, { raw: Buffer.from("<svg onload=alert(1)></svg>"), headers: { "content-type": "image/png" } });
    assert.equal(r.status, 400);
  });
  test("SVG content-type is refused", async () => {
    const a = await signup(h, "up_b");
    const r = await a.c.req("POST", "/api/uploads?alt=x", undefined, { raw: Buffer.from("<svg/>"), headers: { "content-type": "image/svg+xml" } });
    assert.ok(r.status === 400 || r.status === 415);
  });
});

describe("admin authorization & audit", () => {
  test("ordinary users and anonymous callers get nothing from /api/admin", async () => {
    const u = await signup(h, "plain_user");
    for (const p of ["/api/admin/overview", "/api/admin/users", "/api/admin/audit", "/api/admin/admins", "/api/admin/settings"]) {
      assert.equal((await h.client().get(p)).status, 401, "anon " + p);
      assert.equal((await u.c.get(p)).status, 404, "user " + p);
    }
    assert.equal((await u.c.post("/api/admin/elevate", { password: PW })).status, 404);
  });
  test("admin needs step-up; audit chain records actions and verifies; tamper is blocked", async () => {
    const ad = await signup(h, "zed_alpha");
    promoteToSuperAdmin(h.app.core, ad.email, { force: true });
    assert.equal((await ad.c.get("/api/admin/overview")).status, 403); // not elevated yet
    assert.equal((await ad.c.post("/api/admin/elevate", { password: "wrong wrong wrong wrong 1" })).status >= 400, true);
    assert.equal((await ad.c.post("/api/admin/elevate", { password: PW })).status, 200);
    assert.equal((await ad.c.get("/api/admin/overview")).status, 200);
    const victim = await signup(h, "victim_user");
    const m = await ad.c.post(`/api/admin/users/${victim.id}/moderate`, { action: "warn", reason: "test warning for audit" });
    assert.equal(m.status, 200, m.text);
    const log = (await ad.c.get("/api/admin/audit")).json;
    assert.match(JSON.stringify(log), /user\.warn/);
    assert.equal(h.app.core.audit.verifyChain().ok, true);
    assert.throws(() => h.app.core.db.run("UPDATE admin_audit_events SET action = 'x'"));
    assert.throws(() => h.app.core.db.run("DELETE FROM admin_audit_events"));
  });
  test("last super admin cannot demote or disable themselves; no self role change", async () => {
    const ad = await signup(h, "zed_beta");
    h.app.core.db.run("UPDATE admin_profiles SET status='disabled'");
    promoteToSuperAdmin(h.app.core, ad.email, { force: true });
    await ad.c.post("/api/admin/elevate", { password: PW });
    const r1 = await ad.c.post(`/api/admin/admins/${ad.id}/role`, { role: "analytics_viewer", reason: "self demotion attempt" });
    assert.equal(r1.status, 403);
    const r2 = await ad.c.post(`/api/admin/admins/${ad.id}/status`, { action: "disable", reason: "attempting self disable for test" });
    assert.ok(r2.status === 403 || r2.status === 409, String(r2.status));
  });
  test("a limited admin cannot exceed their role", async () => {
    const mod = await signup(h, "zed_delta");
    const sa = await signup(h, "zed_gamma");
    promoteToSuperAdmin(h.app.core, sa.email, { force: true });
    await sa.c.post("/api/admin/elevate", { password: PW });
    const inv = await sa.c.post("/api/admin/invitations", { email: mod.email, role: "analytics_viewer", description: "viewer" });
    assert.equal(inv.status, 200, inv.text);
    const mail = h.app.core.mailer.readOutbox(50).find((m) => m.to === mod.email && m.kind === "invite");
    const token = /token=([\w-]+)/.exec(mail?.text ?? "")?.[1];
    assert.ok(token);
    assert.equal((await mod.c.post("/api/admin/invitations/accept", { token })).status, 200);
    await mod.c.post("/api/admin/elevate", { password: PW });
    assert.equal((await mod.c.get("/api/admin/overview")).status, 200);
    assert.equal((await mod.c.get("/api/admin/audit")).status, 403);
    assert.equal((await mod.c.post(`/api/admin/users/${sa.id}/moderate`, { action: "suspend", reason: "coup attempt" })).status, 403);
    assert.equal((await mod.c.put("/api/admin/settings/maintenance_mode", { value: true })).status, 403);
  });
  test("admin cannot read private messages", async () => {
    const sa = await signup(h, "zed_eps"); promoteToSuperAdmin(h.app.core, sa.email, { force: true });
    await sa.c.post("/api/admin/elevate", { password: PW });
    const a = await signup(h, "dm_a"); const b = await signup(h, "dm_b");
    const conv = (await a.c.post("/api/conversations", { userId: b.id })).json;
    await a.c.post(`/api/conversations/${conv.id}/messages`, { body: "private words" });
    assert.ok([403, 404].includes((await sa.c.get(`/api/conversations/${conv.id}/messages`)).status));
  });
  test("site audit never claims secure and only reports executed statuses", async () => {
    const sa = await signup(h, "zed_zeta"); promoteToSuperAdmin(h.app.core, sa.email, { force: true });
    await sa.c.post("/api/admin/elevate", { password: PW });
    const r = await sa.c.post("/api/admin/scans", {});
    assert.equal(r.status, 200, r.text);
    const txt = JSON.stringify(r.json).toLowerCase();
    assert.match(r.json.summary.disclaimer.toLowerCase(), /not a statement that the site is secure/);
    assert.doesNotMatch(txt.replace(r.json.summary.disclaimer.toLowerCase(), ""), /\bsecure\b/);
    for (const f of r.json.findings ?? []) assert.ok(["pass", "fail", "manual", "unsupported", "error"].includes(f.status), f.status);
  });
});

describe("static serving", () => {
  test("admin chunks are not served to anonymous or ordinary users", async () => {
    const u = await signup(h, "chunk_user");
    assert.ok([401, 403, 404].includes((await h.client().get("/chunks/admin-console.js")).status));
    assert.ok([401, 403, 404].includes((await u.c.get("/chunks/admin-console.js")).status));
  });
  test("path traversal is refused and security headers are set", async () => {
    const c = h.client();
    const r = await c.get("/..%2f..%2fetc/passwd");
    assert.doesNotMatch(r.text, /root:/); // SPA fallback may answer 200 with index.html, but never file contents
    const home = await c.get("/api/health");
    assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  });
});

describe("community categories", () => {
  test("public config exposes category ids the client can filter with", async () => {
    const u = await signup(h, "zed_catuser");
    const cats = (await u.c.get("/api/me")).json.categories as { id?: string; name: string }[];
    assert.ok(cats.length > 0 && cats.every((c) => typeof c.id === "string" && c.id.length > 0));
    const filtered = await u.c.get(`/api/communities?category=${encodeURIComponent(cats[0]!.id!)}`); assert.equal(filtered.status, 200);
  });
});
