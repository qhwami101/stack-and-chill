# Launch checklist (nothing here is done by the repository itself)

- [ ] Terminate TLS at a reverse proxy; set STACKCHILL_TRUST_PROXY only if it appends to X-Forwarded-For; verify the real client IP reaches rate limiting.
- [ ] Generate STACKCHILL_AUDIT_KEY and store it in a secret manager; back it up separately from the database.
- [ ] Configure STACKCHILL_SMTP_URL and STACKCHILL_MAIL_FROM; send yourself a verification and a reset mail; set up SPF/DKIM/DMARC for the sending domain.
- [ ] Create the first admin with `npm run create-admin` on the server; never ship a default admin.
- [ ] Decide on Postgres/object storage before multi-instance scale (SQLite + local disk today).
- [ ] Schedule `npm run backup` and test a restore.
- [ ] Enrol every admin in two-factor, then turn on the `admin_mfa_required` platform setting; store recovery codes safely.
- [ ] Run a dependency/CVE audit with registry access; run a lint pass.
- [ ] Commission an external penetration test; this repo only has an internal review (docs/SECURITY_REVIEW.md).
- [ ] Verify security headers and cookies (`__Host-` prefix, Secure) on the deployed origin.
- [ ] Measure Core Web Vitals on real devices; SSR/prerender public profiles and posts if SEO matters.
