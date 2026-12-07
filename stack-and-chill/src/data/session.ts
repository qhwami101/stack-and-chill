import { useSyncExternalStore } from "react";
import type { Me } from "./types";

export type SessionStatus = "loading" | "anon" | "authenticated" | "error";
export interface PublicConfig {
  settings: Record<string, unknown>;
  flags: Record<string, boolean>;
  categories: { id: string; slug: string; name: string }[];
}
interface SessionState { status: SessionStatus; me: Me | null; error: string | null; config: PublicConfig | null }

let state: SessionState = { status: "loading", me: null, error: null, config: null };
const listeners = new Set<() => void>();

function update(next: SessionState) {
  state = next;
  listeners.forEach((listener) => listener());
}

export function setMe(me: Me | null) {
  update({ ...state, status: me ? "authenticated" : "anon", me, error: null });
}

export function setSessionLoading() {
  update({ ...state, status: "loading", error: null });
}

export function setSessionError(error: string) {
  update({ ...state, status: "error", me: null, error });
}

export function setPublicConfig(config: PublicConfig) {
  update({ ...state, config });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot() { return state; }

export function useSession() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useMe() {
  return useSyncExternalStore(subscribe, () => state.me, () => state.me);
}

export function getMe() { return state.me; }
