/** Usage: npx tsx scripts/create-admin.ts <email> [techName]   — promotes an already-registered, verified account. No passwords are created or printed. */
import { loadConfig } from "../server/config";
import { createApp } from "../server/app";
import { promoteToSuperAdmin } from "../server/services/bootstrap";

const email = process.argv[2];
if (!email) { console.error("Usage: tsx scripts/create-admin.ts <email>"); process.exit(2); }
const app = createApp({ ...loadConfig(), runJobs: false });
try { const r = promoteToSuperAdmin(app.core, email, { ...(process.argv[3] ? { techName: process.argv[3] } : {}) }); console.log(`Promoted user ${r.userId} to Super Administrator. Sign in and confirm your password on /admin.`); }
catch (e) { console.error((e as Error).message); process.exitCode = 1; }
await app.close();
