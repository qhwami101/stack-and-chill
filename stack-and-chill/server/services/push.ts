/**
 * Web Push (RFC 8030) with VAPID (RFC 8292), no dependencies.
 *  - Payload-less pushes: the push service only learns "something happened". The service worker then fetches the text from our API
 *    with the user's session cookie. Nothing readable passes through third-party push servers.
 *  - The VAPID key pair is derived from STACKCHILL_AUDIT_KEY (HKDF), so no extra secret is stored in the database. Rotating that key
 *    invalidates existing subscriptions (browsers must re-subscribe).
 *  - SSRF: a subscription endpoint is a URL chosen by the user, and the server will POST to it. Only https URLs on known push-service
 *    hosts are accepted; redirects are not followed; every request has a timeout.
 *  - Only sent when the person has no live connection (the WebSocket already delivered it), and only for kinds they haven't muted.
 */
import { createECDH, createPrivateKey, hkdfSync, sign } from "node:crypto";
import type { Core } from "../core";
import { badRequest, forbidden, newId, nowIso } from "../lib/util";

const ALLOWED_HOSTS = ["fcm.googleapis.com", "push.services.mozilla.com", "web.push.apple.com", "notify.windows.com"];
const MAX_SUBS = 5;
const b64u = (b: Buffer) => b.toString("base64url");

export function endpointAllowed(core: Core, raw: string): URL | null {
  let u: URL; try { u = new URL(raw); } catch { return null; }
  if (raw.length > 600 || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  // Test configs may point at a local fake push service; production never allows plain http or loopback.
  if (core.cfg.env === "test" && (host === "127.0.0.1" || host === "localhost")) return u;
  if (u.protocol !== "https:" || u.port) return null;
  return ALLOWED_HOSTS.some((h) => host === h || host.endsWith("." + h)) ? u : null;
}

export class Push {
  private priv; readonly publicKey: string;
  constructor(private core: Core) {
    const seed = Buffer.from(hkdfSync("sha256", core.cfg.auditKey, Buffer.alloc(0), "ascend-vapid-v1", 32));
    const ecdh = createECDH("prime256v1"); ecdh.setPrivateKey(seed);
    const pub = ecdh.getPublicKey(); // 65 bytes, uncompressed
    this.publicKey = b64u(pub);
    this.priv = createPrivateKey({ key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)), d: b64u(seed) }, format: "jwk" });
  }

  jwt(aud: string): string {
    const subject = this.core.cfg.publicUrl.startsWith("https://") ? this.core.cfg.publicUrl : "mailto:admin@example.invalid";
    const h = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" }))); const p = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
    const sig = sign("sha256", Buffer.from(`${h}.${p}`), { key: this.priv, dsaEncoding: "ieee-p1363" });
    return `${h}.${p}.${b64u(sig)}`;
  }

  subscribe(userId: string, endpoint: unknown): void {
    if (typeof endpoint !== "string" || !endpointAllowed(this.core, endpoint)) throw badRequest("That push service isn't supported.", "bad_endpoint");
    const db = this.core.db; this.core.limiter.enforce(`pushsub:${userId}`, 20, 3_600_000, "Too many attempts. Try again later.");
    db.tx(() => {
      const owned = db.get<{ user_id: string }>("SELECT user_id FROM push_subscriptions WHERE endpoint = ?", endpoint);
      if (owned && owned.user_id !== userId) db.run("DELETE FROM push_subscriptions WHERE endpoint = ?", endpoint); // the device changed accounts
      const n = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ? AND endpoint <> ?", userId, endpoint)?.c ?? 0;
      if (n >= MAX_SUBS) throw forbidden("You've enabled notifications on the maximum number of devices.");
      db.run("INSERT INTO push_subscriptions(id, user_id, endpoint, created_at) VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, fail_count = 0", newId(), userId, endpoint, nowIso());
    });
  }
  unsubscribe(userId: string, endpoint: unknown): void {
    if (typeof endpoint === "string") this.core.db.run("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", endpoint, userId);
  }
  hasSubscription = (userId: string) => !!this.core.db.get("SELECT 1 AS x FROM push_subscriptions WHERE user_id = ? LIMIT 1", userId);

  /** What the service worker shows. Returns and clears the queue for this user. */
  takePending(userId: string): { title: string; body: string; url: string; tag: string }[] {
    const db = this.core.db;
    return db.tx(() => {
      const rows = db.all<{ id: string; title: string; body: string; url: string; tag: string }>("SELECT id, title, body, url, tag FROM push_queue WHERE user_id = ? ORDER BY created_at DESC LIMIT 5", userId);
      db.run("DELETE FROM push_queue WHERE user_id = ?", userId);
      return rows.map(({ id: _id, ...r }) => r);
    });
  }

  /** Queue a visible notification and wake the person's devices. No-op if they're connected live or have no devices. */
  notifyUser(userId: string, n: { title: string; body: string; url: string; tag: string }): void {
    if (this.core.realtime.isOnline(userId) || !this.hasSubscription(userId)) return;
    const db = this.core.db;
    db.run("DELETE FROM push_queue WHERE user_id = ? AND tag = ?", userId, n.tag); // collapse repeats of the same thing
    db.run("INSERT INTO push_queue(id, user_id, title, body, url, tag, created_at) VALUES (?,?,?,?,?,?,?)", newId(), userId, n.title.slice(0, 80), n.body.slice(0, 140), n.url, n.tag, nowIso());
    void this.wake(userId);
  }
  notifyMessage(userId: string, fromUserId: string, conversationId: string, _preview: string): void {
    const kindOn = this.core.db.get<{ enabled: number }>("SELECT enabled FROM notification_prefs WHERE user_id = ? AND kind = 'message'", userId);
    if (kindOn && kindOn.enabled === 0) return;
    const from = this.core.db.get<{ display_name: string | null; tech_name: string | null }>("SELECT p.display_name, u.tech_name FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = ?", fromUserId);
    // The text itself is deliberately not included: lock screens are public. Opening the app shows it.
    this.notifyUser(userId, { title: from?.display_name ?? from?.tech_name ?? "New message", body: "Sent you a message", url: `/messages/${conversationId}`, tag: `msg-${conversationId}` });
  }

  private async wake(userId: string): Promise<void> {
    const subs = this.core.db.all<{ id: string; endpoint: string }>("SELECT id, endpoint FROM push_subscriptions WHERE user_id = ?", userId);
    await Promise.all(subs.map(async (s) => {
      const u = endpointAllowed(this.core, s.endpoint); if (!u) { this.core.db.run("DELETE FROM push_subscriptions WHERE id = ?", s.id); return; }
      try {
        const r = await fetch(s.endpoint, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { TTL: "86400", Urgency: "normal", "Content-Length": "0", Authorization: `vapid t=${this.jwt(u.origin)}, k=${this.publicKey}` } });
        if (r.status === 404 || r.status === 410) this.core.db.run("DELETE FROM push_subscriptions WHERE id = ?", s.id);
        else if (r.status >= 300) this.fail(s.id); else this.core.db.run("UPDATE push_subscriptions SET fail_count = 0 WHERE id = ?", s.id);
      } catch { this.fail(s.id); }
    }));
  }
  private fail(id: string) { this.core.db.run("UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?", id); this.core.db.run("DELETE FROM push_subscriptions WHERE id = ? AND fail_count >= 10", id); }
}
