import { DurableObject } from "cloudflare:workers";
import type { ChatMessageRecord } from "../app/db/schema";

// One object per shop. It only fans out new messages to open sockets; Postgres holds every message.
// Sockets are tagged "agent" (standalone inbox) or "visitor:<conversation>" (storefront widget).
export class ShopInbox extends DurableObject<Env> {
  async fetch(request: Request) {
    const tag = request.headers.get("X-ChatFlow-Socket");
    if (!tag || request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [tag]);
    return new Response(null, { status: 101, webSocket: client });
  }

  publish(message: ChatMessageRecord) {
    const payload = JSON.stringify({ type: "message", message });
    for (const tag of ["agent", `visitor:${message.conversation}`]) {
      for (const socket of this.ctx.getWebSockets(tag)) {
        try {
          socket.send(payload);
        } catch {
          // A socket closing mid-send is fine: the client refetches on reconnect.
        }
      }
    }
  }

  // Clients only send keepalives; anything else is ignored so a socket can't write messages.
  webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    if (data === "ping") socket.send("pong");
  }

  webSocketClose(socket: WebSocket, code: number) {
    socket.close(code === 1005 ? 1000 : code);
  }
}
