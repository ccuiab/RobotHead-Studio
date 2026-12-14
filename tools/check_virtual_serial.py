"""Exercise the real Electron serial binding with an isolated POSIX pseudo-terminal."""
import argparse
import json
import os
from pathlib import Path
import select
import statistics
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]


def verify_stream(frames, reference):
    """Check both complete board frames, cadence and exact timeline endpoints."""
    assert len(frames) % 2 == 0 and len(frames) >= 4, len(frames)
    pairs = [frames[i:i + 2] for i in range(0, len(frames), 2)]
    for (_, b0), (_, b1) in pairs:
        assert b0.startswith("F,0:") and b1.startswith("F,1:"), (b0, b1)
    assert [line for _, line in pairs[0]] == reference["first"], pairs[0]
    assert [line for _, line in pairs[-1]] == reference["last"], pairs[-1]
    expected = reference["duration"] / 40
    gaps = [[b[board][0] - a[board][0] for a, b in zip(pairs, pairs[1:])] for board in (0, 1)]
    assert .90 * expected <= len(pairs) <= 1.10 * expected + 3, (
        len(pairs), expected, [round(ms * 1000) for ms in gaps[0]])
    for intervals in gaps:
        assert .031 <= statistics.median(intervals) <= .055 and max(intervals) <= .120, intervals
    elapsed = pairs[-1][0][0] - pairs[0][0][0]
    assert abs(elapsed - reference["duration"] / 1000) < .20, elapsed
    return len(pairs), statistics.median(gaps[0]), max(map(max, gaps))


