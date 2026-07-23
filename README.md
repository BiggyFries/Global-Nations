# Global Nations

Global Nations is an original real-time globe strategy prototype built with TypeScript, Vite, and Three.js. It implements the first playable vertical slice of the development plan: deterministic 10 Hz simulation, nation and tribe expansion, terrain warfare, component-based encirclement, construction, Wonders, AI, technology, diplomacy, strategic missiles, SAM interception, fallout, saves, and both territorial and Mars victories.

**Play the latest public build:** [biggyfries.github.io/Global-Nations](https://biggyfries.github.io/Global-Nations/)

## Run locally

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. Choose a preset, deploy, select or accept a Capital, then confirm the spawn. Drag to rotate the globe and use the wheel to zoom. Left-click to inspect or select; right-click land to open its radial command menu for attacks, fleets, alliances, betrayal, and trade. The bottom Attack Force slider commits 1–99% of the nation's currently available population to an independent front. Ocean cells can be inspected but never owned. Choose a structure and then left-click empty owned land to build it. Completed Ports can commission Warships and automatically operate negotiated trade routes. Click your nation name to focus your Capital, press `Space` to toggle ownership shaders, and press `F` for fullscreen.

Developer mode on the setup screen exposes resource and era shortcuts for quickly testing late-game systems.

## Verification

```bash
npm test
npm run build
npm run test:e2e
npm run test:interactions
npm run test:scale
npm run test:public
```

The browser tests expect Google Chrome at its standard macOS application path. `test:e2e` covers setup, construction and research through the real UI, era progression, Port Warship commissioning, Missile Silo and SAM construction, a nuclear flight and impact, successful interception, fallout, save/load, text-state output, and browser console errors. `test:interactions` exercises left-selection/right-click radial commands, 1–99% reserved attack forces, moving independent front labels, shader toggling, immutable water, expanded zoom limits, Capital focus, Fleet transit, and Fleet retreat. `test:scale` creates 100 full nations plus 200 tribes and checks 100 simulation ticks against the 100 ms tick budget.

## Current scope

This repository is a playable vertical slice, not the finished public multiplayer game. The globe combines a lightweight 960×480 deterministic ownership grid with a 2880×1440 Natural Earth 50m visual terrain/elevation layer, a displaced 768×384 sphere mesh, animated GPU water, and a lightweight moving cloud layer. Active land biomes are grassland, yellow desert, mountain, and snow/ice. Forest enum, balance, and climate-bias data remain in the code for a future reintroduction; Forest and Tundra generation are disabled in this pass. The architecture keeps world topology behind shared interfaces, but the production six-face 1024×1024 equal-area cube-sphere, authoritative network room service, binary protocol, Web Worker transport, source-data map pipeline, moderation backend, and public load testing remain later milestones.

The project intentionally uses original visual design, UI, rules expression, and code. OpenFront and Civilization are treated only as high-level genre references.
