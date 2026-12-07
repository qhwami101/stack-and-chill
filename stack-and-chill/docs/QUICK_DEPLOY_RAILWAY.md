# Quick preview deployment on Railway

This repository is a Node.js/React application with a Node HTTP server and SQLite database. It is **not** a Flask application. The Dockerfile builds the frontend and runs the server.

## Important limitations

- Railway's Free plan currently provides a small monthly usage credit and a 0.5 GB volume. Services may sleep when idle. New accounts may receive a time-limited trial; do not assume trial credits or trial data retention are permanent.
- This app stores its SQLite database and uploaded media under `STACKCHILL_DATA_DIR`. A Railway Volume is mandatory. Without it, user data can be lost on redeploy/restart.
- This is suitable for a small preview, not a reliability guarantee or a large public launch. Keep independent backups.
- Real registration and password-reset emails require SMTP. `STACKCHILL_DEV_OUTBOX=1` is development-only and the app refuses to run it in production.
- The current repository uses SQLite/local storage, not PostgreSQL/object storage. It is a single-instance deployment.

## 1. Push the repository to GitHub

From the project root:

```bash
npm ci
npm run check
npm run build
git init
git add .
git commit -m "Prepare Stack & Chill preview"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
git push -u origin main
```

Do not commit `.env`, `data/`, database files, uploaded user content, backups, or audit keys. The `.gitignore` in this repository excludes them.

The repository includes a committed lockfile. If a build fails on the host, inspect its complete build logs before deploying or inviting users.

## 2. Create a Railway project

1. Sign in at https://railway.com/ and create an **Empty Project** with an **Empty Service**.
2. In the service's Settings, set **Root Directory** to `/stack-and-chill`. The GitHub repository stores the application in this subdirectory; deploying from the repository root will not use this app's Dockerfile.
3. Set the Railway config file path to `/stack-and-chill/railway.toml`. Railway config-file paths are relative to the repository root and do not inherit the service's Root Directory.
4. Connect the service to the `qhwami101/stack-and-chill` GitHub repository and deploy the `main` branch.
5. Add a Volume to the application service and mount it at `/var/lib/stackchill`.
6. Generate a public domain in the service's Networking settings.

## 3. Configure variables

Set these in the Railway service's Variables panel:

```text
NODE_ENV=production
HOST=0.0.0.0
STACKCHILL_DATA_DIR=/var/lib/stackchill
STACKCHILL_AUDIT_KEY=<64 hexadecimal characters generated securely>
STACKCHILL_PUBLIC_URL=https://YOUR-SERVICE.up.railway.app
```

Railway supplies `PORT`; do not hardcode a different port. Generate the audit key locally with `openssl rand -hex 32` (or an equivalent cryptographically secure generator). Keep it private and back it up separately from the database. Losing it affects admin audit integrity and encrypted admin MFA secrets.

If using a custom domain, update `STACKCHILL_PUBLIC_URL` to the final HTTPS origin. Same-origin requests are allowed by the app; only add `STACKCHILL_ALLOWED_ORIGINS` when you intentionally need additional trusted origins.

## 4. Configure email before inviting users

Set both:

```text
STACKCHILL_SMTP_URL=smtps://USER:URL_ENCODED_PASSWORD@SMTP_HOST:465
STACKCHILL_MAIL_FROM=no-reply@YOUR_VERIFIED_SENDER_DOMAIN
```

Use credentials from an SMTP provider that authorizes the sender address/domain. URL-encode special characters in the password. Test verification and password-reset delivery before announcing the site. Do not enable the development outbox in production.

Without a working SMTP transport, registration verification and password-reset emails cannot be delivered. Do not disable verification just to make launch appear successful.

## 5. First administrator

1. Register using an email address that can receive the verification email.
2. Verify the address and finish onboarding.
3. Run the documented `create-admin` command in an authorized server/operator environment. Do not create a default admin or commit admin credentials.
4. Sign in, open `/admin`, enrol in authenticator-based two-factor authentication, and require MFA for administrators before public launch.

See `README.md`, `docs/STATUS.md`, `docs/SECURITY_REVIEW.md`, and `docs/LAUNCH_CHECKLIST.md` for the implementation status and remaining launch checks.
