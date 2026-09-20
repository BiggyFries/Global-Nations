import {
  BUILDINGS,
  ERA_ORDER,
  ERA_UPGRADE_COST,
  ERA_UPGRADE_SECONDS,
  MAX_BUILDING_LEVEL,
  NATION_FLAGS,
  TECHS,
  TERRAIN_INFO,
  buildingUpgradeCost,
  buildingUpgradeSeconds,
} from "./data";
import type { RoomSimulation } from "./simulation";
import { TICKS_PER_SECOND, TerrainKind, type BuildingType, type GameConfig, type GameSummary, type MissileKind, type WorldData } from "./types";
import { adjacentRiverIds, neighbors, riverNameAt } from "./world";

type Panel = "build" | "tech" | "diplomacy" | "strategic" | null;
type PendingAction =
  | { type: "attack"; immediate?: boolean }
  | { type: "fleet"; immediate?: boolean }
  | { type: "build"; building: BuildingType }
  | { type: "missile"; missile: Exclude<MissileKind, "interceptor" | "warhead"> };
type LeaderboardSort = "land" | "money" | "research";

const PRESETS = {
  tutorial: { aiCount: 7, tribeCount: 50, difficulty: "beginner", tutorial: true },
  practice: { aiCount: 39, tribeCount: 150, difficulty: "standard", tutorial: false },
  full: { aiCount: 99, tribeCount: 200, difficulty: "standard", tutorial: false },
  custom: { aiCount: 15, tribeCount: 80, difficulty: "standard", tutorial: false },
} as const;
function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]!);
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return Math.floor(value).toString();
}

export class GameUI {
  private panel: Panel = null;
  private pending: PendingAction | null = null;
  private selectedPreset: keyof typeof PRESETS = "tutorial";
  private startHandler: (config: GameConfig) => void = () => undefined;
  private resumeHandler: () => void = () => undefined;
  private focusHandler: (cell: number) => void = () => undefined;
  private overlayHandler: () => boolean = () => true;
  private attackCommitment = 0.35;
  private lastRenderKey = "";
  private lastInspectorRenderKey = "";
  private lastThreatRenderKey = "";
  private lastPanelRenderKey = "";
  private radialCell = -1;
  private seenThreats = new Set<string>();
  private threatFlashTimer = 0;
  private toastTimer = 0;
  private leaderboardSort: LeaderboardSort = "land";
  private leaderboardExpanded = false;
  private lastLeaderboardKey = "";
  private selectedAttackId = -1;
  private selectedWarshipId = -1;
  private uiPointerDown = { x: 0, y: 0 };
  private uiButtonHeld = false;
  private hostFriendsHandler: (name: string, color: string, flag: string) => void = () => undefined;
  private joinFriendsHandler: (code: string, name: string, color: string, flag: string) => void = () => undefined;
  private startFriendsHandler: (config: GameConfig) => boolean = () => false;

  constructor(private readonly root: HTMLElement, private readonly simulation: RoomSimulation, private readonly world: WorldData) {
    this.root.innerHTML = `
      <div id="canvas-host" class="canvas-host" aria-label="Interactive globe"></div>
      <section id="setup-screen" class="setup-screen">
        <div class="setup-glow"></div>
        <div class="brand-lockup">
          <div class="brand-orbit"><span>GN</span></div>
          <div><p class="eyebrow">A living world strategy game</p><h1>GLOBAL<br><strong>NATIONS</strong></h1></div>
        </div>
        <p class="setup-copy">Shape a nation across a living globe. Trade, research, encircle rivals, construct Wonders, and race from the ancient world to Mars.</p>
        <div class="setup-grid">
          <div class="setup-main glass-panel">
            <div class="section-heading"><span>01</span><div><p>Choose a mode</p><small>Every mode uses the same deterministic world simulation.</small></div></div>
            <div class="preset-grid">
              <button class="preset-card selected" data-preset="tutorial"><span class="preset-icon">✦</span><strong>Foundations</strong><small>7 nations · 50 tribes</small><em>Guided</em></button>
              <button class="preset-card" data-preset="practice"><span class="preset-icon">◉</span><strong>Practice Earth</strong><small>39 nations · 150 tribes</small><em>Standard</em></button>
              <button class="preset-card" data-preset="full"><span class="preset-icon">◎</span><strong>Full Earth</strong><small>99 nations · 200 tribes</small><em>Grand scale</em></button>
              <button class="preset-card" data-preset="custom"><span class="preset-icon">⌘</span><strong>Custom</strong><small>Your world, your rules</small><em>Configure</em></button>
              <button class="preset-card friends-card" data-action="open-friends"><span class="preset-icon">◎</span><strong>Friends Beta</strong><small>Up to 8 human nations</small><em>Room code</em></button>
            </div>
            <div id="custom-options" class="custom-options hidden">
              <label>AI nations <input id="ai-count" type="range" min="1" max="99" value="15"><output id="ai-output">15</output></label>
              <label>Tribes <input id="tribe-count" type="range" min="0" max="250" value="80"><output id="tribe-output">80</output></label>
              <label>Difficulty <select id="difficulty"><option>beginner</option><option selected>standard</option><option>hard</option><option>expert</option></select></label>
            </div>
            <div class="section-heading identity-heading"><span>02</span><div><p>Found your nation</p><small>Names, flags, colors, and patterns identify territory across the globe.</small></div></div>
            <div class="identity-row">
              <label class="name-field"><small>Nation name</small><input id="nation-name" maxlength="24" value="Aurora Republic" autocomplete="off"></label>
              <label class="flag-field"><small>National flag</small><select id="nation-flag" aria-label="National flag">${NATION_FLAGS.map((flag, index) => `<option value="${flag}" ${index === 0 ? "selected" : ""}>${flag}</option>`).join("")}</select></label>
              <div class="color-field"><small>National color</small><div class="swatches">
                <button data-color="#48a8ff" class="color-swatch active" style="--swatch:#48a8ff"></button>
                <button data-color="#ff596d" class="color-swatch" style="--swatch:#ff596d"></button>
                <button data-color="#f9c74f" class="color-swatch" style="--swatch:#f9c74f"></button>
                <button data-color="#43d17a" class="color-swatch" style="--swatch:#43d17a"></button>
                <button data-color="#af75ff" class="color-swatch" style="--swatch:#af75ff"></button>
                <button data-color="#ff8c42" class="color-swatch" style="--swatch:#ff8c42"></button>
              </div></div>
            </div>
            <label class="dev-toggle guide-toggle"><input id="guided-tutorial" type="checkbox" checked><span></span><div><strong>Pre-match guide</strong><small>Enable the Foundations advisor before launching. The match HUD stays focused on play.</small></div></label>
            <label class="dev-toggle"><input id="dev-mode" type="checkbox"><span></span><div><strong>Testing controls</strong><small>Enable resource shortcuts for automated prototype testing.</small></div></label>
            <div class="launch-row"><button id="resume-game" class="secondary-button hidden">Resume save</button><button id="start-game" class="launch-button">Enter the world <span>→</span></button></div>
          </div>
          <aside class="world-brief glass-panel">
            <p class="eyebrow">World briefing</p>
            <div class="brief-stat"><strong>70%</strong><span>Land required for a territorial victory</span></div>
            <div class="brief-stat"><strong>5 eras</strong><span>Progress from Ancient to Space</span></div>
            <div class="brief-stat"><strong>2 paths</strong><span>Dominate Earth or establish Mars Base</span></div>
            <div class="terrain-legend"><small>Terrain matters</small><div><i style="--terrain:#73965a"></i>Grassland <b>1×</b></div><div><i style="--terrain:#d8bb56"></i>Desert <b>1.5×</b></div><div><i style="--terrain:#716b66"></i>Mountain <b>2.5×</b></div><div><i style="--terrain:#dbe9eb"></i>Snow <b>5×</b></div></div>
          </aside>
        </div>
        <footer class="setup-footer"><span>Original strategy prototype</span><span>Left: inspect · Right: command · Wheel: zoom · F: fullscreen</span></footer>
        <section id="friend-lobby" class="friend-lobby glass-panel hidden"><button class="panel-close" data-action="close-friends">×</button><p class="eyebrow">Experimental multiplayer</p><h2>Friend room</h2><p>Host or join a lightweight deterministic room. For this beta, everyone should stay on the same public game version and begin together.</p><div class="friend-actions"><button data-action="host-friends" class="launch-button">Host room</button><label>Room code<input id="friend-code" maxlength="8" placeholder="ABCDE" autocomplete="off"></label><button data-action="join-friends" class="secondary-button">Join room</button></div><div id="friend-status">Not connected</div><div id="friend-players"></div><button id="start-friends" data-action="start-friends" class="launch-button hidden">Start shared match</button></section>
      </section>

      <section id="hud" class="hud hidden">
        <header class="topbar glass-panel">
          <div class="mini-brand">GN</div>
          <button class="nation-chip" data-action="focus-self" title="Focus your Capital"><span id="hud-emblem">✦</span><div><strong id="hud-name">Nation</strong><small id="hud-era">Ancient Era</small></div></button>
          <div class="resource" id="hud-population-resource" tabindex="0"><small>Population</small><strong id="hud-pop">0</strong><span id="hud-cap">/ 0</span><em id="hud-pop-rate" class="population-rate">+0/s</em><div class="resource-tooltip" id="population-tooltip"></div></div>
          <div class="resource" id="hud-treasury-resource" tabindex="0"><small>Treasury</small><strong id="hud-money">0</strong><span>¤</span><div class="resource-tooltip" id="treasury-tooltip"></div></div>
          <div class="resource" id="hud-research-resource" tabindex="0"><small>Research</small><strong id="hud-research">0</strong><span>RP</span><div class="resource-tooltip" id="research-tooltip"></div></div>
          <div class="resource"><small>Land</small><strong id="hud-land">0%</strong><span>of Earth</span></div>
          <div class="time-controls"><button data-speed="0" title="Pause">Ⅱ</button><button data-speed="1" class="active">1×</button><button data-speed="2">2×</button><button data-speed="4">4×</button></div>
          <button data-action="toggle-overlays" class="icon-button overlay-toggle active" title="Toggle Strategic Review (Space)">◐</button><button data-action="save" class="icon-button" title="Save">▣</button><button data-action="fullscreen" class="icon-button" title="Fullscreen">⛶</button>
        </header>

        <div id="spawn-banner" class="spawn-banner glass-panel hidden"><div><span>CAPITAL RESERVATION</span><strong id="spawn-time">20.0</strong></div><p>Click valid land to move your Capital. Snow and ocean are unavailable.</p><button data-action="confirm-spawn">Confirm Capital</button></div>

        <nav class="action-dock glass-panel">
          <button data-action="attack" title="Attack front · key 1"><span>⚔</span><small>Attack</small></button>
          <button data-action="fleet" title="Naval expedition · key 2"><span>≋</span><small>Fleet</small></button>
          <button data-panel="build" title="Construction · key 3"><span>▰</span><small>Build</small></button>
          <button data-panel="tech" title="Technology · key 4"><span>⌬</span><small>Tech</small></button>
          <button data-panel="diplomacy" title="Diplomacy"><span>◫</span><small>Diplomacy</small></button>
          <button data-panel="strategic" title="Strategic weapons · key 5"><span>△</span><small>Strategic</small></button>
        </nav>

        <div class="attack-control glass-panel"><div><span>Attack force</span><strong id="attack-output">35%</strong></div><input id="attack-population" aria-label="Attack population percentage" type="range" min="1" max="99" step="1" value="35"><small id="order-hint">Left: inspect · Right: commands · 1: attack · Esc: cancel</small></div>
        <section id="threat-panel" class="threat-panel glass-panel hidden"></section>
        <section id="leaderboard" class="leaderboard glass-panel"></section>

        <aside id="inspector" class="inspector glass-panel"></aside>
        <section id="panel" class="game-panel glass-panel hidden"></section>
        <section id="radial-menu" class="radial-menu hidden" aria-label="Territory commands"></section>
        <section id="tutorial-card" class="tutorial-card glass-panel hidden"></section>
        <section id="event-feed" class="event-feed"></section>
        <div id="threat-flash" class="threat-flash"></div>
        <div id="action-toast" class="action-toast hidden"></div>
        <nav id="shortcut-bar" class="shortcut-bar" aria-label="Keyboard shortcuts">
          <button data-shortcut="1"><kbd>1</kbd><i>⚔</i>Attack</button>
          <button data-shortcut="2"><kbd>2</kbd><i>≋</i>Transport</button>
          <button data-shortcut="3"><kbd>3</kbd><i>▰</i>Build</button>
          <button data-shortcut="4"><kbd>4</kbd><i>⌬</i>Research</button>
          <button data-shortcut="5"><kbd>5</kbd><i>△</i>Nuke</button>
          <button data-shortcut="6"><kbd>6</kbd><i>↩</i>Retreat all</button>
          <span><kbd>Space</kbd><i>◐</i>Strategic Review</span>
        </nav>
        <div id="end-screen" class="end-screen hidden"><div class="glass-panel end-panel"><p class="eyebrow">Match concluded</p><h2 id="end-title">Victory</h2><p id="end-copy"></p><section id="end-stats"></section><button data-action="new-game" class="launch-button">Return to menu</button></div></div>
      </section>
    `;
    this.bindEvents();
    this.root.querySelector("#resume-game")?.classList.toggle("hidden", !this.simulation.hasSave());
  }

