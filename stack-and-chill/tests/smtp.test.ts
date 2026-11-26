import { test, describe } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { parseSmtpUrl, buildMessage, sendSmtp } from "../server/services/smtp";

/** A scripted fake SMTP server. Records the conversation so tests can assert on exactly what was sent. */
function fakeServer(opts: { starttls?: boolean; failRcpt?: boolean } = {}) {
  const log: string[] = []; let data = ""; let inData = false;
  const srv = net.createServer((s) => {
    s.setEncoding("utf8"); s.write("220 fake ESMTP\r\n"); let buf = "";
    s.on("data", (d: string) => {
      buf += d; let i;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === ".") { inData = false; s.write("250 queued\r\n"); } else data += line + "\r\n"; continue; }
        log.push(line);
        if (/^EHLO/.test(line)) s.write(`250-fake\r\n${opts.starttls ? "250-STARTTLS\r\n" : ""}250 AUTH PLAIN\r\n`);
        else if (/^AUTH/.test(line)) s.write("235 ok\r\n");
        else if (/^MAIL/.test(line)) s.write("250 ok\r\n");
        else if (/^RCPT/.test(line)) s.write(opts.failRcpt ? "550 no such user\r\n" : "250 ok\r\n");
        else if (line === "DATA") { inData = true; s.write("354 go\r\n"); }
        else if (line === "QUIT") s.end("221 bye\r\n");
        else s.write("500 what\r\n");
      }
    });
  });
  return new Promise<{ port: number; log: string[]; data: () => string; close: () => void }>((res) => srv.listen(0, "127.0.0.1", () => res({ port: (srv.address() as net.AddressInfo).port, log, data: () => data, close: () => srv.close() })));
}
const cfg = (port: number, o: object = {}) => ({ ...parseSmtpUrl(`smtp://127.0.0.1:${port}?starttls=0`, "no-reply@ascend.example", "test"), ...o });

