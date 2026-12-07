# Sunset Drive: open-world racing on real Big Sur

A browser racing game for phones and desktops (three.js). You drive a 5 × 5 km piece of the real California coast around Bixby Creek Bridge. The world is built from real elevation data, aerial photos and OpenStreetMap roads.

## Play

```bash
python3 -m http.server 8000      # any static web server works
# open http://localhost:8000  (phone on the same Wi-Fi: http://<this-PC-ip>:8000)
```

- **Keyboard:** WASD or arrows to drive · Space drift · Shift nitro · C camera · R reset · E start event · Esc menu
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

## Time of day

The clock runs through a full day in 16 real minutes: sunrise, noon, a sunset over the Pacific, and a starry night with moonlight and car headlights. Press **T** to skip an hour, or pick a fixed time in Menu → Settings.

## Physics

Cars use the cannon-es `RaycastVehicle`. Steering works like an arcade racer (the stick sets how fast the car turns, and grip pulls it back in line), while cannon-es handles suspension per wheel, tyre friction that changes on asphalt, gravel and grass, weight transfer, aero drag and downforce, and rollovers (with automatic recovery). Wheel rays are answered from the real terrain and bridge height data.

## Licences

See [assets/CREDITS.md](assets/CREDITS.md). Don't deploy `assets/.cache`.
