# RobotHead Studio

RobotHead Studio is an open-source motion editor for [Will Cogley’s animatronic head](https://nmrobots.com/collections/diy-tools). It coordinates 21 servos across 20 axes using a classic Arduino Nano and two PCA9685 boards. The two jaw servos move together.

[Download the app](https://github.com/ccuiab/RobotHead-Studio/releases/latest) · [English guide](https://github.com/ccuiab/RobotHead-Studio/releases/latest/download/RobotHead-Studio-Guide-en.pdf) · [Chinese guide](https://github.com/ccuiab/RobotHead-Studio/releases/latest/download/RobotHead-Studio-Guide-zh-CN.pdf) · [Development](DEVELOPMENT.md)

## Try a show offline

1. Download the macOS Apple silicon DMG or Windows x64 portable EXE and [The Entertainer project and soundtrack](https://github.com/ccuiab/RobotHead-Studio/releases/latest/download/RobotHead-Studio-Examples.zip). Extract the ZIP and keep the JSON and Ogg files together.
2. Choose **File → Open Project** and open [The Entertainer](examples/The%20Entertainer/entertainer.json). Leave **Sync to Robot** off. Press **Space** to play. The 61.2-second show uses all 20 axes, with curved gaze paths, alternating winks and a new stereo arrangement of [Scott Joplin’s score](https://www.loc.gov/item/2023864238/).
3. Choose **File → Save As** to keep a separate copy before editing. On Windows, use the menu at the top left. On macOS, use the system menu bar.

## Edit and reuse an action

Select a card in **Actions** to preview it offline. Edit up to four steps in **Action**. A yellow outline marks a draft. Switching cards keeps the latest draft per action for this session. **Discard** beside **Reset** returns to the saved action. **Save As** inside the action editor creates a separate action.

Use **Save** or **Update** in the editor before saving the project. The timeline, project file and Arduino export use saved actions. Closing the project loses any remaining drafts.

Use **+ Add** to insert at the playhead. Select a block to adjust its start, steps and gaps. Studio marks possible mechanical interference in red. See pages 2–5 of the guides for an editing exercise.

## Connect the head

1. With servo power off, check the channels in **Hardware**. Use **Export Arduino → Live Firmware** and upload the sketch to the Nano in Arduino IDE. Close Serial Monitor.
2. Open **Nano** in either workspace. Edit B0 and B1 directly if needed. **Apply** in this menu saves only the addresses. **Discard** cancels those edits. Select the port and connect. Check the **Nano**, **B0** and **B1** indicators. Use **PING** and **Log** to inspect replies.
3. Verify travel with the linkage detached. Use **Motor Test** below the 3D view to select any physical board (`B0`/`B1`) and channel (`CH0–CH15`) directly, then move it continuously with the `0–180°` slider, `-10° / -1° / +1° / +10°` buttons (hold `-`/`+` to rotate continuously), or the angle box and **Go**. Use **Assign →** when the tested channel differs from the motor selected in **Motor Map**. Edit **Board**, **CH**, **Reverse**, **Min°**, **Home°** and **Max°** directly in **Motor Map**; all 21 factory motors default to **90°** Home, and both jaw motors (`JL`, `JR`) are controlled independently with editable **Home°**. Focus any `Min°`, `Home°` or `Max°` cell—or use the top-right 3D pose preview pill (`Min`, `Home`, `Max`, `▶`)—to visualize its pose in 3D without moving real hardware. Select **Apply** to save the hardware profile.
4. Once all mechanisms can move safely, choose **Go Home** next to **Show Motors**. Check for **Unlocked**. Return to the editor and review the current pose before enabling **Sync to Robot**. Enabling sync can move the head immediately. Entering Hardware stops playback and disables sync.

**STOP** stays in the toolbar and is disabled offline. When connected, it locks movement while retaining PWM output. Keep a separate servo power cutoff accessible. The guides cover wiring, calibration and recovery on pages 6–10 and 12.

For playback without the computer, **Standalone Firmware** embeds the saved timeline in the Nano sketch. It homes at power-up even when waiting for the external D2 button or serial `GO`. Music stays on the computer. See page 11.

## Build from source

Install [Pixi](https://pixi.prefix.dev/latest/installation/) to set up Node.js, npm and the Python tools. On Apple Silicon the development environment requires macOS 14 or later. The source checkout runs as an editor without the mesh. Follow the [assembly instructions](DEVELOPMENT.md#local-cad-assembly) for a 3D build. From the repository root, run

```sh
pixi install --locked
pixi run setup
pixi run dev
```

## Credits and license

CUI Chuhan’s code, firmware, example arrangements and guide text use the [MIT License](LICENSE). The desktop apps include a 3D visualization adapted from [Will Cogley’s mechanical design](https://github.com/will-cogley/RobotHead). The design, mesh and depictions of it are outside the MIT grant. See the [model credit](app/build/RobotHead-Model.txt) and the [creator’s project archive](https://willcogley.notion.site/). Third-party dependencies retain their own licenses.
