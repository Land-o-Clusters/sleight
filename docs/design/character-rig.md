# Character rig v1 · stable drawing contract

One UTF-8 JSON file per built-in at `plugins/sleight/characters/rigs/<id>.json`. Keep the old pack, manifest and sheets untouched. Only data goes here. Report the reviewed file SHA-256 to integration. After collecting the reviewed files, integration runs `node scripts/character-rig-pins.mjs` and checks the sorted digests in `plugins/sleight/characters/rigs/pins.json` against those receipts. The Mac client and host share this manifest. A registered rig skips strip generation unless the host rejects it. Check `cursor status` and the character trace for a rejection reason. The existing strip path remains available on explicitly supplied stage frames. The unpinned Tab proof is a test fixture only.

## Minimal drawing example

```json
{
  "version": 1, "id": "example", "filter": "linear",
  "drawings": {
    "shell": [["#8896B0","#252535",4,"M 45 112 Q 96 60 147 112 L 147 184 L 45 184 Z"]],
    "shine": [["#FFFFFF","-",0,"E 86 120 9 12"]]
  },
  "parts": [
    {"id":"body","pivot":[96,186],"drawing":"shell"},
    {"id":"eye","parent":"body","pivot":[86,120],"drawing":"shine"}
  ],
  "poses": {
    "rest": {},
    "blink": {"body":[0,0,0,1.02,0.98],"eye":[0,0,0,1,0.1]}
  },
  "clips": {
    "stage-stand":{"anchor":[96,186],"frames":["rest","blink"],"ms":[700,100],"loop":true}
  }
}
```

This illustrates syntax. Ship all 21 stage clips below. The host scales logical coordinates to the actual backing pixels for Small, Medium and Stage. No size copies. Origin top left, x right, y down. Default clip cell [192,208], default anchor [96,186] for planted feet. A clip can set `"cell":[320,208],"anchor":[160,141]` for wide lie, reach, peek and sleep. Use [96,150] for seated hips, [96,73] for hang/grip (adjust to the art), [96,186] for stand/run and regular reactions. Keep anchor and cell stable across a family. Maintain at least 2 units of transparent margin around all ink including strokes in every pose. All non-stage clips use [192,208]. The pose names are local to the pack.

## Grammar

* `filter` is linear or nearest (Bit, antialiasing off). Up to 512 KiB per file. Use plain ASCII identifiers with letters, digits, underscore and hyphen.
* `drawings` maps names to ordered lists of shapes. Shape = [fill,stroke,width,path]. Paint is "#RRGGBB" or "#RRGGBBAA" or "-" for none. Width 0 disables the stroke even with a stroke colour. Positive widths through 32 give round joins and caps. Nonzero fill, stroke centered. Path is space-separated tokens, absolute only, repeat each command explicitly, no commas or glued numbers. M x y, L x y, Q cx cy x y, C c1x c1y c2x c2y x y, Z close, E centerX centerY radiusX radiusY. Multiple subpaths OK. Use at most 4096 shapes total. Coordinates within ±2048.
* `parts` is back to front, up to 96. Each has a unique id, pivot [x,y], drawing name and optional parent id (must precede it). All coordinates and pivots share the rest canvas. Use "-" as a drawing for an empty transform group. Suggested parts include root, tail, far limbs, body, near limbs, ears, head, eyes, pupils, mouth, props. Adapt freely. Use open contour joins at roots, alternate drawings for bending and foreshortening.
* `poses` maps a name to overrides by part id. Missing parts use their rest drawing and identity transform. Each override is [dx,dy,clockwiseDegrees,scaleX,scaleY] optionally followed by a sixth string replacing that part's drawing for this pose ("-" hides just its drawing). Scale about pivot, rotate there, then translate in parent coordinates. Parent transforms apply to all children. No inheritance between poses. Negative scale mirrors. Use nonzero scales up to 8 in magnitude. Up to 512 poses.
* `clips` maps state to {frames,ms,loop,cell?,anchor?}. Frames = array of 1–8 pose names, ms = equally long array of integer holds 40–2000 ms, total ≤8000. loop boolean. First key is the Reduced Motion still. Existing host owns travel stretch, parking and interruptions. Tap 4 distinct keys (load/contact/overshoot/recover), catch or leap 6 (look/coil/extend/tuck/catch/absorb), run 8 opposing contacts, turn 4, tuck 3. Give idle breathing, blink and secondary motion. No autonomous timer.
* Required stage states use the prefix `stage-` followed by lie, lie-reach, lie-peek, sleep, sit, sit-notes, think, wait, cheer, hang, hang-peek, climb, stand, point, carry, wince, handoff, paused, leap, run, startle.
* Optional small trail/perch clip overrides include idle, move, aim, click, double-click, right-click, type, key, scroll-up, scroll-down, drag-grab, drag-carry, drag-drop, waiting-approval, error, success, thinking, handoff, working, running-left, running-right, perch, perch-peek, perch-hop, perch-point-left, perch-point-right, sleep, high-five, perch-wait, startle, jumping, paused. Author facing right by default. The host retains existing flips. Never use a wide clip for these.

