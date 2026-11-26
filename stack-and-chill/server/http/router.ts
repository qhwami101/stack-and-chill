import type { IncomingMessage, ServerResponse } from "node:http";
import type { Core, Client } from "../core";
import type { Authed } from "../services/auth";
import type { Actor } from "../security/rbac";

export interface Ctx {
  core: Core; req: IncomingMessage; res: ServerResponse; client: Client; url: URL;
  params: Record<string, string>;
  authed: Authed | null;
  /** Reads and parses a JSON body (size-capped). */
  json(maxBytes?: number): Promise<unknown>;
  raw(maxBytes: number): Promise<Buffer>;
  setCookie(v: string): void;
  /** Admin actor loaded from the DB for this session; null if the user isn't an active admin. */
  admin: Actor | null;
}
export type Handler = (c: Ctx) => unknown | Promise<unknown>;
export interface Route { method: string; re: RegExp; keys: string[]; handler: Handler; auth: "none" | "user"; pattern: string; csrf: boolean }

export class Router {
  routes: Route[] = [];
  add(method: string, pattern: string, auth: Route["auth"], handler: Handler, opts: { csrf?: boolean } = {}) {
    const keys: string[] = [];
    const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k: string) => { keys.push(k); return "([^/]+)"; }) + "$");
    this.routes.push({ method, re, keys, handler, auth, pattern, csrf: opts.csrf ?? method !== "GET" });
  }
  get = (p: string, a: Route["auth"], h: Handler) => this.add("GET", p, a, h);
  post = (p: string, a: Route["auth"], h: Handler, o?: { csrf?: boolean }) => this.add("POST", p, a, h, o);
  put = (p: string, a: Route["auth"], h: Handler) => this.add("PUT", p, a, h);
  patch = (p: string, a: Route["auth"], h: Handler) => this.add("PATCH", p, a, h);
  del = (p: string, a: Route["auth"], h: Handler) => this.add("DELETE", p, a, h);

  match(method: string, path: string): { route: Route; params: Record<string, string> } | "method" | null {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => { try { params[k] = decodeURIComponent(m[i + 1] ?? ""); } catch { params[k] = ""; } });
      return { route: r, params };
    }
    return pathMatched ? "method" : null;
  }
}