describe("smtp config", () => {
  test("rejects bad urls, bad from, and plain-text remote SMTP in production; never echoes the password", () => {
    assert.throws(() => parseSmtpUrl("http://x", "a@b.c", "production"));
    assert.throws(() => parseSmtpUrl("smtp://h", "not an email", "production"));
    assert.throws(() => parseSmtpUrl("smtp://u:secretpw@mail.example.com?starttls=0", "a@b.c", "production"), (e: Error) => !/secretpw/.test(e.message));
    assert.equal(parseSmtpUrl("smtps://u:p@mail.example.com", "a@b.c", "production").port, 465);
    assert.equal(parseSmtpUrl("smtp://mail.example.com", "a@b.c", "production").startTls, true);
  });
});
describe("smtp message building", () => {
  test("rejects header injection", () => {
    const c = { from: "a@b.c" };
    assert.throws(() => buildMessage(c, { to: "x@y.z\r\nBcc: evil@e.com", subject: "s", text: "t" }));
    assert.throws(() => buildMessage(c, { to: "x@y.z", subject: "hi\r\nBcc: evil@e.com", text: "t" }));
  });
  test("encodes non-ASCII subjects and keeps the body base64 (so a lone '.' line can't end DATA early)", () => {
    const msg = buildMessage({ from: "a@b.c" }, { to: "x@y.z", subject: "Réinitialiser", text: "line\r\n.\r\nBcc: evil@e.com" });
    assert.match(msg, /Subject: =\?UTF-8\?B\?/);
    assert.ok(!/\r\n\.\r\n/.test(msg) && !/Bcc: evil/.test(msg));
  });
});
describe("smtp delivery", () => {
  test("delivers the expected envelope and message", async () => {
    const s = await fakeServer();
    try {
      await sendSmtp(cfg(s.port), { to: "user@example.com", subject: "Verify", text: "Hello https://x/verify?token=abc" });
      assert.ok(s.log.includes("MAIL FROM:<no-reply@ascend.example>") && s.log.includes("RCPT TO:<user@example.com>") && s.log.includes("QUIT"));
      assert.match(s.data(), /Subject: Verify/); assert.match(Buffer.from(s.data().split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString(), /token=abc/);
    } finally { s.close(); }
  });
  test("a rejected recipient surfaces as an error (so users aren't told it was sent)", async () => {
    const s = await fakeServer({ failRcpt: true });
    try { await assert.rejects(sendSmtp(cfg(s.port), { to: "nobody@example.com", subject: "x", text: "y" }), /RCPT TO failed \(550\)/); } finally { s.close(); }
  });
  test("refuses to continue when STARTTLS is required but not offered; never sends credentials in plain text", async () => {
    const s = await fakeServer();
    try {
      const c = { ...parseSmtpUrl(`smtp://u:pw@127.0.0.1:${s.port}`, "a@b.c", "test") }; // starttls defaults to required
      await assert.rejects(sendSmtp(c, { to: "u@e.com", subject: "x", text: "y" }), /STARTTLS/);
      assert.ok(!s.log.some((l) => l.startsWith("AUTH")));
    } finally { s.close(); }
  });
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";

function selfSigned() {
  const d = mkdtempSync(join(tmpdir(), "ascend-tls-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(d, "k.pem"), "-out", join(d, "c.pem"), "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "ignore" });
  return { key: readFileSync(join(d, "k.pem")), cert: readFileSync(join(d, "c.pem")) };
}
/** TLS-capable fake: implicit TLS, or plain greeting that upgrades on STARTTLS. Records whether AUTH arrived over TLS. */
function tlsServer(mode: "implicit" | "starttls") {
  const pems = selfSigned(); const seen: { auth: boolean; authOverTls: boolean; data: string } = { auth: false, authOverTls: false, data: "" };
  const handle = (s: net.Socket, isTls: boolean) => {
    let buf = ""; let inData = false;
    s.setEncoding("utf8");
    s.on("data", (d: string) => {
      buf += d; let i;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === ".") { inData = false; s.write("250 queued\r\n"); } else seen.data += line + "\r\n"; continue; }
        if (/^EHLO/.test(line)) s.write(`250-fake\r\n${!isTls && mode === "starttls" ? "250-STARTTLS\r\n" : ""}250 AUTH PLAIN\r\n`);
        else if (line === "STARTTLS") {
          s.write("220 go ahead\r\n"); s.removeAllListeners("data");
          const t = new tls.TLSSocket(s, { isServer: true, ...pems }); handle(t, true);
        } else if (/^AUTH/.test(line)) { seen.auth = true; seen.authOverTls = isTls; s.write("235 ok\r\n"); }
        else if (/^MAIL|^RCPT/.test(line)) s.write("250 ok\r\n");
        else if (line === "DATA") { inData = true; s.write("354 go\r\n"); }
        else if (line === "QUIT") s.end("221 bye\r\n");
      }
    });
    s.on("error", () => undefined);
  };
  const srv = mode === "implicit" ? tls.createServer(pems, (s) => { s.write("220 fake\r\n"); handle(s, true); }) : net.createServer((s) => { s.write("220 fake\r\n"); handle(s, false); });
  return new Promise<{ port: number; seen: typeof seen; ca: Buffer; close: () => void }>((res) => srv.listen(0, "127.0.0.1", () => res({ port: (srv.address() as net.AddressInfo).port, seen, ca: pems.cert, close: () => srv.close() })));
}
describe("smtp over TLS", () => {
  for (const mode of ["implicit", "starttls"] as const) {
    test(`${mode}: delivers, verifies the certificate, and sends credentials only over TLS`, async () => {
      const s = await tlsServer(mode);
      try {
        const url = mode === "implicit" ? `smtps://u:pw@127.0.0.1:${s.port}` : `smtp://u:pw@127.0.0.1:${s.port}`;
        const c = parseSmtpUrl(url, "no-reply@ascend.example", "test");
        await sendSmtp(c, { to: "user@example.com", subject: "Hi", text: "body" }, { tlsOptions: { ca: s.ca, servername: "localhost" } });
        assert.ok(s.seen.auth && s.seen.authOverTls); assert.match(s.seen.data, /Subject: Hi/);
        // Without trusting the certificate, the connection must be refused (no silent downgrade to unverified TLS).
        await assert.rejects(sendSmtp(c, { to: "user@example.com", subject: "Hi", text: "body" }));
      } finally { s.close(); }
    });
  }
});
