import { useSyncExternalStore } from "react";

/** Minimal History API router. Route guards here are UX only; real authorization is server-side (Phase 3). */
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  window.addEventListener("popstate", l);
  return () => { listeners.delete(l); window.removeEventListener("popstate", l); };
};
const snapshot = () => window.location.pathname + window.location.search;

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (to === snapshot()) return;
  const go = () => {
    if (opts.replace) history.replaceState(null, "", to); else history.pushState(null, "", to);
    listeners.forEach((l) => l());
    window.scrollTo(0, 0);
  };
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (doc.startViewTransition && !reduce) doc.startViewTransition(go); else go();
}

export function useLocation(): string {
  return useSyncExternalStore(subscribe, snapshot, () => "/");
}

export interface Match { name: string; params: Record<string, string> }

const ROUTES: [string, RegExp, string[]][] = [
  ["feed", /^\/$/, []],
  ["explore", /^\/explore$/, []],
  ["notifications", /^\/notifications$/, []],
  ["messages", /^\/messages$/, []],
  ["thread", /^\/messages\/([\w-]+)$/, ["id"]],
  ["profile", /^\/u\/([A-Za-z][A-Za-z0-9_]{2,19})$/, ["techName"]],
  ["avatar", /^\/avatar$/, []],
  ["post", /^\/(?:post|snippet)\/([\w-]+)$/, ["id"]],
  ["settings", /^\/settings$/, []],
  ["communities", /^\/communities$/, []],
  ["community", /^\/c\/([a-z][a-z0-9-]{2,29})$/, ["slug"]],
  ["verify", /^\/verify$/, []],
  ["reset", /^\/reset$/, []],
  ["admin", /^\/admin(?:\/([a-z-]+))?$/, ["section"]],
];

export function matchRoute(path: string): Match {
  const clean = path.split("?")[0] ?? "/";
  for (const [name, re, keys] of ROUTES) {
    const m = re.exec(clean);
    if (m) return { name, params: Object.fromEntries(keys.map((k, i) => [k, decodeURIComponent(m[i + 1] ?? "")])) };
  }
  return { name: "notfound", params: {} };
}
