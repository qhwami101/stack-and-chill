/**
 * Authentication: registration, e-mail verification, login, sessions, password reset/change, admin step-up.
 *  - Passwords: scrypt (see security/password.ts). Sessions: opaque 256-bit token in an HttpOnly cookie; only its SHA-256 is stored.
 *  - Account enumeration: login and "forgot password" respond identically for unknown and known e-mails; registration with
 *    verification required responds identically too (the verification link is what signs the new user in).
 *  - Throttling: per IP and per account, persisted, with temporary lockout.
 */
import { mfaEnabled, mfaRequiredBySetting, verify as verifyMfa } from "./mfa";
import { z } from "zod";
import type { Core, Client } from "../core";
import { HttpError, HOUR, MIN, addMs, badRequest, forbidden, newId, newToken, nowIso, sha256, tooMany, unauthorized, conflict } from "../lib/util";
import { dummyHash, hashPassword, needsRehash, passwordPolicy, verifyPassword } from "../security/password";
import { actorFromRole, type Actor } from "../security/rbac";
import { createDefaultAvatar } from "./avatar";

export const emailSchema = z.string().trim().toLowerCase().email().max(254);

export interface AuthUser {
  id: string; email: string | null; emailVerified: boolean; techName: string | null; status: "active" | "restricted" | "suspended" | "deleted";
  restrictedUntil: string | null; verified: boolean; onboardingStep: number; onboardingDone: boolean;
}
export interface SessionInfo { id: string; csrf: string; elevatedAt: string | null; createdAt: string }
export interface Authed { user: AuthUser; session: SessionInfo }

interface UserRow {
  id: string; email: string | null; email_verified_at: string | null; tech_name: string | null; status: AuthUser["status"];
  restricted_until: string | null; verified: number; onboarding_step: number; onboarding_done_at: string | null;
}
const toAuthUser = (r: UserRow): AuthUser => ({
  id: r.id, email: r.email, emailVerified: !!r.email_verified_at, techName: r.tech_name, status: r.status,
  restrictedUntil: r.restricted_until, verified: r.verified === 1, onboardingStep: r.onboarding_step, onboardingDone: !!r.onboarding_done_at,
});

export function securityEvent(core: Core, kind: string, userId: string | null, client: Client | null, detail?: Record<string, unknown>) {
  core.db.run("INSERT INTO security_events(at, user_id, kind, ip, user_agent, detail) VALUES (?,?,?,?,?,?)", nowIso(), userId, kind, client?.ip ?? null, client?.userAgent?.slice(0, 200) ?? null, detail ? JSON.stringify(detail) : null);
}

/* ───────────── throttling ───────────── */

const ACCT_FAIL_LIMIT = 10;
const WINDOW = 15 * MIN;

function throttleKey(kind: "ip" | "acct", v: string) { return `${kind}:${kind === "acct" ? sha256(v).slice(0, 32) : v}`; }

function assertNotLocked(core: Core, keys: string[]) {
  for (const k of keys) {
    const r = core.db.get<{ locked_until: string | null }>("SELECT locked_until FROM login_throttle WHERE key = ?", k);
    if (r?.locked_until && Date.parse(r.locked_until) > Date.now()) {
      throw tooMany("Too many attempts. Try again later.", Math.ceil((Date.parse(r.locked_until) - Date.now()) / 1000));
    }
  }
}
function recordFailure(core: Core, key: string, limit: number) {
  const now = Date.now();
  core.db.tx(() => {
    const r = core.db.get<{ failures: number; window_start: string }>("SELECT failures, window_start FROM login_throttle WHERE key = ?", key);
    const fresh = !r || now - Date.parse(r.window_start) > WINDOW;
    const failures = fresh ? 1 : r.failures + 1;
    // Exponential lockout once over the limit: 1, 2, 4 … capped at 30 minutes.
    const over = failures - limit;
    const lock = over > 0 ? addMs(now, Math.min(30 * MIN, MIN * 2 ** (over - 1))) : null;
    core.db.run("INSERT INTO login_throttle(key, failures, window_start, locked_until) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET failures=excluded.failures, window_start=excluded.window_start, locked_until=excluded.locked_until",
      key, failures, fresh ? new Date(now).toISOString() : r.window_start, lock);
  });
}
const clearFailures = (core: Core, key: string) => { core.db.run("DELETE FROM login_throttle WHERE key = ?", key); };

