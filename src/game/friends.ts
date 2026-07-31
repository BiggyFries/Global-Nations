import type { GameCommand, GameConfig } from "./types";

export interface FriendPlayer {
  clientId: string;
  name: string;
  color: string;
  host: boolean;
  joinedAt: number;
}

type FriendMessage =
  | { type: "presence"; player: FriendPlayer }
  | { type: "start"; players: FriendPlayer[]; config: GameConfig }
  | { type: "command"; playerId: number; command: GameCommand; tick: number }
  | { type: "heartbeat"; tick: number; hash: string };

export class FriendRoomClient {
  private socket?: WebSocket;
  private readonly players = new Map<string, FriendPlayer>();
  private clientId = "";
  private roomCode = "";
  private host = false;
  private localPlayerId = 1;
  private started = false;
  private stateHandler: (state: { connected: boolean; roomCode: string; host: boolean; players: FriendPlayer[]; message: string }) => void = () => undefined;
  private startHandler: (config: GameConfig, players: FriendPlayer[], localPlayerId: number) => void = () => undefined;
  private commandHandler: (playerId: number, command: GameCommand, tick: number) => void = () => undefined;

  onState(handler: typeof this.stateHandler): void { this.stateHandler = handler; }
  onStart(handler: typeof this.startHandler): void { this.startHandler = handler; }
  onCommand(handler: typeof this.commandHandler): void { this.commandHandler = handler; }

  hostRoom(name: string, color: string): void {
    const code = Array.from({ length: 5 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
    this.connect(code, name, color, true);
  }

  joinRoom(code: string, name: string, color: string): void {
    this.connect(code.toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 8), name, color, false);
  }

  private connect(code: string, name: string, color: string, host: boolean): void {
    this.socket?.close();
    this.players.clear();
    this.roomCode = code;
    this.host = host;
    this.started = false;
    this.clientId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    const player: FriendPlayer = { clientId: this.clientId, name: name.slice(0, 24) || "New Nation", color, host, joinedAt: Date.now() };
    this.players.set(player.clientId, player);
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${location.host}/api/friends/${encodeURIComponent(code)}?client=${encodeURIComponent(this.clientId)}`);
    this.socket = socket;
    this.emitState(false, "Connecting to the friend room…");
    socket.addEventListener("open", () => {
      this.send({ type: "presence", player });
      this.emitState(true, host ? "Room ready. Share the code with friends." : "Connected. Waiting for the host to begin.");
    });
    socket.addEventListener("message", (event) => this.receive(String(event.data)));
    socket.addEventListener("close", (event) => this.emitState(false, `Room connection closed (${event.code}${event.reason ? `: ${event.reason}` : ""}). You can reconnect with the same code.`));
    socket.addEventListener("error", () => this.emitState(false, "Could not reach the room relay."));
  }

  private receive(raw: string): void {
    let message: FriendMessage;
    try { message = JSON.parse(raw) as FriendMessage; } catch { return; }
    if (message.type === "presence") {
      const isNew = !this.players.has(message.player.clientId);
      this.players.set(message.player.clientId, message.player);
      if (isNew) this.send({ type: "presence", player: this.players.get(this.clientId)! });
      this.emitState(true, "Friend room connected.");
      return;
    }
    if (message.type === "start") {
      this.started = true;
      const players = message.players.slice().sort((a, b) => Number(b.host) - Number(a.host) || a.joinedAt - b.joinedAt || a.clientId.localeCompare(b.clientId));
      this.localPlayerId = Math.max(1, players.findIndex((player) => player.clientId === this.clientId) + 1);
      this.startHandler(message.config, players, this.localPlayerId);
      return;
    }
    if (message.type === "command" && this.started && message.playerId !== this.localPlayerId) {
      this.commandHandler(message.playerId, message.command, message.tick);
    }
  }

  startMatch(config: GameConfig): boolean {
    if (!this.host || this.socket?.readyState !== WebSocket.OPEN) return false;
    const players = [...this.players.values()].sort((a, b) => Number(b.host) - Number(a.host) || a.joinedAt - b.joinedAt || a.clientId.localeCompare(b.clientId));
    const message: FriendMessage = { type: "start", players, config: { ...config, seed: config.seed || 42, tutorial: false } };
    this.send(message);
    this.receive(JSON.stringify(message));
    return true;
  }

  sendCommand(playerId: number, command: GameCommand, tick: number): void {
    if (!this.started) return;
    this.send({ type: "command", playerId, command, tick });
  }

  sendHeartbeat(tick: number, hash: string): void {
    if (this.host && this.started) this.send({ type: "heartbeat", tick, hash });
  }

  private send(message: FriendMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private emitState(connected: boolean, message: string): void {
    this.stateHandler({ connected, roomCode: this.roomCode, host: this.host, players: [...this.players.values()], message });
  }
}
