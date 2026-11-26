/**
 * Admin MFA: TOTP (RFC 6238: HMAC-SHA1, 30 s step, 6 digits, ±1 step of drift) plus single-use recovery codes.
 *  - Secrets are encrypted at rest with a key derived from the audit key (kept outside the database).
 *  - A used time-step can't be replayed (last_counter only moves forward).
 *  - Recovery codes are stored as SHA-256 hashes (they are 50-bit random, not user-chosen) and are consumed on use.
 *  - Failed codes count against the same per-account throttle as wrong passwords.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { Core } from "../core";
import { HttpError, badRequest, conflict, newId, nowIso, sha256 } from "../lib/util";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(buf: Buffer): string {
  let bits = 0, val = 0, out = "";
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function unbase32(s: string): Buffer {
  let bits = 0, val = 0; const out: number[] = [];
  for (const ch of s.replace(/=+$/, "").toUpperCase()) { const i = B32.indexOf(ch); if (i < 0) throw new Error("bad base32"); val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}

export function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", secret).update(msg).digest();
  const o = h[h.length - 1]! & 0xf;
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}
const STEP = 30_000;
const counterAt = (ms: number) => Math.floor(ms / STEP);

/** Returns the matching time-step counter, or null. Constant-time per candidate. */
export function matchTotp(secret: Buffer, code: string, nowMs = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const c = counterAt(nowMs); let hit: number | null = null;
  for (const k of [c - 1, c, c + 1]) {
    const a = Buffer.from(hotp(secret, k)); const b = Buffer.from(code);
    if (timingSafeEqual(a, b) && hit === null) hit = k;
  }
  return hit;
}

