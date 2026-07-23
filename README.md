# Global Nations

Global Nations is an original real-time globe strategy prototype built with TypeScript, Vite, and Three.js. It implements the first playable vertical slice of the development plan: deterministic 10 Hz simulation, nation and tribe expansion, terrain warfare, component-based encirclement, construction, Wonders, AI, technology, diplomacy, strategic missiles, SAM interception, fallout, saves, and both territorial and Mars victories.

**Play the latest public build:** [biggyfries.github.io/Global-Nations](https://biggyfries.github.io/Global-Nations/)

## Run locally

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. Choose a preset, deploy, select or accept a Capital, then confirm the spawn. Drag to rotate the globe and use the wheel to zoom. Click non-owned land to attack immediately, adjust the bottom Attack Force slider from 1–99% to choose the committed population, or choose Fleet and click a distant coast to launch a naval landing. Ocean cells can be inspected but never owned. Use the left action dock for construction, technology, diplomacy, strategic weapons, and the guide. Press `F` for fullscreen.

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

The browser tests expect Google Chrome at its standard macOS application path. `test:e2e` covers setup, construction, era progression, Missile Silo and SAM construction, a nuclear flight and impact, a successful SAM interception, fallout, build UI, save/load, text-state output, and browser console errors. `test:interactions` exercises the Attack Force slider, canvas click-to-attack, immutable water, Capital focus, Fleet transit, and beachhead resolution. `test:scale` creates 100 full nations plus 200 tribes and checks 100 simulation ticks against the 100 ms tick budget.

## Current scope

This repository is a playable vertical slice, not the finished public multiplayer game. The globe combines a lightweight 360×180 deterministic ownership grid with a 1440×720 Natural Earth 50m visual terrain/elevation layer, a displaced 384×192 sphere mesh, and animated GPU water shading. The current land biomes are grassland, desert, forest, tundra, mountain, and snow/ice. The architecture keeps world topology behind shared interfaces, but the production six-face 1024×1024 equal-area cube-sphere, authoritative network room service, binary protocol, Web Worker transport, source-data map pipeline, moderation backend, and public deployment remain later milestones.

The project intentionally uses original visual design, UI, rules expression, and code. OpenFront and Civilization are treated only as high-level genre references.