/* ───────────── tokens / mail ───────────── */

function issueEmailToken(core: Core, userId: string, kind: "verify" | "reset", ttlMs: number): string {
  const token = newToken();
  core.db.run("UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND kind = ? AND used_at IS NULL", nowIso(), userId, kind); // only the latest link works
  core.db.run("INSERT INTO email_tokens(id, user_id, kind, token_hash, created_at, expires_at) VALUES (?,?,?,?,?,?)", newId(), userId, kind, sha256(token), nowIso(), addMs(Date.now(), ttlMs));
  return token;
}

async function sendVerification(core: Core, userId: string, email: string) {
  const token = issueEmailToken(core, userId, "verify", 24 * HOUR);
  const ok = await core.mailer.send({ to: email, kind: "verify", subject: `Confirm your ${core.settings.get("app_name")} e-mail`, text: `Open this link to confirm your e-mail and sign in:\n${core.cfg.publicUrl}/verify?token=${token}\n\nThe link works once and expires in 24 hours. If you didn't sign up, ignore this message.` });
  if (!ok) securityEvent(core, "mail.not_delivered", userId, null, { kind: "verify" });
}

/* ───────────── sessions ───────────── */

export function createSession(core: Core, userId: string, client: Client): { token: string; csrf: string; maxAgeSec: number } {
  const token = newToken();
  const csrf = newToken();
  const days = core.settings.get("session_max_days");
  core.db.run("INSERT INTO sessions(id, user_id, csrf_token, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?,?,?)",
    sha256(token), userId, csrf, nowIso(), nowIso(), addMs(Date.now(), days * 24 * HOUR), client.ip, client.userAgent.slice(0, 200));
  return { token, csrf, maxAgeSec: days * 86400 };
}

export function resolveSession(core: Core, token: string | undefined): Authed | null {
  if (!token || token.length > 128) return null;
  const row = core.db.get<UserRow & { sid: string; csrf_token: string; elevated_at: string | null; s_created: string; last_seen_at: string; expires_at: string }>(
    `SELECT u.id, u.email, u.email_verified_at, u.tech_name, u.status, u.restricted_until, u.verified, u.onboarding_step, u.onboarding_done_at,
            s.id AS sid, s.csrf_token, s.elevated_at, s.created_at AS s_created, s.last_seen_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.revoked_at IS NULL`, sha256(token));
  if (!row || row.status === "deleted") return null;
  const now = Date.now();
  if (Date.parse(row.expires_at) <= now) return null;
  const idleMs = core.settings.get("session_idle_hours") * HOUR;
  if (now - Date.parse(row.last_seen_at) > idleMs) return null;
  if (now - Date.parse(row.last_seen_at) > MIN) core.db.run("UPDATE sessions SET last_seen_at = ? WHERE id = ?", nowIso(), row.sid);
  // Auto-lift expired restrictions.
  if (row.status === "restricted" && row.restricted_until && Date.parse(row.restricted_until) <= now) {
    core.db.run("UPDATE users SET status = 'active', restricted_until = NULL WHERE id = ? AND status = 'restricted'", row.id);
    row.status = "active"; row.restricted_until = null;
  }
  return { user: toAuthUser(row), session: { id: row.sid, csrf: row.csrf_token, elevatedAt: row.elevated_at, createdAt: row.s_created } };
}

