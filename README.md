# Global Nations

Global Nations is an original real-time globe strategy prototype built with TypeScript, Vite, and Three.js. It implements the first playable vertical slice of the development plan: deterministic 10 Hz simulation, nation and tribe expansion, terrain warfare, component-based encirclement, construction, Wonders, AI, technology, diplomacy, strategic missiles, SAM interception, fallout, saves, and both territorial and Mars victories.

**Play the latest public build:** [global-nations-game.msboe651999.chatgpt.site](https://global-nations-game.msboe651999.chatgpt.site/)

## Run locally

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. Choose a preset, deploy, select or accept a Capital, then confirm the spawn. Drag to rotate the globe and use the wheel to zoom. Left-click to inspect or select; right-click land to open its radial command menu for attacks, fleets, alliances, betrayal, and trade. The bottom Attack Force slider commits 1–99% of the nation's currently available population to an independent front. Ocean cells can be inspected but never owned. Choose a structure and then left-click empty owned land to build it. Completed Ports can commission Warships and automatically operate negotiated trade routes. Click your nation name to focus your Capital, press `Space` to toggle ownership shaders, and press `F` for fullscreen.

Testing controls are disabled by default. Enabling them exposes a resource shortcut for automated late-game testing, but Era advancement still follows the research and timed-upgrade rules in the player interface.

## Verification

```bash
npm test
npm run build
npm run test:e2e
npm run test:interactions
npm run test:scale
npm run test:public
```

The browser tests expect Google Chrome at its standard macOS application path. `test:e2e` covers setup, construction and research through the real UI, era progression, Port Warship commissioning, Missile Silo and SAM construction, a nuclear flight and impact, successful interception, fallout, save/load, text-state output, and browser console errors. `test:interactions` exercises deep-region land orders resolving to reachable borders, current-Era-only research visibility, 1–99% reserved attack forces, moving front labels, filtered communication notifications, shader toggling, immutable water, Capital focus, Fleet transit, and Fleet retreat. `test:scale` creates 100 full nations plus 200 tribes and checks 100 simulation ticks against the 100 ms tick budget.

## Current scope

This repository is a playable vertical slice, not the finished public multiplayer game. The globe combines a lightweight 960×480 deterministic ownership grid with a 2880×1440 Natural Earth 50m visual terrain/elevation layer, a displaced 512×256 sphere mesh, animated GPU water, and a lightweight moving cloud layer. Active land biomes are varied grassland, yellow desert, expanded stylized mountain systems with snowy peaks, and snow/ice. Forest enum and balance data remain dormant for a future reintroduction; Forest and Tundra generation are disabled.

Combat remains responsive at 10 Hz, while AI planning, economy, connectivity work, and compact network-ready state broadcasts use a one-second strategic heartbeat. Ownership is tracked as dirty cell deltas, the globe overlay uploads only when map state changes, and clients can interpolate the small attack, fleet, and missile endpoint lists instead of receiving full-world snapshots. The production authoritative room service, binary transport, Web Worker split, moderation backend, and public multiplayer load testing remain later milestones.

The project intentionally uses original visual design, UI, rules expression, and code. OpenFront and Civilization are treated only as high-level genre references.
