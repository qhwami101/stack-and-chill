import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { boot, signup, type Harness } from "./helpers";

let h: Harness;
before(async () => { h = await boot(); });
after(async () => { await h.close(); });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const upload = (c: Awaited<ReturnType<typeof signup>>["c"]) => c.req("POST", "/api/uploads?for=message", undefined, { raw: PNG, headers: { "content-type": "image/png" } });

describe("group chats", () => {
  test("create, post, list, and only members can read", async () => {
    const a = await signup(h, "zed_ga1"); const b = await signup(h, "zed_gb1"); const c = await signup(h, "zed_gc1"); const out = await signup(h, "zed_go1");
    const g = await a.c.post("/api/conversations/group", { title: "Build crew", memberIds: [b.id, c.id] }); assert.equal(g.status, 200, g.text);
    const sent = await b.c.post(`/api/conversations/${g.json.id}/messages`, { body: "hello team" }); assert.equal(sent.status, 200, sent.text);
    const list = (await c.c.get("/api/conversations")).json; const conv = list.find((x: { id: string }) => x.id === g.json.id);
    assert.equal(conv.kind, "group"); assert.equal(conv.title, "Build crew"); assert.equal(conv.memberCount, 3); assert.equal(conv.unread, 1);
    const msgs = (await c.c.get(`/api/conversations/${g.json.id}/messages`)).json; assert.equal(msgs.items[0].body, "hello team"); assert.equal(msgs.items[0].sender.techName, "zed_gb1");
    assert.equal((await out.c.get(`/api/conversations/${g.json.id}/messages`)).status, 404);
    assert.equal((await out.c.post(`/api/conversations/${g.json.id}/messages`, { body: "let me in" })).status, 404);
  });

  test("blocked people can't be added; size and name are validated", async () => {
    const a = await signup(h, "zed_ga2"); const b = await signup(h, "zed_gb2");
    await a.c.put(`/api/users/${b.id}/block`);
    assert.equal((await a.c.post("/api/conversations/group", { title: "x", memberIds: [b.id] })).status, 403);
    assert.equal((await a.c.post("/api/conversations/group", { title: "", memberIds: [b.id] })).status, 400);
    assert.equal((await a.c.post("/api/conversations/group", { title: "ok", memberIds: [] })).status, 400);
  });

  test("admins add/remove/rename; members can't; leaving promotes an admin; new members don't see history", async () => {
    const a = await signup(h, "zed_ga3"); const b = await signup(h, "zed_gb3"); const c = await signup(h, "zed_gc3");
    const g = (await a.c.post("/api/conversations/group", { title: "Old name", memberIds: [b.id] })).json;
    await a.c.post(`/api/conversations/${g.id}/messages`, { body: "secret history" });
    assert.equal((await b.c.post(`/api/conversations/${g.id}/members`, { userIds: [c.id] })).status, 403);
    assert.equal((await b.c.patch(`/api/conversations/${g.id}`, { title: "hijack" })).status, 403);
    assert.equal((await a.c.patch(`/api/conversations/${g.id}`, { title: "New name" })).status, 200);
    assert.equal((await a.c.post(`/api/conversations/${g.id}/members`, { userIds: [c.id] })).status, 200);
    assert.equal((await c.c.get(`/api/conversations/${g.id}/messages`)).json.items.length, 0, "no history for new members");
    assert.equal((await b.c.del(`/api/conversations/${g.id}/members/${c.id}`)).status, 403);
    assert.equal((await a.c.del(`/api/conversations/${g.id}/members/${a.id}`)).status, 200); // admin leaves
    const role = h.app.core.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM conversation_participants WHERE conversation_id = ? AND role = 'admin'", g.id)?.n;
    assert.equal(role, 1, "someone is promoted");
    assert.equal((await a.c.get(`/api/conversations/${g.id}/messages`)).status, 404, "leavers lose access");
  });

  test("a group is capped at 25 people", async () => {
    const a = await signup(h, "zed_ga4"); const ids: string[] = [];
    for (let i = 0; i < 24; i++) ids.push((await signup(h, `zed_gm4_${i}`)).id);
    assert.equal((await a.c.post("/api/conversations/group", { title: "full", memberIds: ids })).status, 200);
    assert.equal((await a.c.post("/api/conversations/group", { title: "too many", memberIds: [...ids, (await signup(h, "zed_gx4")).id] })).status, 400);
  });
});

