/**
 * Runtime configuration. Everything secret comes from the environment; nothing secret has a default in production.
 * Tests build their own Config via `testConfig()` so each suite gets an isolated database and data directory.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface Config {
  env: "development" | "production" | "test";
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  uploadDir: string;
  backupDir: string;
  outboxDir: string;
  publicDir: string;
  /** Set the Secure flag on cookies. Must be true when served over HTTPS (always in production). */
  cookieSecure: boolean;
  /** Trust X-Forwarded-For for client IP. Only enable behind a proxy that overwrites the header. */
  trustProxy: boolean;
  /** Additional allowed Origin values for state-changing requests (the request's own Host is always allowed). */
  allowedOrigins: string[];
  scrypt: { N: number; r: number; p: number };
  auditKey: Buffer;
  /** Dev only: write verification/reset links to a local outbox instead of sending mail. Refused in production. */
  devOutbox: boolean;
  smtpConfigured: boolean;
  /** Parsed from STACKCHILL_SMTP_URL / STACKCHILL_MAIL_FROM. Holds credentials in memory only; never logged or returned by any API. */
  smtp: import("./services/smtp").SmtpConfig | null;
  /** Public base URL used to build links in e-mails. */
  publicUrl: string;
  /** Run background maintenance timers. Tests turn this off and call jobs directly. */
  runJobs: boolean;
}

import { parseSmtpUrl } from "./services/smtp";
const truthy = (v: string | undefined) => v === "1" || v === "true";

function loadAuditKey(env: Config["env"], dataDir: string): Buffer {
  const fromEnv = process.env.STACKCHILL_AUDIT_KEY;
  if (fromEnv) {
    const buf = Buffer.from(fromEnv, "hex");
    if (buf.length < 32) throw new Error("STACKCHILL_AUDIT_KEY must be at least 32 bytes of hex (64 hex characters).");
    return buf;
  }
  if (env === "production") throw new Error("STACKCHILL_AUDIT_KEY is required in production (64+ hex chars). It must not live in the database.");
  // Development convenience: a per-checkout random key kept outside the database, owner-readable only.
  const file = join(dataDir, ".audit-key");
  if (existsSync(file)) return Buffer.from(readFileSync(file, "utf8").trim(), "hex");
  const key = randomBytes(32);
  writeFileSync(file, key.toString("hex"), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
  return key;
}

export function loadConfig(): Config {
  const env = (process.env.NODE_ENV === "production" ? "production" : process.env.NODE_ENV === "test" ? "test" : "development") as Config["env"];
  const dataDir = resolve(process.env.STACKCHILL_DATA_DIR ?? "data");
  mkdirSync(dataDir, { recursive: true });
  const devOutbox = truthy(process.env.STACKCHILL_DEV_OUTBOX);
  if (env === "production" && devOutbox) throw new Error("STACKCHILL_DEV_OUTBOX must not be enabled in production.");
  const port = Number(process.env.PORT ?? 5173);
  return {
    env, port, host: process.env.HOST ?? "127.0.0.1", dataDir,
    dbPath: process.env.STACKCHILL_DB_PATH ?? join(dataDir, "stackchill.db"),
    uploadDir: join(dataDir, "uploads"), backupDir: join(dataDir, "backups"), outboxDir: join(dataDir, "outbox"),
    publicDir: resolve("public"),
    cookieSecure: env === "production" ? true : truthy(process.env.STACKCHILL_COOKIE_SECURE),
    trustProxy: truthy(process.env.STACKCHILL_TRUST_PROXY),
    allowedOrigins: (process.env.STACKCHILL_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    scrypt: { N: Number(process.env.STACKCHILL_SCRYPT_N ?? 32768), r: 8, p: 1 },
    auditKey: loadAuditKey(env, dataDir),
    devOutbox,
    smtpConfigured: Boolean(process.env.STACKCHILL_SMTP_URL),
    smtp: process.env.STACKCHILL_SMTP_URL ? parseSmtpUrl(process.env.STACKCHILL_SMTP_URL, process.env.STACKCHILL_MAIL_FROM ?? "", env) : null,
    publicUrl: process.env.STACKCHILL_PUBLIC_URL ?? `http://localhost:${port}`,
    runJobs: true,
  };
}

/** Isolated config for tests. Low scrypt cost keeps hashing fast; the production default is N=32768. */
export function testConfig(dir: string, overrides: Partial<Config> = {}): Config {
  mkdirSync(dir, { recursive: true });
  return {
    env: "test", port: 0, host: "127.0.0.1", dataDir: dir, dbPath: ":memory:",
    uploadDir: join(dir, "uploads"), backupDir: join(dir, "backups"), outboxDir: join(dir, "outbox"),
    publicDir: resolve("public"), cookieSecure: false, trustProxy: false, allowedOrigins: [],
    scrypt: { N: 1024, r: 8, p: 1 }, auditKey: Buffer.alloc(32, 7), devOutbox: true, smtpConfigured: false, smtp: null,
    publicUrl: "http://localhost", runJobs: false, ...overrides,
  };
}