export function revokeSession(core: Core, sessionId: string, userId?: string) {
  if (userId) core.db.run("UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL", nowIso(), sessionId, userId);
  else core.db.run("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", nowIso(), sessionId);
  core.realtime.closeSession(sessionId); // a revoked session must not keep receiving live data
}
export function revokeAllSessions(core: Core, userId: string, exceptSessionId?: string): number {
  const n = core.db.run("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?", nowIso(), userId, exceptSessionId ?? "").changes;
  core.realtime.closeUser(userId, exceptSessionId);
  return n;
}
export function listSessions(core: Core, userId: string, currentId: string) {
  return core.db.all<{ id: string; created_at: string; last_seen_at: string; ip: string | null; user_agent: string | null }>(
    "SELECT id, created_at, last_seen_at, ip, user_agent FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 50", userId, nowIso(),
  ).map((s) => ({ id: s.id.slice(0, 16), createdAt: s.created_at, lastSeenAt: s.last_seen_at, ip: s.ip, userAgent: s.user_agent, current: s.id === currentId, _full: s.id }));
}

/* ───────────── registration & verification ───────────── */

export const registerSchema = z.object({ email: emailSchema, password: z.string().min(1).max(200) });

export async function register(core: Core, input: unknown, client: Client): Promise<{ pendingVerification: boolean; session?: { token: string; csrf: string; maxAgeSec: number } }> {
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Enter a valid e-mail address and a password.");
  const { email, password } = parsed.data;
  if (!core.settings.get("registration_open")) throw forbidden("Registration is currently closed.");
  core.limiter.enforce(`reg:${client.ip}`, 10, HOUR, "Too many sign-up attempts from this network. Try again later.");
  const reason = passwordPolicy(password, { minLength: core.settings.get("password_min_length"), email });
  if (reason) throw badRequest(reason, "weak_password");
  const hash = await hashPassword(password, core.cfg.scrypt); // always hash, so timing doesn't reveal whether the e-mail exists
  const requireVerify = core.settings.get("require_email_verification");

  // A slot is used by a verified account, or by one still waiting for its link within a day, so stranger-made unverified accounts can't lock the owner out.
  const limit = core.settings.get("max_accounts_per_email");
  const used = core.db.get<{ c: number; id: string | null }>("SELECT COUNT(*) AS c, MIN(id) AS id FROM users WHERE email = ? AND status <> 'deleted' AND (email_verified_at IS NOT NULL OR created_at > ?)", email, new Date(Date.now() - 24 * HOUR).toISOString());
  const existing = (used?.c ?? 0) >= limit ? { id: used?.id ?? "" } : null;
  if (existing) {
    if (!requireVerify) throw conflict(`That e-mail address is already used for ${limit} accounts.`, "email_taken");
    await core.mailer.send({ to: email, kind: "notice", subject: `Your e-mail is already in use on ${core.settings.get("app_name")}`, text: `Someone tried to create another ${core.settings.get("app_name")} account with this e-mail address, which is already used for ${limit} accounts (the most one address can have). If it was you, sign in to one of your existing accounts or reset its password. If it wasn't you, you can ignore this message; nothing was created.` });
    securityEvent(core, "register.existing_email", existing.id, client);
    return { pendingVerification: true };
  }

  const id = newId(); const now = nowIso();
  try {
    core.db.tx(() => {
      core.db.run("INSERT INTO users(id, email, password_hash, created_at, last_seen_at) VALUES (?,?,?,?,?)", id, email, hash, now, now);
      core.db.run("INSERT INTO auth_identities(id, user_id, provider, provider_user_id, created_at) VALUES (?,?,?,?,?)", newId(), id, "password", id, now);
      core.db.run("INSERT INTO profiles(user_id, updated_at) VALUES (?,?)", id, now);
      createDefaultAvatar(core.db, id);
    });
  } catch (e) {
    if (e instanceof Error && /UNIQUE/.test(e.message)) {
      if (requireVerify) return { pendingVerification: true }; // lost a race with a concurrent sign-up for the same e-mail
      throw conflict("An account with that e-mail already exists.", "email_taken");
    }
    throw e;
  }
  securityEvent(core, "register", id, client);
  await sendVerification(core, id, email);
  if (requireVerify) return { pendingVerification: true };
  const session = createSession(core, id, client);
  return { pendingVerification: false, session };
}

