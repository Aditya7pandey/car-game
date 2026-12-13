# Sunset Drive: open-world racing on real Big Sur

A browser racing game for phones and desktops (three.js). You drive a 5 × 5 km piece of the real California coast around Bixby Creek Bridge. The world is built from real elevation data, aerial photos and OpenStreetMap roads.

## Play

```bash
npm install          # once (installs the WebSocket library)
npm start            # game + multiplayer server on http://localhost:8000
# friends on the same Wi-Fi open http://<this-PC-ip>:8000
```
Any static web server (`python3 -m http.server 8000`) still runs the game, but only single-player.

## Multiplayer

- Everyone connected to the same server drives in the same world and sees the other cars, with name tags and dots on the minimap. You can bump into each other.
- **Online races:** Menu → Events → **HOST ONLINE** opens a lobby. Other players see it under Menu → Online and press **JOIN**. The host presses **START**: everyone gets a grid slot and a synchronised countdown, positions update live and the server ranks the finishers (others get 90 s after the first finisher before they're marked DNF). Up to 8 drivers.
- **Who's connected:** the in-game pill (top right) shows how many players are online, and Menu → Online lists their names. On the server machine, open **http://localhost:8000/admin** for a live dashboard: online now, peak, total connections, each player's name, browser/OS, IP, car, speed, ping, race and connection time. The same data is at `/api/stats` (JSON); `/api/online` gives just the count.
- The admin page is open to anyone who can reach the server. Before exposing it beyond your LAN, start with `ADMIN_KEY=secret npm start` and open `/admin?key=secret`. Use `PORT=9000 npm start` to change the port.

### Netcode

- **30 Hz binary snapshots.** Cars are packed into a compact `ArrayBuffer` (position, quantised quaternion, speed, steering, brake) by `js/wire.js`, shared by the browser and the server: a snapshot costs 10 bytes + 26 bytes per car, so a full 8-driver race is ~6.5 KB/s per player instead of ~20 KB/s of JSON. Cars further than 1.5 km away are culled from your snapshots.
- **Interpolation with an adaptive buffer.** Other cars are rendered ~70–220 ms in the past and interpolated between the two snapshots that straddle that time; the buffer grows with measured jitter and ping, so they stay smooth without feeling laggy.
- **Server-owned race results.** The server starts the clock, validates every checkpoint (monotonic order, and no crossing faster than 135 m/s + latency slack), computes finish times itself (half-RTT compensated) and ranks the finishers. A client that skips checkpoints or teleports gets the checkpoint rejected and a `race_invalid` message; the admin page counts rejections and per-player bandwidth.
- `node tools/net_test.mjs` runs an end-to-end two-client race against a throwaway server: binary snapshots, lobby flow, rejected out-of-order and teleport checkpoints, and the final ranking.
- `node tools/browser_smoke.mjs` (needs Google Chrome) boots the real game headless, checks that it renders and drives, and round-trips the binary format inside the browser.

## Driving realism

Menu → Settings:
- **Handling: Standard** (assisted, arcade grip) or **Simulation**: real gravity, no yaw assist, and road-tyre grip (about 1.0–1.45 g) on a true friction circle, so braking or accelerating in a corner costs cornering grip. Steering lock shrinks with speed, as with Forza's simulation steering on a pad, but you can always counter-steer.
- **Gearbox:** automatic or manual (**X** up, **Z** down; gamepad D-pad up/down). Each car has a 6-speed box, a power curve, a rev limiter, engine braking and a shift light.
- **ABS / Traction control:** in Simulation, a wheel that gets more drive or brake force than μ × its load spins or locks: it smokes, leaves skid marks and loses grip. TCS and ABS hold it just under the limit (the TCS/ABS lights flash when they act).
- High graphics adds HDR bloom and MSAA. Skid marks are drawn on both graphics settings.

- **Keyboard:** WASD or arrows to drive · S/↓ brake · Space handbrake/drift · Shift nitro · X/Z shift up/down (manual) · C camera · R reset · E start event · Esc menu
- **Drifting:** hold Space (or the on-screen **DRIFT** button) while steering at speed for a handbrake slide, or brake into a corner with S/↓ and the **BRAKE** button for trail-brake oversteer. Every car uses its own drift rating, so loose coupes rotate more than high-grip hypercars.
- **Phone:** play in landscape. Use the steering pad and pedals, or turn on tilt steering in the menu (tilt on iPhone needs HTTPS).
- **Gamepad:** RT/LT to accelerate and brake, A to drift, B/RB for nitro, Y to start an event, Start for the menu.

Events: Highway 1 Sprint (over Bixby Creek Bridge), Old Coast Road gravel rally, Big Sur Wild Run (cross-country), speed traps (one is on the bridge) and a drift zone.

## Build a different real-world location

```bash
python3 tools/build_world.py --name "Amalfi" --lat 40.63 --lon 14.60   # needs Python 3 + Pillow
```
This downloads elevation, aerial imagery, roads and sky into `assets/` and caches the downloads in `assets/.cache`. The NAIP aerial imagery only covers the USA; outside the USA, swap in another imagery source with a suitable licence.

Trees are baked from ez-tree presets with headless Chrome and compressed with `tools/pack_trees.mjs`.

Car model processing (logo removal and compression): `node tools/build_car.mjs in.glb assets/cars/out.glb` (needs `@gltf-transform/*`, `meshoptimizer`, `sharp`).

## Cars

All five cars are unbranded glTF models: the Concept GT (Khronos sample, CC BY 4.0) and four concept cars from [drcollect/collect-cars](https://github.com/drcollect/collect-cars) (CC BY 4.0). New `.glb` cars can be added with `node tools/pack_cars.mjs in.glb assets/cars/out.glb` and an entry in `CARS` in `js/main.js`. Wheels are detected from nodes named `WheelFrontL…` or `<Car>_Wheel_FL_<part>`. Don't use models of real branded cars in a published game unless you have the manufacturer's licence.

**Real cars (private build only):** the garage also has a Porsche 911 Carrera 4S (the starting car), a Dodge Challenger and a Ferrari 458 Italia in `assets/cars/real/`. They are trademarked designs, so this build must not be published. To convert another downloaded model, add a preset to `tools/import_real_car.mjs` and run `node tools/import_real_car.mjs <preset> in.glb assets/cars/real/out.glb`. The script orients and scales the car, splits out the wheels, renames the materials and compresses the file.

## Time of day

The clock runs through a full day in 16 real minutes: sunrise, noon, a sunset over the Pacific, and a starry night with moonlight and car headlights. Press **T** to skip an hour, or pick a fixed time in Menu → Settings.

## Physics

Cars use the cannon-es `RaycastVehicle`. Steering works like an arcade racer (the stick sets how fast the car turns, and grip pulls it back in line), while cannon-es handles suspension per wheel, tyre friction that changes on asphalt, gravel and grass, weight transfer, aero drag and downforce, and rollovers (with automatic recovery). Wheel rays are answered from the real terrain and bridge height data. Terrain height is sampled from the same triangles that are drawn, and the steepest off-road ground is eroded to a drivable grade at load, so wheels and bodywork no longer disappear into a hillside; the visible bodywork is also lifted a few centimetres on any crest the physics box would clip through.

## Licences

See [assets/CREDITS.md](assets/CREDITS.md). Don't deploy `assets/.cache`.
