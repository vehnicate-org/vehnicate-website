# Vehnicate driving game: architecture assessment and 3D migration plan

Written after reading the current code (Phase 1 of the brief). All 8 steps are done (see their status sections below).

## 1. How the game works today

| Area | Where | How it works |
|---|---|---|
| Rendering | `HomeDrivingRender.js` (5,282 lines) | A hand-written software 3D renderer on a **Canvas 2D** context (`getContext('2d')` in `HomeDrivingGame.jsx`). It projects world points itself (`makeCamera` / `project`), paints back to front (painter's algorithm), and generates its own procedural textures. There is no WebGL, no depth buffer, no real shadows and no PBR. This is the main reason it looks stylised. |
| World and roads | `HomeDrivingWorld.js`, class `DrivingWorld` (3,838 lines) | OpenStreetMap data is fetched per 600 m tile (`TILE_SIZE`) from Overpass, with the OSM API XML as a fallback. Ways become `road` objects (`pts`, `segs`, `half` width, lanes, `oneway`, `layer`/bridge, priority). Geometry is stored in spatial grids (`world.grid.road`, `dash`, `marking`, `building`, `tree`, `lamp`, `signal`, `deck`, `fill`, `toll`, …). Coordinates are local metres: x = east, z = north (`toWorld` / `toLatLon`). Other files add detail: buildings, flyover decks, signals, tolls (`driveTolls.js`), city data (`chennaiCity.js`) and Mapillary map features (`driveMapillary.js`). |
| Coverage (what is playable) | `driveCoverage.js` plus `world.inCoverage` / `world.reachable` | The Supabase RPC `game_coverage` reads `matched_gps_data`: deduplicated GPS points per tile. Until that RPC is deployed it falls back to `imu_events.osm_way_id`, `hexagons.osm_way_id` and the H3 cells (res 9) of `hexagons`. Only tiles in coverage load. Points outside are flagged `pt.out`, and roads users haven't driven get `road.driven = false`. Traffic (`inGame` / `segIn`) and the player stop at that edge. Road defects (potholes and speed breakers) come from `hexagons` rows with confidence > 0. The coverage is cached in localStorage for 6 hours. |
| Player car | `HomeDrivingGame.jsx` frame loop | Custom arcade physics on the `car` object (speed, heading, steering, pitch/roll/heave, bumps, air). Collisions use `world.collideCircle` against grid items. |
| Traffic | `HomeDrivingTraffic.js` | Agents on the road graph (`nodeRoads`), with lane offsets, car following (`gapAhead`), signals, tolls, horns, pedestrians and vehicle types (car, bike, auto, bus, truck…). |
| Camera | `HomeDrivingRender.js` `makeCamera`; story shots in the game loop | The default is the cockpit view at eye height 1.25 m. Story shots use scripted drone and other cameras (`shot.cockpit`, etc.). **There is no third-person chase camera today.** |
| Story | `driveStory.js`, `storyTraffic.js`, `HomeDrivingEllar.jsx` | The **Ellar Universe** voiceover (`/audio/ellar-story.mp3`, 104.8 s): timed captions and cards, filmed with the game's own drone, defect-map and traffic shots. |
| Audio | `driveAudio.js`, `driveTalk.js` | Web Audio engine, horns, ambience and original music. Dialogue uses speech synthesis and respects mute. |
| Economy / HUD | `driveEconomy.js`, `HomeDrivingEllar.jsx`, CSS | Gold coins, Ellars, needs, shops, minimap (Leaflet), route guide (`driveRoute.js`). |
| Website integration | `pages/Home.jsx` imports `HomeDrivingGame` | The game is embedded in the **home page**; there is no `/game` route yet. It shares `utils/supabase` and `utils/cityCoverage`. |

External services: Supabase (RPC `game_coverage`; tables `matched_gps_data`, `imu_events`, `hexagons`); Overpass and the OSM API; Mapillary Graph API (`map_features`); CARTO/OSM tiles for the minimap.

## 2. What the 3D migration changes, and what it must not touch

**Stays as it is** (renderer-independent, already separate from drawing):
- `driveCoverage.js` and every coverage check (`inCoverage`, `reachable`, `pt.out`, `driven`)
- the OSM tile loading and road model in `DrivingWorld` (positions, widths, graph, decks, tolls)
- the car physics and controls, traffic, economy, route guide, audio and story timing

**Gets replaced:** only the drawing. A new Three.js renderer reads the same `world.grid.*` data and the same car, traffic and story state that `HomeDrivingRender.js` reads today. The world builds meshes from what it already has; it never adds roads. Because both renderers can read the same state, the old canvas renderer can stay available as a fallback (for low-end devices) during the migration.

## 3. Proposed architecture

```
src/game/                      <- self-contained game package
  engine/   (world, coverage, traffic, physics: moved here unchanged from sections/)
  render3d/ (Three.js scene: roads, buildings, vehicles, lighting, post-processing, cameras)
  ui/       (HUD, Ellar overlays, story captions; CSS scoped under .vg-root)
  assets/   (GLB models, HDRI, textures, audio manifest)
  GameApp.jsx               <- the single entry; props: { adapters: { supabase, auth, onExit } }
src/pages/Game.jsx          <- the /game route, wraps GameApp with the website's adapters
game.html + vite config     <- a second entry so the same GameApp can deploy alone (game.vehnicate.com)
```

### Step 1 status: done

As built:

- `src/game/core/`: all game files, moved unchanged from `src/components/sections/` (`EllarOrbit.jsx` stayed there because the website uses it).
- `src/game/adapters.js`: the host interface (`supabase`, `fetchCityCoverage`, `getEventColor`, optional `onExit`). The engine no longer imports anything from the website.
- `src/game/GameApp.jsx`: the single entry. `fullPage` fills the window.
- `src/game/game.css`: page frame, scoped under `.vg-root`.
- `src/gameHost/websiteAdapters.js`: the website's adapters, used by all three hosts.
- Hosts:
  - home page section (`pages/Home.jsx`)
  - `/game` route (`pages/Game.jsx`): outside the site layout, no intro splash
  - standalone page `game-standalone.html` (dev: `/game-standalone.html`); `npm run build:game` builds it to `dist-game/` with it as `index.html`

The standalone file isn't called `game.html` because Vite's dev server would then answer `/game` with it, shadowing the website route.

### Step 2 status: done

As built:

- `src/game/render3d/GroundLayer.js`: a vanilla Three.js (WebGL) layer drawn on its own canvas behind the 2D canvas. Everything it draws comes from the existing grids, never anything new:
  - the earth
  - the sea (from `grid.coast`)
  - areas (`grid.area`: grass, water, plain ground)
  - footpaths and medians (road `curb`)
  - carriageways (road `half`)
  - toll plaza surfaces, dashes and markings
- Materials: `MeshStandardMaterial` with CC0 Poly Haven textures (colour, normal and roughness maps) in `public/game/textures/`:
  - asphalt
  - interlocking pavers
  - dirt
  - grass
- Chunks: the world is built in 192 m chunks around the camera, with a 5 ms budget per frame. When new tiles load, only chunks whose source data changed are rebuilt (`world.revision` plus a per-chunk signature).
- Camera and look:
  - The projection reproduces the 2D renderer's camera exactly (focal length, horizon shift for pitch, roll), so 2D objects line up on the 3D ground.
  - Fog and light come from the same `computeLight` clock.
- The 2D renderer, in `under3d` mode, skips the ground, sea and areas and still draws everything else: road details, buildings, vehicles, people, the coverage glass, the cockpit and the story. Interiors and mirrors stay fully 2D.
- Fallbacks:
  - If WebGL is unavailable or the context is lost, the full 2D renderer is used automatically.
  - `?renderer=2d` forces the 2D renderer.
- Cost: about 25 draw calls and about 8k triangles. A chunk build takes about 2 ms on average (about 6 ms at most); an idle frame costs about 0.4 ms.
- Story check: the story's drone and traffic shots render on the 3D ground.
  - Testing turned up a story overlay bug: the fade's ref and its state started out of step, so a story started mid-cut could stay black.
  - Fixed: both are now reset when the story starts.

### Step 3 status: done

As built (all from the existing `world.grid.*` data, nothing invented):

- `src/game/render3d/StructureLayer.js`: 192 m chunks around the camera, rebuilt only when their source cells change.
  - **Buildings** from `b.faces` (the same footprints, heights, roof shapes and colours as the 2D renderer).
    - Walls use a facade shader: four Chennai bay styles (grilled windows, chajja sunshades, a balcony parapet, a ventilator), chosen per building. Plaster is tinted by the wall colour, with street dirt near the ground.
    - Windows light up at random after dark, as many as `LIGHT.windowLit` says.
    - Roofs are concrete; rooftop water tanks and stair rooms come from `roofTanks`.
  - **Shops** from `face.win.shop.units`:
    - lit open fronts with goods, glass fronts with mullions, or rolling shutters
    - the signboard with its name (by type), the "Ellars accepted" strip, and striped awnings
  - **Trees**: a trunk and leaf-card clumps, shaded as a rounded crown.
  - **Street lamps**: poles and arms; the heads glow at night.
  - **Flyover decks**: asphalt top, girder, crash walls (open where decks merge), lane paint, a jersey divider and pillars.
  - **Metro viaducts and piers.**
- `src/game/render3d/textures3d.js`: those textures are painted on canvas (facades, concrete, shutters, leaves, glow, a signboard text atlas).
- `src/game/render3d/Composite.js`: the 2D renderer still paints the sky, ground marks (wear, potholes, shadows, light pools), vehicles, people, signals, signs, barriers, walls, toll pieces and the coverage glass. These go into offscreen canvases that WebGL merges in this order:
  1. sky
  2. 3D ground
  3. ground marks
  4. 3D structures
  5. 2D objects, with `gl_FragDepth`. Each 2D object's on-screen box outline is filled with its distance in a depth canvas (log-encoded, a gradient along long things like walls), so 3D buildings hide what is behind them and nothing in front is lost.
- `HomeDrivingRender.js`: with the 3D layer on, `drawObjects` skips buildings, trees, decks, lamps and viaducts. The cockpit stays on the top canvas. The rear-view mirror and the `?renderer=2d` fallback still use the full 2D renderer.

Checked in the browser:
- **Day street:** facades, shops with readable boards, tanks, trees and lamps.
- **Night:** lit windows and shops, lamp glow.
- **Traffic:** in front of buildings, drawn correctly.
- **Occlusion:** a 2D object behind a building is hidden, and shows only when the depth test is turned off for the check.
- **Story:** the drone and traffic shots render.
- **Fallback:** `?renderer=2d` gives the full 2D picture.

Cost in the (throttled) preview pane, measured on one street:
- WebGL: about 40–100 draw calls, 13–60k triangles, about 4 ms GPU.
- 2D drawing: about 6 ms (sky, ground marks, objects, cockpit).
- Chunk builds: about 6 ms each, spread over frames.

Known limits, for later steps:
- 2D objects carry one depth (or a gradient) over their box outline, not true per-pixel depth. A far 2D object can show through a building inside a nearer object's outline. This goes away when vehicles become 3D (step 4).
- Shadows of buildings and trees are still the 2D ground shapes; real shadow maps come in step 5.
- Signals, signs, toll booths and canopies, barriers and compound walls are still 2D (composited with depth).

### Step 4 status: done

As built:

- `src/game/render3d/Vehicles3D.js`: every vehicle the traffic simulation runs, plus the story's own cast (the bus and the PLAYER car), is drawn in WebGL.
  - **Models are procedural, not GLB files.** Free, licence-clean GLBs of Indian vehicles (Splendor, Activa, autorickshaw, MTC bus, Tata lorry, Wagon R, Dzire, Creta...) could not be found in one consistent style. Each 3D model is built at load from the game's existing `VEHICLE_MODELS` (the same tapered blocks, sizes and colours the 2D renderer used), so every model the simulation spawns has a 3D version and the look matches the old game. Proper GLBs can replace a template later without touching the simulation.
  - **Driven by the existing state, nothing new simulated:**
    - position, heading and yaw slides
    - body pitch and roll on its suspension (the wheels stay on the road)
    - bike lean
    - wheels that roll with the distance covered; front wheels that turn with `v.steer`
  - **Lamps:** head and tail lamps, brake lights, flashing headlights, all lit at night, with additive glow sprites.
  - **People:** drivers, passengers and riders in their seats, in their own clothes; bus passengers; the auto driver.
  - **Text:** plates ("PLAYER" on yours, "NPC" on the rest), MTC route boards and bus sides, "HORN OK PLEASE" on lorries.
  - **Instanced:** one pool per model part plus shared wheel, limb, head, decal, lamp, text and shadow pools, so the draw-call count stays roughly flat however much traffic there is.
- `HomeDrivingRender.js`: with the 3D layer on, `drawObjects` skips vehicles (`layers.vehicles3d`). Pedestrians, signals, signs, barriers, toll pieces and the coverage glass are still 2D, composited with depth.

Checked in the browser:
- **Day:** a bike and rider at the start; a car followed through traffic.
- **Story at 22.5 s:** the PLAYER car with its plate, and the bus.
- **Night:** a Wagon R from behind (tail lamps glowing, NPC plate) and from the front (headlights with glow, driver visible through the windscreen).
- **Fallback:** `?renderer=2d` gives the full 2D picture, with no WebGL layer.

Cost in the throttled preview pane, at night on one street with traffic:
- WebGL: about 114 draw calls, about 69k triangles, about 5.3 ms (it was about 4.4 ms before vehicles).

Known limits:
- The models are low-poly blocks with flat paint, not detailed photoreal cars. Their realism will come from step 5's lighting, reflections and shadows, and from GLB swaps if suitable licensed models are found.
- Contact shadows are soft blobs; cast shadows come with step 5.
- There is no interior or cockpit model for the player's own car in the 3D layer. The cockpit view is still the 2D overlay (the chase and drone cameras of step 6 show the car from outside).

### Step 5 status: done

As built:

- **Sun shadows** (`GroundLayer.placeShadow`):
  - The clock's sun is a shadow-casting directional light with one 2048² shadow map. It covers 180 m by 180 m and is centred about 55 m ahead of the camera (further ahead in high drone shots). It moves in whole shadow-map texels, so edges don't crawl.
  - Casters: buildings, roofs and tanks, shops, trees (leaf cut-outs), lamps, flyovers and viaducts, and all vehicles and their riders. Everything receives shadows, ground included.
  - Night: the map is only re-drawn while the sun is up.
  - The 2D renderer no longer paints shadows for anything that now casts a real one; people keep their 2D shadows.
  - With real shadows on, some flat skylight moves to the sun (fill 0.62 → 0.42, sun 0.5 → 0.72). Sunlit ground stays as bright as before, and shade reads as shade.
- **Sky reflections** (`skyReflect.js`): glass (cars and windows), car paint, steel tanks and water reflect the clock's own sky gradient, with the sun as a highlight that softens with roughness. They are weighted by three's Fresnel term (`EnvironmentBRDF`).
  - **Why not an HDRI or environment map:** any `envMap` on a standard material goes through three's PMREM prefilter. Its 256-sample GGX loop hung the shader compiler on this machine (Intel Iris Xe, ANGLE/D3D11) and the WebGL context was lost. A fixed HDRI photo would also show only one time of day.
- **Post-processing** (`PostFX.js`): the scene goes into a half-float target with 4× MSAA, then:
  - **Bloom:** a dual-filter chain at 1/2 to 1/16 resolution. Only what is brighter than white blooms: lamp heads (emissive ×4 at night), vehicle lamps (×4 at night), sun glints. It is stronger at night.
  - **Tone mapping:** Khronos PBR Neutral. Colours below about 0.76 pass through unchanged and highlights roll off.
  - **Grade:** a light saturation and contrast lift, plus a soft vignette.
  - **2D layers:** the sky and the 2D objects clear the target's alpha (only in the post target), and the final pass leaves those pixels as the 2D renderer painted them.
  - **Fallback:** if the GPU can't render to half-float, the scene goes straight to the screen as before.
- **Day and night** come from the existing clock (`LIGHT`): sun direction and colour, sky colours for the reflections, bloom strength, lit windows and lamps.
- **`?fx=off`:** no shadow maps and no post-processing (slow GPUs, or to compare).

Checked (headless Edge on the Intel Iris Xe, D3D11; the preview pane's browser had WebGL disabled by then, see below):
- **Shadows, measured:** frames rendered with shadow intensity 1 and 0 at 4:24 PM in a dense street. About 3% of the frame is darker with shadows on (average −33 levels), falling east-north-east from the buildings as the west-south-west sun requires. Tree and car shadows are also visible by day.
- **Night:** the street lamp blooms; lit windows and shop fronts glow.
- **Story at 22.5 s:** PLAYER car and bus, context alive.
- **Fallbacks:** `?fx=off` (fixed a regression where the night sky showed the page background through the canvas) and `?renderer=2d`.
- **Context stability:** 40 s drives and a run cycling morning → afternoon → evening → night → morning, then a jump to a dense street. No context loss once the GPU disk caches were off (see below).
- **Builds:** `vite build` and `build:game` pass. Lint: only the old `Icon` false alarm.

Cost: not measured reliably. In headless Edge, frame times with a full GPU sync were 25–65 ms and varied run to run, more than the differences between shadows on, post on, both, or neither. Step 8 measures this on a visible browser.

Environment problem found while testing (not a code issue):
- Drive C: was full (about 300 MB free of 222 GB). Chromium's GPU process then failed to write its shader cache, crashed, and lost WebGL contexts. The desktop app's browser pane ended up with WebGL disabled for the session.
- Headless Edge with `--disable-gpu-shader-disk-cache` ran every test without a loss. Free disk space on C: before judging 3D stability.

Known limits:
- Shadows stop about 90 m to the side and about 145 m ahead of the camera; beyond that, buildings don't cast. Cascaded shadow maps would extend this at a GPU cost (a step 8 decision).
- There is no ambient occlusion. SSAO/GTAO in three's post passes would add another full-screen pass or two.
- Reflections show the sky only, not the street (no screen-space reflections).

## Step 6 status: cameras

Done:
- `src/game/core/driveCamera.js` holds three driving cameras:
  - **Chase**, the new default: about 6.4 m behind and 2.35 m above the car, up to 1.6 m further back at speed. It looks at the road just ahead of the car.
  - **Cockpit**: the existing driver's view with the 2D dashboard, wheel and rear-view mirror, unchanged.
  - **Drone**: 17 m behind and 10.5 m up, for a wide view of the streets around you. It draws a little further.
- Switching:
  - Press **C** or use the camera button (left of the sound button) to cycle the cameras.
  - The choice is kept in `localStorage`.
  - The start panel and the on-screen key legend list the C key.
- How the outside cameras move:
  - The camera's heading eases after the car's, so turns show the car's side.
  - Dragging the view orbits the camera around the car: sideways turns, up and down tilts. It springs back like the cockpit look-around.
  - A jump (start, travel, respawn) snaps the camera into place.
- Your own car in the outside views:
  - It is the same silver City as the parked car, with you at the wheel and "PLAYER" plates.
  - It goes into the vehicle list only while the frame is drawn, so traffic AI and collisions never see it.
  - The 2D renderer (`?renderer=2d`) and the 3D vehicle layer both draw it, with steering, braking lights, pitch and roll from the car physics.
  - Its headlight beams still light the road at night.
- Clipping avoidance:
  - Each frame the arm is walked out from the car in 0.3 m steps.
  - It stops in front of the first building (below its roof), tree trunk or crown, or bus or lorry body (`DrivingWorld.cameraBlocked` plus a vehicle-box test).
  - It pulls in at once and eases back out at 4 m/s, so it doesn't pump in and out past gaps.
  - Pulled in close, the camera rises up to 1.5 m and aims nearer the car, so the car stays in frame instead of the roof filling the screen.
  - The camera never goes below the ground or deck under it.
- Story shots, walking on foot and shop interiors keep their own cameras: chase and drone apply only while driving.

Verified (headless Edge, Intel Iris Xe, ANGLE D3D11):
- Chase, cockpit and drone at night and in the morning, standing and driving (31 km/h). The arm lengthens with speed (6.4 to 7.0 m).
- Cockpit with the rear-view mirror still works.
- Car placed 2.5 to 3.5 m in front of a 12.4 m building, facing away from it:
  - The full arm would be inside the building (`cameraBlocked` true).
  - The camera pulled in to 1.95 to 2.85 m, rose to 2.8 to 3.1 m, and stayed outside the wall with the car in view.
- `?renderer=2d` draws the player car in the chase view.
- The story still plays (and can be skipped) with its own shots.
- No WebGL context loss in any run.
- Lint shows only the old `Icon` error. `vite build` and `build:game` pass.

Known limits:
- The camera's pitch uses the 2D renderer's horizon shift, not a true rotation (the 3D layer copies it exactly). It is fine for the chase view. The drone view's steeper look-down slightly stretches tall buildings near the top of the screen, as the story's drone shots already did.
- Thin things (lamp posts, sign poles, wires) don't push the chase camera in, on purpose: it would pump in and out along a lamp-lined street. It can pass through them for a moment. The story's shots, which mostly stand still, do avoid them.
- The 3D car's glass reflects the sky, so from behind you often see a reflection instead of the driver (the 2D fallback shows the driver).
- Frame cost of the chase view: about the same as the cockpit view (see step 8).

## Step 7 status: the story re-filmed in 3D

The Ellar story keeps its script, voiceover, captions, cards, cuts and every shot's timing. Its shots were framed for the 2D renderer, which simply painted over whatever stood between the lens and the subject. In 3D the camera can be inside a wall or bus, or behind one, so the shots were filmed again (25 frames across the 104.8 s, at 1280×720) and fixed where they failed.

Changes (`driveStory.js`):
- **Clipping guard for every shot with a subject:** the traffic shot, both chases, the pothole close-up, the circle round your car, the shop fronts and the side-on shot.
  - The line from the subject out to the camera is walked in 0.3 m steps. The camera stops in front of the first building, tree, compound wall, lamp post or bus/lorry body and keeps looking at the same target.
  - It eases back out at about 4 m/s rather than jumping. A cut or a jump in time starts it fresh.
- **Side-on shot** (someone else drives over your pothole, 81 to 87.6 s):
  - The first film showed only a hedge and a tree: the spot 9 m off the road was behind roadside clutter and walls.
  - Its position is now picked once from 16 candidates, both sides of the road, square on first, then angled along it. It takes the first with a clear view of the defect (or the longest clear view).
  - From an along-the-road angle it films from 2.5 m, looking down, so the car stays below the "Earning Ellars" card.
- **Traffic shot** (17.3 to 21.6 s): raised from 3.6 m to 4.4 m and tilted down a little, so it looks over the cars between it and the one it follows (a car roof filled the foreground).
- **The ending** (101 to 104.8 s):
  - With chase or drone chosen, the last shot now descends to exactly where that camera picks up after the story (`opts.finish`), so there is no cut.
  - With cockpit chosen, it lands in the driver's seat as before.
  - "And so will you" (44.3 to 46.5 s) still swoops into the driver's seat, as the line says.
- **Camera button:** hidden while the story plays.

Verified (headless Edge at 1280×720, Intel Iris Xe):
- All 25 frames rendered, with no context loss.
- In the re-film the traffic, pothole, circle and shop shots needed no pull-in at this start point.
- The side-on shot first pulled in to 20 % of its arm (behind walls), then, after the change, found a clear angle (8 m back, 3.5 m out). The NPC car is seen crossing the pothole under the card.
- After the story, the chase camera took over from the final shot's pose. The pay-day panel then appears as before.
- Lint shows only the old `Icon` error. `vite build` and `build:game` pass.

Known limits:
- The shots were checked at one start point (the default start, in Iyappanthangal). The guard and the side-on picker adapt to other places, but each place frames differently.
- The audio and captions were not re-timed (they did not need to be). The audio was paused for filming, so audio sync was not re-checked by ear; the timeline code is unchanged.
- Low story shots can still have a lamp post or parked car close to the lens when it isn't between the camera and the subject.

## Step 8 status: performance, cleanup and validation

All numbers below are from headless Edge at 1280×720 on this laptop (Intel Iris Xe, ANGLE D3D11), standing still in Iyappanthangal by day. Headless timing is noisy (±10 %); treat the numbers as relative.

What a frame costs:

| Setup | fps | Main thread per frame | Draw calls | Triangles |
|---|---|---|---|---|
| 2D renderer (`?renderer=2d`) | 31 | 9 ms | - | - |
| 3D, `?fx=off` | 21 | 25 ms | ~120 | ~60k |
| 3D, full (shadows + post) | 16 | 38 ms | ~180 | ~120k |
| 3D, shadow map every other frame | 17–18 | 34 ms | | |
| 3D, no sun shadows | 18 | 32 ms | ~127 | |

- There is no single heavy piece. With the 3D layer on, everything on the main thread also runs 2–3× slower than in 2D mode: the 2D paint went from 6 to 10 ms, and traffic from 0.8 to 2 ms. The integrated GPU and the CPU share one chip and its power budget, so GPU load slows the JavaScript too.
- The sun's shadow map is about 7 ms of the 3D draw by day (night, with no shadow pass, draws in 8 ms instead of 15.5).
- Uploading the four 2D layers (sky, ground marks, objects, depth) to the GPU costs about 4 ms. They change every frame, so they stay.
- Chunk building (0.2 ms), vehicle instancing (1.3 ms) and the camera are small.

Changes:
- **Automatic quality** (`GroundLayer.govern`), so slow machines stay playable and fast ones keep the full look:
  - Every 4 s it checks the 3D frame rate.
  - Under 24 fps it steps down: first the shadow map is redrawn every other frame, then the sun stops casting (`shadow.intensity` 0, so no shader recompile) and the 2D renderer's soft shadows come back.
  - Over 45 fps it steps back up. A level it had to leave straight after stepping up becomes its floor, so it doesn't oscillate.
  - The first 8 s and paused tabs don't count.
  - `?fx=full` turns the governor off (always full quality). `?fx=off` is still the no-shadows, no-post mode.
  - On this laptop, headless, it settles on the lowest level (about 17–18 fps).
- **No canvas MSAA when post-processing is on:** the scene is already drawn into PostFX's 4× MSAA target. The canvas used to carry a second, unused MSAA buffer and resolve.
- **Frame timing in development:** `window.__drive.perfRef` (main-thread split: logic, world, traffic, 2D paint, 3D submit) and `ground3dRef.current.timing` (chunks, vehicles, uploads, draw). `renderer.info` now counts the whole frame (shadow, scene and post passes).

Cleanup when leaving `/game` (tested by leaving and re-entering through the site's router five times, dev and production):
- The WebGL context is now released (`WEBGL_lose_context`) once the canvas has left the page, instead of waiting for garbage collection. Every old canvas was disconnected and lost. React's development double mount reuses the canvas, so the release waits until it really has gone.
- The guide's speech is cancelled on leaving. Before, it could keep talking on the home page.
- Audio:
  - Closing the context now also forgets every node made on it.
  - Closing twice is guarded.
  - A horn decode or audio resume still pending when the game closes is caught. Before, these produced an "AudioContext is closed" error on leaving.
- The development handle `window.__drive` is removed on leaving, so it doesn't keep the world in memory.
- The frame loop, key, blur, resize, orientation, device-motion and pointer listeners were already removed on unmount (checked).
- JS heap on the home page after a forced garbage collection, production build, five visits: 64, 76, 69, 72, 74 MB. No steady climb. The development build grows about 2.7 MB per visit, which development-only retention (React dev tooling, StrictMode) can explain. That was not confirmed with a heap diff.

Phase 11 validation (automated in headless Edge on the dev server, unless noted):
- Coverage: the car was put 10 m inside the edge of the driven hexagons, facing out, and driven at it for 6 s. It stayed inside (`isDriven` true). `world.coverage` is loaded, and the start point is driven.
- Only covered roads are playable, and no roads are invented: the 3D layer builds only from the world's existing road and area grids (steps 2–3). Nothing in steps 4–8 adds geometry to the playable network.
- Coordinates: the car is at 13.03386 N, 80.13645 E (Chennai). World ↔ lat/lon round trip error is 0 m.
- Controls and movement:
  - W drove 22 m in 3 s. A turned the car. S braked to a stop.
  - R + W reversed at −25 km/h, and F went back to forward.
  - L cycled the beam (low → high → off → low). The left arrow toggled the indicator. C cycled the cameras.
  - H sounded the horn without errors. E got out, walked 2.6 m, and got back in.
- Story: plays, its re-filmed shots work (step 7), and it can be skipped.
- Audio: the audio engine is created when sound is switched on. Headless runs can't produce a trusted click, so the context stays suspended and actual sound was not heard. Speech and voiceover code is unchanged.
- Site: `/`, `/what`, `/why`, `/app`, `/ellar`, `/vmn`, `/products`, `/contact`, `/map` and `/game` all render through the router after the game has run, in dev and production.
- `/map` in development logs "Map container is already initialized" (the map page's own double-mount handling, not game code). It does not happen in the production build.
- Builds: `vite build` and `build:game` pass. Lint shows only the old `Icon` error.

Known limits:
- Measured headless only. A visible browser may be faster (no headless readback) or limited by the screen's refresh rate. On this laptop, expect the governor to choose reduced shadows.
- The 2D layers still cost a full-screen upload each frame they are painted on (step 9 skips empty ones). Moving the sky and the remaining 2D objects (people, signs) into WebGL would remove that, but that is a renderer rewrite beyond this migration.
- At quality level 1, moving vehicles' shadows trail by one frame.

## Step 9 status: street detail, people, vehicles and accounts

Done, from the brief with the reference photos (oleander and bougainvillea medians, roadside grass and scrub, avenue trees, Poonamallee High Road pillars).

Streets (`render3d/StreetLayer.js`, new: 96 m chunks built out to 250 m, dropped beyond 340 m, rebuilt when the barrier / fill / road / U-turn / speed-breaker / pillar grids under a chunk change):
- **Kerbs:** raised black-and-white kerb blocks (some yellow) on every main road that isn't elevated. They are solid: `world.kerbSpan` + `collideCircle` stop the car.
- **Medians:** 70% of centre medians (by road name) are planted: kerbs facing traffic, red earth, a hedge of two alternating species (oleander, bougainvillea, ixora, shrub), grass on wide strips, and a bollard at each nose. The rest are jersey barriers. Both are solid end to end.
- **U-turns:** openings in main-road medians every 350 - 500 m, at least 45 m from a junction, with "U TURN" signs at both ends. Never on metro roads, motorways, expressways, bypasses, flyovers, or roads under 260 m.
- **Verges:** grass, scrub, shrubs and neem along the roadside, kept off driveways, fuel stations, tolls and medians.
- **Walls and gates:** compound walls (plastered or brick) with coping, grime at the foot and posters. Gates have pillars and an iron gate.
- **Posters on pillars:** flyover and metro pillars carry a row or two of posters wrapped round them (a quarter are left bare).
- **Speed breakers:** now 3D humps, 1.4 m long and 11 cm high, painted black and white or worn to bare asphalt, centred on the carriageway. The 2D version is only used without WebGL.
- Foliage comes from an 8-species texture atlas (`foliageAtlas` in `textures3d.js`). Leaves cast leaf-shaped shadows.

Buildings (`HomeDrivingWorld.js`, `StructureLayer.js`):
- Street fronts without an OSM footprint are filled in where the land is urban: residential, commercial or industrial landuse, at least 3 buildings within 150 m, or a POI within 120 m. Main roads get shop rows (4.5 - 9 m wide, 2 - 4 floors). Side streets get houses (7 - 12 m, 1 - 3 floors) set back behind a wall and gate. Real footprints are never replaced. Infill only goes where there is none.
- Street-facing walls get balconies, outdoor AC units and a door with a step and sunshade, scaled to the building's size.
- Avenue trees (neem, rain tree, gulmohar, palm, ashoka) line the footpaths of main roads.

People (`render3d/People3D.js`, new):
- Everyone on foot is a jointed body: pelvis, rounded trunk and hips, thighs, knees, shins, feet, shoulders, elbows, hands, neck and head, with hair, a bun and plait, a sari with its pallu, or a veshti.
- They walk and run with swinging legs and arms, bob, and lean into a run. They also jump, bend to a car window, wave, point, fall when hit and get up again.
- All of it is instanced, so the whole crowd costs a handful of draw calls.
- You on foot: the camera button cycles Behind / Eyes / Above. Spacebar jumps.
- Being hit: the scream is now a voice (`driveAudio.scream`). It uses a glottal source at about 185 Hz (male) or 340 Hz (female), formants, jitter, tremble and breath.

Accounts and garage (`core/driveAccount.js`, `core/driveGarage.js`, new):
- A **Sign in** button (top right) opens a panel offering Google or email and password. It uses the dashboard's Firebase project (`vehnicatelogin`), configured by `VITE_FIREBASE_*` with the public web config as fallback.
- Firebase is loaded lazily, only when someone signs in or was signed in before.
- Signed-in users get a **Garage**:
  - Vehicles: the standard car, 13 Bus Simulator India traffic models, and 4 detailed models (S-Presso, Creta 2023, Tiago, Scorpio).
  - Eight looks on foot.
  - Choices are kept per account in this browser.
  - The chosen model is fetched only when picked (`render3d/PlayerCar3D.js`), then scaled to the car's length and turned to face forward.
- The Bus Simulator files leave out each bufferView's `buffer` index, so they are patched in memory before loading.
- All models are CC BY 4.0. The garage lists their credits.
- Left out as too heavy for a browser game: Creta 2016 (2.9 M triangles), Scorpio-N (1.35 M), Safari (1.1 M), Civic (0.66 M).

Performance:
- The speed readout and the minimap no longer re-render React every frame. The minimap updates at most every 250 ms, and only when you've moved.
- Engine sound parameters update 20 times a second instead of every frame.
- A 2D layer (sky / ground / objects) that nothing was painted on this frame is not uploaded or drawn.
- Production, headless Edge, 1280x720 on this laptop: about 16.5 fps before these changes, about 18 after. A visible browser is usually faster.

Checked by running the game (headless Edge; screenshots in the work notes):
- planted medians, kerbs, verges and avenue trees;
- infill houses and shops with balconies, ACs, walls, gates and posters;
- kerb collision;
- the walking camera and the jump pose;
- people up close;
- every garage model loading and facing forward;
- the sign-in panel;
- pillar posters;
- the 3D speed breakers;
- both builds.

Not checked: a real sign-in (no credentials were used), and the scream by ear.

Perungalathur, checked against OpenStreetMap:
- The Perungalathur flyover and its approaches are tagged `bridge` / `layer=1` / `embankment`. They are built as decks 5.6 - 7.5 m above the ground-level GST Road carriageways, with ramps.
- Further north at Irumbuliyur, two GST Road bridge ways cross the Chennai Bypass entry, which is tagged `layer=-1` (an underpass). The game has no below-ground roads, and that road is outside the driven hexagons, so it isn't loaded. The GST bridge there rises about 2 m on its own.

Needs action outside the code:
- Apply `supabase/game_coverage.sql`. Until then coverage falls back to the hexagon tables (the RPC still returns PGRST202).
- Add the site's domains (for example vehnicate.com and the game's host) to Firebase Authentication -> Authorized domains, or Google sign-in will be refused there.

## 4. Dependencies (installed in step 1)

`three`, `@react-three/fiber`, `@react-three/drei`, `@react-three/postprocessing` (with `postprocessing`). `@react-three/rapier` is **not recommended**: the brief asks to keep the existing vehicle controls, and Rapier would replace them with a different physics model.

## 5. What "photorealistic" can and can't mean here

Achievable in the browser with Three.js:
- PBR materials, an HDRI sky and lighting, cascaded sun shadows, SSAO, ACES tone mapping
- fog and atmospheric perspective, reflective car paint and glass
- textured asphalt with patches and worn markings, instanced trees, poles and lamps, and LOD
- a third-person chase camera

Limits to be honest about:
- **GTA V fidelity is not reachable in a browser game built from procedural OSM geometry.** GTA's look comes from thousands of hand-modelled assets.
- **Assets:** good free (CC0) PBR textures and HDRIs exist (e.g. Poly Haven). Realistic free GLB models of *Indian* vehicles (auto-rickshaws, MTC buses, TN lorries, scooters) are scarce. Those may need to be bought, commissioned or supplied by you.
- **Buildings** will be extruded from OSM footprints with realistic Chennai-style facade materials. They will not be modelled one by one.

## 6. Migration order (each step builds and is tested before the next)

1. Move the engine files into `src/game/`, add the `/game` route and the standalone entry. No visual change. Verify the home page and every route still work.
2. Three.js renderer for the ground and roads: asphalt, markings, medians, footpaths, from the existing road grids. Coverage edge and glass unchanged.
3. Buildings, trees, lamps, signals, signs, tolls and decks (instanced, with LOD).
4. Vehicles: the player car and traffic as GLB models with wheel spin, steering and suspension driven by the existing state.
5. Lighting: HDRI, shadows, post-processing and day/night from the existing clock.
6. Cameras: chase (new default), cockpit (existing), drone and story shots, with clipping avoidance.
7. Re-film the Ellar story shots with the new renderer, using the same timings and audio.
8. Performance pass, cleanup on route exit, and full validation (Phase 11 checklist).

## 7. Open point: the story

Phase 8 of the brief describes the red-signal → truck overtake → phone-using biker → near-miss → slow-motion → music-off story. **That is the "scene 1" story removed on request in the previous round.** The story in the code now is the Ellar Universe voiceover. This plan keeps the Ellar story unless told otherwise.
