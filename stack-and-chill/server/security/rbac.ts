/**
 * Role-based access control. This file is the single source of truth for what each admin role may do;
 * `syncRoles` mirrors it into the roles/role_permissions tables at startup so the database and the UI agree.
 * Handlers must call `can()` / `requirePermission()` on the *server-loaded* actor. Client-supplied roles are never read.
 */
import type { Db } from "../db";
import { forbidden } from "../lib/util";

export const PERMISSIONS = {
  "analytics.read": "View dashboards and analytics",
  "users.read": "Search users and view account status",
  "users.moderate": "Warn, restrict, suspend and reinstate accounts",
  "users.verify": "Grant or remove the verified badge",
  "users.deletion": "Process account deletion requests",
  "users.virtual": "Create and operate clearly-labelled simulated test accounts",
  "reports.read": "View the report queue",
  "reports.resolve": "Action or dismiss reports; handle appeals",
  "content.remove": "Remove or restore posts, comments and media",
  "communities.manage": "Manage and archive communities",
  "admins.read": "View administrator profiles and roles",
  "admins.manage": "Invite administrators, assign roles, disable accounts",
  "settings.read": "View platform settings",
  "settings.write": "Change platform settings and feature flags",
  "announcements.manage": "Publish platform announcements",
  "audit.read": "Read the admin audit log and security events",
  "scans.read": "View site audit reports",
  "scans.run": "Run site audit scans",
  "ops.read": "View jobs, backups and service health",
  "data.export": "Export aggregate platform data",
} as const;
export type Permission = keyof typeof PERMISSIONS;
const ALL = Object.keys(PERMISSIONS) as Permission[];

export interface RoleDef { id: string; name: string; description: string; rank: number; permissions: readonly Permission[] }

/** `rank`: lower = more powerful. Used so an admin can never act on, or grant, a role stronger than their own. */
export const ROLES: readonly RoleDef[] = [
  { id: "super_admin", name: "Super Administrator", rank: 0, description: "Full control, including administrator management.", permissions: ALL },
  {
    id: "platform_admin", name: "Platform Administrator", rank: 1, description: "Runs the platform day to day. Cannot manage administrators.",
    permissions: ["analytics.read", "users.read", "users.moderate", "users.verify", "users.deletion", "users.virtual", "reports.read", "reports.resolve", "content.remove", "communities.manage", "admins.read", "settings.read", "settings.write", "announcements.manage", "scans.read", "scans.run", "ops.read", "data.export"],
  },
  {
    id: "security_auditor", name: "Security Auditor", rank: 2, description: "Read-only access to audit logs, scans and configuration; can run scans.",
    permissions: ["analytics.read", "admins.read", "settings.read", "audit.read", "scans.read", "scans.run", "ops.read"],
  },
  {
    id: "content_moderator", name: "Content Moderator", rank: 3, description: "Reviews reports and removes content. No access to settings or private messages.",
    permissions: ["users.read", "users.moderate", "reports.read", "reports.resolve", "content.remove"],
  },
  {
    id: "community_moderator", name: "Community Moderator", rank: 4, description: "Moderates reports raised inside communities only.",
    permissions: ["reports.read", "reports.resolve", "content.remove"],
  },
  { id: "analytics_viewer", name: "Analytics Viewer", rank: 5, description: "Read-only dashboards.", permissions: ["analytics.read"] },
];

const BY_ID = new Map(ROLES.map((r) => [r.id, r]));
export const roleById = (id: string) => BY_ID.get(id);

export interface Actor {
  userId: string;
  roleId: string;
  permissions: ReadonlySet<Permission>;
  rank: number;
}

export const can = (actor: Actor | null | undefined, perm: Permission): boolean => !!actor && actor.permissions.has(perm);
export function requirePermission(actor: Actor | null | undefined, perm: Permission): asserts actor is Actor {
  if (!can(actor, perm)) throw forbidden();
}

export function actorFromRole(userId: string, roleId: string): Actor | null {
  const role = BY_ID.get(roleId);
  return role ? { userId, roleId, permissions: new Set(role.permissions), rank: role.rank } : null;
}

/** An actor may grant a role only if they hold every permission in it AND it isn't stronger than their own rank. */
export function canGrantRole(actor: Actor, targetRoleId: string): boolean {
  const role = BY_ID.get(targetRoleId);
  if (!role || !can(actor, "admins.manage")) return false;
  return role.rank >= actor.rank && role.permissions.every((p) => actor.permissions.has(p));
}

export function syncRoles(db: Db): void {
  db.tx(() => {
    for (const r of ROLES) {
      db.run("INSERT INTO roles(id, name, description, rank) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, rank=excluded.rank", r.id, r.name, r.description, r.rank);
      db.run("DELETE FROM role_permissions WHERE role_id = ?", r.id);
      for (const p of r.permissions) db.run("INSERT INTO role_permissions(role_id, permission) VALUES (?,?)", r.id, p);
    }
  });
}
