# Developing RobotHead Studio

[Overview](README.md) · [Desktop builds, example project and illustrated PDF guides](https://github.com/ccuiab/RobotHead-Studio/releases/latest)

Install [Pixi](https://pixi.prefix.dev/latest/installation/) and run these commands at the repository root.

```sh
pixi install --locked
pixi run setup
pixi run dev
```

[The Pixi workspace](pixi.toml) pins Python 3.12, Node.js 24 and the Python tools through `pixi.lock`. The setup task calls `app/scripts/install.cjs` to install Electron and its dependencies from `app/package-lock.json`. Repeat setup when that lockfile changes. The dev task builds both processes and starts Electron. Run `pixi task list` to see the available tasks.

For direct npm commands, enter `pixi shell` at the root and change to `app/`. For example, `npm start` reuses the previous build.

The [five pre-release snapshots](https://github.com/ccuiab/RobotHead-Studio/commits/f80f5c1c3bbb557e4973957956055180484076f1/) cover the first editor through the portable Windows build. These historical sources omit the local 3D model.

## Code map

Paths in this table are relative to [app](app/).

| Files | Responsibility |
| --- | --- |
| `src/main.tsx`, `studioHistory.ts`, `transport.ts`, `offlinePreview.ts` | Manage the project, drafts, undo, playback, offline previews and queued USB frames. |
| `src/Editor.tsx`, `GazePad.tsx`, `gazeStroke.ts`, `gazePreview.ts` | Edit up to four steps per action. A drawn gaze path occupies one step. |
| `src/Timeline.tsx`, `shared/model.ts`, `migration.ts` | Place linked actions, retime steps and compile sparse axis changes. Read legacy projects and split old mouth tracks. |
| `src/Hardware.tsx`, `MotorTable.tsx`, `ServoInspector.tsx` | Render the shared connection and motion controls, provide direct Board/CH continuous testing, edit all 63 limit/Home fields and preview poses in 3D. |
| `src/hardwareDraft.ts`, `servoCalibration.ts`, `servoLayout.ts` | Reconcile profile edits, guard jogs, swap occupied channels and position motor labels. |
| `shared/hardware_profile.json`, `hardware.ts`, `servoSpecs.ts` | Define factory wiring, validate profiles, map normalized inputs to electrical angles and encode commands. |
| `shared/modelTravel.ts`, `modelCalibration.ts` | Define mechanical limits and translate logical input into rotation about a fixed CAD shaft. |
| `src/Viewport.tsx`, `modelPose.ts`, `partManipulator.ts`, `servoHighlight.ts` | Render the assembly, project drag directions and draw selected motors or contact pairs. |
| `shared/kinematics.ts`, `elasticBrow.ts` | Solve four-bar and five-bar linkages, move nested parts and deform brows between their mounts. |
| `scripts/cadContact.ts`, `build-interference.ts` | Test mesh intersections offline and generate `shared/interferenceTable.json`. |
| `shared/interference.ts` | Look up contacts, find intervals and identify the actions that contributed to each pose. |
| `electron/main.ts`, `preload.ts`, `shared/bridge.ts` | Keep files, menus and device access in the main process behind a typed bridge. |
| `electron/audioPaths.ts`, `profileStore.ts`, `arduinoSketch.ts` | Resolve audio beside projects, store applied calibration separately and save Arduino sketches in matching folders. |
| `electron/serialManager.ts`, `src/EmergencyStop.tsx`, [Nano firmware](app/firmware/robot_head_nano/robot_head_nano.ino) | Match replies to commands, track board state and lock motion after a stop or fault. |
| `src/ExportDialog.tsx`, `shared/arduinoExport.ts`, `arduinoPlayer.ts` | Generate the live sketch or a standalone player with sparse changes in flash. |
| `shared/demonstration.ts`, `scripts/export-entertainer.ts` | Recreate the example project and copy its soundtrack to a new directory. |

## From action to output

A saved action contains targets, durations and gaps. A placement references it on each affected track. The compiler builds one lane per axis. Targets interpolate linearly and hold until superseded. Playback, scrubbing and standalone export sample this common timeline. Live output uses the applied profile and a minimum frame interval of 40 ms.

The 19 centered axes use 0.5 for Home. The jaw uses 0 and drives JL and JR in opposition during animation and export. All 21 factory motors default to **90°** Home (the four eyelid `Min`/`Max` stops are shifted by ±30° to preserve mechanical travel), and jaw motors support independently editable `Home°` (`Min < Home ≤ Max` reversed, `Min ≤ Home < Max` forward). A v2 project carries `lidHome: 0.5`. Old eyelid targets and deltas are halved once. Older hardware profiles retain their stops for review. Legacy 1000–2000 µs commands convert to the 500–2500 µs scale with `round(45 + oldAngle / 2)`.

Optional `cadAngles` store slider start, Home and end in that order. The 3D curve follows the short arc through Home. Reverse changes the electrical correspondence. The assembly zero stays fixed. Entering Hardware stops playback and sync, then renders Home. Only explicit motion controls can move hardware.

## Editor and device state

- `StudioHistory` keeps the latest modified state per action ID for the current session. Undo and redo update this map. Action previews use the editor state. Timeline compilation, conflict checks, project serialization and standalone export use the saved project. A new project or successful open clears drafts.
- `Hardware` mounts the device controls in the toolbar and motion controls under the viewport. Nano is connected after discovery and address acknowledgement. B0 and B1 show replies at applied addresses. Both workspaces can stage address edits. The dropdown saves only the addresses and preserves pending motor edits. A connected remap sends STOP before ADDR. The toolbar STOP stays mounted and is disabled offline. The motion lock, board checks and frame interlocks are independent. Entering Hardware or starting Go Home cancels sync and playback.
- Before homing, compatible Live Firmware accepts direct continuous `CAL` commands by physical `(board, ch)` (`B0`/`B1`, `CH0–CH15`, `0–180°`) without a 1°-only restriction or prior wiring Apply. After homing, `J` commands support the same direct single-channel testing with request coalescing. Acknowledgements describe commands, with no shaft feedback. Both jaw motors (`JL`, `JR`) are always controlled independently in Hardware with no linkage toggle. **Motor Map** exposes all 63 editable `Min°`, `Home°` and `Max°` inputs. Focusing any stop input—or using the top-right 3D pose preview pill (`Min`, `Home`, `Max`, `▶`)—renders a 3D-only pose preview without moving hardware. **Apply** saves the profile. With no mesh the motor map and direct testing remain available.
- Windows uses one draggable title bar, a native control overlay and a menu button. The smoke test also checks the narrow Windows layout on macOS. Test native menu, snap and window behavior on Windows before making platform-specific changes.

## Default travel

Each row uses input crank degrees with every other axis at Home. Lids and jaw start at closure. Other axes start at neutral. Positive means increasing slider value. The hardware panel converts these values into local shaft coordinates.

| Mechanism | Axes | Minimum → maximum | First new CAD contact |
| --- | ---: | ---: | ---: |
| Eye pan | 1 | −46 → 40 | −52 / 44 |
| Eye tilt | 1 | −30 → 34 | −38 / 40 |
| Upper lids | 2 | 0 → 72 | L 79, R 80 |
| Lower lids | 2 | 0 → 64 | 69 |
| Inner brows | 2 | −28 → 32 | −32 / 36 |
| Outer brows | 2 | −34 → 23 | −38 / 27 |
| Jaw | 1 | 0 → 60 | 76 |
| Upper lips | 2 | −20 → 39 | −25 / 43 |
| Lower lips | 2 | −33 → 18 | −37 / 22 |
| Upper cheeks | 2 | −21 → 12 | −25 / 15 |
| Lower cheeks | 2 | −32 → 40 | −39 / 46 |
| Tongue | 1 | −8 → 31 | −10 / 35 |

The 1° sweeps excluded existing overlaps at Home, parts on the same rigid body, markers and locating pins. Paired limits use the earlier contact. Jaw travel stops near the lowest chin position. Verify every installed mechanism separately.

The roughly 26 KB table checks upper lid against eye linkage and brow, cheek links against each other, and cheeks against both lips. Lower lip checks include jaw angle. Typical spacing is 4°, with 2° samples around cheek motion and 1° contact thresholds. The editor splits ramps at grid boundaries, gaze turns and follow transitions. It marks contributing steps, including held targets, and highlights a representative pair from the sampled boundary. Outside the table it checks the nearest boundary. Checks never rewrite a command.

## Local CAD assembly

The macOS and Windows releases already contain the fixed preview model. The source tree omits the original CAD and the standalone mesh. A checkout without `app/public/models/robot_head.glb` expands the editor and motor map to fill the workspace. If you have the matching GLB, place it at that path and rebuild. No runtime file picker is needed.

To regenerate it, obtain the matching reference files from [Will Cogley’s archive](https://willcogley.notion.site/) under the applicable terms. Place one `Reference Assembly*.obj` and `BambuPrintfile.3mf` in `CAD/` at the repository root. The converter expects that assembly’s part names, topology and order. The 3MF supplies the tongue and lateral eye linkage.

The reference model was built on Apple Silicon. The Pixi environment there requires macOS 14 or later to select the NumPy and SciPy wheels used for that build. Other numerical libraries can change floating-point rounding and the GLB hash checked by the interference table. Use a meshoptimizer shared library that exports `meshopt_simplify`. Set `MESHOPTIMIZER_LIBRARY` to its absolute path if detection fails.

```sh
pixi run convert-cad
pixi run check-interference
pixi run dev
```

The converter writes `app/public/models/robot_head.glb`. CAD coordinates become `(X, Z, -Y)`, with 100 mm per scene unit and lid cranks bound 24° from closure. If the geometry or travel changes deliberately, inspect it, regenerate with `pixi run npm --prefix app run build:interference` and rerun the checks. Individual calibration edits reuse the table. Keep the [model credit](app/build/RobotHead-Model.txt) with the packaged visualization.

## Example show

[The Entertainer](examples/The%20Entertainer/) pairs 108 placements on seven tracks with a 61.2-second stereo score. The first two statements lead into an original reed and wood-bar exchange at 24 s. The theme returns at 43.2 s. A final wink lands at 58.8 s, then all axes return Home.

Run `pixi run render-score` to overwrite the example soundtrack. This task uses a separate Pixi environment with FFmpeg and libvorbis. Encoded bytes can differ between builds. Set `FFMPEG` to select another executable. From `app/` in `pixi shell`, use `node --import tsx scripts/export-entertainer.ts <new-directory>` to write the JSON and copy the soundtrack. Keep both files together. The tests compare the published project to the generator and check the audio duration, all 20 axes, contact flags, timing and Nano flash estimates.

## Verify and package

Run these checks at the repository root with a C++17 compiler available.

```sh
pixi run typecheck
pixi run test
pixi run build
pixi run smoke
```

Use `pixi run test-tools` for just the Python tests. The full suite also runs them through Pixi. Set `CXX` or `PYTHON` to override the compiler or test interpreter.

The smoke test runs in a hidden window. It checks the editor, calibration layout, contact lookup, project round trips and Arduino export on both builds. The assembly adds geometry tests and 3D interaction checks. Development settings live under `.cache/studio/`. Smoke tests use isolated data.

From the repository root, `pixi run check-serial` exercises the macOS app against a pseudo-terminal. With Arduino CLI and the Arduino AVR core installed in `.cache/arduino/`, run `sh tools/compile_firmware.sh` and `pixi run node tools/verify_export_compile.mjs` to compile the Nano sketches without uploading.

Use `pixi run build-mac` or `pixi run build-win` at the root. The packaging scripts compact the build copy of the GLB, preserve the source model and place the desktop products in `app/release/`.

## Build the illustrated guides

The English and Simplified Chinese A4 guides share [one source](tools/guide/build.py) and [print styles](tools/guide/guide.css). Run the model-enabled smoke test and virtual serial check first. The latter captures simulated board replies and calibration states. From the repository root, run

```sh
pixi run guides
```

Pixi supplies `pypdf` for page checks and outline generation. Set `CHROME` to a local Chromium executable when needed. Use a system with Simplified Chinese fonts. The script reads `.cache/studio-smoke/` and writes both PDFs under `app/release/`. Use `--captures` or `--out` to override those locations. Verify each page and internal task link before publishing.

## Publish a release

Keep features and fixes in separate commits. Merge them on a release branch, run the checks above and review both workspace layouts before merging into main. Build the DMG and Windows portable EXE locally. Verify package versions, model assets, the macOS signature and packaged virtual serial behavior. Tag the tested commit and upload the binaries, both guides, example ZIP and preview video to a new GitHub release. Retain previous GitHub releases and keep only the latest desktop builds in the local release directory. This project uses no GitHub Actions for distribution.
