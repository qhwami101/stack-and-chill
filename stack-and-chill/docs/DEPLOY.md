# Deploying Stack & Chill, step by step

This puts the app on the internet for real users, the same way Telegram or Instagram work: one server you run, and people use it from any browser or install it to their home screen.

## What you need
- A small Linux server (1 vCPU, 1 GB RAM is enough to start) from any provider, with Docker and the Compose plugin installed.
- A domain name (for example `chill.example.com`) with an **A record** pointing at the server's IP address.
- An e-mail sending service that gives you an SMTP login (any provider). Without it, sign-up verification and password-reset e-mails cannot be sent.

## 1. Get the code onto the server
Copy this folder to the server (`scp -r stack-and-chill user@server:~/`), then `cd stack-and-chill`.

## 2. Create the secrets file
```bash
cp .env.example .env
openssl rand -hex 32          # paste the output as STACKCHILL_AUDIT_KEY
```
Edit `.env` and set:
- `STACKCHILL_PUBLIC_URL=https://your-domain.example`
- `STACKCHILL_ALLOWED_ORIGINS=https://your-domain.example`
- `STACKCHILL_AUDIT_KEY=<the 64 hex characters>`
- `STACKCHILL_SMTP_URL=smtps://USER:PASSWORD@smtp.your-provider.example:465` and `STACKCHILL_MAIL_FROM=no-reply@your-domain.example`

`.env` holds secrets. Never commit it or share it. **Back up `STACKCHILL_AUDIT_KEY` somewhere safe and separate:** it signs the audit log and encrypts admin 2-step-verification secrets, and changing or losing it invalidates them (and every push-notification subscription).

## 3. Point the proxy at your domain
Edit `deploy/Caddyfile` and replace `your-domain.example`. Caddy fetches and renews the HTTPS certificate by itself. Ports 80 and 443 must be open in the server's firewall. (Prefer nginx? Use `deploy/nginx.conf.example`.)

## 4. Start it
```bash
docker compose up -d --build
docker compose logs -f app        # wait for "listening", then Ctrl+C
curl https://your-domain.example/api/health
```

## 5. Create the first administrator
Sign up in the browser with your own e-mail and verify it. Then promote that account:
```bash
docker compose exec app node_modules/.bin/tsx scripts/create-admin.ts you@example.com
```
Sign in, open `/admin`, confirm your password, and **turn on 2-step verification** (Admin → Security) before doing anything else.

## 6. Back it up
Everything lives in the `app-data` volume (database + uploads). Use the built-in backup command and copy the file off the server regularly:
```bash
docker compose exec app node_modules/.bin/tsx scripts/backup.ts
```
Test a restore at least once. A backup you have never restored is a hope, not a backup.

## 7. Updating
Copy the new code over, then `docker compose up -d --build`. Database migrations run automatically on start.

## What this does NOT cover (be honest with yourself before launch)
- **E-mail deliverability:** set SPF, DKIM and DMARC DNS records with your mail provider, or messages go to spam.
- **A fresh `npm install` has never been run by the author on another machine** (the build environment had no registry access). Run the build once and fix anything it reports; then commit the generated `package-lock.json` and switch the Dockerfile to `npm ci`.
- **Single server, SQLite.** Fine for a community starting out; moving to Postgres/object storage for scale is not built.
- **Push notifications** need HTTPS (provided by Caddy). iPhone/iPad only deliver them to the installed home-screen app (iOS 16.4+).
- **Legal pages** (terms, privacy policy, a way to receive abuse reports and law-enforcement requests) are yours to write.
- **No independent penetration test has been done.** See `docs/SECURITY_REVIEW.md` and `docs/LAUNCH_CHECKLIST.md`.
