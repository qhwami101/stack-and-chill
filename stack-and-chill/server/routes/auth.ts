import { z } from "zod";
import type { Router, Ctx } from "../http/router";
import { clearCookie, sessionCookie } from "../http/cookies";
import * as auth from "../services/auth";
import * as users from "../services/users";
import * as avatar from "../services/avatar";
import * as uploads from "../services/uploads";
import * as accounts from "../services/accounts";
import { unreadNotifications, getPrefs, setPrefs } from "../services/notifications";
import { unreadMessages } from "../services/messages";
import { listCategories } from "../services/communities";
import { HttpError, badRequest, unauthorized, nowIso, MIN } from "../lib/util";
import type { Me } from "../../src/data/types";

export const needUser = (c: Ctx): auth.Authed => { if (!c.authed) throw unauthorized(); return c.authed; };

export function buildMe(c: Ctx, a: auth.Authed): Me {
  const u = a.user;
  return {
    id: u.id, email: u.email, emailVerified: u.emailVerified, techName: u.techName, status: u.status, restrictedUntil: u.restrictedUntil, verified: u.verified,
    onboardingStep: u.onboardingStep, onboardingDone: u.onboardingDone, isAdmin: !!c.admin, csrf: a.session.csrf,
    unread: { notifications: unreadNotifications(c.core.db, u.id), messages: unreadMessages(c.core.db, u.id) }, deletionPending: accounts.pendingDeletion(c.core, u.id),
  };
}

const publicConfig = (c: Ctx) => ({ settings: c.core.settings.all(true), flags: Object.fromEntries(c.core.settings.allFlags().map((f) => [f.key, f.enabled])), categories: listCategories(c.core.db) });

