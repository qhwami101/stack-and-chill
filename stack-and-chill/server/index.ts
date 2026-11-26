import { loadConfig } from "./config";
import { createApp } from "./app";

const cfg = loadConfig();
const app = createApp(cfg);
const port = await app.listen();
console.log(`Stack & Chill (${cfg.env}) listening on http://${cfg.host}:${port}  db=${cfg.dbPath}`);
if (cfg.env !== "production" && cfg.devOutbox) console.log("Dev mail outbox is ON: verification links are written to", cfg.outboxDir);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { void app.close().then(() => process.exit(0)); });
