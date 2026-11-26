import type { Core } from "../core";
import { newId, nowIso, conflict, notFound } from "../lib/util";
import { activeSuperAdmins } from "./adminGuards";

/**
 * Promote an EXISTING, e-mail-verified account to Super Administrator. Used by scripts/create-admin.ts (operator with shell access)
 * so there is never a default or hidden admin credential. Refuses if any active super admin already exists unless `force` is set.
 * Recorded in the audit log as actor "system:cli".
 */
function accountByEmail<T extends { id: string }>(core: Core, sql: string, email: string, techName?: string): T | undefined {
  const rows = core.db.all<T & { tech_name: string | null }>(`${sql} AND u.is_virtual = 0 ${techName ? "AND lower(u.tech_name) = ?" : ""}`, ...(techName ? [email.trim().toLowerCase(), techName.replace(/^@/, "").toLowerCase()] : [email.trim().toLowerCase()]));
  if (rows.length > 1) throw conflict(`${rows.length} accounts use that e-mail: ${rows.map((r) => "@" + r.tech_name).join(", ")}. Add the Tech Name as a second argument.`);
  return rows[0];
}
export function promoteToSuperAdmin(core: Core, email: string, opts: { force?: boolean; techName?: string } = {}): { userId: string } {
  return core.db.tx(() => {
    const u = accountByEmail<{ id: string; email_verified_at: string | null; status: string }>(core,
      "SELECT u.id, u.tech_name, u.email_verified_at, u.status FROM users u WHERE u.email = ? AND u.status = 'active'", email, opts.techName);
    if (!u || u.status !== "active") throw notFound("No active account with that e-mail. Register it first.");
    if (!u.email_verified_at) throw conflict("Verify the e-mail address before promoting the account.");
    if (!opts.force && activeSuperAdmins(core.db) > 0) throw conflict("A Super Administrator already exists. Use the admin console to invite others.");
    const now = nowIso();
    core.db.run("INSERT OR IGNORE INTO admin_profiles(user_id, status, description, created_by, created_at) VALUES (?, 'active', 'Bootstrap', 'system:cli', ?)", u.id, now);
    core.db.run("UPDATE admin_role_assignments SET revoked_at = ?, revoked_by = 'system:cli' WHERE user_id = ? AND revoked_at IS NULL", now, u.id);
    core.db.run("INSERT INTO admin_role_assignments(id, user_id, role_id, granted_by, granted_at) VALUES (?,?,?,?,?)", newId(), u.id, "super_admin", "system:cli", now);
    core.audit.record({ actorId: null, actorLabel: "system:cli", action: "admin.bootstrap", targetType: "user", targetId: u.id, detail: { role: "super_admin" } });
    return { userId: u.id };
  });
}

/** Operator-only recovery for a lost authenticator: removes an admin's MFA enrolment and revokes their sessions. Audited as "system:cli". */
export function resetAdminMfa(core: Core, email: string, techName?: string): { userId: string } {
  return core.db.tx(() => {
    const u = accountByEmail<{ id: string }>(core, "SELECT u.id, u.tech_name FROM users u JOIN admin_profiles p ON p.user_id = u.id WHERE u.email = ?", email, techName);
    if (!u) throw notFound("No administrator with that e-mail.");
    core.db.run("DELETE FROM admin_mfa WHERE user_id = ?", u.id);
    core.db.run("DELETE FROM admin_recovery_codes WHERE user_id = ?", u.id);
    core.db.run("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", nowIso(), u.id);
    core.audit.record({ actorId: null, actorLabel: "system:cli", action: "admin.mfa_reset", targetType: "user", targetId: u.id });
    return { userId: u.id };
  });
}
