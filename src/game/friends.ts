import type { GameCommand, GameConfig } from "./types";

export interface FriendPlayer {
  clientId: string;
  name: string;
  color: string;
  flag: string;
  host: boolean;
  joinedAt: number;
}

type FriendMessage =
  | { type: "presence"; player: FriendPlayer }
  | { type: "start"; players: FriendPlayer[]; config: GameConfig }
  | { type: "command"; playerId: number; command: GameCommand; tick: number }
  | { type: "heartbeat"; tick: number; hash: string };

interface RelayEnvelope {
  sender: string;
  message: FriendMessage;
}

interface RelayResponse {
  messages: Array<{ id: number; payload: string }>;
}

export class FriendRoomClient {
  private readonly players = new Map<string, FriendPlayer>();
  private clientId = "";
  private roomCode = "";
  private host = false;
  private localPlayerId = 1;
  private started = false;
  private connected = false;
  private lastMessageId = 0;
  private pollGeneration = 0;
  private sendQueue: Promise<void> = Promise.resolve();
  private stateHandler: (state: { connected: boolean; roomCode: string; host: boolean; players: FriendPlayer[]; message: string }) => void = () => undefined;
  private startHandler: (config: GameConfig, players: FriendPlayer[], localPlayerId: number) => void = () => undefined;
  private commandHandler: (playerId: number, command: GameCommand, tick: number) => void = () => undefined;

  onState(handler: typeof this.stateHandler): void { this.stateHandler = handler; }
  onStart(handler: typeof this.startHandler): void { this.startHandler = handler; }
  onCommand(handler: typeof this.commandHandler): void { this.commandHandler = handler; }

  hostRoom(name: string, color: string, flag: string): void {
    const code = Array.from({ length: 5 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
    this.connect(code, name, color, flag, true);
  }

  joinRoom(code: string, name: string, color: string, flag: string): void {
    this.connect(code.toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 8), name, color, flag, false);
  }

  private connect(code: string, name: string, color: string, flag: string, host: boolean): void {
    this.pollGeneration += 1;
    this.players.clear();
    this.roomCode = code;
    this.host = host;
    this.started = false;
    this.connected = false;
    this.lastMessageId = 0;
    this.clientId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    const player: FriendPlayer = { clientId: this.clientId, name: name.slice(0, 24) || "New Nation", color, flag, host, joinedAt: Date.now() };
    this.players.set(player.clientId, player);
    const generation = this.pollGeneration;
    this.emitState(false, "Connecting to the friend room…");
    this.send({ type: "presence", player }).then(() => {
      if (generation !== this.pollGeneration) return;
      this.connected = true;
      this.emitState(true, host ? "Room ready. Share the code with friends." : "Connected. Waiting for the host to begin.");
      void this.poll(generation);
    }).catch(() => {
      if (generation === this.pollGeneration) this.emitState(false, "Could not reach the room relay.");
    });
  }

  private async poll(generation: number): Promise<void> {
    while (generation === this.pollGeneration) {
      try {
        const response = await fetch(`/api/friends/${encodeURIComponent(this.roomCode)}?after=${this.lastMessageId}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`Relay returned ${response.status}`);
        const data = await response.json() as RelayResponse;
        for (const row of data.messages) {
          this.lastMessageId = Math.max(this.lastMessageId, row.id);
          let envelope: RelayEnvelope;
          try { envelope = JSON.parse(row.payload) as RelayEnvelope; } catch { continue; }
          if (envelope.sender !== this.clientId) this.receive(envelope.message);
        }
        if (!this.connected) {
          this.connected = true;
          this.emitState(true, "Friend room connected.");
        }
      } catch {
        this.connected = false;
        this.emitState(false, "Room relay interrupted. Reconnecting…");
      }
      await new Promise((resolve) => window.setTimeout(resolve, 450));
    }
  }

  private receive(message: FriendMessage): void {
    if (message.type === "presence") {
      const isNew = !this.players.has(message.player.clientId);
      this.players.set(message.player.clientId, message.player);
      if (isNew) void this.send({ type: "presence", player: this.players.get(this.clientId)! });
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
    if (!this.host || !this.connected) return false;
    const players = [...this.players.values()].sort((a, b) => Number(b.host) - Number(a.host) || a.joinedAt - b.joinedAt || a.clientId.localeCompare(b.clientId));
    const message: FriendMessage = { type: "start", players, config: { ...config, seed: config.seed || 42, tutorial: false } };
    void this.send(message);
    this.receive(message);
    return true;
  }

  sendCommand(playerId: number, command: GameCommand, tick: number): void {
    if (this.started) void this.send({ type: "command", playerId, command, tick });
  }

  sendHeartbeat(tick: number, hash: string): void {
    if (this.host && this.started && tick % 50 === 0) void this.send({ type: "heartbeat", tick, hash });
  }

  private send(message: FriendMessage): Promise<void> {
    const envelope: RelayEnvelope = { sender: this.clientId, message };
    const task = this.sendQueue.then(async () => {
      const response = await fetch(`/api/friends/${encodeURIComponent(this.roomCode)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(envelope),
      });
      if (!response.ok) throw new Error(`Relay returned ${response.status}`);
    });
    this.sendQueue = task.catch(() => undefined);
    return task;
  }

  private emitState(connected: boolean, message: string): void {
    this.stateHandler({ connected, roomCode: this.roomCode, host: this.host, players: [...this.players.values()], message });
  }
}
