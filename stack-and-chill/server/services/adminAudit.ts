/**
 * Append-only, tamper-evident admin audit log.
 *  - The table rejects UPDATE/DELETE via triggers (see migration 001).
 *  - Every row carries hash = HMAC-SHA256(key, prev_hash | canonical row). The key is NOT in the database (env or key file),
 *    so someone who can edit the DB directly cannot recompute a valid chain. `verifyChain` detects edits, deletions and reordering.
 *  - Details never include secrets or private message content.
 */
import { createHmac } from "node:crypto";
import type { Db } from "../db";
import { newId, nowIso } from "../lib/util";

export interface AuditRow {
  seq: number; id: string; at: string; actor_id: string | null; actor_label: string; action: string;
  target_type: string | null; target_id: string | null; detail: string; ip: string | null; prev_hash: string; hash: string;
}
const GENESIS = "0".repeat(64);

export class AdminAudit {
  constructor(private db: Db, private key: Buffer) {}

  private digest(prev: string, r: Pick<AuditRow, "id" | "at" | "actor_id" | "actor_label" | "action" | "target_type" | "target_id" | "detail" | "ip">): string {
    const canon = JSON.stringify([r.id, r.at, r.actor_id, r.actor_label, r.action, r.target_type, r.target_id, r.detail, r.ip]);
    return createHmac("sha256", this.key).update(prev).update("|").update(canon).digest("hex");
  }

  /** Must run inside the same transaction as the action it records, so an action can't succeed without its audit row. */
  record(e: { actorId: string | null; actorLabel: string; action: string; targetType?: string; targetId?: string; detail?: Record<string, unknown>; ip?: string | null }): AuditRow {
    return this.db.tx(() => {
      const last = this.db.get<{ hash: string }>("SELECT hash FROM admin_audit_events ORDER BY seq DESC LIMIT 1");
      const prev = last?.hash ?? GENESIS;
      const row = {
        id: newId(), at: nowIso(), actor_id: e.actorId, actor_label: e.actorLabel, action: e.action,
        target_type: e.targetType ?? null, target_id: e.targetId ?? null, detail: JSON.stringify(e.detail ?? {}), ip: e.ip ?? null,
      };
      const hash = this.digest(prev, row);
      const r = this.db.run(
        "INSERT INTO admin_audit_events(id, at, actor_id, actor_label, action, target_type, target_id, detail, ip, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        row.id, row.at, row.actor_id, row.actor_label, row.action, row.target_type, row.target_id, row.detail, row.ip, prev, hash,
      );
      return { seq: Number(r.lastInsertRowid), ...row, prev_hash: prev, hash };
    });
  }

  verifyChain(): { ok: boolean; checked: number; brokenAtSeq?: number; reason?: string } {
    let prev = GENESIS; let checked = 0;
    for (const r of this.db.all<AuditRow>("SELECT * FROM admin_audit_events ORDER BY seq ASC")) {
      if (r.prev_hash !== prev) return { ok: false, checked, brokenAtSeq: r.seq, reason: "prev_hash does not match the previous row (row removed or reordered)" };
      if (this.digest(prev, r) !== r.hash) return { ok: false, checked, brokenAtSeq: r.seq, reason: "hash mismatch (row modified)" };
      prev = r.hash; checked++;
    }
    return { ok: true, checked };
  }

  list(opts: { limit: number; beforeSeq?: number; action?: string; actorId?: string }) {
    const where: string[] = []; const params: (string | number)[] = [];
    if (opts.beforeSeq) { where.push("seq < ?"); params.push(opts.beforeSeq); }
    if (opts.action) { where.push("action = ?"); params.push(opts.action); }
    if (opts.actorId) { where.push("actor_id = ?"); params.push(opts.actorId); }
    return this.db.all<AuditRow>(`SELECT * FROM admin_audit_events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq DESC LIMIT ?`, ...params, opts.limit);
  }
}
