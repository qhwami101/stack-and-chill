import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { boot, PW, type Harness } from "./helpers";

let h: Harness;
before(async () => { h = await boot(); });
after(async () => { await h.close(); });

describe("one e-mail, up to three accounts", () => {
  const email = "shared@example.com";
  const reg = (pw = PW) => h.client().post("/api/auth/register", { email, password: pw });
  const accounts = () => h.app.core.db.all<{ id: string }>("SELECT id FROM users WHERE email = ?", email);
  const mails = () => h.app.core.mailer.readOutbox(200).filter((m) => m.to === email).length;

  test("three sign-ups create three accounts; the fourth creates nothing and the owner is told", async () => {
    for (let i = 0; i < 3; i++) { const r = await reg(`${PW} ${i}`); assert.equal(r.status, 200, r.text); }
    assert.equal(accounts().length, 3);
    for (const a of accounts()) h.app.core.db.run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), a.id);
    const before = mails();
    const r4 = await reg(`${PW} 4`); assert.equal(r4.status, 200); assert.equal(r4.json.pendingVerification, true);
    assert.equal(accounts().length, 3, "no fourth account");
    assert.equal(mails(), before + 1, "owner got a notice");
  });

  test("login: wrong password fails; a password that opens one account signs straight in; same password for two asks which", async () => {
    assert.equal((await h.client().post("/api/auth/login", { email, password: "nope nope nope nope" })).status, 401);
    const one = await h.client().post("/api/auth/login", { email, password: `${PW} 1` }); assert.equal(one.status, 200, one.text);
    // give accounts 0 and 2 the same password hash, so one password opens both
    const ids = accounts().map((a) => a.id); const hash = h.app.core.db.get<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ?", ids[0]!)!.password_hash;
    h.app.core.db.run("UPDATE users SET password_hash = ? WHERE id = ?", hash, ids[2]!);
    h.app.core.db.run("UPDATE users SET tech_name = 'shared_aa', tech_name_norm = 'shared_aa', tech_name_skel = 'sharedaa' WHERE id = ?", ids[0]!);
    h.app.core.db.run("UPDATE users SET tech_name = 'shared_bb', tech_name_norm = 'shared_bb', tech_name_skel = 'sharedbb' WHERE id = ?", ids[2]!);
    const amb = await h.client().post("/api/auth/login", { email, password: `${PW} 0` }); assert.equal(amb.status, 409); assert.equal(amb.json.error.code, "choose_account");
    assert.deepEqual([...amb.json.error.accounts].sort(), ["shared_aa", "shared_bb"]);
    const pick = await h.client().post("/api/auth/login", { email, password: `${PW} 0`, techName: "shared_bb" }); assert.equal(pick.status, 200, pick.text);
    assert.equal((await h.client().post("/api/auth/login", { email, password: "wrong wrong wrong wrong", techName: "shared_bb" })).status, 401);
  });

  test("password reset e-mails one link per account", async () => {
    const before = mails(); await h.client().post("/api/auth/forgot", { email });
    await new Promise((r) => setTimeout(r, 200)); assert.equal(mails(), before + 3);
  });

  test("unverified accounts made by strangers don't hold slots forever", async () => {
    const e2 = "slots@example.com";
    for (let i = 0; i < 3; i++) await h.client().post("/api/auth/register", { email: e2, password: `${PW} ${i}` });
    h.app.core.db.run("UPDATE users SET created_at = ? WHERE email = ?", new Date(Date.now() - 3 * 86400_000).toISOString(), e2);
    await h.client().post("/api/auth/register", { email: e2, password: `${PW} 9` });
    assert.equal(h.app.core.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE email = ?", e2)!.c, 4, "stale unverified accounts freed their slots");
  });
});
