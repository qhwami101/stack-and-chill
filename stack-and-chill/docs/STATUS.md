# Status: implemented vs. needs configuration

## Implemented and tested against the real backend
Registration/login/verification (dev outbox), sessions, CSRF, unique Tech Names, onboarding, avatar studio persistence, posts (text/code/meme/project/link), drafts, comments, reactions, follows, communities, search (FTS5), messaging with realtime, notifications, reports/appeals, admin console (RBAC, step-up, audit log, moderation, invitations), site-audit engine, `(@stackchill)` watermark on copy/download, seed (synthetic only), backups.

Also implemented since: admin two-factor authentication (TOTP RFC 6238 with the RFC test vector, single-use recovery codes, encrypted secrets, replay protection, lockout, optional platform-wide requirement, operator reset), and an SMTP submission client (implicit TLS or required STARTTLS, verified certificates, credentials only over TLS, header-injection guards), tested against local fake servers including real TLS. **Not yet tested against a real mail provider**: set `STACKCHILL_SMTP_URL` + `STACKCHILL_MAIL_FROM`, then send yourself a verification mail; deliverability (SPF/DKIM/DMARC) is a DNS task outside this repo.

## Added in the latest round (all covered by tests; items marked ◐ were checked in a real browser too)
- Group chats (up to 25 people, admin roles, rename, add/remove/leave; new members don't see earlier history), photos in messages, replies, reactions, "Seen by" ◐
- Profile photo upload (cropped square, re-encoded; replaces the drawn avatar until removed) ◐
- Admin "Simulated accounts": at most 5 labelled test accounts with no login that can post, comment, react, follow and chat **with each other only**. They cannot touch real users or real private messages. Every action is audited ◐
- Community bot: one clearly labelled "Bot" account (created by an admin) that real people can find and message. It only replies when written to first, replies with fixed help text, and says it is automated. Admins can post announcements from it (audited)
- Up to 3 accounts per e-mail address (setting `max_accounts_per_email`), each with its own Tech Name and password. A 4th attempt creates nothing and e-mails the owner. Sign-in asks "which account?" only when one password opens several. Password reset sends one link per account. Stranger-made unverified accounts free their slot after 24 hours
- Image uploads: the server decides type from the file's bytes (the browser's declared type is ignored, so phones that send none work); photos over ~1.5 MB are shrunk on the device before upload so 10 MB camera shots succeed; "Add a photo" is now a visible button with preview, then a description step; friendlier errors (too large, not an image, video, HEIC)
- Installable app (web manifest, icons, service worker with an offline shell that never caches the API, media or admin) and Web Push (payload-less, VAPID-signed, SSRF-guarded endpoints, only when the person is not online)
- Languages: English, Español, Français, Português, Deutsch. Covers menus, page titles, sign-in and settings; other text is English for now
- iOS 26 style liquid glass: layered specular edges, capsule top bar and floating tab bar, springy presses, drifting colour field behind the glass ◐
- Renamed to Stack & Chill (display name is also the admin-editable `app_name` setting; env vars are now `STACKCHILL_*`)
- Deployment package: Dockerfile, docker-compose, Caddy and nginx examples, `docs/DEPLOY.md`

## Not verified here
Push delivery to real FCM/Apple/Mozilla servers and a real phone (only a local fake push service was used); installing on a real iPhone/Android; SMTP against a real provider; a clean `npm install` on another machine; the Docker image build (no Docker in this environment).

## Needs credentials or deployment config (not implemented / dev-only)
Postgres (SQLite used), object storage (local disk), OAuth providers, SSR SEO, Core Web Vitals measurement (needs a deployed site), ESLint (not configured; `tsc --strict` is the static gate). The MFA setup screen shows the setup key; it does not render a QR code.

## Quality gates
The frontend data modules (`src/data/api.ts`, `session.ts`, `realtime.ts`, and `types.ts`) were restored so the application sources build. `npm ci`, `npm run typecheck`, `npm run build`, and `npm run check` pass locally (106 tests). On Windows, the SMTP/TLS tests need OpenSSL on `PATH` (Git for Windows includes it under `usr/bin`). The production dependency audit reports no current advisories.

## Design pass
Liquid glass: one shared recipe (tokens `--lg-*` in tokens.css, rules at the end of app.css) is applied to bars, panels, feed, sheets, menus, controls and toasts, with solid fallbacks when `backdrop-filter` is unsupported or `prefers-reduced-transparency` is set. Code blocks, avatars and media stay opaque. The "Like" reaction uses the `</>` symbol (there was no emoji; it was a heart icon). Password fields have a show/hide eye toggle.
Reviewed in light and dark: mobile feed/profile/admin (all sections), desktop feed, profile, messages, communities, settings, explore, avatar studio, admin overview/operations. Fixed along the way: tab bar legibility, admin mobile layout (nav height, overflow, tables, inputs), community category filter bug. Not reviewed: every state (e.g. empty/error states on every page), tablet widths, screen-reader pass.

## Remaining work
Configure and verify a real SMTP provider; enrol every administrator in MFA and enable the platform-wide requirement; complete the deployment, backup/restore, TLS/header, and external security checks in `docs/LAUNCH_CHECKLIST.md`. MFA and the SMTP client are implemented in the code, but they are not considered operational until configured and verified against real services.