## Verification

Use `node bench/hand/character-rig.mjs --fixture plugins/sleight/characters/rigs/<id>.json --output <new-directory>` through the test slot. The parent directory must exist. Each state gets Small, Medium and Stage PNG strips on light and dark backgrounds at 2× backing resolution for 92, 184 and 315 pt rungs. The offline test host runs the same parser and drawing code as production. A fixture bypasses package selection only. Check that `clipped` is empty, that contacts stay planted, and that the distinct pose counts match intent. `--sheet` adds an overview in a new private temp folder. Remove the overview after inspection.

Without a fixture the harness sends the real Mabel character frame through the host. `--compare` also measures a fresh raster bank built with the existing worker and read through the same native host. The first timing starts at native frame parsing. The cold-clip probe times the main thread separately for submission and attachment on a detached layer. It evicts cached keys before each run, hanging thought and wide peek at 315 and 560 pt. Each new plan invalidates the previous callback. A hidden plan discards its frames, and parking retains only the final still. When a track fails to draw, the character stays visible using the idle poster. The per-frame comparison includes a draw into a common bitmap. Raster uses a crop proxy for the texture rectangle. The production compositor consumes those rectangles on its own, so this comparison cannot measure WindowServer or replace a live cost run.

### Hanging grip line

Use the existing clip `anchor` for `stage-hang`, `stage-hang-peek` and every optional `stage-hang-*` action. Set it explicitly in each clip. Its y coordinate is the grip line, measured down from the top of the logical cell. Its x coordinate is the horizontal reference between the hands. Use the same cell and anchor for the entire hanging family within one character. The standard example is `"anchor":[96,73]`. Choose the line that fits that character's art. Mabel uses `"anchor":[96,51]` throughout. Do not move hands to the cell top.

Draw the weight-bearing contact of the hand, paw or equivalent on that line, including the first key and the parked pose. Keep at least one contact there while the free hand moves. The highest ink can extend above the line. For alternating typing, land the next hand by the key where the other lifts.

The renderer returns this point as `SpriteStagePose.anchor` and reports it in the selected art's trace `anchor`. The contact in screen points is `box.minY + anchor.y * (box.height / cell.height)`. To align it with the window top, solve for `box.minY` before testing the candidate. Use the actual drawn height at the current size. Backing pixels do not enter this calculation. Placement and clipping belong to the host.

### Optional hanging actions

The v1 engine recognizes extra clips named `stage-hang-look`, `stage-hang-tap`, `stage-hang-type`, `stage-hang-write`, `stage-hang-wait`, `stage-hang-think` and `stage-hang-wince`. Match the regular `stage-hang` cell and anchor. Keep at least one paw on the grip line when the other bats, kneads or writes. Use a distinct request signal in the waiting still. A type event with a setValue detail selects write. Without these optional clips the normal seat vocabulary still applies.

Optional `stage-hang-done` acknowledges a call while handback keeps the paw offer. Add `stage-hang-look-down` and `stage-hang-look-right` alongside the leftward look to follow the target from the approved seat. Their cells and anchors must match the look clip. A clip may declare `"props":["prop"]` naming its prop parts. During a change of clips the renderer fades those parts on the same contents track for up to 180 ms, carrying the fade across body changes and preserving the outgoing drawing order. It leaves body keys and timing intact and skips the fade under Reduced Motion. Put the parked reading of each loop on its first key.
