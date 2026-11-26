import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark" | "system";
export type Accent = "indigo" | "teal" | "rose" | "amber" | "green";
export const ACCENTS: Accent[] = ["indigo", "teal", "rose", "amber", "green"];
export const THEMES: Theme[] = ["light", "dark", "system"];

export interface Toast { id: number; text: string; tone: "info" | "good" | "bad"; action?: { label: string; run: () => void } }

interface UiState { theme: Theme; accent: Accent; toasts: Toast[]; composerOpen: boolean; composerKind: string; postsRev: number }

const KEY = "stackchill.prefs.v1";

/** localStorage is for non-sensitive UI preferences only. It can throw (private mode) so every touch is guarded. */
function loadPrefs(): Pick<UiState, "theme" | "accent"> {
  const fallback = { theme: "system" as Theme, accent: "indigo" as Accent };
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw) as Partial<UiState>;
    return {
      theme: THEMES.includes(p.theme as Theme) ? (p.theme as Theme) : fallback.theme,
      accent: ACCENTS.includes(p.accent as Accent) ? (p.accent as Accent) : fallback.accent,
    };
  } catch { return fallback; }
}

let state: UiState = { ...loadPrefs(), toasts: [], composerOpen: false, composerKind: "text", postsRev: 0 };
const listeners = new Set<() => void>();
let toastSeq = 1;

function set(patch: Partial<UiState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function applyPrefs(root: { setAttribute(k: string, v: string): void } = document.documentElement) {
  root.setAttribute("data-theme", state.theme);
  root.setAttribute("data-accent", state.accent);
}

function persist() {
  try { localStorage.setItem(KEY, JSON.stringify({ theme: state.theme, accent: state.accent })); } catch { /* ignore */ }
}

export const ui = {
  get: () => state,
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  setTheme(theme: Theme) { set({ theme }); persist(); if (typeof document !== "undefined") applyPrefs(); },
  setAccent(accent: Accent) { set({ accent }); persist(); if (typeof document !== "undefined") applyPrefs(); },
  openComposer(kind = "text") { set({ composerOpen: true, composerKind: kind }); },
  closeComposer() { set({ composerOpen: false }); },
  /** Signal that posts changed (created/deleted) so feeds refetch. */
  bumpPosts() { set({ postsRev: state.postsRev + 1 }); },
  toast(text: string, tone: Toast["tone"] = "info", action?: Toast["action"]) {
    const t: Toast = { id: toastSeq++, text, tone, ...(action ? { action } : {}) };
    set({ toasts: [...state.toasts, t].slice(-3) });
    setTimeout(() => ui.dismiss(t.id), action ? 6000 : 3600);
  },
  dismiss(id: number) { set({ toasts: state.toasts.filter((t) => t.id !== id) }); },
};

export function useUi(): UiState {
  return useSyncExternalStore(ui.subscribe, ui.get, ui.get);
}