  onStart(handler: (config: GameConfig) => void): void { this.startHandler = handler; }
  onResume(handler: () => void): void { this.resumeHandler = handler; }
  onFocus(handler: (cell: number) => void): void { this.focusHandler = handler; }
  onToggleOwnership(handler: () => boolean): void { this.overlayHandler = handler; }
  onHostFriends(handler: (name: string, color: string, flag: string) => void): void { this.hostFriendsHandler = handler; }
  onJoinFriends(handler: (code: string, name: string, color: string, flag: string) => void): void { this.joinFriendsHandler = handler; }
  onStartFriends(handler: (config: GameConfig) => boolean): void { this.startFriendsHandler = handler; }

  updateFriendLobby(state: { connected: boolean; roomCode: string; host: boolean; players: Array<{ name: string; color: string; flag?: string }>; message: string }): void {
    this.root.querySelector("#friend-lobby")?.classList.remove("hidden");
    const status = this.root.querySelector<HTMLElement>("#friend-status");
    if (status) status.innerHTML = `<strong>${state.connected ? `Room ${escapeHtml(state.roomCode)}` : "Not connected"}</strong><span>${escapeHtml(state.message)}</span>`;
    const players = this.root.querySelector<HTMLElement>("#friend-players");
    if (players) players.innerHTML = state.players.map((player, index) => `<span><i style="--friend-color:${player.color}"></i>${escapeHtml(player.flag ?? "")}&nbsp; ${index + 1}. ${escapeHtml(player.name)}</span>`).join("");
    this.root.querySelector("#start-friends")?.classList.toggle("hidden", !state.connected || !state.host);
  }

  handleEntity(kind: "warship", id: number): boolean {
    if (kind !== "warship" || this.pending) return false;
    const warship = this.simulation.warships.find((ship) => ship.id === id && ship.owner === this.simulation.playerId && ship.active);
    if (!warship) return false;
    this.selectedWarshipId = id;
    this.simulation.setSelectedCell(warship.targetCell ?? warship.cell);
    this.closeRadialMenu();
    this.showToast(`Warship ${id} selected · click water to move · Esc cancels.`);
    this.renderInspector(this.simulation.summary());
    return true;
  }

