import { call, ApiError } from "../data/api";
import type { UserLite } from "../data/types";

export { ApiError };
const get = <T,>(p: string) => call<T>("GET", p);

export interface AdminSession { role: string; roleName: string; permissions: string[]; elevated: boolean; elevatedFresh: boolean; elevationMinutes: number }
export interface Overview {
  generatedAt: string;
  users: { total: number; newToday: number; new7d: number; new30d: number; dau: number; wau: number; mau: number; suspended: number; restricted: number; verified: number };
  retention: { day7: { cohort: number; kept: number; rate: number | null }; day30: { cohort: number; kept: number; rate: number | null } };
  content: { posts: number; comments: number; reactions: number; snippets: number; memes: number; media: number; communities: number };
  moderation: { openReports: number; openAppeals: number; pendingDeletions: number };
  storage: { uploadBytes: number };
  api: { requests24h: number; errors24h: number; errorRatePct: number | null; p95Ms: number | null };
  chainOk: boolean | null;
}
export interface Series { metric: string; days: number; points: { day: string; value: number }[] }
export interface AdminUserRow { id: string; techName: string | null; displayName: string | null; emailMasked: string | null; status: string; verified: boolean; joined: string; lastSeen: string | null; isAdmin: boolean }
export interface AdminUserDetail { id: string; techName: string | null; emailMasked: string | null; emailVerified: boolean; status: string; restrictedUntil: string | null; verified: boolean; joined: string; lastSeen: string | null; counts: { posts: number; comments: number; reportsAgainst: number }; history: { id: string; action: string; reason: string; created_at?: string; at?: string; expires_at?: string | null }[]; auditEvents?: { seq: number; at: string; action: string; actor_label: string }[]; deletionPending: string | null }
export interface ReportRow { id: string; targetType: string; targetId: string; targetUser: { id: string; techName: string | null } | null; reason: string; details: string; snapshot: Record<string, unknown> | null; status: string; at: string; inCommunity: boolean; note: string | null }
export interface RoleRow { id: string; name: string; description: string; rank: number; permissions: string[]; grantable: boolean }
export interface AdminRow { userId: string; techName: string | null; displayName: string | null; avatar: UserLite["avatar"] | null; emailMasked: string | null; role: string; roleName: string; permissions: string[]; status: string; description: string; lastLogin: string | null; created: string; isSelf: boolean }
export interface SettingRow { key: string; label: string; public: boolean; value: unknown }
export interface Finding { checkId: string; category: string; name: string; severity: string; status: string; component: string; evidence: string; remediation: string; simulated: number; at: string }
export interface ScanSummary { pass: number; fail: number; manual: number; unsupported: number; error: number; failBySeverity: Record<string, number>; disclaimer: string }
export interface ScanFull { id: string; started_at: string; finished_at: string | null; status: string; summary: ScanSummary; findings: Finding[] }
export interface AuditRow { seq: number; id: string; at: string; actor: string; actorId: string | null; action: string; targetType: string | null; targetId: string | null; detail: Record<string, unknown> | null; hash: string }
export interface Integration { key: string; label: string; status: string; note: string }

