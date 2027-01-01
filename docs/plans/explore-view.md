# Explore view plan

Mirror World is the explorable 3D copy of the whole ranch where data layers come together. The Explore view is the part that feels like a game: fly and walk across the ranch in the browser, with a game controller, then drill into real ranch data.

## 1. Engine: three.js with WebGPU

Chosen on first principles:
- **Browser-first.** It has to open from a link and work with a controller. That rules out Unreal and Unity, whose web builds are heavy and second-class.
- **Biggest ecosystem for terrain, splats and controllers.** three.js runs on WebGPU and falls back to WebGL2, so it works everywhere. It has built-in Gaussian splat loading.
- **AI writes it best.** AI coding tools write three.js better than any other 3D engine, so it is the fastest to build, and build speed is what limits this project.

Options we passed on:
- **Babylon.js** streams very large splat scenes at several levels of detail and has built-in gamepad support. It would be the pick if splats became the whole world, but it means switching stacks.
- **Cesium** is a globe viewer built around satellite tiles, which is the look we don't want.
- **A custom WebGPU engine** gives the most control and speed, but we would be maintaining an engine instead of building the ranch.

## 2. How the data becomes the world

- **Elevation:** the drone elevation model becomes tiled 3D ground. Milestone 1 uses the public elevation tiles the app already loads.
- **Ortho:** the drone ortho becomes the ground color, softened with grass, rock and shadow shading so it reads as a game world, not a flat photo.
- **Canopy:** the canopy height model places instanced trees and shrubs. This gives the ranch depth that flat imagery can't. Milestone 1 places them procedurally.
- **Splats:** close-up showpiece areas, coming from the ortho-to-splat branch.

## 3. Data layers through H3

Real datasets are layers you toggle on: the H3 hex grid colored by the data, GridVeg plots, weather stations and vegetation indices. Clicking a spot shows its data. The current data API and H3 grid stay as they are.

## 4. Controls

- **Mouse and keyboard:** WASD to move, the mouse to look, and a key to switch between flying like a drone and walking on the ground.
- **Touch:** one thumbstick to move and a drag to look.
- **Game controller (Gamepad API):** sticks to move and look, triggers to climb and descend, and buttons for speed, switching modes and toggling layers.

## 5. Milestones

1. **Playable Explore view (about 1 to 2 weeks):** in Chrome, on the public elevation data, with soft lighting, sky and fog, instanced trees, drone and walking modes, and all three kinds of controls. The current map view stays as is.
2. **Drone data:** the drone elevation model and ortho replace the public data, loaded at runtime from private Cloud Storage links.
3. **First splat area:** from the ortho-to-splat branch.

## 6. What stays private

The repo holds only code. Real drone data, splats and datasets load at runtime from private storage. No camera or telemetry locations go in the repo or the public build. Any published app starts private.

## Milestone 1 scope
- A three.js WebGPURenderer scene (with WebGL2 fallback) in a new Explore view that is reachable from the current app. The MapLibre view stays unchanged.
- Terrain from the public AWS Terrarium elevation tiles the app already uses: decode the PNG heights directly and build chunked terrain meshes with simple distance-based level of detail.
- Soft sun lighting, sky, distance fog, and procedural instanced trees placed by slope and elevation.
- Fly mode and walk mode (walk stays on the ground).
- One input layer that maps mouse/keyboard, touch (thumbstick plus drag), and Gamepad API standard mapping onto the same actions (move, look, climb/descend, speed, mode switch, layer toggle), with stick deadzones and smoothed acceleration.

## Out of scope
No private data, drone files, Cloud Storage, BigQuery, coordinates beyond what the app already has, or camera or telemetry locations. No splats yet. No edits to `.github/workflows/`, secrets, repo settings, or deploy config. No changes to the existing data API, H3 code, or MapLibre view beyond adding the way to reach Explore. Add no data sources beyond the Terrarium tiles. Use only the npm packages this needs: `three` at runtime, plus a headless-browser devDependency for the smoke test if the repo lacks one.