  private bindEvents(): void {
    this.root.addEventListener("pointerdown", (event) => {
      this.uiPointerDown = { x: event.clientX, y: event.clientY };
      this.uiButtonHeld = Boolean((event.target as HTMLElement).closest("button"));
    });
    window.addEventListener("pointercancel", () => { this.uiButtonHeld = false; });
    window.addEventListener("pointerup", () => { this.uiButtonHeld = false; });
    this.root.addEventListener("pointerup", (event) => {
      this.uiButtonHeld = false;
      if (event.button !== 0 || Math.hypot(event.clientX - this.uiPointerDown.x, event.clientY - this.uiPointerDown.y) > 7) return;
      const target = (event.target as HTMLElement).closest<HTMLButtonElement>("button:not(:disabled)");
      if (!target || target.closest("#canvas-host")) return;
      target.dataset.pointerActivatedAt = String(performance.now());
      target.click();
    });
    this.root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>("button,[data-action]");
      if (!target) return;
      const pointerActivatedAt = Number(target.dataset.pointerActivatedAt ?? 0);
      if (event.detail > 0 && pointerActivatedAt > 0 && performance.now() - pointerActivatedAt < 450) {
        target.dataset.pointerActivatedAt = "0";
        return;
      }
      const preset = target.dataset.preset as keyof typeof PRESETS | undefined;
      if (preset) {
        this.selectedPreset = preset;
        this.root.querySelectorAll("[data-preset]").forEach((element) => element.classList.toggle("selected", element === target));
        this.root.querySelector("#custom-options")?.classList.toggle("hidden", preset !== "custom");
        const guide = this.root.querySelector<HTMLInputElement>("#guided-tutorial");
        if (guide) guide.checked = PRESETS[preset].tutorial;
        return;
      }
      if (target.dataset.color) {
        this.root.querySelectorAll("[data-color]").forEach((element) => element.classList.toggle("active", element === target));
        return;
      }
      if (target.id === "start-game") return this.startFromSetup();
      if (target.id === "resume-game") return this.resumeHandler();
      if (target.dataset.shortcut) {
        this.handleShortcut(target.dataset.shortcut);
        return;
      }
      if (target.dataset.leaderSort) {
        this.leaderboardSort = target.dataset.leaderSort as LeaderboardSort;
        this.renderLeaderboard(this.simulation.summary(), true);
        return;
      }
      if (target.dataset.panel) return this.togglePanel(target.dataset.panel as Exclude<Panel, null>);
      if (target.dataset.speed !== undefined) {
        const speed = Number(target.dataset.speed);
        this.simulation.setPaused(speed === 0);
        if (speed > 0) this.simulation.setSpeed(speed);
        this.root.querySelectorAll("[data-speed]").forEach((element) => element.classList.toggle("active", element === target));
        return;
      }
      if (target.dataset.radialAction) {
        this.executeRadialAction(target.dataset.radialAction, Number(target.dataset.cell), Number(target.dataset.nation));
        return;
      }
      if (target.dataset.reason) {
        this.showToast(target.dataset.reason, true);
        return;
      }
      if (target.dataset.building) {
        this.pending = { type: "build", building: target.dataset.building as BuildingType };
        this.panel = null;
        this.syncShortcutState();
        this.showToast(`Left-click empty owned land for ${BUILDINGS[this.pending.building].name}.`);
        return;
      }
      if (target.dataset.tech) {
        const tech = TECHS.find((item) => item.id === target.dataset.tech);
        const success = this.simulation.command({ type: "research", techId: target.dataset.tech });
        this.showToast(success ? `${tech?.name ?? "Technology"} researched.` : this.simulation.commandFailure() || "Research unavailable.", !success);
        this.renderPanel();
        return;
      }
      if (target.dataset.missile) {
        this.pending = { type: "missile", missile: target.dataset.missile as "atomic" | "hydrogen" | "mirv" };
        this.panel = null;
        this.syncShortcutState();
        this.showToast(`Select a hostile land target for the ${this.pending.missile.toUpperCase()}.`);
        return;
      }
      if (target.dataset.diplomacy) {
        const nationId = Number(target.dataset.nation);
        const action = target.dataset.diplomacy as "alliance" | "trade" | "betray" | "stop_trade" | "break";
        const success = this.simulation.command({ type: "diplomacy", nationId, action });
        if (!success) this.showToast(this.simulation.commandFailure() || "That diplomatic action is unavailable.", true);
        this.renderPanel();
        return;
      }
      const action = target.dataset.action;
      if (action === "attack") {
        this.handleShortcut("1");
      } else if (action === "fleet") {
        this.handleShortcut("2");
      } else if (action === "confirm-spawn") this.simulation.command({ type: "confirm_spawn" });
      else if (action === "save") {
        this.simulation.save();
        this.showToast("Match saved locally.");
      } else if (action === "fullscreen") this.toggleFullscreen();
      else if (action === "stop-attacks") {
        const success = this.simulation.command({ type: "stop_attacks" });
        this.showToast(success ? "All attack fronts are retreating; survivors returned." : this.simulation.commandFailure(), !success);
      }
      else if (action === "retreat-attack") {
        const success = this.simulation.command({ type: "retreat_attack", attackId: Number(target.dataset.attackId) });
        this.showToast(success ? "Front retreated; surviving troops returned." : this.simulation.commandFailure(), !success);
      }
      else if (action === "defend-attack") {
        const attackId = Number(target.dataset.attackId);
        const success = this.simulation.command({ type: "defend_attack", attackId, commitment: this.attackCommitment });
        this.showToast(success ? `Counter-force committed with ${Math.round(this.attackCommitment * 100)}% of available population.` : this.simulation.commandFailure(), !success);
        this.selectedAttackId = success ? attackId : this.selectedAttackId;
        this.renderInspector(this.simulation.summary());
      }
      else if (action === "retreat-fleet") {
        const success = this.simulation.command({ type: "retreat_fleet", expeditionId: Number(target.dataset.expeditionId) });
        this.showToast(success ? "Fleet ordered home." : this.simulation.commandFailure(), !success);
      }
      else if (action === "build-warship") {
        const success = this.simulation.command({ type: "build_warship", portId: Number(target.dataset.portId) });
        this.showToast(success ? "Warship commissioned." : this.simulation.commandFailure(), !success);
      }
      else if (action === "upgrade-building") {
        const success = this.simulation.command({ type: "upgrade_building", buildingId: Number(target.dataset.buildingId) });
        const building = this.simulation.buildings.find((item) => item.id === Number(target.dataset.buildingId));
        this.showToast(success ? `Upgrade accepted${building?.queuedUpgrades ? ` · ${building.queuedUpgrades} additional level${building.queuedUpgrades === 1 ? "" : "s"} queued` : ""}.` : this.simulation.commandFailure(), !success);
        this.renderInspector(this.simulation.summary());
      }
      else if (action === "repair") {
        const success = this.simulation.command({ type: "repair", buildingId: Number(target.dataset.buildingId) });
        this.showToast(success ? "Building repair started." : this.simulation.commandFailure(), !success);
        this.renderInspector(this.simulation.summary());
      }
      else if (action === "upgrade-era") {
        const success = this.simulation.command({ type: "upgrade_era" });
        this.showToast(success ? "Era transition started." : this.simulation.commandFailure(), !success);
        this.renderPanel();
      }
      else if (action === "dev-resources") this.simulation.command({ type: "dev_resources" });
      else if (action === "dev-era") this.simulation.command({ type: "dev_era" });
      else if (action === "mars") {
        this.pending = { type: "build", building: "mars" };
        this.panel = null;
        this.syncShortcutState();
        this.showToast("Select owned land for the Mars Base launch complex.");
      } else if (action === "focus") this.focusHandler(Number(target.dataset.cell));
      else if (action === "focus-threat" || action === "select-attack") {
        const attackId = Number(target.dataset.attackId);
        const attack = Number.isFinite(attackId) && attackId > 0
          ? this.simulation.attacks.find((front) => front.id === attackId && front.active)
          : undefined;
        if (attack) this.selectedAttackId = attack.id;
        const cell = attack?.frontCell ?? Number(target.dataset.cell);
        if (Number.isFinite(cell) && cell >= 0) this.focusHandler(cell);
      }
      else if (action === "focus-nation") {
        const nation = this.simulation.nations[Number(target.dataset.nationId) - 1];
        if (nation?.capital >= 0) this.focusHandler(nation.capital);
      }
      else if (action === "focus-self") {
        const capital = this.simulation.nations[this.simulation.playerId - 1]?.capital ?? -1;
        if (capital >= 0) this.focusHandler(capital);
      }
      else if (action === "toggle-leaderboard") {
        this.leaderboardExpanded = !this.leaderboardExpanded;
        this.renderLeaderboard(this.simulation.summary(), true);
      }
      else if (action === "toggle-overlays") this.toggleOwnership();
      else if (action === "open-friends") this.root.querySelector("#friend-lobby")?.classList.remove("hidden");
      else if (action === "close-friends") this.root.querySelector("#friend-lobby")?.classList.add("hidden");
      else if (action === "host-friends") {
        const identity = this.setupIdentity();
        this.hostFriendsHandler(identity.name, identity.color, identity.flag);
      }
      else if (action === "join-friends") {
        const identity = this.setupIdentity();
        const code = this.root.querySelector<HTMLInputElement>("#friend-code")?.value ?? "";
        if (code.trim().length < 4) this.showToast("Enter the host's room code.", true);
        else this.joinFriendsHandler(code, identity.name, identity.color, identity.flag);
      }
      else if (action === "start-friends") {
        if (!this.startFriendsHandler(this.setupConfig())) this.showToast("The room is not ready to start.", true);
      }
      else if (action === "new-game") window.location.reload();
      else if (action === "close-panel") {
        this.panel = null;
        this.renderPanel();
        this.syncShortcutState();
      }
    });
    for (const id of ["ai-count", "tribe-count"]) {
      const input = this.root.querySelector<HTMLInputElement>(`#${id}`)!;
      input.addEventListener("input", () => {
        this.root.querySelector<HTMLOutputElement>(`#${id === "ai-count" ? "ai-output" : "tribe-output"}`)!.value = input.value;
      });
    }
    const attackInput = this.root.querySelector<HTMLInputElement>("#attack-population")!;
    attackInput.addEventListener("input", () => {
      this.attackCommitment = Number(attackInput.value) / 100;
      this.text("attack-output", `${attackInput.value}%`);
      const defendButton = this.root.querySelector<HTMLButtonElement>('[data-action="defend-attack"]');
      if (defendButton) defendButton.textContent = `Defend ${attackInput.value}%`;
    });
  }

  private startFromSetup(): void {
    this.startHandler(this.setupConfig());
    this.showGame();
  }

  private setupIdentity(): { name: string; color: string; flag: string } {
    const color = this.root.querySelector<HTMLElement>("[data-color].active")?.dataset.color ?? "#48a8ff";
    const name = this.root.querySelector<HTMLInputElement>("#nation-name")!.value.trim().slice(0, 24) || "New Nation";
    const flag = this.root.querySelector<HTMLSelectElement>("#nation-flag")?.value || NATION_FLAGS[0];
    return { name, color, flag };
  }

  private setupConfig(): GameConfig {
    const base = PRESETS[this.selectedPreset];
    const custom = this.selectedPreset === "custom";
    const { color, name, flag } = this.setupIdentity();
    return {
      seed: 42,
      aiCount: custom ? Number(this.root.querySelector<HTMLInputElement>("#ai-count")!.value) : base.aiCount,
      tribeCount: custom ? Number(this.root.querySelector<HTMLInputElement>("#tribe-count")!.value) : base.tribeCount,
      difficulty: (custom ? this.root.querySelector<HTMLSelectElement>("#difficulty")!.value : base.difficulty) as GameConfig["difficulty"],
      tutorial: this.root.querySelector<HTMLInputElement>("#guided-tutorial")!.checked,
      playerName: name,
      playerColor: color,
      playerFlag: flag,
      devMode: this.root.querySelector<HTMLInputElement>("#dev-mode")!.checked,
    };
  }

  showGame(): void {
    this.root.querySelector("#setup-screen")?.classList.add("hidden");
    this.root.querySelector("#hud")?.classList.remove("hidden");
  }

  private togglePanel(panel: Exclude<Panel, null>): void {
    this.selectedWarshipId = -1;
    this.panel = this.panel === panel ? null : panel;
    this.pending = null;
    this.renderPanel();
    this.syncShortcutState();
  }

  handleShortcut(key: string): boolean {
    if (this.simulation.mode !== "playing") return false;
    this.closeRadialMenu();
    this.selectedWarshipId = -1;
    if (key === "1") {
      this.panel = null;
      this.pending = { type: "attack", immediate: true };
      this.showToast("Attack shortcut active · left-click a connected target.");
    } else if (key === "2") {
      this.panel = null;
      this.pending = { type: "fleet", immediate: true };
      this.showToast("Transport shortcut active · left-click coastal or major-river land.");
    } else if (key === "3") {
      this.pending = null;
      this.panel = "build";
      this.renderPanel();
    } else if (key === "4") {
      this.pending = null;
      this.panel = "tech";
      this.renderPanel();
    } else if (key === "5") {
      this.panel = null;
      this.pending = { type: "missile", missile: "atomic" };
      this.showToast("Atomic strike shortcut active · left-click a hostile land target.");
    } else if (key === "6") {
      const success = this.simulation.command({ type: "stop_attacks" });
      this.showToast(success ? "All attack fronts are retreating." : this.simulation.commandFailure(), !success);
    } else {
      return false;
    }
    this.syncShortcutState();
    this.renderPanel();
    return true;
  }

  cancelOrder(): void {
    this.pending = null;
    this.selectedWarshipId = -1;
    this.panel = null;
    this.closeRadialMenu();
    this.renderPanel();
    this.syncShortcutState();
    this.showToast("Order cancelled · left-click inspects · right-click opens commands.");
  }

  private syncShortcutState(): void {
    const activeKey = this.pending?.type === "attack"
      ? "1"
      : this.pending?.type === "fleet"
        ? "2"
        : this.panel === "build"
          ? "3"
          : this.panel === "tech"
            ? "4"
            : this.pending?.type === "missile"
              ? "5"
              : "";
    this.root.querySelectorAll<HTMLElement>("[data-shortcut]").forEach((button) => {
      button.classList.toggle("active", button.dataset.shortcut === activeKey);
    });
    const host = this.root.querySelector<HTMLElement>("#canvas-host");
    if (host) host.dataset.order = this.pending?.type ?? "inspect";
    this.text("order-hint", this.pending
      ? `${this.pending.type === "fleet" ? "Transport" : this.pending.type === "build" ? "Construction" : this.pending.type === "missile" ? "Missile" : "Attack"} ready · click a target · Esc cancels`
      : "Left: inspect · Right: commands · 1: attack · Esc: cancel");
    this.root.querySelectorAll<HTMLElement>(".action-dock [data-action]").forEach((button) => {
      button.classList.toggle("active", button.dataset.action === this.pending?.type);
    });
  }

  handleCell(cell: number, rawCell = cell): boolean {
    this.closeRadialMenu();
    if (this.simulation.mode === "spawn") {
      const success = this.simulation.command({ type: "reserve_spawn", cell: rawCell });
      if (!success) this.showToast("Choose non-snow land away from other Capitals.", true);
      return true;
    }
    if (this.selectedWarshipId >= 0 && this.simulation.mode === "playing") {
      const warshipId = this.selectedWarshipId;
      const success = this.simulation.command({ type: "move_warship", warshipId, cell: rawCell });
      this.showToast(success ? `Warship ${warshipId} is moving to its new patrol point.` : this.simulation.commandFailure(), !success);
      if (success) this.selectedWarshipId = -1;
      return true;
    }
    // Building hit assistance is only for inspection, never for an order.
    if (this.pending) cell = rawCell;
    this.simulation.setSelectedCell(cell);
    if (!this.pending || this.simulation.mode !== "playing") return false;
    if (this.pending.type === "attack" || this.pending.type === "fleet") {
      if (this.pending.immediate) {
        const action = this.pending.type;
        const success = this.simulation.command(action === "attack"
          ? { type: "attack", cell, commitment: this.attackCommitment }
          : { type: "naval_attack", cell, commitment: this.attackCommitment });
        this.showToast(
          success
            ? `${action === "attack" ? "Attack front opened" : "Transport launched"} with ${Math.round(this.attackCommitment * 100)}%.`
            : this.simulation.commandFailure() || "That shortcut order is unavailable here.",
          !success,
        );
        if (success) this.pending = null;
        this.syncShortcutState();
        return true;
      }
      this.showToast(`Target selected. Right-click to ${this.pending.type === "fleet" ? "launch the ocean or river fleet" : "attack"}.`);
      return true;
    }
    const pending = this.pending;
    const success = pending.type === "build"
      ? this.simulation.command({ type: "build", cell, building: pending.building })
      : this.simulation.command({ type: "launch", cell, missile: pending.missile });
    this.showToast(
      success
        ? pending.type === "build" ? `${BUILDINGS[pending.building].name} construction started.` : `${pending.missile.toUpperCase()} launch sequence started.`
        : this.simulation.commandFailure() || "That order is not valid here.",
      !success,
    );
    if (success) this.pending = null;
    this.syncShortcutState();
    return true;
  }

  handleCommandCell(cell: number, clientX: number, clientY: number): boolean {
    if (this.simulation.mode !== "playing") return false;
    if (this.selectedWarshipId >= 0) return this.handleCell(cell, cell);
    this.simulation.setSelectedCell(cell);
    if (this.world.terrain[cell] === TerrainKind.Ocean || (this.world.riverMask?.[cell] ?? 0) > 0) {
      this.closeRadialMenu();
      this.showToast((this.world.riverMask?.[cell] ?? 0) > 0
        ? `${riverNameAt(cell, this.world) ?? "Major river"} water is unclaimable. Right-click land on the far bank for Fleet.`
        : "Ocean water cannot be claimed. Right-click coastal land for fleet commands.", true);
      return true;
    }
    if (this.pending?.type === "build") {
      this.showToast("Buildings are placed with left-click on empty owned land.", true);
      return true;
    }
    if (this.pending?.type === "attack" || this.pending?.type === "fleet") {
      const action = this.pending.type;
      const success = this.simulation.command(action === "attack"
        ? { type: "attack", cell, commitment: this.attackCommitment }
        : { type: "naval_attack", cell, commitment: this.attackCommitment });
      this.showToast(
        success
          ? `${action === "attack" ? "Attack front opened" : "Fleet launched"} with ${Math.round(this.attackCommitment * 100)}%.`
          : this.simulation.commandFailure() || "That order is unavailable here.",
        !success,
      );
      if (success) this.pending = null;
      this.syncShortcutState();
      this.closeRadialMenu();
      return true;
    }
    this.radialCell = cell;
    const menu = this.root.querySelector<HTMLElement>("#radial-menu")!;
    const ownerId = this.simulation.owner[cell];
    const owner = this.simulation.nations[ownerId - 1];
    const player = this.simulation.nations[this.simulation.playerId - 1];
    const coastal = neighbors(cell, this.world).some((next) => this.world.terrain[next] === TerrainKind.Ocean);
    const riverIds = adjacentRiverIds(cell, this.world);
    const riverbank = riverIds.length > 0;
    const riverBankName = this.world.rivers?.find((river) => river.id === riverIds[0])?.name;
    const buttons: string[] = [];
    if (ownerId !== this.simulation.playerId) {
      const allied = Boolean(owner && player?.allies.includes(owner.id));
      if (!allied) {
        buttons.push(`<button data-radial-action="attack" data-cell="${cell}" data-nation="${ownerId}"><b>⚔</b><span>Attack</span></button>`);
        buttons.push(`<button data-radial-action="attack-all" data-cell="${cell}" data-nation="${ownerId}"><b>✣</b><span>All fronts</span></button>`);
        if (coastal || riverbank) buttons.push(`<button data-radial-action="fleet" data-cell="${cell}" data-nation="${ownerId}"><b>≋</b><span>${riverbank ? "River fleet" : "Fleet"}</span></button>`);
      }
      if (owner && owner.kind !== "tribe") {
        const trading = Boolean(player?.tradePartners.includes(owner.id));
        buttons.push(`<button data-radial-action="${allied ? "betray" : "ally"}" data-cell="${cell}" data-nation="${owner.id}"><b>${allied ? "⚡" : "◇"}</b><span>${allied ? "Betray" : "Ally"}</span></button>`);
        if (trading && allied) buttons.push(`<button data-reason="Allied nations must betray before trade can stop."><b>¤</b><span>Trade locked</span></button>`);
        else buttons.push(`<button data-radial-action="${trading ? "stop-trade" : "trade"}" data-cell="${cell}" data-nation="${owner.id}"><b>¤</b><span>${trading ? "Stop trade" : "Start trade"}</span></button>`);
      }
      if (!allied && this.pending?.type === "missile") buttons.push(`<button class="danger" data-radial-action="missile" data-cell="${cell}" data-nation="${ownerId}"><b>△</b><span>${this.pending.missile.toUpperCase()}</span></button>`);
    } else {
      const building = this.simulation.buildings.find((item) => item.cell === cell && item.owner === player?.id && item.integrity > 0);
      const port = building?.type === "port" && building.state === "completed" ? building : undefined;
      if (port) buttons.push(`<button data-radial-action="warship" data-cell="${cell}" data-nation="${ownerId}" data-port-id="${port.id}"><b>▰</b><span>Warship</span></button>`);
      if (building && building.state === "completed" && building.level < MAX_BUILDING_LEVEL && !building.wonder && building.type !== "capital" && building.type !== "mars") {
        buttons.push(`<button data-radial-action="upgrade" data-cell="${cell}" data-nation="${ownerId}"><b>⇧</b><span>Upgrade</span></button>`);
      }
      buttons.push(`<button data-radial-action="inspect" data-cell="${cell}" data-nation="${ownerId}"><b>◎</b><span>Inspect</span></button>`);
    }
    buttons.push(`<button class="radial-close" data-radial-action="close" data-cell="${cell}" data-nation="${ownerId}"><b>×</b><span>Close</span></button>`);
    menu.innerHTML = `<div class="radial-title">${escapeHtml(owner?.name ?? "Unclaimed land")}${riverbank ? ` · ${escapeHtml(riverBankName ?? "Riverbank")}` : coastal ? " · Coast" : ""}</div><div class="radial-actions">${buttons.join("")}</div>`;
    menu.style.left = `${Math.max(104, Math.min(window.innerWidth - 104, clientX))}px`;
    menu.style.top = `${Math.max(104, Math.min(window.innerHeight - 104, clientY))}px`;
    menu.classList.remove("hidden");
    return true;
  }

  private executeRadialAction(action: string, cell: number, nationId: number): void {
    if (action === "close" || action === "inspect") {
      this.closeRadialMenu();
      return;
    }
    let success = false;
    let successText = "";
    if (action === "attack") {
      success = this.simulation.command({ type: "attack", cell, commitment: this.attackCommitment });
      successText = `Independent front opened with ${Math.round(this.attackCommitment * 100)}% of available population.`;
    } else if (action === "attack-all") {
      success = this.simulation.command({ type: "attack_all", cell, commitment: this.attackCommitment });
      successText = `Continuous campaign opened with ${Math.round(this.attackCommitment * 100)}% total population.`;
    } else if (action === "fleet") {
      success = this.simulation.command({ type: "naval_attack", cell, commitment: this.attackCommitment });
      successText = `Ocean or river fleet launched with ${Math.round(this.attackCommitment * 100)}% of available population.`;
    } else if (action === "ally" || action === "betray" || action === "trade" || action === "stop-trade") {
      const diplomacyAction = action === "ally" ? "alliance" : action === "stop-trade" ? "stop_trade" : action;
      success = this.simulation.command({ type: "diplomacy", nationId, action: diplomacyAction });
      successText = action === "ally" ? "Alliance formed." : action === "trade" ? "Trade agreement opened." : action === "stop-trade" ? "Trade stopped." : "Alliance betrayed; trade remains open.";
    } else if (action === "missile" && this.pending?.type === "missile") {
      success = this.simulation.command({ type: "launch", cell, missile: this.pending.missile });
      successText = "Strategic launch sequence started.";
    } else if (action === "warship") {
      const port = this.simulation.buildings.find((building) => building.cell === cell && building.type === "port" && building.owner === this.simulation.playerId);
      success = Boolean(port) && this.simulation.command({ type: "build_warship", portId: port?.id ?? -1 });
      successText = "Warship commissioned from this Port.";
    } else if (action === "upgrade") {
      const building = this.simulation.buildings.find((item) => item.cell === cell && item.owner === this.simulation.playerId);
      success = Boolean(building) && this.simulation.command({ type: "upgrade_building", buildingId: building?.id ?? -1 });
      successText = `${building ? BUILDINGS[building.type].name : "Building"} upgrade started.`;
      this.renderInspector(this.simulation.summary());
    }
    this.showToast(success ? successText : this.simulation.commandFailure() || "That command is unavailable here.", !success);
    if (success) this.pending = null;
    this.syncShortcutState();
    this.closeRadialMenu();
  }

  private closeRadialMenu(): void {
    this.radialCell = -1;
    this.root.querySelector("#radial-menu")?.classList.add("hidden");
  }

  attackFraction(): number {
    return this.attackCommitment;
  }

  leaderboardState(): { expanded: boolean; sort: LeaderboardSort } {
    return { expanded: this.leaderboardExpanded, sort: this.leaderboardSort };
  }

  activeShortcut(): string | null {
    if (this.pending?.type === "attack" && this.pending.immediate) return "1-attack";
    if (this.pending?.type === "fleet" && this.pending.immediate) return "2-transport";
    if (this.panel === "build") return "3-build";
    if (this.panel === "tech") return "4-research";
    if (this.pending?.type === "missile" && this.pending.missile === "atomic") return "5-nuke";
    return null;
  }

  toggleOwnership(): void {
    const visible = this.overlayHandler();
    this.root.querySelector("[data-action='toggle-overlays']")?.classList.toggle("active", visible);
    this.showToast(visible ? "Satellite view · transparent nation borders." : "Strategic Review · terrain clear, SAM and Silo coverage highlighted.");
  }

  private showToast(message: string, danger = false): void {
    const toast = this.root.querySelector<HTMLElement>("#action-toast")!;
    toast.textContent = message;
    toast.classList.remove("hidden", "danger");
    toast.classList.toggle("danger", danger);
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => toast.classList.add("hidden"), 3200);
  }

  private renderPanel(): void {
    const panel = this.root.querySelector<HTMLElement>("#panel")!;
    if (!this.panel) {
      panel.classList.add("hidden");
      return;
    }
    panel.classList.remove("hidden");
    const player = this.simulation.nations[this.simulation.playerId - 1];
    const close = `<button class="panel-close" data-action="close-panel">×</button>`;
    if (this.panel === "build") {
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">Nation building</p><h2>Construction</h2><span>Treasury: ${Math.floor(player?.money ?? 0).toLocaleString()} ¤ · choose a building, then left-click empty owned land.</span></div><div class="card-list">${Object.values(BUILDINGS).filter((item) => item.type !== "mars" && item.type !== "capital").map((item) => {
        const locked = ERA_ORDER.indexOf(player?.era ?? "Ancient") < ERA_ORDER.indexOf(item.era);
        const reason = locked ? `Unlocks in the ${item.era} Era.` : (player?.money ?? 0) < item.cost ? `Need ${Math.ceil(item.cost - (player?.money ?? 0)).toLocaleString()} more ¤.` : "";
        return `<button class="system-card ${reason ? "unavailable" : ""}" data-building="${item.type}" ${reason ? `data-reason="${escapeHtml(reason)}"` : ""}><i>${item.icon}</i><div><strong>${item.name}${item.wonder ? " · Wonder" : ""}</strong><small>${item.description}</small><span>${item.cost.toLocaleString()} ¤ · ${item.buildSeconds}s · ${item.era}${reason ? ` · ${escapeHtml(reason)}` : ""}</span></div></button>`;
      }).join("")}</div>`;
    } else if (this.panel === "tech") {
      const currentEraIndex = ERA_ORDER.indexOf(player?.era ?? "Ancient");
      const available = TECHS.filter((tech) => ERA_ORDER.indexOf(tech.era) <= currentEraIndex);
      const currentEraResearch = player?.techs.filter((id) => TECHS.find((tech) => tech.id === id)?.era === player.era).length ?? 0;
      const nextEra = ERA_ORDER[currentEraIndex + 1];
      const upgradeProgress = player?.eraUpgradeTarget && player.eraUpgradeStartedTick !== undefined && player.eraUpgradeCompleteTick !== undefined
        ? Math.max(0, Math.min(100, ((this.simulation.tick - player.eraUpgradeStartedTick) / Math.max(1, player.eraUpgradeCompleteTick - player.eraUpgradeStartedTick)) * 100))
        : 0;
      const upgradeCard = nextEra
        ? `<div class="era-upgrade"><div><small>Next age</small><strong>${nextEra} Era</strong><span>${player?.eraUpgradeTarget ? `${upgradeProgress.toFixed(0)}% · ${Math.max(0, ((player.eraUpgradeCompleteTick ?? 0) - this.simulation.tick) / 10).toFixed(1)}s remaining` : `${currentEraResearch}/3 current-era techs · ${ERA_UPGRADE_COST[currentEraIndex + 1]} RP · ${ERA_UPGRADE_SECONDS[currentEraIndex + 1]}s`}</span></div><button data-action="upgrade-era" ${player?.eraUpgradeTarget ? "disabled" : ""}>${player?.eraUpgradeTarget ? "Upgrading…" : "Begin upgrade"}</button></div>`
        : `<div class="era-upgrade complete"><div><small>Final age</small><strong>Space Era reached</strong><span>All previously unlocked research remains available.</span></div></div>`;
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">${escapeHtml(player?.era ?? "Ancient")} Era</p><h2>Technology</h2><span>Available: ${Math.floor(player?.research ?? 0)} RP · older Era technology remains researchable.</span></div>${upgradeCard}<div class="tech-grid">${available.map((tech) => {
        const done = player?.techs.includes(tech.id);
        const reason = !done && (player?.research ?? 0) < tech.cost ? `Need ${Math.ceil(tech.cost - (player?.research ?? 0))} more RP.` : "";
        return `<button class="tech-card ${done ? "done" : ""} ${reason ? "unavailable" : ""}" data-tech="${tech.id}" ${done ? "disabled" : ""} ${reason ? `data-reason="${escapeHtml(reason)}"` : ""}><em>${tech.era}</em><strong>${tech.name}</strong><small>${tech.description}</small><span>${done ? "Researched" : `${tech.cost} RP${reason ? ` · ${escapeHtml(reason)}` : ""}`}</span></button>`;
      }).join("")}</div>${this.simulation.config.devMode ? `<div class="dev-row"><button data-action="dev-resources">+ Testing resources</button></div>` : ""}`;
    } else if (this.panel === "diplomacy") {
      const target = this.simulation.nations[this.simulation.selectedNation - 1];
      const fullNations = this.simulation.nations.filter((nation) => nation.alive && nation.kind !== "tribe" && nation.id !== player?.id);
      const allies = fullNations.filter((nation) => player?.allies.includes(nation.id));
      const touchingIds = new Set(player ? this.simulation.touchingNations(player.id) : []);
      const touching = fullNations.filter((nation) => touchingIds.has(nation.id) && !player?.allies.includes(nation.id));
      const notTrading = fullNations.filter((nation) => !player?.tradePartners.includes(nation.id));
      const rows = (nations: typeof fullNations, action: "alliance" | "trade" | "betray", label: string): string => nations.length
        ? nations.map((nation) => `<div class="diplomacy-row"><span><i>${escapeHtml(nation.emblem)}</i><b>${escapeHtml(nation.name)}</b></span><button data-diplomacy="${action}" data-nation="${nation.id}" class="${action === "betray" ? "danger-button" : ""}">${label}</button></div>`).join("")
        : `<p class="diplomacy-empty">None</p>`;
      const selected = target && target.id !== player?.id && target.kind !== "tribe" ? target : undefined;
      const selectedTrading = Boolean(selected && player?.tradePartners.includes(selected.id));
      const selectedAllied = Boolean(selected && player?.allies.includes(selected.id));
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">Foreign affairs</p><h2>Diplomacy</h2><span>All full nations trade by default. Alliances lock trade until betrayal.</span></div>
        ${selected ? `<div class="diplomacy-selected"><span><i>${escapeHtml(selected.emblem)}</i><strong>${escapeHtml(selected.name)}</strong></span><div class="diplomacy-actions">${selectedAllied ? `<button data-diplomacy="betray" data-nation="${selected.id}" class="danger-button">Betray</button><button disabled title="Betray before stopping trade">Trade locked</button>` : `<button data-diplomacy="alliance" data-nation="${selected.id}">Ally</button><button data-diplomacy="${selectedTrading ? "stop_trade" : "trade"}" data-nation="${selected.id}">${selectedTrading ? "Stop trade" : "Start trade"}</button>`}</div></div>` : ""}
        <div class="diplomacy-section"><h3>Allies <small>${allies.length}</small></h3>${rows(allies, "betray", "Betray")}</div>
        <div class="diplomacy-section"><h3>Bordering nations <small>${touching.length}</small></h3>${rows(touching, "alliance", "Ally")}</div>
        <div class="diplomacy-section"><h3>Not trading <small>${notTrading.length}</small></h3>${rows(notTrading, "trade", "Start trade")}</div>`;
    } else if (this.panel === "strategic") {
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">Modern & Space eras</p><h2>Strategic command</h2><span>Missiles require a completed Silo. SAMs intercept automatically.</span></div><div class="weapon-list"><button data-missile="atomic"><i>△</i><div><strong>Atomic missile</strong><small>150 km blast · 90s fallout</small><span>6,000 ¤</span></div></button><button data-missile="hydrogen"><i>▲</i><div><strong>Hydrogen missile</strong><small>300 km blast · 90s fallout</small><span>12,000 ¤</span></div></button><button data-missile="mirv"><i>✣</i><div><strong>MIRV</strong><small>Five warheads · 90s fallout</small><span>21,000 ¤</span></div></button></div><button class="mars-button" data-action="mars"><span>◉</span><div><strong>Begin Mars Base project</strong><small>Requires Mars Habitation · 300 seconds · 18,000 ¤</small></div></button>`;
    }
    this.lastPanelRenderKey = this.panelRenderKey();
  }

  private panelRenderKey(): string {
    const player = this.simulation.nations[this.simulation.playerId - 1];
    return `${this.panel}:${player?.era}:${player?.eraUpgradeTarget ?? ""}:${player?.techs.join(",")}:${Math.floor(player?.research ?? 0)}:${Math.floor(player?.money ?? 0)}:${this.simulation.selectedNation}:${this.simulation.buildings.length}:${Math.floor(this.simulation.tick / 10)}`;
  }

  private renderLeaderboard(summary: GameSummary, force = false): void {
    const board = this.root.querySelector<HTMLElement>("#leaderboard")!;
    const nations = summary.nations
      .filter((nation) => nation.kind !== "tribe")
      .slice()
      .sort((a, b) => {
        const value = this.leaderboardSort === "land"
          ? b.land - a.land
          : this.leaderboardSort === "money"
            ? b.money - a.money
            : b.totalResearch - a.totalResearch;
        return value || Number(b.alive) - Number(a.alive) || a.id - b.id;
      });
    const key = `${this.leaderboardExpanded}:${this.leaderboardSort}:${Math.floor(summary.tick / 10)}:${nations.map((nation) => `${nation.id}:${nation.land}:${Math.floor(nation.money)}:${Math.floor(nation.totalResearch)}:${nation.alive}`).join("|")}`;
    if (!force && key === this.lastLeaderboardKey) return;
    this.lastLeaderboardKey = key;
    const metric = (nation: GameSummary["nations"][number]): string => this.leaderboardSort === "land"
      ? `${nation.land.toLocaleString()} land`
      : this.leaderboardSort === "money"
        ? `${compact(nation.money)} ¤`
        : `${compact(nation.totalResearch)} RP`;
    const leader = nations[0];
    board.classList.toggle("expanded", this.leaderboardExpanded);
    board.innerHTML = `<button class="leaderboard-toggle" data-action="toggle-leaderboard" aria-expanded="${this.leaderboardExpanded}">
        <span><i>▥</i><b>World ranking</b><small>${nations.length} nations</small></span><em>${this.leaderboardExpanded ? "−" : "+"}</em>
      </button>
      ${this.leaderboardExpanded
        ? `<div class="leaderboard-sorts"><button data-leader-sort="land" class="${this.leaderboardSort === "land" ? "active" : ""}">Land</button><button data-leader-sort="money" class="${this.leaderboardSort === "money" ? "active" : ""}">Treasury</button><button data-leader-sort="research" class="${this.leaderboardSort === "research" ? "active" : ""}">Research</button></div>
          <div class="leaderboard-list">${nations.map((nation, index) => `<button class="leader-row ${nation.id === summary.playerId ? "self" : ""} ${nation.alive ? "" : "eliminated"}" data-action="focus-nation" data-nation-id="${nation.id}" ${nation.capital < 0 ? "disabled" : ""}><span>${index + 1}</span><i style="--nation:${nation.color}">${escapeHtml(nation.emblem)}</i><b>${escapeHtml(nation.name)}</b><small>${metric(nation)}</small></button>`).join("")}</div>`
        : leader ? `<button class="leader-preview" data-action="focus-nation" data-nation-id="${leader.id}"><span>1</span><i style="--nation:${leader.color}">${escapeHtml(leader.emblem)}</i><b>${escapeHtml(leader.name)}</b><small>${metric(leader)}</small></button>` : ""}`;
  }

  update(summary: GameSummary): void {
    // Keep the pressed button node alive until release; replacing a live
    // inspector/panel between pointerdown and pointerup can swallow clicks.
    if (this.uiButtonHeld) return;
    if (summary.mode !== "menu" && this.root.querySelector("#setup-screen:not(.hidden)")) this.showGame();
    const player = summary.player;
    if (player) {
      this.text("hud-name", player.name);
      this.text("hud-era", `${player.era} Era · General L${player.generalLevel}`);
      this.text("hud-emblem", player.emblem);
      this.text("hud-pop", compact(player.population));
      this.text("hud-cap", `/ ${compact(player.maxPopulation)}`);
      const populationRate = this.simulation.populationGrowthPerSecond(player.id);
      this.text("hud-pop-rate", `+${compact(populationRate)}/s`);
      this.text("hud-money", compact(player.money));
      this.text("hud-research", compact(player.research));
      this.text("hud-land", `${((player.land / Math.max(1, this.world.landCells.length)) * 100).toFixed(1)}%`);
      const population = this.simulation.populationBreakdown(player.id);
      const treasury = this.simulation.treasuryBreakdown(player.id);
      const research = this.simulation.researchBreakdown(player.id);
      const populationTooltip = this.root.querySelector<HTMLElement>("#population-tooltip");
      if (populationTooltip) populationTooltip.innerHTML = `<strong>Population capacity</strong><span>Current growth <b>+${populationRate.toFixed(1)}/s</b></span><span>Operational Capitals <b>${compact(population.capitals)}</b></span><span>From land <b>${compact(population.land)}</b></span><span>From cities <b>${compact(population.cities)}</b></span><em>Total capacity ${compact(population.total)}</em>`;
      const treasuryTooltip = this.root.querySelector<HTMLElement>("#treasury-tooltip");
      if (treasuryTooltip) treasuryTooltip.innerHTML = `<strong>Treasury income / second</strong><span>Population taxes <b>${treasury.populationTaxes.toFixed(1)} ¤</b></span><span>Land & markets <b>${treasury.landAndMarkets.toFixed(1)} ¤</b></span><span>Trade <b>${treasury.trading.toFixed(1)} ¤</b></span><span>Warship piracy, est. <b>${treasury.piracyEstimate.toFixed(1)} ¤</b></span><em>Passive total ${treasury.totalPerSecond.toFixed(1)} ¤/s</em>`;
      const researchTooltip = this.root.querySelector<HTMLElement>("#research-tooltip");
      if (researchTooltip) researchTooltip.innerHTML = `<strong>Research income / second</strong><span>Population & foundations <b>${research.population.toFixed(1)} RP</b></span><span>Universities <b>${research.universities.toFixed(1)} RP</b></span><em>Total ${research.totalPerSecond.toFixed(1)} RP/s</em>`;
    }
    const spawn = this.root.querySelector<HTMLElement>("#spawn-banner")!;
    spawn.classList.toggle("hidden", summary.mode !== "spawn");
    if (summary.spawnSeconds !== undefined) this.text("spawn-time", summary.spawnSeconds.toFixed(1));
    const key = `${Math.floor(summary.tick / 2)}:${summary.selectedCell}:${summary.events.at(-1)?.id ?? 0}`;
    if (key !== this.lastRenderKey) {
      this.lastRenderKey = key;
      this.renderEvents(summary);
      this.renderTutorial(summary);
    }
    const inspectorKey = this.inspectorRenderKey(summary);
    if (inspectorKey !== this.lastInspectorRenderKey) this.renderInspector(summary);
    else this.syncInspectorValues(summary);
    this.renderThreats(summary);
    if (this.panel && this.panelRenderKey() !== this.lastPanelRenderKey) this.renderPanel();
    this.renderLeaderboard(summary);
    const end = this.root.querySelector<HTMLElement>("#end-screen")!;
    end.classList.toggle("hidden", summary.mode !== "victory" && summary.mode !== "defeat");
    if (summary.mode === "victory" || summary.mode === "defeat") {
      const winner = summary.nations.find((nation) => nation.id === summary.winner);
      this.text("end-title", summary.mode === "victory" ? "Your nation prevails" : "The age belongs to another");
      this.text("end-copy", winner ? `${winner.name} won the match.` : "Your nation was eliminated.");
      this.renderEndStats(summary);
    }
  }

  private renderEndStats(summary: GameSummary): void {
    const host = this.root.querySelector<HTMLElement>("#end-stats");
    if (!host || host.dataset.rendered === String(summary.winner ?? 0)) return;
    host.dataset.rendered = String(summary.winner ?? 0);
    const fullNations = summary.nations.filter((nation) => nation.kind !== "tribe");
    const ranked = fullNations.slice().sort((a, b) => b.land - a.land || b.totalResearch - a.totalResearch || b.money - a.money).slice(0, 10);
    const player = summary.player;
    const categories: Array<[string, keyof NonNullable<typeof player>["stats"], string]> = [
      ["Fleet architect", "warshipsBuilt", "Warships"],
      ["High-seas fortune", "piracyStolen", "¤ pirated"],
      ["Knowledge leader", "researchGenerated", "RP generated"],
      ["Atomic age", "nukesLaunched", "missiles launched"],
      ["Shield of nations", "missilesIntercepted", "interceptions"],
      ["Capital conqueror", "capitalsCaptured", "Capitals captured"],
    ];
    const highlights = categories.map(([title, key, unit]) => {
      const leader = fullNations.slice().sort((a, b) => b.stats[key] - a.stats[key] || a.id - b.id)[0];
      return `<article><small>${title}</small><strong>${escapeHtml(leader?.name ?? "—")}</strong><span>${Math.round(leader?.stats[key] ?? 0).toLocaleString()} ${unit}</span></article>`;
    }).join("");
    host.innerHTML = `<div class="stat-carousel">${highlights}</div>
      ${player ? `<div class="own-match-stats"><strong>Your match</strong><span>${player.stats.landCaptured.toLocaleString()} land captured</span><span>${player.stats.warshipsBuilt.toLocaleString()} Warships</span><span>${Math.round(player.stats.piracyStolen).toLocaleString()} ¤ pirated</span><span>${player.stats.nukesLaunched.toLocaleString()} missiles</span><span>${Math.round(player.stats.researchGenerated).toLocaleString()} RP generated</span></div>` : ""}
      <div class="top-ten"><strong>Top 10 nations</strong>${ranked.map((nation, index) => `<span><b>${index + 1}. ${escapeHtml(nation.name)}</b><em>${nation.land.toLocaleString()} land · ${compact(nation.money)} ¤ · ${compact(nation.totalResearch)} RP</em></span>`).join("")}</div>`;
  }

  private inspectorRenderKey(summary: GameSummary): string {
    const cell = summary.selectedCell;
    const buildings = summary.buildings
      .filter((building) => building.cell === cell)
      .map((building) => `${building.id}:${building.state}:${building.level}:${building.integrity}:${building.queuedUpgrades ?? 0}`)
      .join("|");
    const encirclement = summary.encirclements.find((status) => status.cells.includes(cell));
    const attackIds = summary.attacks
      .filter((attack) => attack.attacker === summary.playerId || attack.id === this.selectedAttackId)
      .map((attack) => `${attack.id}:${attack.active}:${Boolean(attack.countered)}`)
      .join("|");
    const owner = summary.nations[(this.simulation.owner[cell] ?? 0) - 1];
    return `${cell}:${this.simulation.owner[cell] ?? 0}:${owner ? `${Math.floor(owner.population / 100)}:${Math.floor(owner.money / 100)}:${owner.allies.includes(summary.playerId)}` : ""}:${buildings}:${encirclement?.key ?? ""}:${encirclement?.state ?? ""}:${this.simulation.falloutUntil[cell] > summary.tick}:${attackIds}:${this.selectedAttackId}`;
  }

  private syncInspectorValues(summary: GameSummary): void {
    for (const attack of summary.attacks) {
      this.text(`front-troops-${attack.id}`, compact(attack.troops));
      this.text(`incoming-attack-${attack.id}`, `${Math.round(attack.troops).toLocaleString()} attacking · ${Math.round(attack.defendingTroops ?? 0).toLocaleString()} countering`);
    }
    for (const building of summary.buildings) {
      const progress = this.root.querySelector<HTMLElement>(`[data-building-progress="${building.id}"]`);
      if (progress) progress.textContent = `${Math.floor((building.progress / Math.max(1, building.buildTicks)) * 100)}%`;
    }
  }

  private renderInspector(summary: GameSummary): void {
    this.lastInspectorRenderKey = this.inspectorRenderKey(summary);
    const inspector = this.root.querySelector<HTMLElement>("#inspector")!;
    const cell = summary.selectedCell;
    if (cell < 0) {
      inspector.innerHTML = `<p class="eyebrow">World map</p><h3>Select a territory</h3><small>Left-click to inspect. Right-click hostile or neutral land to send the selected force.</small>`;
      return;
    }
    const terrain = TERRAIN_INFO[this.world.terrain[cell] as TerrainKind];
    const river = (this.world.riverMask?.[cell] ?? 0) > 0 ? riverNameAt(cell, this.world) : undefined;
    const ownerId = this.simulation.owner[cell];
    const owner = summary.nations[ownerId - 1];
    const buildings = summary.buildings.filter((building) => building.cell === cell);
    const encirclement = summary.encirclements.find((status) => status.cells.includes(cell));
    const fallout = this.simulation.falloutUntil[cell] > summary.tick;
    const selectedIncoming = summary.attacks.find((attack) => attack.id === this.selectedAttackId && attack.defender === summary.playerId);
    inspector.innerHTML = `<div class="inspector-heading"><span class="owner-dot" style="--owner:${owner?.color ?? "#6c8090"}"></span><div><p class="eyebrow">${fallout ? "Fallout zone" : river ? `${escapeHtml(river)} River` : terrain.name}</p><h3>${river ? "Navigable waterway" : owner ? escapeHtml(owner.name) : "Unclaimed territory"}</h3></div></div>
      <div class="inspector-stats"><span><small>Attack loss</small><b>${river ? "—" : `${terrain.attackLoss}×`}</b></span><span><small>Era</small><b>${owner?.era ?? "—"}</b></span><span><small>Land</small><b>${owner ? owner.land : "—"}</b></span><span><small>Population</small><b>${owner ? compact(owner.population) : "—"}</b></span><span><small>Treasury</small><b>${owner ? `${compact(owner.money)} ¤` : "—"}</b></span></div>
      ${owner?.allies.includes(summary.playerId) ? `<div class="status allied">♥ Allied nation · break the alliance before attacking</div>` : ""}
      ${owner?.kind === "tribe" ? `<div class="status tribal">Tribal territory · early-era AI</div>` : ""}
      ${encirclement ? `<div class="status ${encirclement.state}">${encirclement.state === "active" ? "ENCIRCLED · DEFENSE 10%" : `Supply failing · ${Math.max(0, (encirclement.activationTick - summary.tick) / 10).toFixed(1)}s`}</div>` : ""}
      ${fallout ? `<div class="status fallout">Claimable at 20× losses · clears in ${Math.ceil((this.simulation.falloutUntil[cell] - summary.tick) / 10)}s</div>` : ""}
      ${terrain.name === "Ocean" ? `<div class="status ocean">Water cannot be claimed · use Fleet to land on a distant coast</div>` : ""}
      ${river ? `<div class="status ocean">Major rivers cannot be claimed or crossed by land · use Fleet to cross or travel downstream</div>` : ""}
      ${buildings.map((building) => {
        const definition = BUILDINGS[building.type];
        const playerOwned = building.owner === summary.playerId;
        const working = building.state === "completed";
        const upgradeableState = working || building.state === "upgrading";
        const canUpgrade = playerOwned && upgradeableState && building.level + (building.queuedUpgrades ?? 0) < MAX_BUILDING_LEVEL && !building.wonder && building.type !== "capital" && building.type !== "mars";
        const progress = building.state === "constructing" || building.state === "repairing" || building.state === "upgrading"
          ? ` · <span data-building-progress="${building.id}">${Math.floor((building.progress / Math.max(1, building.buildTicks)) * 100)}%</span>`
          : "";
        const actions = [
          building.state === "damaged" && playerOwned ? `<button data-action="repair" data-building-id="${building.id}">Repair</button>` : "",
          building.type === "port" && working && playerOwned ? `<button data-action="build-warship" data-port-id="${building.id}">Warship</button>` : "",
          canUpgrade ? `<button data-action="upgrade-building" data-building-id="${building.id}" title="${buildingUpgradeCost(building.type, building.level + (building.queuedUpgrades ?? 0)).toLocaleString()} ¤ · ${buildingUpgradeSeconds(building.type, building.level)}s">${building.state === "upgrading" ? "Queue +1" : "Upgrade"}</button>` : "",
        ].join("");
        return `<div class="building-line"><span>${definition.icon}</span><div><strong>${definition.name} · L${building.level}${(building.queuedUpgrades ?? 0) > 0 ? ` → L${building.level + (building.queuedUpgrades ?? 0) + 1}` : ""}</strong><small>${building.state}${progress}${canUpgrade ? ` · next ${buildingUpgradeCost(building.type, building.level + (building.queuedUpgrades ?? 0)).toLocaleString()} ¤` : ""}</small></div><div class="building-actions">${actions}</div></div>`;
      }).join("")}
      ${this.selectedWarshipId >= 0 ? `<div class="status allied">Warship ${this.selectedWarshipId} selected · click navigable water or a coast to move</div>` : ""}
      ${selectedIncoming ? `<div class="front-line incoming-front"><span><strong>Incoming front ${selectedIncoming.id}</strong><small id="incoming-attack-${selectedIncoming.id}">${Math.round(selectedIncoming.troops).toLocaleString()} attacking · ${Math.round(selectedIncoming.defendingTroops ?? 0).toLocaleString()} countering</small></span><button data-action="defend-attack" data-attack-id="${selectedIncoming.id}">Defend ${Math.round(this.attackCommitment * 100)}%</button></div><div class="status countered">${selectedIncoming.countered ? "Field defense active · attacker losses only · terrain defense disabled" : "Assign non-casualty defensive strength; only attackers lose population"}</div>` : ""}
      ${summary.attacks.filter((attack) => attack.attacker === summary.playerId).map((attack) => `<div class="front-line"><span>Front ${attack.id}</span><b id="front-troops-${attack.id}">${compact(attack.troops)}</b><button data-action="retreat-attack" data-attack-id="${attack.id}">Retreat</button></div>`).join("")}
      ${summary.attacks.some((attack) => attack.attacker === summary.playerId) ? `<button class="stop-button" data-action="stop-attacks">Stop & retreat all attack fronts</button>` : ""}
      ${owner?.capital !== undefined && owner.capital >= 0 ? `<button class="focus-button" data-action="focus" data-cell="${owner.capital}">Focus Capital Building</button>` : ""}`;
  }

  private renderThreats(summary: GameSummary): void {
    const panel = this.root.querySelector<HTMLElement>("#threat-panel")!;
    const playerId = summary.playerId;
    const incomingAttacks = summary.attacks.filter((front) => front.defender === playerId);
    const incomingFleets = summary.navalExpeditions.filter((expedition) => this.simulation.owner[expedition.targetCell] === playerId && expedition.owner !== playerId);
    const incomingMissiles = summary.missiles.filter((projectile) => projectile.kind !== "interceptor" && this.simulation.owner[projectile.targetCell] === playerId && projectile.owner !== playerId);
    const outgoingFleets = summary.navalExpeditions.filter((expedition) => expedition.owner === playerId);
    const rows: string[] = [];
    const currentThreats = new Set<string>();
    for (const attack of incomingAttacks) {
      const key = `attack:${attack.id}`;
      currentThreats.add(key);
      rows.push(`<div class="threat-row clickable" data-action="select-attack" data-attack-id="${attack.id}" data-cell="${attack.frontCell}"><i>⚔</i><span><b>${escapeHtml(summary.nations[attack.attacker - 1]?.name ?? "Unknown nation")}</b><small data-threat-kind="attack" data-threat-id="${attack.id}"></small></span><button class="threat-focus" data-action="focus-threat" data-attack-id="${attack.id}" data-cell="${attack.frontCell}" title="Focus and select this attack">⌖</button></div>`);
    }
    for (const fleet of incomingFleets) {
      const key = `fleet:${fleet.id}`;
      currentThreats.add(key);
      rows.push(`<div class="threat-row"><i>≋</i><span><b>${escapeHtml(summary.nations[fleet.owner - 1]?.name ?? "Unknown nation")}</b><small data-threat-kind="fleet" data-threat-id="${fleet.id}"></small></span><button class="threat-focus" data-action="focus-threat" data-cell="${fleet.targetCell}" title="Focus this fleet">⌖</button></div>`);
    }
    for (const missile of incomingMissiles) {
      const key = `missile:${missile.id}`;
      currentThreats.add(key);
      rows.push(`<div class="threat-row danger"><i>△</i><span><b>${escapeHtml(summary.nations[missile.owner - 1]?.name ?? "Unknown nation")}</b><small data-threat-kind="missile" data-threat-id="${missile.id}"></small></span><button class="threat-focus" data-action="focus-threat" data-cell="${missile.targetCell}" title="Focus this missile">⌖</button></div>`);
    }
    for (const fleet of outgoingFleets) {
      rows.push(`<div class="threat-row outgoing"><i>≋</i><span><b>${fleet.retreating ? "Returning fleet" : fleet.routeKind === "river" ? "Your river fleet" : "Your invasion fleet"}</b><small data-threat-kind="outgoing-fleet" data-threat-id="${fleet.id}"></small></span><span class="threat-actions"><button class="threat-focus" data-action="focus-threat" data-cell="${fleet.retreating ? fleet.sourceCell : fleet.targetCell}" title="Focus this fleet">⌖</button>${fleet.retreating ? "" : `<button data-action="retreat-fleet" data-expedition-id="${fleet.id}">Return</button>`}</span></div>`);
    }
    const newThreat = [...currentThreats].some((key) => !this.seenThreats.has(key));
    if (newThreat) this.flashThreat();
    for (const key of currentThreats) this.seenThreats.add(key);
    const renderKey = [
      ...incomingAttacks.map((attack) => `a${attack.id}`),
      ...incomingFleets.map((fleet) => `i${fleet.id}`),
      ...incomingMissiles.map((missile) => `m${missile.id}`),
      ...outgoingFleets.map((fleet) => `o${fleet.id}:${fleet.retreating}`),
    ].join("|");
    if (renderKey !== this.lastThreatRenderKey) {
      this.lastThreatRenderKey = renderKey;
      panel.innerHTML = rows.length ? `<header>Active threats & fleets</header>${rows.join("")}` : "";
      panel.classList.toggle("hidden", rows.length === 0);
    }
    this.syncThreatValues(summary);
  }

  private syncThreatValues(summary: GameSummary): void {
    for (const element of this.root.querySelectorAll<HTMLElement>("[data-threat-kind][data-threat-id]")) {
      const id = Number(element.dataset.threatId);
      if (element.dataset.threatKind === "attack") {
        const attack = summary.attacks.find((front) => front.id === id);
        if (attack) element.textContent = `Land attack · ${Math.round(attack.troops).toLocaleString()} attacking · ${Math.round(attack.defendingTroops ?? 0).toLocaleString()} countering`;
      } else if (element.dataset.threatKind === "missile") {
        const missile = summary.missiles.find((projectile) => projectile.id === id);
        if (missile) element.textContent = `${missile.kind.toUpperCase()} missile · ${Math.max(0, (missile.impactTick - summary.tick) / 10).toFixed(1)}s to impact`;
      } else {
        const fleet = summary.navalExpeditions.find((expedition) => expedition.id === id);
        if (fleet) {
          const timerTick = fleet.retreating ? fleet.retreatArrivalTick : fleet.arrivalTick;
          const route = fleet.routeKind === "river" ? `${fleet.riverName ?? "River"} fleet` : "Ocean fleet";
          element.textContent = `${route} · ${Math.round(fleet.committedPopulation).toLocaleString()} population · ${Math.max(0, (timerTick - summary.tick) / 10).toFixed(1)}s`;
        }
      }
    }
  }

  private flashThreat(): void {
    const flash = this.root.querySelector<HTMLElement>("#threat-flash")!;
    flash.classList.remove("active");
    void flash.offsetWidth;
    flash.classList.add("active");
    window.clearTimeout(this.threatFlashTimer);
    this.threatFlashTimer = window.setTimeout(() => flash.classList.remove("active"), 1700);
  }

  private renderEvents(summary: GameSummary): void {
    const feed = this.root.querySelector<HTMLElement>("#event-feed")!;
    const visible = summary.events.filter((event) => event.feed).slice(-5).reverse();
    feed.innerHTML = visible.map((event) => event.cell !== undefined
      ? `<button class="event focusable ${event.tone}" data-action="focus" data-cell="${event.cell}"><i></i><span>${escapeHtml(event.message)}</span><small>Focus · ${Math.floor(event.tick / TICKS_PER_SECOND)}s</small></button>`
      : `<div class="event ${event.tone}"><i></i><span>${escapeHtml(event.message)}</span><small>${Math.floor(event.tick / TICKS_PER_SECOND)}s</small></div>`).join("");
    feed.classList.toggle("hidden", visible.length === 0);
  }

  private renderTutorial(summary: GameSummary): void {
    const card = this.root.querySelector<HTMLElement>("#tutorial-card")!;
    if (!this.simulation.config.tutorial || summary.mode !== "playing") {
      card.classList.add("hidden");
      return;
    }
    card.classList.remove("hidden");
    const player = summary.player!;
    const completed = [player.land > 10, summary.buildings.some((building) => building.owner === player.id), player.techs.length > 0];
    const step = completed.findIndex((value) => !value);
    const content = step === 0
      ? ["Expand your borders", "Click adjacent neutral, tribal, or enemy land to attack. Adjust the Attack Force slider before committing population."]
      : step === 1
        ? ["Establish infrastructure", "Open Build and place a City on your territory. Construction progresses in real time."]
        : step === 2
        ? ["Choose a technology", "Open Tech and research a technology. Three current-era discoveries unlock a timed, RP-funded Era upgrade."]
          : ["Command freely", "You know the foundations. Trade, encircle rivals, construct Wonders, and pursue Earth or Mars."];
    card.innerHTML = `<span class="tutorial-step">${step < 0 ? "READY" : `0${step + 1}`}</span><div><small>Foundations advisor</small><strong>${content[0]}</strong><p>${content[1]}</p></div>`;
  }

  private text(id: string, value: string): void {
    const element = this.root.querySelector<HTMLElement>(`#${id}`);
    if (element && element.textContent !== value) element.textContent = value;
  }

  private toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen();
  }
}
