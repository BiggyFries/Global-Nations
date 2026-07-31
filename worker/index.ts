interface AssetBinding {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: AssetBinding;
  FRIEND_ROOMS: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
}

const ORIGIN_PLACEHOLDER = "__SITE_ORIGIN__";
interface DurableRoomContext {
  acceptWebSocket(socket: WebSocket): void;
  getWebSockets(): WebSocket[];
}

export class FriendRoom {
  constructor(private readonly context: DurableRoomContext) {}

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
    if (this.context.getWebSockets().length >= 8) return new Response("Room is full", { status: 409 });
    const Pair = (globalThis as typeof globalThis & { WebSocketPair: new () => { 0: WebSocket; 1: WebSocket } }).WebSocketPair;
    const pair = new Pair();
    this.context.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit & { webSocket: WebSocket });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string" || message.length > 16_384) return;
    for (const peer of this.context.getWebSockets()) if (peer !== socket && peer.readyState === 1) peer.send(message);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const roomMatch = url.pathname.match(/^\/api\/friends\/([A-Z2-9]{4,8})$/i);
    if (roomMatch) {
      const id = env.FRIEND_ROOMS.idFromName(roomMatch[1].toUpperCase());
      return env.FRIEND_ROOMS.get(id).fetch(request);
    }
    const response = await env.ASSETS.fetch(request);
    const contentType = response.headers.get("content-type") ?? "";

    if (!contentType.includes("text/html")) return response;

    const origin = new URL(request.url).origin;
    const html = (await response.text()).replaceAll(ORIGIN_PLACEHOLDER, origin);
    const headers = new Headers(response.headers);
    headers.delete("content-length");

    return new Response(html, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  },
};