export async function verifyEmail(core: Core, token: unknown, client: Client): Promise<{ session: { token: string; csrf: string; maxAgeSec: number } }> {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) throw badRequest("That link is invalid or has expired.", "bad_token");
  core.limiter.enforce(`verify:${client.ip}`, 30, 15 * MIN);
  const row = core.db.get<{ id: string; user_id: string; expires_at: string; used_at: string | null }>("SELECT id, user_id, expires_at, used_at FROM email_tokens WHERE token_hash = ? AND kind = 'verify'", sha256(token));
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) throw badRequest("That link is invalid or has expired.", "bad_token");
  core.db.tx(() => {
    core.db.run("UPDATE email_tokens SET used_at = ? WHERE id = ?", nowIso(), row.id);
    core.db.run("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", nowIso(), row.user_id);
    core.db.run("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", nowIso(), row.user_id); // nothing opened before proof of ownership survives it
  });
  const u = core.db.get<{ status: string }>("SELECT status FROM users WHERE id = ?", row.user_id);
  if (!u || u.status === "deleted" || u.status === "suspended") throw forbidden("This account can't be used.");
  securityEvent(core, "email.verified", row.user_id, client);
  return { session: createSession(core, row.user_id, client) };
}

export async function resendVerification(core: Core, user: AuthUser, _client: Client) {
  if (user.emailVerified || !user.email) return;
  core.limiter.enforce(`resend:${user.id}`, 3, HOUR, "You've requested several links. Check your inbox or try again later.");
  await sendVerification(core, user.id, user.email);
}

/* ───────────── login / logout ───────────── */

export const loginSchema = z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().min(1).max(200), techName: z.string().trim().max(40).optional() });

export async function login(core: Core, input: unknown, client: Client): Promise<{ session: { token: string; csrf: string; maxAgeSec: number }; userId: string }> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Enter your e-mail and password.");
  const { email, password } = parsed.data;
  // F7: the per-account lock is scoped to (account, IP) so a stranger can't lock the owner out from elsewhere;
  // a much higher account-wide ceiling still stops distributed guessing.
  const ipKey = throttleKey("ip", client.ip); const acctKey = throttleKey("acct", `${email}|${client.ip}`); const acctAllKey = throttleKey("acct", `all|${email}`);
  assertNotLocked(core, [ipKey, acctKey, acctAllKey]);
  core.limiter.enforce(`auth:${client.ip}`, core.settings.get("rate_auth_per_15min"), 15 * MIN, "Too many attempts. Try again later.");

  // One e-mail can own several accounts, each with its own password. Check the password against each candidate; if it opens more than one,
  // the person picks which (only after proving the password, so the list of Tech Names isn't visible to strangers).
  type Row = { id: string; password_hash: string | null; status: string; email_verified_at: string | null; tech_name: string | null };
  let rows = core.db.all<Row>("SELECT id, password_hash, status, email_verified_at, tech_name FROM users WHERE email = ? AND status <> 'deleted' AND is_virtual = 0 ORDER BY created_at", email);
  if (parsed.data.techName) { const want = parsed.data.techName.replace(/^@/, "").toLowerCase(); rows = rows.filter((r) => r.tech_name?.toLowerCase() === want); }
  const matches: Row[] = [];
  if (rows.length === 0) await verifyPassword(password, await dummyHash(core.cfg.scrypt));
  for (const r of rows) if (r.password_hash && (await verifyPassword(password, r.password_hash))) matches.push(r);
  if (matches.length > 1) { clearFailures(core, acctKey); throw new HttpError(409, "More than one account uses this e-mail and password. Choose which one to open.", "choose_account", { accounts: matches.map((m) => m.tech_name ?? "(not chosen yet)") }); }
  const row = matches[0]; const ok = !!row;
  if (!row || !row.password_hash || !ok || row.status === "deleted") {
    recordFailure(core, acctKey, ACCT_FAIL_LIMIT); recordFailure(core, acctAllKey, ACCT_FAIL_LIMIT * 8); recordFailure(core, ipKey, 30);
    securityEvent(core, "login.failed", rows[0]?.id ?? null, client);
    throw new HttpError(401, "Incorrect e-mail or password.", "bad_credentials");
  }
  clearFailures(core, acctKey);
  // Whoever registered an address first must not hold a session on it before the address is proven. Only someone who knows the
  // password reaches this message, so it isn't an enumeration oracle.
  if (!row.email_verified_at && core.settings.get("require_email_verification")) throw new HttpError(403, "Confirm your e-mail first. We sent you a link when you signed up.", "email_unverified");
  if (needsRehash(row.password_hash, core.cfg.scrypt)) core.db.run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(password, core.cfg.scrypt), row.id);
  core.db.run("UPDATE users SET last_seen_at = ? WHERE id = ?", nowIso(), row.id);
  core.db.run("UPDATE admin_profiles SET last_login_at = ? WHERE user_id = ?", nowIso(), row.id);
  securityEvent(core, "login.ok", row.id, client);
  return { session: createSession(core, row.id, client), userId: row.id };
}

