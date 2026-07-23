import { BUILDINGS, ERA_ORDER, TECHS, TERRAIN_INFO } from "./data";
import type { RoomSimulation } from "./simulation";
import { TerrainKind, type BuildingType, type GameConfig, type GameSummary, type MissileKind, type WorldData } from "./types";

type Panel = "build" | "tech" | "diplomacy" | "strategic" | "help" | null;
type PendingAction =
  | { type: "attack" }
  | { type: "fleet" }
  | { type: "build"; building: BuildingType }
  | { type: "missile"; missile: Exclude<MissileKind, "interceptor" | "warhead"> };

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
  private attackCommitment = 0.35;
  private lastRenderKey = "";
  private lastPanelRenderKey = "";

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
            </div>
            <div id="custom-options" class="custom-options hidden">
              <label>AI nations <input id="ai-count" type="range" min="1" max="99" value="15"><output id="ai-output">15</output></label>
              <label>Tribes <input id="tribe-count" type="range" min="0" max="250" value="80"><output id="tribe-output">80</output></label>
              <label>Difficulty <select id="difficulty"><option>beginner</option><option selected>standard</option><option>hard</option><option>expert</option></select></label>
            </div>
            <div class="section-heading identity-heading"><span>02</span><div><p>Found your nation</p><small>Names and emblems identify territory across the globe.</small></div></div>
            <div class="identity-row">
              <label class="name-field"><small>Nation name</small><input id="nation-name" maxlength="24" value="Aurora Republic" autocomplete="off"></label>
              <div class="color-field"><small>National color</small><div class="swatches">
                <button data-color="#48a8ff" class="color-swatch active" style="--swatch:#48a8ff"></button>
                <button data-color="#ff596d" class="color-swatch" style="--swatch:#ff596d"></button>
                <button data-color="#f9c74f" class="color-swatch" style="--swatch:#f9c74f"></button>
                <button data-color="#43d17a" class="color-swatch" style="--swatch:#43d17a"></button>
                <button data-color="#af75ff" class="color-swatch" style="--swatch:#af75ff"></button>
                <button data-color="#ff8c42" class="color-swatch" style="--swatch:#ff8c42"></button>
              </div></div>
            </div>
            <label class="dev-toggle"><input id="dev-mode" type="checkbox" checked><span></span><div><strong>Testing controls</strong><small>Enable era and resource shortcuts for this prototype.</small></div></label>
            <div class="launch-row"><button id="resume-game" class="secondary-button hidden">Resume save</button><button id="start-game" class="launch-button">Enter the world <span>→</span></button></div>
          </div>
          <aside class="world-brief glass-panel">
            <p class="eyebrow">World briefing</p>
            <div class="brief-stat"><strong>70%</strong><span>Land required for a territorial victory</span></div>
            <div class="brief-stat"><strong>5 eras</strong><span>Progress from Ancient to Space</span></div>
            <div class="brief-stat"><strong>2 paths</strong><span>Dominate Earth or establish Mars Base</span></div>
            <div class="terrain-legend"><small>Terrain matters</small><div><i style="--terrain:#73965a"></i>Grassland <b>1×</b></div><div><i style="--terrain:#c9aa6c"></i>Desert <b>1.25×</b></div><div><i style="--terrain:#716b66"></i>Mountain <b>2×</b></div><div><i style="--terrain:#dbe9eb"></i>Snow <b>5×</b></div></div>
          </aside>
        </div>
        <footer class="setup-footer"><span>Original strategy prototype</span><span>Left: inspect · Right: command · Wheel: zoom · F: fullscreen</span></footer>
      </section>

      <section id="hud" class="hud hidden">
        <header class="topbar glass-panel">
          <div class="mini-brand">GN</div>
          <div class="nation-chip"><span id="hud-emblem">✦</span><div><strong id="hud-name">Nation</strong><small id="hud-era">Ancient Era</small></div></div>
          <div class="resource"><small>Population</small><strong id="hud-pop">0</strong><span id="hud-cap">/ 0</span></div>
          <div class="resource"><small>Treasury</small><strong id="hud-money">0</strong><span>¤</span></div>
          <div class="resource"><small>Research</small><strong id="hud-research">0</strong><span>RP</span></div>
          <div class="resource"><small>Land</small><strong id="hud-land">0%</strong><span>of Earth</span></div>
          <div class="time-controls"><button data-speed="0" title="Pause">Ⅱ</button><button data-speed="1" class="active">1×</button><button data-speed="2">2×</button><button data-speed="4">4×</button></div>
          <button data-action="save" class="icon-button" title="Save">▣</button><button data-action="fullscreen" class="icon-button" title="Fullscreen">⛶</button>
        </header>

        <div id="spawn-banner" class="spawn-banner glass-panel hidden"><div><span>CAPITAL RESERVATION</span><strong id="spawn-time">20.0</strong></div><p>Click valid land to move your Capital. Snow and ocean are unavailable.</p><button data-action="confirm-spawn">Confirm Capital</button></div>

        <nav class="action-dock glass-panel">
          <button data-action="attack" title="Attack front"><span>⚔</span><small>Attack</small></button>
          <button data-action="fleet" title="Naval expedition"><span>≋</span><small>Fleet</small></button>
          <button data-panel="build" title="Construction"><span>▰</span><small>Build</small></button>
          <button data-panel="tech" title="Technology"><span>⌬</span><small>Tech</small></button>
          <button data-panel="diplomacy" title="Diplomacy"><span>◫</span><small>Diplomacy</small></button>
          <button data-panel="strategic" title="Strategic weapons"><span>△</span><small>Strategic</small></button>
          <button data-panel="help" title="Help"><span>?</span><small>Guide</small></button>
        </nav>

        <div class="attack-control glass-panel"><div><span>Attack force</span><strong id="attack-output">35%</strong></div><input id="attack-population" aria-label="Attack population percentage" type="range" min="1" max="99" step="1" value="35"><small>Left-click to inspect · right-click to commit 1–99%</small></div>

        <aside id="inspector" class="inspector glass-panel"></aside>
        <section id="panel" class="game-panel glass-panel hidden"></section>
        <section id="tutorial-card" class="tutorial-card glass-panel hidden"></section>
        <section id="event-feed" class="event-feed"></section>
        <div id="action-toast" class="action-toast hidden"></div>
        <div id="end-screen" class="end-screen hidden"><div class="glass-panel"><p class="eyebrow">Match concluded</p><h2 id="end-title">Victory</h2><p id="end-copy"></p><button data-action="new-game" class="launch-button">Return to menu</button></div></div>
      </section>
    `;
    this.bindEvents();
    this.root.querySelector("#resume-game")?.classList.toggle("hidden", !this.simulation.hasSave());
  }

  onStart(handler: (config: GameConfig) => void): void { this.startHandler = handler; }
  onResume(handler: () => void): void { this.resumeHandler = handler; }
  onFocus(handler: (cell: number) => void): void { this.focusHandler = handler; }

  private bindEvents(): void {
    this.root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>("button");
      if (!target) return;
      const preset = target.dataset.preset as keyof typeof PRESETS | undefined;
      if (preset) {
        this.selectedPreset = preset;
        this.root.querySelectorAll("[data-preset]").forEach((element) => element.classList.toggle("selected", element === target));
        this.root.querySelector("#custom-options")?.classList.toggle("hidden", preset !== "custom");
        return;
      }
      if (target.dataset.color) {
        this.root.querySelectorAll("[data-color]").forEach((element) => element.classList.toggle("active", element === target));
        return;
      }
      if (target.id === "start-game") return this.startFromSetup();
      if (target.id === "resume-game") return this.resumeHandler();
      if (target.dataset.panel) return this.togglePanel(target.dataset.panel as Exclude<Panel, null>);
      if (target.dataset.speed !== undefined) {
        const speed = Number(target.dataset.speed);
        this.simulation.setPaused(speed === 0);
        if (speed > 0) this.simulation.setSpeed(speed);
        this.root.querySelectorAll("[data-speed]").forEach((element) => element.classList.toggle("active", element === target));
        return;
      }
      if (target.dataset.reason) {
        this.showToast(target.dataset.reason, true);
        return;
      }
      if (target.dataset.building) {
        this.pending = { type: "build", building: target.dataset.building as BuildingType };
        this.panel = null;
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
        this.showToast(`Select a hostile land target for the ${this.pending.missile.toUpperCase()}.`);
        return;
      }
      if (target.dataset.diplomacy) {
        const nationId = Number(target.dataset.nation);
        this.simulation.command({ type: "diplomacy", nationId, action: target.dataset.diplomacy as "alliance" | "trade" | "break" });
        this.renderPanel();
        return;
      }
      const action = target.dataset.action;
      if (action === "attack") {
        this.pending = { type: "attack" };
        this.showToast("Left-click a target to inspect it, then right-click to open the attack front.");
      } else if (action === "fleet") {
        this.pending = { type: "fleet" };
        this.showToast("Left-click a distant coast to inspect it, then right-click to launch a fleet.");
      } else if (action === "confirm-spawn") this.simulation.command({ type: "confirm_spawn" });
      else if (action === "save") {
        this.simulation.save();
        this.showToast("Match saved locally.");
      } else if (action === "fullscreen") this.toggleFullscreen();
      else if (action === "stop-attacks") this.simulation.command({ type: "stop_attacks" });
      else if (action === "repair") this.simulation.command({ type: "repair", buildingId: Number(target.dataset.buildingId) });
      else if (action === "dev-resources") this.simulation.command({ type: "dev_resources" });
      else if (action === "dev-era") this.simulation.command({ type: "dev_era" });
      else if (action === "mars") {
        this.pending = { type: "build", building: "mars" };
        this.panel = null;
        this.showToast("Select owned land for the Mars Base launch complex.");
      } else if (action === "focus") this.focusHandler(Number(target.dataset.cell));
      else if (action === "new-game") window.location.reload();
      else if (action === "close-panel") {
        this.panel = null;
        this.renderPanel();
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
    });
  }

  private startFromSetup(): void {
    const base = PRESETS[this.selectedPreset];
    const custom = this.selectedPreset === "custom";
    const color = this.root.querySelector<HTMLElement>("[data-color].active")?.dataset.color ?? "#48a8ff";
    const name = this.root.querySelector<HTMLInputElement>("#nation-name")!.value.trim().slice(0, 24) || "New Nation";
    this.startHandler({
      seed: 42,
      aiCount: custom ? Number(this.root.querySelector<HTMLInputElement>("#ai-count")!.value) : base.aiCount,
      tribeCount: custom ? Number(this.root.querySelector<HTMLInputElement>("#tribe-count")!.value) : base.tribeCount,
      difficulty: (custom ? this.root.querySelector<HTMLSelectElement>("#difficulty")!.value : base.difficulty) as GameConfig["difficulty"],
      tutorial: custom ? false : base.tutorial,
      playerName: name,
      playerColor: color,
      devMode: this.root.querySelector<HTMLInputElement>("#dev-mode")!.checked,
    });
    this.showGame();
  }

  showGame(): void {
    this.root.querySelector("#setup-screen")?.classList.add("hidden");
    this.root.querySelector("#hud")?.classList.remove("hidden");
  }

  private togglePanel(panel: Exclude<Panel, null>): void {
    this.panel = this.panel === panel ? null : panel;
    this.pending = null;
    this.renderPanel();
  }

  handleCell(cell: number): boolean {
    if (this.simulation.mode === "spawn") {
      const success = this.simulation.command({ type: "reserve_spawn", cell });
      if (!success) this.showToast("Choose non-snow land away from other Capitals.", true);
      return true;
    }
    this.simulation.setSelectedCell(cell);
    if (!this.pending || this.simulation.mode !== "playing") return false;
    if (this.pending.type === "attack" || this.pending.type === "fleet") {
      this.showToast(`Target selected. Right-click to ${this.pending.type === "fleet" ? "launch the fleet" : "attack"}.`);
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
    return true;
  }

  handleCommandCell(cell: number): boolean {
    if (this.simulation.mode !== "playing") return false;
    this.simulation.setSelectedCell(cell);
    if (this.world.terrain[cell] === TerrainKind.Ocean) {
      this.showToast("Water cannot be claimed. Right-click coastal land to launch a fleet.", true);
      return true;
    }
    if (this.simulation.owner[cell] === this.simulation.playerId) {
      this.showToast("That territory already belongs to your nation.", true);
      return true;
    }
    const pending = this.pending;
    if (pending?.type === "build") {
      this.showToast("Buildings are placed with left-click on empty owned land.", true);
      return true;
    }
    let order: "attack" | "fleet" | "missile";
    if (pending?.type === "attack") order = "attack";
    else if (pending?.type === "fleet") order = "fleet";
    else if (pending?.type === "missile") order = "missile";
    else order = this.simulation.canAttackByLand(this.simulation.playerId, cell) ? "attack" : "fleet";
    const pendingMissile = pending?.type === "missile" ? pending.missile : "atomic";
    const success = order === "attack"
      ? this.simulation.command({ type: "attack", cell, commitment: this.attackCommitment })
      : order === "fleet"
        ? this.simulation.command({ type: "naval_attack", cell, commitment: this.attackCommitment })
        : this.simulation.command({ type: "launch", cell, missile: pendingMissile });
    this.showToast(
      success
        ? order === "fleet"
          ? `Fleet launched with ${Math.round(this.attackCommitment * 100)}% population.`
          : order === "attack"
            ? `Attack ordered with ${Math.round(this.attackCommitment * 100)}% population.`
            : "Strategic launch sequence started."
        : this.simulation.commandFailure() || "That order is not valid here.",
      !success,
    );
    if (success) this.pending = null;
    return true;
  }

  attackFraction(): number {
    return this.attackCommitment;
  }

  private showToast(message: string, danger = false): void {
    const toast = this.root.querySelector<HTMLElement>("#action-toast")!;
    toast.textContent = message;
    toast.classList.remove("hidden", "danger");
    toast.classList.toggle("danger", danger);
    window.setTimeout(() => toast.classList.add("hidden"), 3200);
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
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">Nation building</p><h2>Construction</h2><span>Treasury: ${Math.floor(player?.money ?? 0).toLocaleString()} ¤ · choose a building, then left-click empty owned land.</span></div><div class="card-list">${Object.values(BUILDINGS).filter((item) => item.type !== "mars").map((item) => {
        const locked = ERA_ORDER.indexOf(player?.era ?? "Ancient") < ERA_ORDER.indexOf(item.era);
        const reason = locked ? `Unlocks in the ${item.era} Era.` : (player?.money ?? 0) < item.cost ? `Need ${Math.ceil(item.cost - (player?.money ?? 0)).toLocaleString()} more ¤.` : "";
        return `<button class="system-card ${reason ? "unavailable" : ""}" data-building="${item.type}" ${reason ? `data-reason="${escapeHtml(reason)}"` : ""}><i>${item.icon}</i><div><strong>${item.name}${item.wonder ? " · Wonder" : ""}</strong><small>${item.description}</small><span>${item.cost.toLocaleString()} ¤ · ${item.buildSeconds}s · ${item.era}${reason ? ` · ${escapeHtml(reason)}` : ""}</span></div></button>`;
      }).join("")}</div>`;
    } else if (this.panel === "tech") {
      const available = TECHS.filter((tech) => tech.era === player?.era);
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">${escapeHtml(player?.era ?? "Ancient")} Era</p><h2>Technology</h2><span>Available: ${Math.floor(player?.research ?? 0)} RP · research three technologies to advance.</span></div><div class="tech-grid">${available.map((tech) => {
        const done = player?.techs.includes(tech.id);
        const reason = !done && (player?.research ?? 0) < tech.cost ? `Need ${Math.ceil(tech.cost - (player?.research ?? 0))} more RP.` : "";
        return `<button class="tech-card ${done ? "done" : ""} ${reason ? "unavailable" : ""}" data-tech="${tech.id}" ${done ? "disabled" : ""} ${reason ? `data-reason="${escapeHtml(reason)}"` : ""}><strong>${tech.name}</strong><small>${tech.description}</small><span>${done ? "Researched" : `${tech.cost} RP${reason ? ` · ${escapeHtml(reason)}` : ""}`}</span></button>`;
      }).join("")}</div>${this.simulation.config.devMode ? `<div class="dev-row"><button data-action="dev-resources">+ Resources</button><button data-action="dev-era">Advance era</button></div>` : ""}`;
    } else if (this.panel === "diplomacy") {
      const target = this.simulation.nations[this.simulation.selectedNation - 1];
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">Foreign affairs</p><h2>Diplomacy</h2><span>${target && target.id !== player?.id ? `Selected: ${escapeHtml(target.name)}` : "Select another full nation on the globe."}</span></div>${target && target.id !== player?.id && target.kind !== "tribe" ? `<div class="diplomacy-actions"><button data-diplomacy="trade" data-nation="${target.id}">Open trade</button><button data-diplomacy="alliance" data-nation="${target.id}">Offer alliance</button><button data-diplomacy="break" data-nation="${target.id}" class="danger-button">Break agreements</button></div>` : ""}`;
    } else if (this.panel === "strategic") {
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">Modern & Space eras</p><h2>Strategic command</h2><span>Missiles require a completed Silo. SAMs intercept automatically.</span></div><div class="weapon-list"><button data-missile="atomic"><i>△</i><div><strong>Atomic missile</strong><small>150 km blast · 90s fallout</small><span>6,000 ¤</span></div></button><button data-missile="hydrogen"><i>▲</i><div><strong>Hydrogen missile</strong><small>300 km blast · 150s fallout</small><span>12,000 ¤</span></div></button><button data-missile="mirv"><i>✣</i><div><strong>MIRV</strong><small>Five independent warheads</small><span>21,000 ¤</span></div></button></div><button class="mars-button" data-action="mars"><span>◉</span><div><strong>Begin Mars Base project</strong><small>Requires Mars Habitation · 300 seconds · 18,000 ¤</small></div></button>`;
    } else {
      panel.innerHTML = `${close}<div class="panel-header"><p class="eyebrow">Field guide</p><h2>Commanding your nation</h2></div><div class="guide-list"><article><b>01</b><div><strong>Select, then command</strong><p>Left-click to inspect any territory. Right-click neutral, tribal, or enemy land to attack with the force shown on the slider.</p></div></article><article><b>02</b><div><strong>Cross the oceans</strong><p>Right-click distant coastal land to send a fleet automatically, or choose Fleet first. Fleets launch from your nearest coastline or completed Port.</p></div></article><article><b>03</b><div><strong>Complete encirclements</strong><p>Surround one connected enemy pocket for 10 seconds to reduce its final defense to 10%. A working Port preserves coastal supply.</p></div></article><article><b>04</b><div><strong>Win Earth or Mars</strong><p>Control 70% of land or finish the five-minute Mars Base project.</p></div></article></div>`;
    }
    this.lastPanelRenderKey = this.panelRenderKey();
  }

  private panelRenderKey(): string {
    const player = this.simulation.nations[this.simulation.playerId - 1];
    return `${this.panel}:${player?.era}:${player?.techs.join(",")}:${this.simulation.selectedNation}:${this.simulation.buildings.length}`;
  }

  update(summary: GameSummary): void {
    if (summary.mode !== "menu" && this.root.querySelector("#setup-screen:not(.hidden)")) this.showGame();
    const player = summary.player;
    if (player) {
      this.text("hud-name", player.name);
      this.text("hud-era", `${player.era} Era · General L${player.generalLevel}`);
      this.text("hud-emblem", player.emblem);
      this.text("hud-pop", compact(player.population));
      this.text("hud-cap", `/ ${compact(player.maxPopulation)}`);
      this.text("hud-money", compact(player.money));
      this.text("hud-research", compact(player.research));
      this.text("hud-land", `${((player.land / Math.max(1, this.world.landCells.length)) * 100).toFixed(1)}%`);
    }
    const spawn = this.root.querySelector<HTMLElement>("#spawn-banner")!;
    spawn.classList.toggle("hidden", summary.mode !== "spawn");
    if (summary.spawnSeconds !== undefined) this.text("spawn-time", summary.spawnSeconds.toFixed(1));
    const key = `${Math.floor(summary.tick / 2)}:${summary.selectedCell}:${summary.events.at(-1)?.id ?? 0}`;
    if (key !== this.lastRenderKey) {
      this.lastRenderKey = key;
      this.renderInspector(summary);
      this.renderEvents(summary);
      this.renderTutorial(summary);
    }
    if (this.panel && this.panelRenderKey() !== this.lastPanelRenderKey) this.renderPanel();
    const end = this.root.querySelector<HTMLElement>("#end-screen")!;
    end.classList.toggle("hidden", summary.mode !== "victory" && summary.mode !== "defeat");
    if (summary.mode === "victory" || summary.mode === "defeat") {
      const winner = summary.nations.find((nation) => nation.id === summary.winner);
      this.text("end-title", summary.mode === "victory" ? "Your nation prevails" : "The age belongs to another");
      this.text("end-copy", winner ? `${winner.name} won the match.` : "Your nation was eliminated.");
    }
  }

  private renderInspector(summary: GameSummary): void {
    const inspector = this.root.querySelector<HTMLElement>("#inspector")!;
    const cell = summary.selectedCell;
    if (cell < 0) {
      inspector.innerHTML = `<p class="eyebrow">World map</p><h3>Select a territory</h3><small>Left-click to inspect. Right-click hostile or neutral land to send the selected force.</small>`;
      return;
    }
    const terrain = TERRAIN_INFO[this.world.terrain[cell] as TerrainKind];
    const ownerId = this.simulation.owner[cell];
    const owner = summary.nations[ownerId - 1];
    const buildings = summary.buildings.filter((building) => building.cell === cell);
    const encirclement = summary.encirclements.find((status) => status.cells.includes(cell));
    const fallout = this.simulation.falloutUntil[cell] > summary.tick;
    inspector.innerHTML = `<div class="inspector-heading"><span class="owner-dot" style="--owner:${owner?.color ?? "#6c8090"}"></span><div><p class="eyebrow">${fallout ? "Fallout zone" : terrain.name}</p><h3>${owner ? escapeHtml(owner.name) : "Unclaimed territory"}</h3></div></div>
      <div class="inspector-stats"><span><small>Attack loss</small><b>${terrain.attackLoss}×</b></span><span><small>Era</small><b>${owner?.era ?? "—"}</b></span><span><small>Land</small><b>${owner ? owner.land : "—"}</b></span></div>
      ${owner?.kind === "tribe" ? `<div class="status tribal">Tribal territory · early-era AI</div>` : ""}
      ${encirclement ? `<div class="status ${encirclement.state}">${encirclement.state === "active" ? "ENCIRCLED · DEFENSE 10%" : `Supply failing · ${Math.max(0, (encirclement.activationTick - summary.tick) / 10).toFixed(1)}s`}</div>` : ""}
      ${fallout ? `<div class="status fallout">Unclaimable for ${Math.ceil((this.simulation.falloutUntil[cell] - summary.tick) / 10)}s</div>` : ""}
      ${terrain.name === "Ocean" ? `<div class="status ocean">Water cannot be claimed · use Fleet to land on a distant coast</div>` : ""}
      ${buildings.map((building) => `<div class="building-line"><span>${BUILDINGS[building.type].icon}</span><div><strong>${BUILDINGS[building.type].name}</strong><small>${building.state}${building.state === "constructing" ? ` · ${Math.floor((building.progress / building.buildTicks) * 100)}%` : ""}</small></div>${building.state === "damaged" && building.owner === summary.playerId ? `<button data-action="repair" data-building-id="${building.id}">Repair</button>` : ""}</div>`).join("")}
      ${summary.attacks.some((attack) => attack.attacker === summary.playerId) ? `<button class="stop-button" data-action="stop-attacks">Stop all attack fronts</button>` : ""}
      ${owner?.capital !== undefined && owner.capital >= 0 ? `<button class="focus-button" data-action="focus" data-cell="${owner.capital}">Focus Capital Building</button>` : ""}`;
  }

  private renderEvents(summary: GameSummary): void {
    const feed = this.root.querySelector<HTMLElement>("#event-feed")!;
    feed.innerHTML = summary.events.slice(-5).reverse().map((event) => `<div class="event ${event.tone}"><i></i><span>${escapeHtml(event.message)}</span><small>${Math.floor(event.tick / 10)}s</small></div>`).join("");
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
          ? ["Choose a technology", "Open Tech and research a technology. Three discoveries advance your era."]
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
