# Stack & Chill — Architecture & Plan

Working name: **Stack & Chill** (configurable via admin settings; the spec also calls the design identity TECHVERSE).

## 1. Stack, and why it differs from the spec's default

The spec recommends Next.js, Prisma, Framer Motion, and PostgreSQL. In the build environment the npm registry
returned `403` from the egress policy, so those packages could not be installed. Substitutions (all already
present locally):

| Spec default            | Used now                                   | Consequence / plan |
|-------------------------|--------------------------------------------|--------------------|
| Next.js                 | React 19 SPA bundled with esbuild + Node HTTP server | No SSR. SEO audits must say "unsupported" for SSR-dependent checks. Migrate when registry is reachable. |
| Tailwind                | Hand-written CSS driven by design tokens   | Tokens live in `src/styles/tokens.css`. |
| Framer Motion           | CSS transitions + Web Animations API       | Reduced-motion handled centrally. |
| Prisma + PostgreSQL     | Not connected yet. PostgreSQL 16 server is installed but no driver (`pg`) is available. `node:sqlite` (experimental) is the only embeddable DB. | **Phase 2 decision pending**: SQLite stopgap vs. wait for `pg`. Schema below is written to be portable. |
| Shiki/Prism             | Small in-repo tokenizer (`src/lib/highlight.ts`) | Approximate highlighting only. |
| Recharts                | In-repo SVG chart component                 | |
| `@types/react`          | Hand-written shim (`src/types/react-shim.d.ts`) | JSX props are not type-checked. |
| typescript-eslint       | Not available                                | Lint of TS is **not** run; `tsc --strict` is the only static gate. |

## 2. Route map

User app (SPA, client-side routes): `/` feed · `/explore` · `/notifications` · `/messages` · `/messages/:id` ·
`/u/:techName` · `/avatar` · `/snippet/:id` · `/c/:slug` (planned) · `/settings` (planned).

Admin console: `/admin` (dashboard) · `/admin/users` · `/admin/moderation` · `/admin/audit` · `/admin/admins` ·
`/admin/settings`. **Phase 1 admin screens are visual prototypes with no authentication.** They must not be
deployed. Phase 3 puts all `/admin/*` data behind server-side RBAC; the client route guard is UX only.

## 3. Data model (target)

```mermaid
erDiagram
  USER ||--|| PROFILE : has
  USER ||--o{ SESSION : has
  USER ||--|| AVATAR_CONFIG : has
  USER ||--o{ POST : writes
  POST ||--o| CODE_SNIPPET : "is a"
  POST ||--o{ POST_MEDIA : has
  POST ||--o{ COMMENT : has
  COMMENT ||--o{ COMMENT : "replies to"
  USER ||--o{ REACTION : makes
  POST ||--o{ REACTION : receives
  USER ||--o{ BOOKMARK : saves
  USER ||--o{ FOLLOW : "follower/followee"
  USER ||--o{ USER_BLOCK : "blocker/blocked"
  COMMUNITY ||--o{ MEMBERSHIP : has
  USER ||--o{ MEMBERSHIP : joins
  CONVERSATION ||--o{ PARTICIPANT : has
  CONVERSATION ||--o{ MESSAGE : has
  USER ||--o{ NOTIFICATION : receives
  USER ||--o{ REPORT : files
  REPORT ||--o{ MODERATION_ACTION : resolves
  USER ||--o| ADMIN_PROFILE : "may be"
  ADMIN_PROFILE ||--o{ ROLE_ASSIGNMENT : has
  ROLE ||--o{ ROLE_ASSIGNMENT : grants
  ROLE ||--o{ ROLE_PERMISSION : includes
  ADMIN_PROFILE ||--o{ ADMIN_AUDIT_EVENT : "acts (append-only, hash-chained)"
  AUDIT_SCAN ||--o{ AUDIT_FINDING : produces
```

Key invariants (enforced by DB constraints, not just code): `UNIQUE(tech_name_normalized)`; `UNIQUE(user_id, post_id, kind)`
on reactions; `UNIQUE(follower_id, followee_id)` with `CHECK(follower_id <> followee_id)`; one `PARTICIPANT` row per
(conversation, user); `ADMIN_AUDIT_EVENT` has no UPDATE/DELETE grants and stores `prev_hash`/`hash`.

Retention: soft-delete user content for 30 days then purge; messages are deleted per-participant and purged when all
participants delete; audit events are retained (pseudonymised on account erasure); sessions expire and are purged.

## 4. AuthN / AuthZ design (implemented; review deployment configuration before launch)

- Passwords: scrypt (Node `crypto`, per-user salt, tuned cost) or Argon2id when a package is available. Never SHA/MD5.
- Sessions: opaque random 256-bit token in an `HttpOnly; Secure; SameSite=Lax` cookie; only a SHA-256 hash is stored.
  Idle + absolute expiry; revocable; rotated on login and privilege change.
- CSRF: SameSite cookies **plus** a per-session CSRF token header on every state-changing request; Origin check.
- Authorization: a single `can(actor, permission, resource)` function used by every handler. Permissions come from
  `ROLE → PERMISSION`, loaded server-side per request. Client-sent roles/IDs are never trusted; ownership is checked
  against the DB row.
- Admin: separate admin session (shorter TTL, re-auth for high-impact actions), cannot grant itself roles, last
  active super-admin cannot be removed/disabled (transactional check).

## 5. Threat model (summary)

| Threat | Mitigation (target) |
|---|---|
| Broken access control / IDOR | Central `can()`, ownership checks in SQL (`WHERE id=? AND author_id=?`), tests per endpoint |
| Privilege escalation in admin | No self-role-edit, last-super-admin guard, permission checks per action, audit trail |
| XSS | React escaping, no `dangerouslySetInnerHTML`, Markdown rendered via an allow-list, strict CSP |
| SQL injection | Parameterised queries only |
| Upload abuse | Magic-byte sniffing, size caps, re-encode images, random storage names, no SVG from users, no execution |
| Brute force / abuse | Per-IP + per-account rate limits, lockout backoff, generic auth errors |
| Info exposure | Explicit DTOs (no `SELECT *` to clients), email never in public DTOs |
| Code execution | Submitted snippets are **never** executed |
| Audit tampering | Append-only table + hash chain + DB role without UPDATE/DELETE |

## 6. Design tokens

`src/styles/tokens.css`: colour roles (surface, elevated, glass, text, muted, line, accent, semantic), 4-pt spacing
scale, type scale, radii, elevation shadows, blur levels, and motion durations/easings. Light, dark, and system themes
via `data-theme`; accent via `data-accent`. Reduced motion zeroes durations.

## 7. Implementation status

The repository has progressed beyond the original visual-prototype milestone. The current implementation includes the user application, backend persistence, authentication, social features, communities, messaging, notifications, moderation, administrative RBAC and audit functionality. See `docs/STATUS.md` for the implementation inventory and items that still require external configuration or verification.

The production deployment remains single-instance SQLite with local media storage. PostgreSQL and object storage are future migration work, not current capabilities.

## 8. Status matrix

Maintained in `docs/STATUS.md` (what is real vs. sample vs. not started).
