import type { ChatMessage, ChatReactions, NotificationItem, ReactionKind } from "./types";

export type RealtimeEvent =
  | { type: "message"; conversationId: string; message: ChatMessage; unread?: number }
  | { type: "conversation"; conversationId: string }
  | { type: "read"; conversationId: string; seq: number }
  | { type: "typing"; conversationId: string; userId?: string }
  | { type: "reaction"; conversationId: string; messageId: string; reactions: ChatReactions }
  | { type: "notification"; unread: number; notification?: NotificationItem; reaction?: ReactionKind };

type Listener = (event: RealtimeEvent) => void;
const listeners = new Set<Listener>();
let socket: WebSocket | null = null;
let reconnect: ReturnType<typeof setTimeout> | null = null;
let consumers = 0;
let retryDelay = 1000;

function parseEvent(raw: string): RealtimeEvent | null {
  let value: unknown;
  try { value = JSON.parse(raw) as unknown; } catch { return null; }
  if (typeof value !== "object" || value === null || !("type" in value)) return null;
  const event = value as RealtimeEvent;
  return ["message", "conversation", "read", "typing", "reaction", "notification"].includes(event.type) ? event : null;
}

function open() {
  if (consumers === 0 || socket) return;
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
  socket = ws;
  ws.onopen = () => { retryDelay = 1000; };
  ws.onmessage = (message) => {
    const event = parseEvent(String(message.data));
    if (event) listeners.forEach((listener) => listener(event));
  };
  ws.onclose = () => {
    if (socket === ws) socket = null;
    if (consumers > 0 && !reconnect) {
      reconnect = setTimeout(() => {
        reconnect = null;
        open();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
    }
  };
  ws.onerror = () => ws.close();
}

export function connectRealtime() {
  consumers++;
  open();
  return () => {
    consumers = Math.max(0, consumers - 1);
    if (consumers === 0) {
      if (reconnect) clearTimeout(reconnect);
      reconnect = null;
      socket?.close();
      socket = null;
    }
  };
}

export function onRealtime(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function sendTyping(conversationId: string) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "typing", conversationId }));
}
