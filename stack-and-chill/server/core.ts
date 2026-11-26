import type { Config } from "./config";
import type { Db } from "./db";
import type { Settings } from "./services/settings";
import type { AdminAudit } from "./services/adminAudit";
import type { Mailer } from "./services/mailer";
import type { RateLimiter } from "./security/ratelimit";
import type { Realtime } from "./realtime";

/** Everything a service needs. Built once in app.ts and passed explicitly (no globals, so tests get isolated instances). */
export interface Core {
  cfg: Config;
  db: Db;
  settings: Settings;
  audit: AdminAudit;
  mailer: Mailer;
  /** Web push sender; absent when push isn't configured. */
  push?: import("./services/push").Push;
  limiter: RateLimiter;
  realtime: Realtime;
}

export interface Client { ip: string; userAgent: string }
