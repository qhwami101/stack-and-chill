/** Usage: npx tsx scripts/reset-mfa.ts <admin-email>: removes the admin's two-factor enrolment (lost device) and signs them out everywhere. */
import { loadConfig } from "../server/config";
import { createApp } from "../server/app";
import { resetAdminMfa } from "../server/services/bootstrap";

const email = process.argv[2];
if (!email) { console.error("Usage: tsx scripts/reset-mfa.ts <admin-email>"); process.exit(2); }
const app = createApp({ ...loadConfig(), runJobs: false });
try { const r = resetAdminMfa(app.core, email, process.argv[3]); console.log(`Two-factor reset for ${r.userId}. They must sign in and enrol again.`); }
catch (e) { console.error((e as Error).message); process.exitCode = 1; }
await app.close();