describe("replies, reactions and images", () => {
  test("replies must target a message in the same conversation", async () => {
    const a = await signup(h, "zed_ra1"); const b = await signup(h, "zed_rb1"); const c = await signup(h, "zed_rc1");
    const ab = (await a.c.post("/api/conversations", { userId: b.id })).json; const ac = (await a.c.post("/api/conversations", { userId: c.id })).json;
    const m1 = (await a.c.post(`/api/conversations/${ab.id}/messages`, { body: "question?" })).json;
    const r = await b.c.post(`/api/conversations/${ab.id}/messages`, { body: "answer", replyTo: m1.id }); assert.equal(r.status, 200, r.text);
    assert.equal(r.json.replyTo.body, "question?");
    assert.equal((await a.c.post(`/api/conversations/${ac.id}/messages`, { body: "cross", replyTo: m1.id })).status, 400);
  });

  test("one reaction per person, toggling, and only participants may react", async () => {
    const a = await signup(h, "zed_ra2"); const b = await signup(h, "zed_rb2"); const x = await signup(h, "zed_rx2");
    const conv = (await a.c.post("/api/conversations", { userId: b.id })).json; const m = (await a.c.post(`/api/conversations/${conv.id}/messages`, { body: "hi" })).json;
    const r1 = await b.c.put(`/api/messages/${m.id}/reaction`, { kind: "fire" }); assert.equal(r1.json.reactions.fire, 1); assert.equal(r1.json.myReaction, "fire");
    assert.equal((await b.c.put(`/api/messages/${m.id}/reaction`, { kind: "bug" })).json.reactions.fire, 0); // switched, not stacked
    assert.equal((await b.c.put(`/api/messages/${m.id}/reaction`, { kind: "bug" })).json.myReaction, null); // same again removes
    assert.equal((await b.c.put(`/api/messages/${m.id}/reaction`, { kind: "nope" })).status, 400);
    assert.equal((await x.c.put(`/api/messages/${m.id}/reaction`, { kind: "like" })).status, 404);
  });

  test("images in messages are readable by participants only and can't be reused", async () => {
    const a = await signup(h, "zed_ia1"); const b = await signup(h, "zed_ib1"); const x = await signup(h, "zed_ix1");
    const conv = (await a.c.post("/api/conversations", { userId: b.id })).json;
    const up = await upload(a.c); assert.equal(up.status, 200, up.text);
    assert.equal((await x.c.get(up.json.url)).status, 404, "not readable before sending");
    const m = await a.c.post(`/api/conversations/${conv.id}/messages`, { mediaId: up.json.id }); assert.equal(m.status, 200, m.text);
    assert.ok(m.json.media);
    assert.equal((await b.c.get(up.json.url)).status, 200);
    assert.equal((await x.c.get(up.json.url)).status, 404);
    assert.equal((await h.client().get(up.json.url)).status, 404);
    assert.equal((await a.c.post(`/api/conversations/${conv.id}/messages`, { mediaId: up.json.id })).status, 400, "already attached");
    const stranger = await upload(x.c);
    assert.equal((await a.c.post(`/api/conversations/${conv.id}/messages`, { mediaId: stranger.json.id })).status, 400, "someone else's upload");
    // maintenance must not purge a sent image
    h.app.core.db.run("UPDATE post_media SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", up.json.id);
    const { maintenance } = await import("../server/services/jobs"); maintenance(h.app.core);
    assert.equal((await b.c.get(up.json.url)).status, 200);
  });
});