def main():
    import pty
    import tty
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--packaged", action="store_true", help="exercise the packaged arm64 macOS app in a separate test profile")
    parser.add_argument("--app", type=Path, help="test a bundle in an isolated build directory")
    parser.add_argument("--reduce-motion", action="store_true", help="exercise macOS reduced-motion layout in the packaged app")
    args = parser.parse_args()
    if (args.reduce_motion or args.app) and not args.packaged:
        parser.error("--reduce-motion and --app require --packaged")
    cache = ROOT / ".cache" / ("studio-smoke-packaged" if args.packaged else "studio-smoke")
    command = ["node", "scripts/run.cjs", "smoke"]
    if args.packaged:
        bundle = args.app.resolve() if args.app else ROOT / "app/release/mac-arm64/RobotHead Studio.app"
        binary = bundle / "Contents/MacOS/RobotHead Studio"
        if not binary.is_file():
            parser.error("package the app with npm run build:mac first")
        command = [str(binary), "--studio-smoke"]
        if args.reduce_motion:
            command.append("--force-prefers-reduced-motion")
    master, slave = pty.openpty()
    tty.setraw(slave)
    env = dict(os.environ, ROBOTHEAD_TEST_PTY=os.ttyname(slave),
               ROBOTHEAD_DEV_DATA=str(cache),
               npm_config_cache=str(ROOT / ".cache/npm"),
               ELECTRON_CACHE=str(ROOT / ".cache/electron"),
               ELECTRON_BUILDER_CACHE=str(ROOT / ".cache/electron-builder"))
    env.pop("ELECTRON_RUN_AS_NODE", None)
    proc = subprocess.Popen(command, cwd=ROOT / "app", env=env)
    incoming, lines, frames = b"", [], []
    stopped, online = True, 3
    expected = homed = attempts = pings = 0
    calibrating = False
    requests, calibration, paired = set(), [], []

    def reply(message):
        os.write(master, (message + "\n").encode("ascii"))

    deadline = time.monotonic() + 75
    try:
        while proc.poll() is None:
            if time.monotonic() > deadline:
                raise TimeoutError("Electron serial test timed out")
            if not select.select([master], [], [], .1)[0]:
                continue
            incoming += os.read(master, 4096)
            while b"\n" in incoming:
                raw, incoming = incoming.split(b"\n", 1)
                line = raw.decode("ascii").strip()
                lines.append(line)
                if line == "PING" or line.startswith("ADDR,"):
                    if line.startswith("ADDR,"):
                        stopped, expected, homed = True, 0, 0
                        calibrating = False
                    if line == "PING":
                        pings += 1
                    online = 1 if pings == 3 else 3  # First PING following the HOME fault still finds only B0.
                    reply(f"PONG,B0:{online & 1},B1:{online >> 1},STOP:{int(stopped)},PWM:500-2500,CAL:2")
                    if line.startswith("ADDR,"):
                        reply("OK:ADDR")
                elif line.startswith("STOP,"):
                    number = line.split(",")[1]
                    assert number.isdecimal() and 0 < int(number) <= 2147483647 and number not in requests
                    requests.add(number)
                    stopped, expected, homed = True, 0, 0
                    calibrating = False
                    lines[-1] = "STOP"
                    reply("OK:" + line)
                elif line.startswith(("CALBEGIN,", "CAL,")):
                    command, number = line.rsplit(",", 1)
                    assert stopped and not expected and online == 3
                    assert number.isdecimal() and 0 < int(number) <= 2147483647 and number not in requests
                    requests.add(number)
                    if command == "CALBEGIN":
                        calibrating = True
                    else:
                        assert calibrating
                    if command in {"CAL,0,4,75", "CAL,0,4,73", "CAL,0,5,101"} and command not in calibration:
                        time.sleep(0.35)  # Keep the first target unconfirmed during the renderer assertion.
                    calibration.append(command)
                    reply("OK:" + line)
                elif line == "HOME" or line.startswith("HOME,"):
                    calibrating = False
                    attempts += 1
                    mask = int(line.split(",")[1]) if "," in line else 3
                    assert mask in (1, 2, 3)
                    stopped, expected, homed = True, 0, 0
                    if attempts == 1:
                        online = 1  # B1 disappears between discovery and HOME.
                    if mask & ~online:
                        reply("ERR:I2C,B1")
                    else:
                        expected = mask
                        reply("OK:HOME")
                elif line.startswith("H,"):
                    board = int(line[2])
                    assert stopped and expected & (1 << board)
                    homed |= 1 << board
                    reply(f"OK:H,B{board}")
                elif line == "RESUME":
                    assert expected and homed == expected
                    stopped = False
                    reply("OK:READY")
                elif line.startswith(("F,", "J,")):
                    assert not stopped and expected & (1 << int(line[2])), line
                    if line.startswith("F,1:0=") and line.count("=") == 2:
                        paired.append(line)
                    elif line.startswith("F,"):
                        frames.append((time.monotonic(), line))
                    reply(f"OK:{line[0]},B{line[2]}")
                else:
                    raise AssertionError(line)
        assert proc.returncode == 0
        assert {"PING", "ADDR,40,41", "J,0,0,120", "STOP"} <= set(lines)
        assert calibration == ["CALBEGIN", "CAL,0,4,75", "CAL,0,4,74", "CAL,0,4,73", "CAL,0,4,74",
                               "CALBEGIN", "CAL,0,5,100", "CAL,0,5,101", "CAL,0,5,102",
                               "CAL,0,5,101", "CAL,0,5,100", "CAL,0,5,101"], calibration
        assert paired == ["F,1:0=89,1=91", "F,1:0=90,1=90"], paired
        assert lines[:2] == ["PING", "ADDR,40,41"] and lines[2].startswith("CALBEGIN,")
        assert not any(line.startswith(("F,", "H,", "J,", "RESUME")) for line in lines[:lines.index("HOME,3")])
        assert lines.count("HOME,3") == 4 and lines.count("RESUME") == 3
        assert [line for line in lines if line.startswith("ADDR,")] == [
            "ADDR,40,41", "ADDR,40,42", "ADDR,40,41", "ADDR,40,43", "ADDR,40,41",
        ]
        assert [line for line in lines if line.startswith("J,")] == [
            "J,0,0,119", "J,0,0,120", "J,1,0,89", "J,1,0,88",
            "J,1,15,100", "J,1,15,101", "J,1,15,102", "J,1,15,103", "J,1,15,102",
        ]
        # Neither applying, discarding nor leaving Hardware emits a recovery command.
        assert lines[lines.index("J,1,15,103") + 1] == "J,1,15,102"
        assert lines.index("J,1,15,101") == lines.index("J,1,15,100") + 1
        remap = lines.index("ADDR,40,42")
        restore = lines.index("ADDR,40,41", remap)
        assert lines[remap - 1] == lines[restore - 1] == "STOP"
        editor_remap = lines.index("ADDR,40,43")
        assert lines[editor_remap - 1:editor_remap + 3] == ["STOP", "ADDR,40,43", "STOP", "ADDR,40,41"]
        factory = json.loads((ROOT / "app/shared/hardware_profile.json").read_text())["servos"]
        homes = [line for line in lines if line.startswith("H,")]
        assert len(homes) == 6
        for i, line in enumerate(homes):
            board = i % 2
            def natural(s):
                if s["id"] in ("JL", "JR"):
                    return s["max"] if s["reverse"] else s["min"]
                return s["mid"]
            expected = {s["ch"]: natural(s) for s in factory if s["board"] == board}
            if i == 2:
                del expected[0]  # lid_tl moved from B0/CH0 to B1/CH15.
            elif i == 3:
                expected[15] = 101
            assert line.startswith(f"H,{board}:")
            assert dict(tuple(map(int, pair.split("="))) for pair in line[4:].split(",")) == expected
        assert [line for line in lines[:restore] if line.startswith("F,")] == paired
        # The first manual PING after the stream marks entry into offline draw.
        draw = lines.index("PING", restore)
        assert not any(line.startswith(("F,", "J,", "H,")) for line in lines[draw:])
        failed = lines.index("HOME,3")
        assert lines[failed + 1] == "PING" and stopped, lines[failed:failed + 4]
        reference = json.loads((cache / "fixtures/serial-reference.json").read_text())
        count, median, longest = verify_stream(frames, reference)
        print(f"Virtual serial passed. {count} frames per board, median interval {median*1000:.1f} ms, maximum {longest*1000:.1f} ms")
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait()
        os.close(slave)
        os.close(master)


if __name__ == "__main__":
    main()