/* ───────────── password reset / change ───────────── */

export async function forgotPassword(core: Core, input: unknown, client: Client): Promise<void> {
  const parsed = z.object({ email: emailSchema }).safeParse(input);
  if (!parsed.success) return; // same response as success
  core.limiter.enforce(`forgot:${client.ip}`, 5, HOUR, "Too many requests. Try again later.");
  core.limiter.enforce(`forgot-acct:${sha256(parsed.data.email).slice(0, 24)}`, 3, HOUR, "Too many requests. Try again later.");
  const accts = core.db.all<{ id: string; status: string; tech_name: string | null }>("SELECT id, status, tech_name FROM users WHERE email = ? AND status <> 'deleted' AND is_virtual = 0 ORDER BY created_at", parsed.data.email);
  for (const u of accts) {
  const token = issueEmailToken(core, u.id, "reset", HOUR);
  // Not awaited: the response time must not reveal whether the address has an account.
  void core.mailer.send({ to: parsed.data.email, kind: "reset", subject: `Reset your ${core.settings.get("app_name")} password${u.tech_name ? ` (@${u.tech_name})` : ""}`, text: `${u.tech_name ? `This is for the account @${u.tech_name}.\n` : ""}Use this link to choose a new password (valid for 1 hour, works once):\n${core.cfg.publicUrl}/reset?token=${token}\n\nIf you didn't ask for this, you can ignore the message; your password has not changed.` }).catch(() => { /* delivery failures are not shown to the requester */ });
  securityEvent(core, "password.reset_requested", u.id, client);
  }
}

export async function resetPassword(core: Core, input: unknown, client: Client): Promise<void> {
  const parsed = z.object({ token: z.string().min(20).max(100), password: z.string().min(1).max(200) }).safeParse(input);
  if (!parsed.success) throw badRequest("That link is invalid or has expired.", "bad_token");
  core.limiter.enforce(`reset:${client.ip}`, 10, 15 * MIN);
  const row = core.db.get<{ id: string; user_id: string; expires_at: string; used_at: string | null; email: string | null; tech_name: string | null }>(
    "SELECT t.id, t.user_id, t.expires_at, t.used_at, u.email, u.tech_name FROM email_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.kind = 'reset'", sha256(parsed.data.token));
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) throw badRequest("That link is invalid or has expired.", "bad_token");
  const policy = passwordPolicy(parsed.data.password, { minLength: core.settings.get("password_min_length"), ...(row.email ? { email: row.email } : {}), techName: row.tech_name });
  if (policy) throw badRequest(policy, "weak_password");
  const hash = await hashPassword(parsed.data.password, core.cfg.scrypt);
  core.db.tx(() => {
    const used = core.db.run("UPDATE email_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL", nowIso(), row.id);
    if (used.changes !== 1) throw badRequest("That link is invalid or has expired.", "bad_token"); // lost a race with another use
    core.db.run("UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", hash, nowIso(), row.user_id);
    revokeAllSessions(core, row.user_id);
  });
  clearFailures(core, throttleKey("acct", row.email ?? ""));
  securityEvent(core, "password.reset", row.user_id, client);
}

