import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { createPublicKey, verify } from "node:crypto";
import type { AddressInfo } from "node:net";
import { boot, signup, type Harness } from "./helpers";
import { endpointAllowed } from "../server/services/push";

let h: Harness;
before(async () => { h = await boot(); });
after(async () => { await h.close(); });

function fakePushService() {
  const hits: IncomingMessage[] = [];
  const srv = createServer((req, res) => { hits.push(req); res.writeHead(201).end(); });
  return new Promise<{ url: string; hits: IncomingMessage[]; close: () => void }>((ok) => srv.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/send/abc`, hits, close: () => srv.close() })));
}
const wait = async (f: () => boolean) => { for (let i = 0; i < 50 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };

describe("endpoint allow-list (SSRF)", () => {
  const core = () => h.app.core;
  test("only https on known push-service hosts", () => {
    assert.ok(endpointAllowed(core(), "https://fcm.googleapis.com/fcm/send/abc"));
    assert.ok(endpointAllowed(core(), "https://updates.push.services.mozilla.com/wpush/v2/abc"));
    for (const bad of ["https://evil.example/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://fcm.googleapis.com:8443/x", "https://user:pw@fcm.googleapis.com/x", "https://169.254.169.254/latest/meta-data", "file:///etc/passwd", "not a url"])
      assert.equal(endpointAllowed(core(), bad), null, bad);
  });
});

describe("push", () => {
  test("subscribe validates the endpoint, caps devices, and is per-user", async () => {
    const a = await signup(h, "zed_psa1");
    assert.equal((await a.c.post("/api/push/subscribe", { endpoint: "https://evil.example/x" })).status, 400);
    assert.equal((await a.c.post("/api/push/subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/one" })).status, 200);
    for (let i = 2; i <= 5; i++) assert.equal((await a.c.post("/api/push/subscribe", { endpoint: `https://fcm.googleapis.com/fcm/send/n${i}` })).status, 200);
    assert.equal((await a.c.post("/api/push/subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/n6" })).status, 403, "max 5 devices");
    assert.equal((await a.c.post("/api/push/unsubscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/one" })).status, 200);
    assert.equal((await h.client().get("/api/push/key")).status, 401, "needs sign-in");
  });

  test("a message wakes an offline recipient with a signed, payload-less push; the text stays on our server", async () => {
    const svc = await fakePushService();
    try {
      const a = await signup(h, "zed_psa2"); const b = await signup(h, "zed_psb2");
      assert.equal((await b.c.post("/api/push/subscribe", { endpoint: svc.url })).status, 200);
      const conv = (await a.c.post("/api/conversations", { userId: b.id })).json;
      assert.equal((await a.c.post(`/api/conversations/${conv.id}/messages`, { body: "top secret text" })).status, 200);
      await wait(() => svc.hits.length > 0); assert.equal(svc.hits.length, 1);
      const auth = String(svc.hits[0]!.headers.authorization); const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(auth); assert.ok(m, auth);
      const pub = (await b.c.get("/api/push/key")).json.publicKey as string; assert.equal(m![4], pub);
      const raw = Buffer.from(pub, "base64url"); const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
      assert.ok(verify("sha256", Buffer.from(`${m![1]}.${m![2]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(m![3]!, "base64url")), "ES256 signature verifies");
      assert.equal(svc.hits[0]!.headers["content-length"], "0", "no body");
      const pending = (await b.c.get("/api/push/pending")).json; assert.equal(pending.length, 1);
      assert.equal(pending[0].body, "Sent you a message"); assert.ok(!JSON.stringify(pending).includes("top secret"));
      assert.equal((await b.c.get("/api/push/pending")).json.length, 0, "queue is cleared once read");
      assert.equal((await a.c.get("/api/push/pending")).json.length, 0, "others can't read it");
    } finally { svc.close(); }
  });

  test("no push when the person is online, or has muted messages", async () => {
    const svc = await fakePushService();
    try {
      const a = await signup(h, "zed_psa3"); const b = await signup(h, "zed_psb3");
      await b.c.post("/api/push/subscribe", { endpoint: svc.url });
      const conv = (await a.c.post("/api/conversations", { userId: b.id })).json;
      const real = h.app.core.realtime.isOnline; h.app.core.realtime.isOnline = () => true;
      await a.c.post(`/api/conversations/${conv.id}/messages`, { body: "one" }); await new Promise((r) => setTimeout(r, 150));
      h.app.core.realtime.isOnline = real; assert.equal(svc.hits.length, 0, "online: already delivered live");
      h.app.core.db.run("INSERT INTO notification_prefs(user_id, kind, enabled) VALUES (?, 'message', 0) ON CONFLICT(user_id, kind) DO UPDATE SET enabled = 0", b.id);
      await a.c.post(`/api/conversations/${conv.id}/messages`, { body: "two" }); await new Promise((r) => setTimeout(r, 150));
      assert.equal(svc.hits.length, 0, "muted");
    } finally { svc.close(); }
  });

  test("a push service that says Gone removes the subscription", async () => {
    const srv = createServer((_q, res) => res.writeHead(410).end()); await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
    try {
      const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/x`; const a = await signup(h, "zed_psa4"); const b = await signup(h, "zed_psb4");
      await b.c.post("/api/push/subscribe", { endpoint: url });
      const conv = (await a.c.post("/api/conversations", { userId: b.id })).json; await a.c.post(`/api/conversations/${conv.id}/messages`, { body: "x" });
      await wait(() => !h.app.core.push!.hasSubscription(b.id)); assert.equal(h.app.core.push!.hasSubscription(b.id), false);
    } finally { srv.close(); }
  });
});
