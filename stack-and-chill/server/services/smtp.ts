/**
 * Minimal SMTP submission client (RFC 5321/4954/3207) on node:net/node:tls, no dependencies.
 *  - smtps://  → implicit TLS (port 465 default).  smtp:// → plain connect, then STARTTLS is REQUIRED (port 587 default).
 *  - Credentials are only ever sent over TLS. Plain mode (?starttls=0) is refused unless the host is loopback or env is not production.
 *  - Certificates are verified (no rejectUnauthorized:false anywhere).
 *  - Header injection: CR/LF in addresses or subject are rejected; non-ASCII subjects use RFC 2047; the body is UTF-8 base64.
 *  - Secrets never appear in thrown errors or logs.
 */
import net from "node:net";
import tls from "node:tls";
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";

export interface SmtpConfig { host: string; port: number; implicitTls: boolean; startTls: boolean; user: string | null; pass: string | null; from: string }

/** Parse STACKCHILL_SMTP_URL (+ from address). Throws a message that never includes the password. */
export function parseSmtpUrl(raw: string, from: string, env: string): SmtpConfig {
  let u: URL; try { u = new URL(raw); } catch { throw new Error("STACKCHILL_SMTP_URL is not a valid URL."); }
  if (u.protocol !== "smtp:" && u.protocol !== "smtps:") throw new Error("STACKCHILL_SMTP_URL must start with smtp:// or smtps://.");
  const implicitTls = u.protocol === "smtps:";
  const startTls = !implicitTls && u.searchParams.get("starttls") !== "0";
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1" || u.hostname === "[::1]";
  if (!implicitTls && !startTls && env === "production" && !loopback) throw new Error("Plain-text SMTP to a remote host is not allowed in production.");
  if (!/^[^\s<>\r\n]+@[^\s<>\r\n]+$/.test(from)) throw new Error("STACKCHILL_MAIL_FROM must be a plain e-mail address.");
  return { host: u.hostname.replace(/^\[|\]$/g, ""), port: u.port ? Number(u.port) : implicitTls ? 465 : 587, implicitTls, startTls, user: u.username ? decodeURIComponent(u.username) : null, pass: u.password ? decodeURIComponent(u.password) : null, from };
}

const bad = (s: string) => /[\r\n\0]/.test(s);
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");
const wrap76 = (s: string) => s.replace(/(.{76})/g, "$1\r\n").replace(/\r\n$/, "");

export function buildMessage(cfg: { from: string }, m: { to: string; subject: string; text: string }, now = new Date()): string {
  if (bad(m.to) || bad(m.subject) || bad(cfg.from)) throw new Error("Refusing to send: header injection characters.");
  if (!/^[^\s<>]+@[^\s<>]+$/.test(m.to)) throw new Error("Refusing to send: invalid recipient.");
  const subj = /^[\x20-\x7e]*$/.test(m.subject) ? m.subject : `=?UTF-8?B?${b64(m.subject)}?=`;
  const domain = cfg.from.split("@")[1] ?? "localhost";
  return [
    `From: <${cfg.from}>`, `To: <${m.to}>`, `Subject: ${subj}`, `Date: ${now.toUTCString().replace("GMT", "+0000")}`, `Message-ID: <${randomUUID()}@${domain}>`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "Auto-Submitted: auto-generated", "", wrap76(b64(m.text)), "",
  ].join("\r\n");
}

/** Line-oriented reader for (possibly multi-line) SMTP replies. */
class Conn {
  private buf = ""; private waiters: ((r: { code: number; lines: string[] }) => void)[] = []; private cur: string[] = []; private err: Error | null = null; private errW: ((e: Error) => void)[] = [];
  constructor(public sock: net.Socket) { this.attach(sock); }
  attach(sock: net.Socket) {
    this.sock = sock; sock.setEncoding("utf8");
    sock.on("data", (d: string) => { this.buf += d; this.pump(); });
    sock.on("error", (e) => this.fail(e)); sock.on("close", () => this.fail(new Error("SMTP connection closed unexpectedly.")));
  }
  private fail(e: Error) { if (!this.err) { this.err = e; this.errW.splice(0).forEach((w) => w(e)); } }
  private pump() {
    let i; while ((i = this.buf.indexOf("\r\n")) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 2); this.cur.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) { const r = { code: Number(line.slice(0, 3)), lines: this.cur }; this.cur = []; this.waiters.shift()?.(r); }
    }
  }
  reply(): Promise<{ code: number; lines: string[] }> {
    return new Promise((res, rej) => { if (this.err) return rej(this.err); this.errW.push(rej); this.waiters.push(res); this.pump(); });
  }
  write(s: string) { this.sock.write(s); }
}

const TIMEOUT_MS = 20_000;

export async function sendSmtp(cfg: SmtpConfig, m: { to: string; subject: string; text: string }, opts: { tlsOptions?: tls.ConnectionOptions } = {}): Promise<void> {
  const message = buildMessage(cfg, m); // validates before any network I/O
  const dot = message.replace(/^\./gm, "..").replace(/\r?\n\.\r?\n/g, "\r\n..\r\n");
  const servername = isIP(cfg.host) ? undefined : cfg.host;
  const connect = (): Promise<net.Socket> => new Promise((res, rej) => {
    const s = cfg.implicitTls ? tls.connect({ host: cfg.host, port: cfg.port, servername, ...opts.tlsOptions }, () => res(s)) : net.connect({ host: cfg.host, port: cfg.port }, () => res(s));
    s.once("error", rej);
  });
  const sock = await connect(); const c = new Conn(sock);
  const timer = setTimeout(() => sock.destroy(new Error("SMTP timed out.")), TIMEOUT_MS);
  const expect = async (ok: number[], what: string) => { const r = await c.reply(); if (!ok.includes(r.code)) throw new Error(`SMTP ${what} failed (${r.code}).`); return r; };
  const cmd = async (line: string, ok: number[], what: string) => { c.write(line + "\r\n"); return expect(ok, what); };
  try {
    await expect([220], "greeting");
    let ehlo = await cmd("EHLO stackchill.local", [250], "EHLO");
    if (cfg.startTls) {
      if (!ehlo.lines.some((l) => /STARTTLS/i.test(l))) throw new Error("SMTP server does not offer STARTTLS; refusing to continue in plain text.");
      await cmd("STARTTLS", [220], "STARTTLS");
      sock.removeAllListeners("data"); sock.removeAllListeners("close"); sock.removeAllListeners("error");
      const secured = await new Promise<tls.TLSSocket>((res, rej) => { const t = tls.connect({ socket: sock, servername, ...opts.tlsOptions }, () => res(t)); t.once("error", rej); });
      c.attach(secured); ehlo = await cmd("EHLO stackchill.local", [250], "EHLO");
    }
    const secure = cfg.implicitTls || cfg.startTls;
    if (cfg.user && cfg.pass) {
      if (!secure && !["localhost", "127.0.0.1", "::1"].includes(cfg.host)) throw new Error("Refusing to send credentials without TLS.");
      await cmd(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.pass}`)}`, [235], "AUTH");
    }
    await cmd(`MAIL FROM:<${cfg.from}>`, [250], "MAIL FROM");
    await cmd(`RCPT TO:<${m.to}>`, [250, 251], "RCPT TO");
    await cmd("DATA", [354], "DATA");
    c.write(dot.endsWith("\r\n") ? dot : dot + "\r\n"); await cmd(".", [250], "message");
    await cmd("QUIT", [221], "QUIT").catch(() => undefined); // the message is already accepted; a bad goodbye isn't a delivery failure
  } finally { clearTimeout(timer); c.sock.destroy(); }
}
