import { loadConfig } from "../server/config";
import { createApp } from "../server/app";
import { backup } from "../server/services/jobs";
const app = createApp({ ...loadConfig(), runJobs: false });
const f = await backup(app.core);
console.log(f ? `Backup written to ${f}` : "Backup failed");
await app.close();
