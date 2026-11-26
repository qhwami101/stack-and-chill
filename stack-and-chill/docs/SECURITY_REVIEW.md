# Security review (internal, authorized, white-box)

Scope: this repository as run locally. Not covered: any production deployment, TLS termination, the reverse proxy, infrastructure, or third-party services (none are integrated). This review does not establish that the application is free of vulnerabilities; it lists what was tested and found.

Each finding has a regression test in `tests/security.test.ts`.

| ID | Severity | Component | Finding | Status |
|----|----------|-----------|---------|--------|
| F1 | High | admin/appeals | Community moderators could list and decide platform-wide appeals (over-broad permission). Impact: a scoped moderator could overturn suspensions. Repro: moderator `GET /api/admin/appeals`, `POST .../decide`. Fix: `assertMayReviewAppeals` + rank check. | Fixed, tested |
| F2 | High | admin/content | `content.remove` could delete whole communities and was not scoped to the moderator's communities. Fix: community branch removed, `assertContentScope`. | Fixed, tested |
| F3 | High | admin/invitations | An invitation to an existing admin or oneself could demote/replace the last super admin. Fix: reject existing admins, forbid self-invite, `assertNotLastSuperAdmin` on accept. | Fixed, tested |
| F4 | Medium | http/security | With `trustProxy`, the leftmost X-Forwarded-For entry (client-controlled) keyed rate limits, allowing bypass. Fix: rightmost entry, validated with `isIP`. | Fixed, tested |
| F5 | Medium | realtime | WebSockets stayed open after session revoke/logout/password change. Fix: `closeSession`/`closeUser`. | Fixed, tested |
| F6 | Medium | auth | Unverified accounts could log in; pre-verification sessions survived verification. Fix: 403 `email_unverified`; sessions revoked on verify. | Fixed, tested |
| F8 | Medium | uploads | Media of followers-only/private posts was served to anyone with the URL. Fix: `readMedia` uses `postVisible`. | Fixed, tested |
| F9 | Low | static serving | Admin chunk privacy could be bypassed with percent-encoded paths. Fix: decode and normalize before check. | Fixed, tested |
| F7 | Medium | auth/login | Per-account lockout let anyone lock a known victim out. Fix: lock keyed by (account, IP) plus an 8x higher account-wide ceiling. Residual: a distributed attacker can still reach the ceiling. | Fixed, tested |
| F10 | Low | posts | Stray payload fields (e.g. a `link` on a text post) were accepted. Fix: rejected. | Fixed, tested |

## Fixed after the first review pass
F7 lockout scoping; rate limits on `requestDeletion` and `openConversation`; report auto-hide now counts only active reporters whose accounts are 7+ days old (aged sock-puppets still count); `forgotPassword` no longer awaits mail (timing not measured statistically); settings writes need fresh elevation; `/api/admin/metrics` gated; scheduled erasure and community-moderator post removals write hash-chained audit rows; branding upload moved to `/api/admin/branding` (admin gate, fresh elevation, audited) and refused on the public upload route. All have regression tests.

## Open
No known open findings from this review. This is not a claim of absence: see "Not verified" below. Admin MFA is now implemented (TOTP + recovery codes) and is **off by default**: turn on the `admin_mfa_required` setting and enrol every admin before launch.

## Areas checked
Auth/session handling, CSRF/Origin, password storage, rate limiting, RBAC and step-up, last-admin guard, audit-log tamper resistance (triggers + HMAC chain), upload sniffing/re-encoding, post visibility, private-message access by staff (none except reported snapshots), WebSocket auth, static/admin chunk exposure, XSS surface (React escaping, no `dangerouslySetInnerHTML`), submitted code is never executed.

## Not verified
No dependency/CVE audit (registry blocked), no fuzzing, no external penetration test, no TLS/header review on a real deployment, no load testing, MFA is covered by unit/integration tests and one browser run only; no review of authenticator-app interoperability beyond the RFC 6238 test vector. SMTP client untested against a real provider.


## Addendum: messaging, push, photos, simulated accounts
- **Group chats / message images:** every read and write goes through the same participant check (non-members get 404, never 403). Message images are readable only by people in that conversation after they joined. New members get no history. Blocked users' messages are hidden.
- **Push (SSRF):** the server POSTs to a URL a user supplies, so only `https` on the push services' own hosts (fcm.googleapis.com, push.services.mozilla.com, web.push.apple.com, notify.windows.com), no port, no credentials, no redirects, 10 s timeout, max 5 devices per user. Pushes carry no content; the service worker fetches the text from our API with the user's session. The VAPID key is derived from the audit key, so no extra secret is stored.
- **Profile photos:** magic-byte sniffing, re-encoded by sharp (metadata dropped), pixel limit, ownership checked when attaching, the studio cannot forge or remove the photo id.
- **Simulated accounts:** no e-mail and no password, so no sign-in path exists. The admin permission `users.virtual` is required (plus elevation; creation and erasure need fresh elevation). The server refuses any follow, comment, reaction or message that involves a real user, so admins cannot fake engagement on real content or read real private messages through this feature. The label is public.
- **Service worker:** never caches /api, /media, /ws or admin code, so a signed-out device cannot replay private data from cache.
- **Several accounts per e-mail:** the UNIQUE constraint on `users.email` was removed (table rebuilt by migration 007, which switches foreign keys off for the rebuild and verifies them afterwards). Each account keeps its own password hash. Login verifies the password against every account on that address and only reveals the list of Tech Names after a password has matched; failed attempts are throttled per address and per IP as before. A slot is held by a verified account or an unverified one younger than 24 h, so strangers can't lock an owner out by registering unverified accounts. The "already in use" notice goes only to the address owner; the sign-up response itself stays generic (no enumeration).
- **Community bot:** no e-mail, no password, no login path. Replies only inside a one-to-one chat that a real person opened, never starts chats, follows or comments, and is always labelled. It reads only the message addressed to it.
- **Uploads:** server decides the format from the bytes (PNG/JPEG/WebP/GIF), re-encodes to WebP, strips metadata, caps pixels at 40 MP and size at the admin setting. Tested: SVG/HTML/text with an image name, truncated files, empty body, oversize, pixel bomb, EXIF rotation, animated GIF.
