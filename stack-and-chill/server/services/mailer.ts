/**
 * Mail boundary. Two transports exist:
 *  - "outbox" (development only): messages are written to data/outbox/*.json and can be read from the dev-only endpoint.
 *  - "smtp": real submission over TLS (see smtp.ts). Configured by STACKCHILL_SMTP_URL + STACKCHILL_MAIL_FROM. `send` returns false on failure;
 *    users are never told a message was delivered unless the server accepted it.
 * In production without a configured transport, verification and reset e-mails cannot be sent; the site audit reports that as a failure.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sendSmtp } from "./smtp";
import type { Config } from "../config";
import { newId, nowIso } from "../lib/util";

export interface Mail { to: string; subject: string; text: string; kind: "verify" | "reset" | "invite" | "notice" }

export class Mailer {
  constructor(private cfg: Config) {}
  status(): { transport: "outbox" | "smtp" | "none"; deliversRealMail: boolean } {
    const transport = this.cfg.devOutbox ? "outbox" : this.cfg.smtp ? "smtp" : "none";
    return { transport, deliversRealMail: transport === "smtp" };
  }
  async send(m: Mail): Promise<boolean> {
    if (this.cfg.devOutbox) {
      mkdirSync(this.cfg.outboxDir, { recursive: true });
      writeFileSync(join(this.cfg.outboxDir, `${Date.now()}-${newId().slice(0, 8)}.json`), JSON.stringify({ ...m, at: nowIso() }, null, 2), { mode: 0o600 });
      return true;
    }
    if (this.cfg.smtp) {
      try { await sendSmtp(this.cfg.smtp, m); return true; }
      catch (e) { console.error(`[mail] ${m.kind} to ${m.to.replace(/^(.).*@/, "$1***@")} failed: ${(e as Error).message}`); return false; }
    }
    return false; // no transport: caller logs it; users are never told delivery succeeded
  }
  /** Dev only. Returns newest first. */
  readOutbox(limit = 20): (Mail & { at: string })[] {
    try {
      return readdirSync(this.cfg.outboxDir).sort().reverse().slice(0, limit).map((f) => JSON.parse(readFileSync(join(this.cfg.outboxDir, f), "utf8")) as Mail & { at: string });
    } catch { return []; }
  }
}
