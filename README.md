# Global Nations

Global Nations is an original real-time globe strategy prototype built with TypeScript, Vite, and Three.js. It implements the first playable vertical slice of the development plan: deterministic 10 Hz simulation, nation and tribe expansion, terrain warfare, component-based encirclement, construction, Wonders, AI, technology, diplomacy, strategic missiles, SAM interception, fallout, saves, and both territorial and Mars victories.

**Play the latest public build:** [global-nations-game.msboe651999.chatgpt.site](https://global-nations-game.msboe651999.chatgpt.site/)

## Run locally

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. Choose a preset and whether to enable the pre-match Guide, deploy, select or accept a Capital, then confirm the spawn. The Guide option is intentionally absent from the live-match action dock. Drag to rotate the globe and use the wheel to zoom. Left-click to inspect or select; right-click land to open its command menu for attacks, continuous all-front campaigns, fleets, alliances, betrayal, and trade. All-front orders work against nations, tribes, and connected open land, and keep finding new border cells until the committed force is defeated or the connected target region is taken. The bottom Attack Force slider commits 1–99% of the nation's currently available population while retaining a minimum reserve of 10. An incoming attack can be selected on the globe or in Active Threats and met with `Defend`; this assigns terrain-neutral defensive strength without spending defender population and cancels attacking population one-for-one. Conventional combat losses come only from the attacking force. A living nation retains at least 10 population through spending and passive damage, but a nation eliminated by territorial attack reaches zero. Ocean and major-river channel cells can be inspected but never owned. Land forces cannot cross a major river; right-click a bank and use River Fleet to cross or travel along its named route. Choose a structure and then left-click empty owned land to build it. Each ordinary structure type has a limit of 50; completed structures can be upgraded to level 100 for the same per-level base cost, and their effects scale linearly. Completed Ports can also commission Warships and automatically operate negotiated trade routes.

The upper-right World Ranking panel expands to every nation and sorts by land, current Treasury, or lifetime Research. Clicking a row focuses that nation's Capital. The bottom shortcut strip supports `1` Attack, `2` Transport, `3` Build, `4` Research, `5` Nuke, `6` Retreat All, and `Space` terrain view. Space switches between the satellite presentation with faint nation ownership and a clear artistic terrain-type map with ownership hidden. Click your nation name to focus your Capital and press `F` for fullscreen.

Testing controls are disabled by default. Enabling them exposes a resource shortcut for automated late-game testing, but Era advancement still follows the research and timed-upgrade rules in the player interface.

## Verification

```bash
npm test
npm run build
npm run test:e2e
npm run test:interactions
npm run test:scale
npm run test:performance
npm run test:public
```

The browser tests expect Google Chrome at its standard macOS application path. `test:e2e` covers the pre-match-only Guide option, construction and research through the real UI, slow-pointer building upgrades and repairs, exact attack focus, selectable incoming fronts, non-casualty Defense, era progression, Port Warship commissioning, Missile Silo and SAM construction, a nuclear flight and impact, successful interception, fallout, save/load, text-state output, and browser console errors. `test:interactions` exercises the leaderboard and all three sort modes, Capital focus, keyboard attacks, continuous all-front commands on both rivals and open land, small-island ownership coverage, deep-region land orders, current-Era-only research visibility, 1–99% reserved forces, moving front labels, filtered communication notifications, both globe view modes, immutable water, ocean Fleet transit/retreat, named river inspection, and River Fleet routing. `test:scale` creates 100 full nations plus 200 tribes and checks 100 simulation ticks against the 100 ms tick budget. `test:performance` runs the same grand-scale world for two accelerated minutes and rejects renderer-resource growth, excessive draw calls or labels, oversized saves, autosave pauses, console errors, and simulation-budget regressions.

## Current scope

This repository is a playable vertical slice, not the finished public multiplayer game. The globe combines a lightweight 960×480 deterministic ownership grid with a 3072×1536 Natural Earth visual terrain/elevation layer, a displaced 384×192 laptop mesh or 512×256 higher-capability mesh, a 1920×960 linearly filtered ownership overlay, animated GPU water, and a lightweight moving cloud layer. Its default presentation uses an optimized 4096×2048 NASA Blue Marble satellite mosaic; the separate 2048×1024 terrain-mode texture uses clear art-directed grassland, desert, mountain, snow, ocean, and river colors. Twenty-three named major river systems interrupt land topology while retaining narrow high-resolution visual centerlines. Narrow land silhouettes are preserved during ownership downsampling so playable small islands keep complete nation overlays without making water claimable. Elevation remains packed into the generated terrain texture for displacement and lighting. Active land biomes are grassland, desert, mountain, and snow/ice. Forest enum and balance data remain dormant for a future reintroduction; Forest and Tundra generation are disabled.

Combat remains responsive at 10 Hz while rendering automatically uses a 24 FPS, 1.25×-pixel laptop profile or a 30 FPS, 1.5× higher-capability profile. Buildings, ships, missiles, and routes use fixed reusable GPU batches instead of allocating scene objects during play; labels are visibility-filtered and capped. AI planning, economy, connectivity work, and compact network-ready state broadcasts use a one-second strategic heartbeat. Ownership is tracked as dirty cell deltas in a reusable GPU buffer, the globe overlay uploads only when map state changes, and clients can interpolate the small attack, fleet, and missile endpoint lists instead of receiving full-world snapshots. Inactive command/projectile history is pruned after 30 seconds. Idle-scheduled version-3 saves compress territory runs and active fallout while retaining version-2 load compatibility. The production authoritative room service, binary transport, Web Worker split, moderation backend, and public multiplayer load testing remain later milestones.

The project intentionally uses original visual design, UI, rules expression, and code. OpenFront and Civilization are treated only as high-level genre references.

Satellite base imagery: NASA/Goddard Space Flight Center Scientific Visualization Studio, using Blue Marble Next Generation data courtesy of Reto Stockli (NASA/GSFC) and NASA Earth Observatory.
