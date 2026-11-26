import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { boot, signup, PW, type Harness } from "./helpers";
import { promoteToSuperAdmin } from "../server/services/bootstrap";
import { resetAdminMfa } from "../server/services/bootstrap";
import { hotp, unbase32, matchTotp } from "../server/services/mfa";

let h: Harness;
before(async () => { h = await boot(); });
after(async () => { await h.close(); });

const code = (secretSpaced: string, offset = 0) => hotp(unbase32(secretSpaced.replace(/\s+/g, "")), Math.floor(Date.now() / 30_000) + offset);
async function newAdmin(name: string) {
  const u = await signup(h, name); promoteToSuperAdmin(h.app.core, u.email, { force: true });
  return u;
}
async function enrol(u: Awaited<ReturnType<typeof newAdmin>>) {
  const b = await u.c.post("/api/admin/mfa/begin", { password: PW }); assert.equal(b.status, 200, b.text);
  const ok = await u.c.post("/api/admin/mfa/confirm", { code: code(b.json.secret) }); assert.equal(ok.status, 200, ok.text);
  return { secret: b.json.secret as string, recovery: ok.json.recoveryCodes as string[] };
}

describe("TOTP primitives", () => {
  test("matches the RFC 6238 SHA-1 test vector (T=59s → 94287082, last six digits 287082)", () => {
    const secret = Buffer.from("12345678901234567890");
    assert.equal(hotp(secret, Math.floor(59 / 30)), "287082");
    assert.notEqual(matchTotp(secret, "287082", 59_000), null);
    assert.equal(matchTotp(secret, "287083", 59_000), null);
    assert.equal(matchTotp(secret, "287082", 59_000 + 5 * 30_000), null); // outside the ±1 window
  });
});

describe("admin MFA", () => {
  test("enrolment requires the password and a valid first code; the secret is not stored in the clear", async () => {
    const u = await newAdmin("zed_mfa1");
    assert.equal((await u.c.post("/api/admin/mfa/begin", { password: "wrong wrong wrong 123" })).status, 401);
    const b = await u.c.post("/api/admin/mfa/begin", { password: PW }); assert.equal(b.status, 200);
    assert.match(b.json.otpauthUri, /^otpauth:\/\/totp\//);
    assert.equal((await u.c.post("/api/admin/mfa/confirm", { code: "000000" })).status, 401);
    const row = h.app.core.db.get<{ secret_enc: string }>("SELECT secret_enc FROM admin_mfa WHERE user_id = ?", u.id);
    assert.ok(row && !row.secret_enc.includes(b.json.secret.replace(/\s+/g, "")));
    assert.equal((await u.c.post("/api/admin/mfa/confirm", { code: code(b.json.secret) })).status, 200);
  });

  test("once enrolled, elevation needs password AND a code; wrong or replayed codes fail", async () => {
    const u = await newAdmin("zed_mfa2"); const { secret } = await enrol(u);
    const noCode = await u.c.post("/api/admin/elevate", { password: PW }); assert.equal(noCode.status, 401); assert.equal(noCode.json.error.code, "mfa_required");
    assert.equal((await u.c.post("/api/admin/elevate", { password: PW, code: "123456" })).status, 401);
    assert.equal((await u.c.get("/api/admin/users")).status, 403); // still not elevated
    const next = code(secret, 1); // the enrolment code's step is spent; the next step is inside the drift window
    assert.equal((await u.c.post("/api/admin/elevate", { password: PW, code: next })).status, 200);
    assert.equal((await u.c.get("/api/admin/users")).status, 200);
    const other = h.client(); // replay of the same code on a new session must fail
    await other.post("/api/auth/login", { email: u.email, password: PW }); await other.refreshCsrf();
    assert.equal((await other.post("/api/admin/elevate", { password: PW, code: next })).status, 401);
  });

  test("recovery codes work once and are audited", async () => {
    const u = await newAdmin("zed_mfa3"); const { recovery } = await enrol(u);
    assert.equal((await u.c.post("/api/admin/elevate", { password: PW, code: recovery[0] })).status, 200);
    assert.equal((await u.c.post("/api/admin/elevate", { password: PW, code: recovery[0] })).status, 401);
    assert.ok(h.app.core.db.get("SELECT 1 AS x FROM admin_audit_events WHERE action = 'admin.mfa_recovery_used' AND target_id = ?", u.id));
    assert.equal(h.app.core.audit.verifyChain().ok, true);
  });

  test("failed codes feed the elevation lockout", async () => {
    const u = await newAdmin("zed_mfa4"); await enrol(u);
    let last = 0; for (let i = 0; i < 8; i++) last = (await u.c.post("/api/admin/elevate", { password: PW, code: "111111" })).status;
    assert.equal(last, 429);
  });

  test("when the platform requires MFA, an unenrolled admin cannot elevate until they enrol; MFA can't be disabled", async () => {
    h.app.core.settings.set("admin_mfa_required", true, null);
    try {
      const u = await newAdmin("zed_mfa5");
      const r = await u.c.post("/api/admin/elevate", { password: PW }); assert.equal(r.status, 403); assert.equal(r.json.error.code, "mfa_enrollment_required");
      const { secret } = await enrol(u);
      assert.equal((await u.c.post("/api/admin/elevate", { password: PW, code: code(secret, 1) })).status, 200);
      const d = await u.c.post("/api/admin/mfa/disable", { password: PW, code: code(secret, 2) }); assert.equal(d.status, 403);
    } finally { h.app.core.settings.set("admin_mfa_required", false, null); }
  });

  test("non-admins get 404 on MFA routes; disable with password + code works; operator reset removes enrolment", async () => {
    const plain = await signup(h, "zed_mfa6"); assert.equal((await plain.c.get("/api/admin/mfa")).status, 404);
    const u = await newAdmin("zed_mfa7"); const { secret } = await enrol(u);
    assert.equal((await u.c.post("/api/admin/mfa/disable", { password: PW, code: code(secret, 1) })).status, 200);
    assert.equal((await u.c.get("/api/admin/mfa")).json.enabled, false);
    const v = await newAdmin("zed_mfa8"); await enrol(v); resetAdminMfa(h.app.core, v.email);
    assert.equal(h.app.core.db.get("SELECT 1 AS x FROM admin_mfa WHERE user_id = ?", v.id), undefined);
  });
});
