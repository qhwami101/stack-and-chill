// Minimal typings for the subset of `ws` this project uses (no @types/ws is installable offline).
declare module "ws" {
  import type { IncomingMessage } from "node:http";
  import type { Duplex } from "node:stream";
  export class WebSocket {
    send(data: string): void;
    close(code?: number, reason?: string): void;
    terminate(): void;
    on(ev: "message", cb: (data: { toString(): string }) => void): this;
    on(ev: "close", cb: () => void): this;
    on(ev: "error", cb: (e: Error) => void): this;
    readyState: number;
    readonly OPEN: number;
    static readonly OPEN: number;
  }
  export class WebSocketServer {
    constructor(opts: { noServer: true; maxPayload?: number });
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, cb: (ws: WebSocket) => void): void;
    close(): void;
  }
}
