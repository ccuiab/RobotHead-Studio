# RobotHead Studio

RobotHead Studio is an open-source motion editor for [Will Cogley’s animatronic head](https://nmrobots.com/collections/diy-tools). It coordinates 21 servos across 20 axes using a classic Arduino Nano and two PCA9685 boards. The two jaw servos move together.

[Download the app](https://github.com/ccuiab/RobotHead-Studio/releases/latest) · [English guide (PDF)](https://github.com/ccuiab/RobotHead-Studio/releases/latest/download/RobotHead-Studio-Guide-en.pdf) · [Chinese guide (PDF)](https://github.com/ccuiab/RobotHead-Studio/releases/latest/download/RobotHead-Studio-Guide-zh-CN.pdf) · [Development](DEVELOPMENT.md)

## Try a show offline

1. Download the macOS Apple silicon DMG or Windows x64 portable EXE and the [examples](https://github.com/ccuiab/RobotHead-Studio/releases/latest/download/RobotHead-Studio-Examples.zip). Extract the examples and keep each project beside its audio.
2. Choose **File → Open Project** and open [The Entertainer](examples/The%20Entertainer/entertainer.json). Leave **Sync to Robot** off. Press **Space** to play. The 61.2-second show uses all 20 axes, with curved gaze paths, alternating winks and a new stereo arrangement of [Scott Joplin’s score](https://www.loc.gov/item/2023864238/).
3. Open [lid-check.json](examples/lid-check.json). Select either red block to see the affected parts in yellow on the 3D head. The rough check leaves export available. Confirm clearance on the real mechanism.

## Connect the head

Review **Hardware** before moving a servo. Map channels, verify direction and calibrate one motor at a time. Export **Live Firmware** for USB control or **Standalone** for motion playback on the Nano. Audio plays on the computer.

Both desktop downloads include the fixed 3D assembly. Opening **Hardware** returns the preview to Home. Use **Go Home** only when the physical mechanism is ready to move.

## Build from source

Use Node.js 22.12 or later and npm. The source checkout runs as an editor without the mesh. Follow the [assembly instructions](DEVELOPMENT.md#local-cad-assembly) for a 3D build. From the repository root, run

```sh
node app/scripts/install.cjs
cd app
npm run dev
```

## Credits and license

CUI Chuhan’s code, firmware, example arrangements and guide text use the [MIT License](LICENSE). The desktop apps include a 3D visualization adapted from [Will Cogley’s mechanical design](https://github.com/will-cogley/RobotHead). The design, mesh and depictions of it are outside the MIT grant. See the [model credit](app/build/RobotHead-Model.txt) and the [creator’s project archive](https://willcogley.notion.site/). Third-party dependencies retain their own licenses.
