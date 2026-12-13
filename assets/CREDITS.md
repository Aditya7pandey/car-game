# Credits & licences

Sunset Drive's game code is original. The world and car use these openly licensed sources.
Keep this file, and the in-game credits (Menu → Credits), whenever you publish the game.

| What | Source | Licence | Required credit |
|---|---|---|---|
| Terrain elevation (`world/height.bin`, `world/outer.bin`) | Terrain Tiles on AWS (Mapzen / Linux Foundation), which use USGS 3DEP, SRTM, GMTED2010 and other sources. https://registry.opendata.aws/terrain-tiles | Open data, attribution required | Name the data sources as above |
| Aerial photography (`world/ortho*.jpg`, `world/outer.jpg`) | USGS National Agriculture Imagery Program (NAIP), via USGS National Map | US public domain | Credit "USGS NAIP" (courtesy) |
| Roads, bridges, buildings (`world/world.json`) | © OpenStreetMap contributors. https://www.openstreetmap.org/copyright | ODbL 1.0 | "© OpenStreetMap contributors" must be visible (shown on the HUD) |
| Sky HDRI `kloofendal_48d_partly_cloudy_puresky`, textures `asphalt_02`, `dirt`, `aerial_grass_rock` (`tex/`) | Poly Haven (Greg Zaal, Jarod Guest, et al.). https://polyhaven.com | CC0 | None required |
| Concept GT car (`cars/concept.glb`) | "CarConcept" from Khronos glTF-Sample-Assets, © 2024 Darmstadt Graphics Group GmbH, model & textures by Eric Chadwick, based on a CC0 model by "Unity Fan" | CC BY 4.0 | Credit the author and licence (shown in-game) |
| Cars Kestrel Raid, Sakura 80s Wedge, Apex LM, Vortex GT-X (`cars/rally.glb`, `wedge.glb`, `endurance.glb`, `hypercar.glb`) | "Collect Cars" by drcollect, [github.com/drcollect/collect-cars](https://github.com/drcollect/collect-cars) | CC BY 4.0 | Credit the author and licence (shown in-game); keep `cars/LICENSE-collect-cars.txt`. Changes: simplified to about 50k triangles and meshopt-compressed (`tools/pack_cars.mjs`), paint shown with a glossy clear coat |
| Trees (`eztree/pine.glb`, `oak.glb`, `bush.glb` baked from its presets), grass and rocks (`eztree/grass.glb`, `rock1-3.glb`), wind-sway shader | [ez-tree](https://github.com/dgreenheck/ez-tree) by Daniel Greenheck | MIT | Keep `eztree/LICENSE-ez-tree.txt` |
| Vehicle physics | [cannon-es](https://github.com/pmndrs/cannon-es) `RaycastVehicle`; wheel/suspension setup after [pmndrs/racing-game](https://github.com/pmndrs/racing-game) | MIT | Keep the licence notice |
| Ground textures `sparse_grass`, `rock_face`, `rocky_gravel`, `coast_sand_01` | Poly Haven | CC0 | None required |
| 3D engine | three.js | MIT | Keep the licence notice |

**Changes made to the car model:** Khronos logos were removed (the licence plate and steering-wheel emblem were deleted and the tyre-sidewall logo textures were blanked), and the model was compressed (meshopt + WebP). The Khronos logos are trademarks and are not part of the CC BY licence.

**Real car brands (PRIVATE USE ONLY):** `cars/real/` holds models of real cars: Porsche 911 Carrera 4S by Lionsharp Studios (Sketchfab, CC BY 4.0), Ferrari 458 Italia by vicent091036 (Sketchfab, CC BY 4.0, from the three.js examples) and a Dodge Challenger from Sketchfab (via github.com/HoanghoDev/3dmodel, licence not stated). Porsche, Ferrari and Dodge names and car designs are trademarks of their owners, and the models' CC licences don't cover them. Remove `cars/real/` and the matching `CARS` entries before publishing the game anywhere.