const key = (core: Core) => Buffer.from(hkdfSync("sha256", core.cfg.auditKey, Buffer.alloc(0), "ascend-mfa-secret-v1", 32));
function seal(core: Core, secret: Buffer): string {
  const iv = randomBytes(12); const c = createCipheriv("aes-256-gcm", key(core), iv);
  const ct = Buffer.concat([c.update(secret), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString("base64url")).join(".");
}
function open(core: Core, s: string): Buffer {
  const [iv, tag, ct] = s.split(".").map((p) => Buffer.from(p, "base64url"));
  const d = createDecipheriv("aes-256-gcm", key(core), iv!); d.setAuthTag(tag!);
  return Buffer.concat([d.update(ct!), d.final()]);
}

interface Row { user_id: string; secret_enc: string; enabled_at: string | null; last_counter: number }
const rowOf = (core: Core, userId: string) => core.db.get<Row>("SELECT user_id, secret_enc, enabled_at, last_counter FROM admin_mfa WHERE user_id = ?", userId);

export const mfaEnabled = (core: Core, userId: string) => !!rowOf(core, userId)?.enabled_at;
export const mfaRequiredBySetting = (core: Core) => core.settings.get("admin_mfa_required") === true;

export function status(core: Core, userId: string) {
  const r = rowOf(core, userId);
  const left = r?.enabled_at ? core.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM admin_recovery_codes WHERE user_id = ? AND used_at IS NULL", userId)?.c ?? 0 : 0;
  return { enabled: !!r?.enabled_at, pending: !!r && !r.enabled_at, required: mfaRequiredBySetting(core), recoveryCodesLeft: left };
}

/** Starts enrolment (or restarts an unfinished one). The caller has already re-verified the password. */
export function begin(core: Core, userId: string, accountLabel: string): { secret: string; otpauthUri: string } {
  const existing = rowOf(core, userId);
  if (existing?.enabled_at) throw conflict("Two-factor authentication is already on.", "mfa_already_enabled");
  const secret = randomBytes(20);
  core.db.run("INSERT INTO admin_mfa(user_id, secret_enc, created_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET secret_enc = excluded.secret_enc, created_at = excluded.created_at", userId, seal(core, secret), nowIso());
  const issuer = encodeURIComponent(String(core.settings.get("app_name")));
  const b32 = base32(secret);
  return { secret: b32.match(/.{1,4}/g)!.join(" "), otpauthUri: `otpauth://totp/${issuer}:${encodeURIComponent(accountLabel)}?secret=${b32}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30` };
}

export function newRecoveryCodes(): string[] {
  return Array.from({ length: 8 }, () => { const s = base32(randomBytes(7)).slice(0, 10).toLowerCase(); return `${s.slice(0, 5)}-${s.slice(5)}`; });
}
const normCode = (c: string) => c.trim().toLowerCase().replace(/\s+/g, "");

/** Confirms enrolment with a first valid code; returns the recovery codes (shown once). */
export function confirm(core: Core, userId: string, code: unknown): { recoveryCodes: string[] } {
  const r = rowOf(core, userId);
  if (!r) throw badRequest("Start setup first.", "mfa_not_started");
  if (r.enabled_at) throw conflict("Two-factor authentication is already on.", "mfa_already_enabled");
  const hit = typeof code === "string" ? matchTotp(open(core, r.secret_enc), code.replace(/\s+/g, "")) : null;
  if (hit === null) throw new HttpError(401, "That code isn't right. Check your authenticator app and try again.", "bad_mfa");
  const codes = newRecoveryCodes();
  core.db.tx(() => {
    core.db.run("UPDATE admin_mfa SET enabled_at = ?, last_counter = ? WHERE user_id = ?", nowIso(), hit, userId);
    core.db.run("DELETE FROM admin_recovery_codes WHERE user_id = ?", userId);
    for (const c of codes) core.db.run("INSERT INTO admin_recovery_codes(id, user_id, code_hash) VALUES (?,?,?)", newId(), userId, sha256(normCode(c)));
    core.audit.record({ actorId: userId, actorLabel: `admin:${userId.slice(0, 8)}`, action: "admin.mfa_enabled", targetType: "user", targetId: userId });
  });
  return { recoveryCodes: codes };
}

/** Verifies a TOTP or recovery code for sign-in. Throws bad_mfa on failure. Consumes the step / code on success. */
export function verify(core: Core, userId: string, code: string): void {
  const r = rowOf(core, userId);
  if (!r?.enabled_at) throw new HttpError(401, "Two-factor code required.", "bad_mfa");
  const compact = code.replace(/\s+/g, "");
  if (/^\d{6}$/.test(compact)) {
    const hit = matchTotp(open(core, r.secret_enc), compact);
    // Atomic compare-and-set so one code can't be spent twice concurrently.
    if (hit !== null && core.db.run("UPDATE admin_mfa SET last_counter = ? WHERE user_id = ? AND last_counter < ?", hit, userId, hit).changes === 1) return;
  } else {
    const used = core.db.run("UPDATE admin_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL", nowIso(), userId, sha256(normCode(code))).changes;
    if (used === 1) { core.audit.record({ actorId: userId, actorLabel: `admin:${userId.slice(0, 8)}`, action: "admin.mfa_recovery_used", targetType: "user", targetId: userId }); return; }
  }
  throw new HttpError(401, "That code isn't right.", "bad_mfa");
}

/** Turns MFA off. Refused while the platform requires it. Caller re-verified password and a current code. */
export function disable(core: Core, userId: string): void {
  if (mfaRequiredBySetting(core)) throw new HttpError(403, "Two-factor authentication is required for administrators on this platform.", "mfa_required_by_policy");
  core.db.tx(() => {
    core.db.run("DELETE FROM admin_mfa WHERE user_id = ?", userId);
    core.db.run("DELETE FROM admin_recovery_codes WHERE user_id = ?", userId);
    core.audit.record({ actorId: userId, actorLabel: `admin:${userId.slice(0, 8)}`, action: "admin.mfa_disabled", targetType: "user", targetId: userId });
  });
}
