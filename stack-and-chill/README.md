# Stack & Chill (working name)

A social network for the global technology community. The working concept includes developer profiles, a community feed, code snippets, `</>` appreciation, follows, comments, communities, messaging and moderation.

**Current implementation:** React 19 + TypeScript frontend, Node.js HTTP backend, SQLite database, and a custom modular server. This project does not use Flask. The server uses Node's built-in `node:sqlite`, so use Node 22.5 or newer (Node 24 is used by the Dockerfile).

## Run locally

```bash
npm install
npm run build
npm run seed                 # optional synthetic sample accounts
STACKCHILL_DEV_OUTBOX=1 npm start
```

Open `http://localhost:5173`. In development, registration verification messages are written to `data/outbox/`. Open the newest JSON file to get the verification link. The development outbox endpoint is local-only and is disabled in production.

Windows PowerShell:

```powershell
npm install
npm run build
npm run seed
$env:STACKCHILL_DEV_OUTBOX="1"
npm start
```

## Quality checks

```bash
npm run typecheck
npm test
npm run check
```

`npm run build` bundles the frontend into `public/`. Commit `package-lock.json` after running `npm install` successfully so deployments can use reproducible dependency versions.

## First administrator

After registering and verifying an account, an operator can run:

```bash
npm run create-admin -- you@example.com
```

Then sign in and open `/admin`. Enrol administrators in two-factor authentication and enable the platform-wide admin MFA requirement before public launch. Lost authenticator recovery is an operator-only operation:

```bash
npm run reset-mfa -- admin@example.com
```

## Configuration and deployment

Copy `.env.example` to `.env` for local configuration. Never commit `.env`, the runtime `data/` directory, database files, uploads, backups, or `STACKCHILL_AUDIT_KEY`.

For a quick small preview, see [`docs/QUICK_DEPLOY_RAILWAY.md`](docs/QUICK_DEPLOY_RAILWAY.md). For a self-hosted deployment with Docker and Caddy, see [`docs/DEPLOY.md`](docs/DEPLOY.md). Review [`docs/STATUS.md`](docs/STATUS.md), [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md), and [`docs/LAUNCH_CHECKLIST.md`](docs/LAUNCH_CHECKLIST.md) before inviting public users.

**Deployment caveats:** the current implementation uses SQLite and local file storage and must run as a single instance with persistent storage mounted at `STACKCHILL_DATA_DIR`. Production sign-up and password-reset flows require a working SMTP provider. Free hosting plans may sleep, impose usage limits, or change terms; maintain independent backups and do not treat a free preview as production-grade hosting.

## Project documentation

- `docs/ARCHITECTURE.md` — architecture and data model
- `docs/STATUS.md` — implemented, configured and unverified features
- `docs/SECURITY_REVIEW.md` — internal security review and limitations
- `docs/LAUNCH_CHECKLIST.md` — production readiness checklist
- `docs/QUICK_DEPLOY_RAILWAY.md` — quick preview deployment
