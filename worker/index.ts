import { FRIEND_MESSAGE_INDEX_SQL, FRIEND_MESSAGE_TABLE_SQL } from "../db/schema";

interface AssetBinding {
  fetch(request: Request): Promise<Response>;
}

interface D1Result<T> {
  results?: T[];
}

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T>(): Promise<D1Result<T>>;
  run(): Promise<unknown>;
}

interface D1Binding {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
}

interface Env {
  ASSETS: AssetBinding;
  DB: D1Binding;
}

const ORIGIN_PLACEHOLDER = "__SITE_ORIGIN__";
let schemaReady: Promise<void> | undefined;

function ensureFriendSchema(db: D1Binding): Promise<void> {
  schemaReady ??= db.batch([
    db.prepare(FRIEND_MESSAGE_TABLE_SQL),
    db.prepare(FRIEND_MESSAGE_INDEX_SQL),
  ]).then(() => undefined).catch((error) => {
    schemaReady = undefined;
    throw error;
  });
  return schemaReady;
}

async function handleFriendRelay(request: Request, db: D1Binding, roomCode: string): Promise<Response> {
  await ensureFriendSchema(db);
  if (request.method === "GET") {
    const after = Math.max(0, Number(new URL(request.url).searchParams.get("after")) || 0);
    const result = await db.prepare(
      "SELECT id, payload FROM friend_messages WHERE room_code = ? AND id > ? ORDER BY id LIMIT 200",
    ).bind(roomCode, after).all<{ id: number; payload: string }>();
    return Response.json({ messages: result.results ?? [] }, { headers: { "cache-control": "no-store" } });
  }
  if (request.method === "POST") {
    const payload = await request.text();
    if (!payload || payload.length > 16_384) return new Response("Invalid relay message", { status: 413 });
    try { JSON.parse(payload); } catch { return new Response("Invalid JSON", { status: 400 }); }
    const now = Date.now();
    await db.batch([
      db.prepare("INSERT INTO friend_messages (room_code, created_at, payload) VALUES (?, ?, ?)").bind(roomCode, now, payload),
      db.prepare("DELETE FROM friend_messages WHERE created_at < ?").bind(now - 7_200_000),
    ]);
    return Response.json({ accepted: true }, { status: 202 });
  }
  return new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST" } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const roomMatch = url.pathname.match(/^\/api\/friends\/([A-Z2-9]{4,8})$/i);
    if (roomMatch) return handleFriendRelay(request, env.DB, roomMatch[1].toUpperCase());

    const response = await env.ASSETS.fetch(request);
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html")) return response;

    const origin = new URL(request.url).origin;
    const html = (await response.text()).replaceAll(ORIGIN_PLACEHOLDER, origin);
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(html, { headers, status: response.status, statusText: response.statusText });
  },
};
