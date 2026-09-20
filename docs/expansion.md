# Expansion-rate reference

The rate mathematics were checked on 2026-09-20 against OpenFront commit
`bb8af015b515b3b717bd4d901074c5f4c16641cb`:

- [Rate configuration](https://github.com/openfrontio/OpenFrontIO/blob/bb8af015b515b3b717bd4d901074c5f4c16641cb/src/core/configuration/Config.ts)
- [100 ms conquest budget](https://github.com/openfrontio/OpenFrontIO/blob/bb8af015b515b3b717bd4d901074c5f4c16641cb/src/core/execution/AttackExecution.ts)
- [Numeric rate fixtures](https://github.com/openfrontio/OpenFrontIO/blob/bb8af015b515b3b717bd4d901074c5f4c16641cb/tests/__snapshots__/AttackLogicGolden.test.ts.snap)

Global Nations independently expresses the expansion equations in
`src/game/expansion.ts`. No OpenFront source files, artwork, or interface assets
are bundled. The reference is pinned: later upstream changes do not silently
alter a running game.

## Matched behavior

Each attack receives one budget unit every 100 ms. It captures while a positive
budget remains, subtracting the calculated cell cost each time. The final cell
may exhaust the budget; excess cost does not carry into the next tick. Front
width receives seeded jitter of 0–4 cells, once per tick. Terrain cost is 16.5
for plains, 20 for highland, and 25 for mountain. Neutral cost is clamped to
5–100 before division by twice the front width. Enemy cost uses the committed
force versus the defender's reserve, the same 0.82–7.5 ratio curve, the second
20× ramp, 8.55 divisor, and 300,000-cell territory curves. Fortresses use the
reference threefold speed cost. Fallout uses the reference rate modifier.

## Deliberately preserved Global Nations rules

- Grassland maps to plains, desert (and dormant forest/tundra data) to highland,
  and mountain/snow to mountain for rate only. Existing casualty modifiers,
  including snow, 20× fallout losses and encirclement, remain separate.
- Normal territorial attacks do not deduct population from the defender.
- Each clicked front keeps its own population and local connected wave. Unlike
  OpenFront, same-target attacks are not merged and opposing orders do not
  automatically cancel; the existing Defend order remains explicit.
- Frontiers are breadth-first, not a copy of the upstream randomized heap.
  Captured cells are enqueued locally; no global search is performed per cell.
- Our Earth cells represent different geographic areas from OpenFront's maps.
  Matching numerical cell-rate rules is not a claim of identical kilometers
  per second, identical battle outcomes, or an identical whole-game replay.
- No automatic last-100-cells surrender is introduced.

The queued frontier is saved and hashed. Completed/allied fronts return
surviving forces. Rendering uses capped reusable advance markers and the
existing reciprocal-color battle mask; none of those visuals affect outcomes.

## Controls

Left-click inspects. Right-click opens a command menu, including at riverbanks.
Attack/Fleet buttons and keys 1/2 arm the same one-shot targeting mode; the next
left or right click issues that order. Invalid targets keep the order armed.
Escape clears targeting, ship selection, menus and panels. Globe drags never
issue commands. Selected Warships accept either click for water movement.
