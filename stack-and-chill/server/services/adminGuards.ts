import type { Db } from "../db";
import { conflict } from "../lib/util";

/** Number of ACTIVE super administrators, optionally excluding one user. */
export function activeSuperAdmins(db: Db, excludeUserId?: string): number {
  return db.get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM admin_profiles p JOIN admin_role_assignments a ON a.user_id = p.user_id AND a.revoked_at IS NULL JOIN users u ON u.id = p.user_id
      WHERE p.status = 'active' AND a.role_id = 'super_admin' AND u.status <> 'deleted' AND p.user_id <> ?`, excludeUserId ?? "")?.c ?? 0;
}
/** Throw if removing/demoting/disabling/erasing `userId` would leave zero active super administrators. Call inside the same transaction as the change. */
export function assertNotLastSuperAdmin(db: Db, userId: string) {
  const isSuper = db.get("SELECT 1 AS x FROM admin_profiles p JOIN admin_role_assignments a ON a.user_id = p.user_id AND a.revoked_at IS NULL WHERE p.user_id = ? AND p.status = 'active' AND a.role_id = 'super_admin'", userId);
  if (isSuper && activeSuperAdmins(db, userId) === 0) throw conflict("This is the last active Super Administrator. Appoint another one first.", "last_super_admin");
}
