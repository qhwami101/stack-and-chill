/**
 * WebSocket push (messages, typing, read receipts, notification counts). Same-origin only: the upgrade is refused unless the
 * Origin matches and a valid session cookie is present. Clients can send only {type:"typing"}; everything else is server-to-client.
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { Core } from "./core";
import { parseCookies, sessionCookieName } from "./http/cookies";
import { resolveSession } from "./services/auth";
import { assertParticipant, typingSchema } from "./services/messages";
import { originAllowed } from "./http/security";

export class Realtime {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
  private conns = new Map<string, Set<WebSocket>>();
  private sessionOf = new WeakMap<WebSocket, string>();
  private core: Core | null = null;
  bind(core: Core) { this.core = core; }

  attach(server: Server) {
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head) => {
      const core = this.core;
      const reject = (code: number) => { socket.write(`HTTP/1.1 ${code} Rejected\r\nConnection: close\r\n\r\n`); socket.destroy(); };
      if (!core || !req.url?.startsWith("/ws")) return reject(404);
      if (!originAllowed(core.cfg, req.headers.origin, req.headers.host)) return reject(403);
      const authed = resolveSession(core, parseCookies(req.headers.cookie)[sessionCookieName(core.cfg)]);
      if (!authed || authed.user.status === "suspended") return reject(401);
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnect(ws, authed.user.id, authed.session.id));
    });
  }

  private onConnect(ws: WebSocket, userId: string, sessionId: string) {
    this.sessionOf.set(ws, sessionId);
    const set = this.conns.get(userId) ?? new Set();
    if (set.size >= 8) { ws.close(1008, "too many connections"); return; }
    set.add(ws); this.conns.set(userId, set);
    let tokens = 20; const refill = setInterval(() => { tokens = Math.min(20, tokens + 5); }, 5000);
    ws.on("message", (data) => {
      if (--tokens < 0) return;
      try {
        const msg: unknown = JSON.parse(data.toString());
        if (typeof msg !== "object" || msg === null || (msg as { type?: unknown }).type !== "typing" || !this.core) return;
        const p = typingSchema.safeParse(msg);
        if (!p.success) return;
        const { others } = assertParticipant(this.core.db, p.data.conversationId, userId); // only participants may signal
        for (const o of others) this.toUser(o, { type: "typing", conversationId: p.data.conversationId, userId });
      } catch { /* ignore malformed or unauthorised frames */ }
    });
    ws.on("close", () => { clearInterval(refill); set.delete(ws); if (!set.size) this.conns.delete(userId); });
    ws.on("error", () => ws.terminate());
  }

  toUser(userId: string, payload: Record<string, unknown>) {
    const set = this.conns.get(userId);
    if (!set) return;
    const data = JSON.stringify(payload);
    for (const ws of set) if (ws.readyState === ws.OPEN) ws.send(data);
  }
  /** Close a user's sockets, optionally keeping the ones that belong to `exceptSessionId`. */
  closeUser(userId: string, exceptSessionId?: string) { for (const ws of [...(this.conns.get(userId) ?? [])]) if (!exceptSessionId || this.sessionOf.get(ws) !== exceptSessionId) ws.close(1008, "session ended"); }
  /** Close sockets opened with one specific (now revoked) session. */
  closeSession(sessionId: string) { for (const set of this.conns.values()) for (const ws of [...set]) if (this.sessionOf.get(ws) === sessionId) ws.close(1008, "session ended"); }
  isOnline(userId: string): boolean { return (this.conns.get(userId)?.size ?? 0) > 0; }
  connectionCount() { let n = 0; for (const s of this.conns.values()) n += s.size; return n; }
  close() { for (const s of this.conns.values()) for (const ws of s) ws.terminate(); this.wss.close(); }
}
