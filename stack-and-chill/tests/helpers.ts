import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type App } from "../server/app";
import { testConfig } from "../server/config";

let ipSeq = 0;
export interface Harness { app: App; base: string; close(): Promise<void>; client(): TestClient }
export async function boot(overrides: Record<string, unknown> = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "ascend-test-"));
  const app = createApp(testConfig(dir, { trustProxy: true, ...overrides }));
  const port = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  return { app, base, client: () => new TestClient(base, app), async close() { await app.close(); rmSync(dir, { recursive: true, force: true }); } };
}

/** Minimal cookie-jar HTTP client that behaves like a browser: sends Origin, keeps the session cookie and CSRF token. */
export class TestClient {
  cookies = new Map<string, string>();
  csrf = "";
  ip = `10.${(++ipSeq >> 8) & 255}.${ipSeq & 255}.1`;
  constructor(public base: string, _app: App) {}
  async req(method: string, path: string, body?: unknown, extra: { headers?: Record<string, string>; raw?: Buffer; noOrigin?: boolean; noCsrf?: boolean } = {}) {
    const headers: Record<string, string> = { ...(extra.headers ?? {}) };
    if (!extra.noOrigin && !headers.origin) headers.origin = this.base;
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (this.csrf && !extra.noCsrf) headers["x-csrf-token"] = this.csrf;
    if (this.ip) headers["x-forwarded-for"] = this.ip;
    let payload: BodyInit | undefined;
    if (extra.raw) payload = extra.raw as unknown as BodyInit;
    else if (body !== undefined) { headers["content-type"] = "application/json"; payload = JSON.stringify(body); }
    const res = await fetch(this.base + path, { method, headers, body: payload, redirect: "manual" });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";"); const i = pair!.indexOf("="); const k = pair!.slice(0, i); const v = pair!.slice(i + 1);
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(sc)) this.cookies.delete(k); else this.cookies.set(k, v);
    }
    const text = await res.text();
    let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
  }
  get(p: string) { return this.req("GET", p); }
  async bin(p: string): Promise<Buffer> { const headers: Record<string, string> = {}; if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "); return Buffer.from(await (await fetch(this.base + p, { headers })).arrayBuffer()); }
  post(p: string, b?: unknown) { return this.req("POST", p, b ?? {}); }
  put(p: string, b?: unknown) { return this.req("PUT", p, b ?? {}); }
  patch(p: string, b?: unknown) { return this.req("PATCH", p, b ?? {}); }
  del(p: string) { return this.req("DELETE", p); }
  async refreshCsrf() { const r = await this.get("/api/me"); this.csrf = r.json?.me?.csrf ?? ""; return r; }
}

export const PW = "correct horse battery staple 9";
let n = 0;
/** Register + verify via the dev outbox + claim a Tech Name. Returns a signed-in client. */
export async function signup(h: Harness, techName: string, email = `u${++n}-${techName}@example.com`): Promise<{ c: TestClient; id: string; email: string }> {
  const c = h.client();
  const r = await c.post("/api/auth/register", { email, password: PW });
  if (r.status !== 200) throw new Error("register failed " + r.status + r.text);
  const mail = h.app.core.mailer.readOutbox(20).find((m) => m.to === email && m.kind === "verify");
  const token = /[?&]token=([A-Za-z0-9_-]+)/.exec(mail?.text ?? "")?.[1];
  if (!token) throw new Error("no verification mail");
  const v = await c.post("/api/auth/verify", { token });
  if (v.status !== 200) throw new Error("verify failed " + v.text);
  await c.refreshCsrf();
  const claim = await c.put("/api/me/tech-name", { techName });
  if (claim.status !== 200) throw new Error("claim failed " + claim.status + claim.text);
  return { c, id: (await c.get("/api/me")).json.me.id, email };
}
