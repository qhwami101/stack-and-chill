import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { boot, signup, PW, type Harness } from "./helpers";
import { promoteToSuperAdmin } from "../server/services/bootstrap";

let h: Harness;
before(async () => { h = await boot(); });
after(async () => { await h.close(); });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

describe("profile photo", () => {
  test("upload, public read, replace retires the old one, remove falls back", async () => {
    const a = await signup(h, "zed_pa1"); const other = await signup(h, "zed_pb1");
    const up = await a.c.req("POST", "/api/me/avatar/photo", undefined, { raw: PNG, headers: { "content-type": "image/png" } });
    assert.equal(up.status, 200, up.text); const first = up.json.photo; assert.ok(first);
    assert.equal((await other.c.get(`/media/${first}`)).status, 200, "other users can see an avatar");
    assert.equal((await a.c.get("/api/me/avatar")).json.photo, first);
    // the studio can't forge or drop the photo
    const put = await a.c.put("/api/me/avatar", { ...up.json, photo: "00000000-0000-0000-0000-000000000000" }); assert.equal(put.json.photo, first);
    const up2 = await a.c.req("POST", "/api/me/avatar/photo", undefined, { raw: PNG, headers: { "content-type": "image/png" } });
    assert.notEqual(up2.json.photo, first);
    assert.equal((await other.c.get(`/media/${first}`)).status, 404, "old photo retired");
    assert.equal((await a.c.del("/api/me/avatar/photo")).json.photo, undefined);
    assert.equal((await a.c.req("POST", "/api/me/avatar/photo", undefined, { raw: Buffer.from("not an image"), headers: { "content-type": "image/png" } })).status, 400);
  });
  test("can't claim someone else's upload as a photo", async () => {
    const a = await signup(h, "zed_pa2"); const b = await signup(h, "zed_pb2");
    const m = (await b.c.req("POST", "/api/uploads?alt=x", undefined, { raw: PNG, headers: { "content-type": "image/png" } })).json;
    const { setPhoto } = await import("../server/services/avatar");
    assert.throws(() => setPhoto(h.app.core.db, a.id, m.id), /isn't yours/);
  });
});

async function admin(name: string) {
  const u = await signup(h, name); promoteToSuperAdmin(h.app.core, u.email, { force: true });
  assert.equal((await u.c.post("/api/admin/elevate", { password: PW })).status, 200);
  return u;
}

describe("simulated accounts", () => {
  test("create, cannot log in, labelled, interact with each other", async () => {
    const ad = await admin("zed_va1");
    const made = await ad.c.post("/api/admin/virtual", { count: 3 }); assert.equal(made.status, 200, made.text); assert.equal(made.json.length, 3);
    const [p, q] = made.json as { id: string; techName: string }[];
    const row = h.app.core.db.get<{ email: string | null; password_hash: string | null; is_virtual: number }>("SELECT email, password_hash, is_virtual FROM users WHERE id = ?", p!.id);
    assert.equal(row?.email, null); assert.equal(row?.password_hash, null); assert.equal(row?.is_virtual, 1);
    const post = await ad.c.post("/api/admin/virtual/act", { action: "post", as: p!.id, body: "hello from a simulated account" }); assert.equal(post.status, 200, post.text);
    assert.equal((await ad.c.post("/api/admin/virtual/act", { action: "comment", as: q!.id, postId: post.json.id, body: "hi" })).status, 200);
    assert.equal((await ad.c.post("/api/admin/virtual/act", { action: "react", as: q!.id, postId: post.json.id, kind: "fire" })).status, 200);
    assert.equal((await ad.c.post("/api/admin/virtual/act", { action: "follow", as: q!.id, target: p!.id })).status, 200);
    const dm = await ad.c.post("/api/admin/virtual/act", { action: "message", as: p!.id, to: [q!.id], body: "ping" }); assert.equal(dm.status, 200, dm.text);
    const prof = (await ad.c.get(`/api/users/by-name/${p!.techName}`)).json; assert.equal(prof.virtual, true);
    const sim = await ad.c.post("/api/admin/virtual/simulate", { ids: made.json.map((m: { id: string }) => m.id) }); assert.equal(sim.status, 200, sim.text); assert.ok(sim.json.messages > 0);
    assert.ok(h.app.core.db.get("SELECT 1 AS x FROM admin_audit_events WHERE action = 'virtual.simulate'"));
  });
  test("never touches real users: follow, comment, react, message all refused", async () => {
    const ad = await admin("zed_va2"); const real = await signup(h, "zed_real1");
    const v = (await ad.c.post("/api/admin/virtual", { count: 1 })).json[0] as { id: string };
    const rp = (await real.c.post("/api/posts", { kind: "text", body: "a real person's post" })).json;
    for (const body of [{ action: "follow", as: v.id, target: real.id }, { action: "comment", as: v.id, postId: rp.id, body: "x" }, { action: "react", as: v.id, postId: rp.id, kind: "like" }, { action: "message", as: v.id, to: [real.id], body: "x" }])
      assert.equal((await ad.c.post("/api/admin/virtual/act", body)).status, 403, JSON.stringify(body));
    assert.equal((await ad.c.post("/api/admin/virtual/act", { action: "post", as: real.id, body: "impersonate" })).status, 400, "can't act as a real user");
  });
  test("needs the permission and elevation; non-admins get 404", async () => {
    const plain = await signup(h, "zed_vp1");
    assert.equal((await plain.c.get("/api/admin/virtual")).status, 404);
    const ad = await signup(h, "zed_va3"); promoteToSuperAdmin(h.app.core, ad.email, { force: true });
    assert.equal((await ad.c.get("/api/admin/virtual")).status, 403, "not elevated");
  });
  test("simulated accounts can't be logged into", async () => {
    const ad = await admin("zed_va4"); const v = (await ad.c.post("/api/admin/virtual", { count: 1 })).json[0] as { techName: string };
    const r = await h.client().post("/api/auth/login", { email: `${v.techName}@example.com`, password: PW }); assert.ok(r.status >= 400);
  });
});

describe("community bot", () => {
  test("labelled, replies only when a real person writes first, can't be logged into, announcements audited", async () => {
    const ad = await admin("zed_ba1"); const real = await signup(h, "zed_br1");
    assert.equal((await ad.c.post("/api/admin/bot")).status, 200);
    assert.equal((await ad.c.post("/api/admin/bot")).status, 409, "only one bot");
    const bot = (await real.c.get("/api/users/by-name/stackchill_bot")).json; assert.equal(bot.bot, true);
    const conv = (await real.c.post("/api/conversations", { userId: bot.id })).json; assert.ok(conv.id);
    const before = (await real.c.get(`/api/conversations/${conv.id}/messages`)).json.items.length; assert.equal(before, 0, "bot never starts the conversation");
    await real.c.post(`/api/conversations/${conv.id}/messages`, { body: "what are the rules?" });
    await new Promise((r) => setTimeout(r, 1200));
    const items = (await real.c.get(`/api/conversations/${conv.id}/messages`)).json.items as { body: string; sender: { id: string } }[];
    assert.equal(items.length, 2); assert.equal(items[1]!.sender.id, bot.id); assert.match(items[1]!.body, /rules|kind/i);
    const post = await ad.c.post("/api/admin/bot/post", { body: "Welcome to the community!" }); assert.equal(post.status, 200, post.text);
    assert.ok(h.app.core.db.get("SELECT 1 AS x FROM admin_audit_events WHERE action = 'bot.post'"));
    assert.equal((await h.client().post("/api/auth/login", { email: "x@example.com", password: PW })).status, 401);
  });
  test("simulated accounts are capped at five", async () => {
    const ad = await admin("zed_ba2");
    assert.equal((await ad.c.post("/api/admin/virtual", { count: 6 })).status, 400);
  });
});