export function registerAuthRoutes(r: Router) {
  r.get("/api/health", "none", (c) => { c.core.db.get("SELECT 1"); return { ok: true, time: nowIso() }; });
  r.get("/api/config", "none", (c) => publicConfig(c));

  r.post("/api/auth/register", "none", async (c) => {
    const res = await auth.register(c.core, await c.json(), c.client);
    if (res.session) c.setCookie(sessionCookie(c.core.cfg, res.session.token, res.session.maxAgeSec));
    return { ok: true, pendingVerification: res.pendingVerification };
  }, { csrf: false });
  r.post("/api/auth/verify", "none", async (c) => {
    const body = (await c.json()) as { token?: unknown };
    const { session } = await auth.verifyEmail(c.core, body.token, c.client);
    c.setCookie(sessionCookie(c.core.cfg, session.token, session.maxAgeSec));
    return { ok: true };
  }, { csrf: false });
  r.post("/api/auth/resend", "user", async (c) => { await auth.resendVerification(c.core, needUser(c).user, c.client); return { ok: true }; });
  r.post("/api/auth/login", "none", async (c) => {
    const { session, userId } = await auth.login(c.core, await c.json(), c.client);
    c.setCookie(sessionCookie(c.core.cfg, session.token, session.maxAgeSec));
    const a = auth.resolveSession(c.core, session.token)!;
    void userId;
    return { ok: true, me: buildMe({ ...c, admin: auth.loadAdminActor(c.core, a.user.id) }, a) };
  }, { csrf: false });
  r.post("/api/auth/logout", "none", (c) => {
    if (c.authed) { auth.revokeSession(c.core, c.authed.session.id); auth.securityEvent(c.core, "logout", c.authed.user.id, c.client); c.core.realtime.closeUser(c.authed.user.id); }
    c.setCookie(clearCookie(c.core.cfg));
    return { ok: true };
  });
  r.post("/api/auth/forgot", "none", async (c) => { await auth.forgotPassword(c.core, await c.json(), c.client); return { ok: true }; }, { csrf: false });
  r.post("/api/auth/reset", "none", async (c) => { await auth.resetPassword(c.core, await c.json(), c.client); return { ok: true }; }, { csrf: false });
  r.post("/api/auth/change-password", "user", async (c) => { await auth.changePassword(c.core, needUser(c), await c.json(), c.client); return { ok: true }; });

  r.get("/api/me", "none", (c) => (c.authed ? { me: buildMe(c, c.authed), ...publicConfig(c) } : { me: null, ...publicConfig(c) }));
  r.get("/api/me/sessions", "user", (c) => { const a = needUser(c); return auth.listSessions(c.core, a.user.id, a.session.id).map(({ _full, ...s }) => { void _full; return s; }); });
  r.del("/api/me/sessions/:ref", "user", (c) => {
    const a = needUser(c);
    const s = auth.listSessions(c.core, a.user.id, a.session.id).find((x) => x.id === c.params.ref);
    if (!s) throw new HttpError(404, "Session not found.", "not_found");
    auth.revokeSession(c.core, s._full, a.user.id); auth.securityEvent(c.core, "session.revoked", a.user.id, c.client);
    return { ok: true };
  });
  r.post("/api/me/sessions/revoke-others", "user", (c) => { const a = needUser(c); const n = auth.revokeAllSessions(c.core, a.user.id, a.session.id); auth.securityEvent(c.core, "sessions.revoked_others", a.user.id, c.client, { count: n }); return { revoked: n }; });

  r.get("/api/me/export", "user", (c) => {
    const a = needUser(c); c.core.limiter.enforce(`export:${a.user.id}`, 3, 60 * MIN, "You can export your data a few times per hour.");
    c.res.setHeader("Content-Disposition", 'attachment; filename="stackchill-export.json"');
    return accounts.exportMyData(c.core, a.user.id);
  });
  r.post("/api/me/delete", "user", async (c) => { const a = needUser(c); const b = (await c.json()) as { password?: unknown }; return accounts.requestDeletion(c.core, a, b.password); });
  r.del("/api/me/delete", "user", (c) => { accounts.cancelDeletion(c.core, needUser(c).user.id); return { ok: true }; });

  // Tech Names
  r.get("/api/tech-names/check", "none", (c) => {
    c.core.limiter.enforce(`tn:${c.client.ip}`, 90, MIN, "Slow down a little.");
    const name = c.url.searchParams.get("name") ?? "";
    if (name.length > 40) return { ok: false, reason: "Use at most 20 characters." };
    const { ok, reason } = users.techNameAvailability(c.core, c.authed?.user.id ?? null, name);
    return ok ? { ok: true } : { ok: false, reason };
  });
  r.put("/api/me/tech-name", "user", async (c) => {
    const a = needUser(c); const b = (await c.json()) as { techName?: unknown };
    if (a.user.status === "suspended") throw new HttpError(403, "Your account is suspended.", "forbidden");
    return { techName: users.claimTechName(c.core, a.user.id, b.techName) };
  });

  // Profile
  r.get("/api/users/by-name/:techName", "none", (c) => users.profileByTechName(c.core, c.authed?.user.id ?? null, c.params.techName!));
  r.put("/api/me/profile", "user", async (c) => { const a = needUser(c); users.updateProfile(c.core, a.user.id, await c.json()); return users.buildUsers(c.core.db, a.user.id, [a.user.id])[0] ?? null; });
  r.get("/api/me/profile", "user", (c) => { const a = needUser(c); return users.buildUsers(c.core.db, a.user.id, [a.user.id])[0] ?? null; });
  r.put("/api/me/onboarding", "user", async (c) => users.setOnboarding(c.core, needUser(c).user.id, await c.json()));

  // Avatar
  r.get("/api/me/avatar", "user", (c) => avatar.getAvatar(c.core.db, needUser(c).user.id));
  r.put("/api/me/avatar", "user", async (c) => { const a = needUser(c); if (a.user.status === "suspended") throw new HttpError(403, "Your account is suspended.", "forbidden"); const cfg = avatar.saveAvatar(c.core.db, a.user.id, await c.json()); users.refreshIndex(c.core, a.user.id); return cfg; });
  r.post("/api/me/avatar/photo", "user", async (c) => {
    const a = needUser(c);
    const body = await c.raw(c.core.settings.get("upload_max_bytes") + 1024);
    const up = await uploads.saveUpload(c.core, a, body, { alt: "", purpose: "post", avatar: true });
    const cfg = avatar.setPhoto(c.core.db, a.user.id, up.id); users.refreshIndex(c.core, a.user.id); return cfg;
  });
  r.del("/api/me/avatar/photo", "user", (c) => { const a = needUser(c); const cfg = avatar.setPhoto(c.core.db, a.user.id, null); users.refreshIndex(c.core, a.user.id); return cfg; });
  r.get("/api/me/avatar/presets", "user", (c) => avatar.listPresets(c.core.db, needUser(c).user.id));
  r.post("/api/me/avatar/presets", "user", async (c) => { const b = (await c.json()) as { name?: unknown; config?: unknown }; return avatar.addPreset(c.core.db, needUser(c).user.id, b.name, b.config); });
  r.del("/api/me/avatar/presets/:id", "user", (c) => { if (!avatar.deletePreset(c.core.db, needUser(c).user.id, c.params.id!)) throw new HttpError(404, "Preset not found.", "not_found"); return { ok: true }; });

  // Follows / blocks / people
  r.put("/api/users/:id/follow", "user", (c) => { const a = needUser(c); require_write(c, a); return users.setFollow(c.core, a.user.id, c.params.id!, true); });
  r.del("/api/users/:id/follow", "user", (c) => users.setFollow(c.core, needUser(c).user.id, c.params.id!, false));
  r.put("/api/users/:id/block", "user", (c) => { users.setBlock(c.core, needUser(c).user.id, c.params.id!, true); return { ok: true }; });
  r.del("/api/users/:id/block", "user", (c) => { users.setBlock(c.core, needUser(c).user.id, c.params.id!, false); return { ok: true }; });
  r.get("/api/me/blocks", "user", (c) => users.listBlocked(c.core.db, needUser(c).user.id));
  r.get("/api/users/:id/followers", "none", (c) => users.listFollowPage(c.core.db, c.authed?.user.id ?? null, c.params.id!, "followers", c.url.searchParams.get("cursor")));
  r.get("/api/users/:id/following", "none", (c) => users.listFollowPage(c.core.db, c.authed?.user.id ?? null, c.params.id!, "following", c.url.searchParams.get("cursor")));
  r.get("/api/suggestions/users", "user", (c) => users.suggestUsers(c.core.db, needUser(c).user.id, Math.min(12, Number(c.url.searchParams.get("limit") ?? 6) || 6)));

  r.get("/api/notifications/prefs", "user", (c) => getPrefs(c.core, needUser(c).user.id));
  r.put("/api/notifications/prefs", "user", async (c) => { const a = needUser(c); setPrefs(c.core, a.user.id, await c.json()); return getPrefs(c.core, a.user.id); });

  // Dev-only outbox so a developer can complete verification without real e-mail. Never available in production (config refuses to start).
  r.get("/api/dev/outbox", "none", (c) => {
    const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(c.client.ip);
    if (!c.core.cfg.devOutbox || c.core.cfg.env === "production" || !local || c.core.cfg.trustProxy) throw new HttpError(404, "Not found.", "not_found");
    return c.core.mailer.readOutbox(10);
  });
}

function require_write(c: Ctx, a: auth.Authed) {
  if (a.user.status === "suspended" || a.user.status === "restricted") throw new HttpError(403, "Your account can't do that right now.", "forbidden");
  void c; void badRequest; void z;
}