export async function changePassword(core: Core, authed: Authed, input: unknown, client: Client): Promise<void> {
  const parsed = z.object({ current: z.string().min(1).max(200), next: z.string().min(1).max(200) }).safeParse(input);
  if (!parsed.success) throw badRequest("Enter your current and new password.");
  core.limiter.enforce(`chpw:${authed.user.id}`, 10, 15 * MIN);
  const row = core.db.get<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = ?", authed.user.id);
  if (!row?.password_hash || !(await verifyPassword(parsed.data.current, row.password_hash))) throw new HttpError(401, "Your current password is incorrect.", "bad_credentials");
  const policy = passwordPolicy(parsed.data.next, { minLength: core.settings.get("password_min_length"), ...(authed.user.email ? { email: authed.user.email } : {}), techName: authed.user.techName });
  if (policy) throw badRequest(policy, "weak_password");
  const hash = await hashPassword(parsed.data.next, core.cfg.scrypt);
  core.db.tx(() => {
    core.db.run("UPDATE users SET password_hash = ? WHERE id = ?", hash, authed.user.id);
    revokeAllSessions(core, authed.user.id, authed.session.id);
  });
  securityEvent(core, "password.changed", authed.user.id, client);
}

/* ───────────── admin context & step-up ───────────── */

export function loadAdminActor(core: Core, userId: string): Actor | null {
  const r = core.db.get<{ role_id: string }>(
    `SELECT a.role_id FROM admin_profiles p JOIN admin_role_assignments a ON a.user_id = p.user_id AND a.revoked_at IS NULL
       JOIN users u ON u.id = p.user_id WHERE p.user_id = ? AND p.status = 'active' AND u.status <> 'deleted'`, userId);
  return r ? actorFromRole(userId, r.role_id) : null;
}

export function isElevated(core: Core, authed: Authed, maxAgeMs?: number): boolean {
  if (!authed.session.elevatedAt) return false;
  const age = Date.now() - Date.parse(authed.session.elevatedAt);
  return age >= 0 && age < (maxAgeMs ?? core.settings.get("admin_elevation_minutes") * MIN);
}

export async function elevate(core: Core, authed: Authed, input: unknown, client: Client): Promise<void> {
  const parsed = z.object({ password: z.string().min(1).max(200), code: z.string().max(40).optional() }).safeParse(input);
  if (!parsed.success) throw badRequest("Enter your password.");
  if (!loadAdminActor(core, authed.user.id)) throw forbidden();
  assertNotLocked(core, [throttleKey("acct", `elev:${authed.user.id}`)]);
  const row = core.db.get<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = ?", authed.user.id);
  if (!row?.password_hash || !(await verifyPassword(parsed.data.password, row.password_hash))) {
    recordFailure(core, throttleKey("acct", `elev:${authed.user.id}`), 5);
    securityEvent(core, "admin.elevate_failed", authed.user.id, client);
    throw new HttpError(401, "Incorrect password.", "bad_credentials");
  }
  // Second factor: asked for only after the password is right, and counted against the same throttle.
  if (mfaEnabled(core, authed.user.id)) {
    if (!parsed.data.code?.trim()) throw new HttpError(401, "Enter the code from your authenticator app.", "mfa_required");
    try { verifyMfa(core, authed.user.id, parsed.data.code); }
    catch (e) { recordFailure(core, throttleKey("acct", `elev:${authed.user.id}`), 5); securityEvent(core, "admin.mfa_failed", authed.user.id, client); throw e; }
  } else if (mfaRequiredBySetting(core)) {
    throw new HttpError(403, "Your organisation requires two-factor authentication. Set it up to continue.", "mfa_enrollment_required");
  }
  clearFailures(core, throttleKey("acct", `elev:${authed.user.id}`));
  core.db.run("UPDATE sessions SET elevated_at = ? WHERE id = ?", nowIso(), authed.session.id);
  securityEvent(core, "admin.elevated", authed.user.id, client);
}

export const unauth = unauthorized;