export interface VirtualRow { id: string; techName: string | null; displayName: string | null; created: string; posts: number }
export const A = {
  session: () => get<AdminSession>("/api/admin/session"),
  elevate: (password: string, code?: string) => call("POST", "/api/admin/elevate", code ? { password, code } : { password }),
  mfaStatus: () => get<{ enabled: boolean; pending: boolean; required: boolean; recoveryCodesLeft: number }>("/api/admin/mfa"),
  mfaBegin: (password: string) => call<{ secret: string; otpauthUri: string }>("POST", "/api/admin/mfa/begin", { password }),
  mfaConfirm: (code: string) => call<{ recoveryCodes: string[] }>("POST", "/api/admin/mfa/confirm", { code }),
  mfaDisable: (password: string, code: string) => call("POST", "/api/admin/mfa/disable", { password, code }),
  overview: () => get<Overview>("/api/admin/overview"),
  metrics: () => get<string[]>("/api/admin/metrics"),
  series: (metric: string, days: number) => get<Series>(`/api/admin/timeseries?metric=${encodeURIComponent(metric)}&days=${days}`),
  day: (day: string) => get<Record<string, unknown>>(`/api/admin/day/${day}`),
  csv: (days: number) => get<{ filename: string; csv: string }>(`/api/admin/export/timeseries.csv?days=${days}`),
  users: (q: string, status: string, cursor: string | null) => get<{ items: AdminUserRow[]; next: string | null }>(`/api/admin/users?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}), ...(cursor ? { cursor } : {}) })}`),
  user: (id: string) => get<AdminUserDetail>(`/api/admin/users/${id}`),
  moderate: (id: string, body: { action: string; reason: string; days?: number }) => call<{ status: string }>("POST", `/api/admin/users/${id}/moderate`, body),
  verify: (id: string, verified: boolean, reason: string) => call("PUT", `/api/admin/users/${id}/verified`, { verified, reason }),
  reports: (status: string) => get<{ items: ReportRow[]; next: string | null }>(`/api/admin/reports?status=${status}`),
  resolve: (id: string, body: { resolution: string; note: string; days?: number }) => call("POST", `/api/admin/reports/${id}/resolve`, body),
  removeContent: (type: string, id: string, reason: string) => call("POST", `/api/admin/content/${type}/${id}/remove`, { reason }),
  restoreContent: (type: string, id: string, reason: string) => call("POST", `/api/admin/content/${type}/${id}/restore`, { reason }),
  appeals: (status = "open") => get<{ id: string; userId: string; message: string; status: string; at: string; action: string; originalReason: string }[]>(`/api/admin/appeals?status=${status}`),
  decideAppeal: (id: string, decision: "upheld" | "overturned", note: string) => call("POST", `/api/admin/appeals/${id}/decide`, { decision, note }),
  deletions: () => get<{ id: string; userId: string; techName: string | null; requestedAt: string; processAfter: string }[]>("/api/admin/deletions"),
  processDeletion: (id: string, confirm: string) => call("POST", `/api/admin/deletions/${id}/process`, { confirm }),
  roles: () => get<{ roles: RoleRow[]; permissions: { key: string; description: string }[] }>("/api/admin/roles"),
  admins: () => get<AdminRow[]>("/api/admin/admins"),
  invitations: () => get<{ id: string; emailMasked: string | null; role: string; createdAt: string; expiresAt: string; status: string }[]>("/api/admin/invitations"),
  invite: (email: string, role: string, description: string) => call("POST", "/api/admin/invitations", { email, role, description }),
  revokeInvite: (id: string) => call("DELETE", `/api/admin/invitations/${id}`),
  acceptInvite: (token: string) => call("POST", "/api/admin/invitations/accept", { token }),
  changeRole: (id: string, role: string, reason: string) => call("POST", `/api/admin/admins/${id}/role`, { role, reason }),
  adminStatus: (id: string, action: "disable" | "enable" | "revoke", reason: string) => call("POST", `/api/admin/admins/${id}/status`, { action, reason }),
  revokeSessions: (id: string) => call("POST", `/api/admin/admins/${id}/sessions/revoke`, {}),
  settings: () => get<{ settings: SettingRow[]; flags: { key: string; description: string; enabled: boolean }[]; integrations: Integration[] }>("/api/admin/settings"),
  setSetting: (key: string, value: unknown) => call("PUT", `/api/admin/settings/${key}`, { value }),
  setFlag: (key: string, enabled: boolean) => call("PUT", `/api/admin/flags/${key}`, { enabled }),
  announcements: () => get<{ id: string; title: string; body: string; createdAt: string; expiresAt: string; withdrawnAt: string | null }[]>("/api/admin/announcements"),
  announce: (title: string, body: string, days: number) => call("POST", "/api/admin/announcements", { title, body, days }),
  withdraw: (id: string) => call("DELETE", `/api/admin/announcements/${id}`),
  communities: () => get<{ id: string; slug: string; name: string; status: string; members: number; visibility: string }[]>("/api/admin/communities"),
  setCommunity: (id: string, status: string, reason: string) => call("PUT", `/api/admin/communities/${id}/status`, { status, reason }),
  audit: (before?: number, action?: string) => get<{ items: AuditRow[]; next: number | null; chain: { ok: boolean; checked: number; brokenAt?: number } }>(`/api/admin/audit?${new URLSearchParams({ ...(before ? { before: String(before) } : {}), ...(action ? { action } : {}) })}`),
  securityEvents: () => get<{ id: number; at: string; userId: string | null; kind: string; ip: string | null; detail: unknown }[]>("/api/admin/security-events"),
  scans: () => get<{ id: string; started_at: string; status: string; summary: ScanSummary }[]>("/api/admin/scans"),
  scan: (id: string) => get<ScanFull>(`/api/admin/scans/${id}`),
  runScan: () => call<{ id: string; summary: ScanSummary }>("POST", "/api/admin/scans", {}),
  ops: () => get<{ jobs: { kind: string; status: string; startedAt: string; finishedAt: string | null; detail: string | null; lastError: string | null }[]; backups: { file: string; bytes: number; at: string }[]; schedulerRunning: boolean; realtimeConnections: number; mail: { transport: string; deliversRealMail: boolean }; integrations: Integration[] }>("/api/admin/ops"),
  backup: () => call("POST", "/api/admin/ops/backup", {}),
  botCreate: () => call("POST", "/api/admin/bot"),
  botPost: (body: string) => call<{ id: string }>("POST", "/api/admin/bot/post", { body }),
  virtualList: () => get<VirtualRow[]>("/api/admin/virtual"),
  virtualCreate: (count: number) => call<{ id: string; techName: string }[]>("POST", "/api/admin/virtual", { count }),
  virtualAct: (body: Record<string, unknown>) => call<{ ok: true; id?: string }>("POST", "/api/admin/virtual/act", body),
  virtualSimulate: (ids: string[]) => call<Record<string, number>>("POST", "/api/admin/virtual/simulate", { ids }),
  virtualDelete: (id: string) => call("DELETE", `/api/admin/virtual/${id}`),
  maintenance: () => call("POST", "/api/admin/ops/maintenance", {}),
};
