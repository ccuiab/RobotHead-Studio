"""Exercise the real Electron serial binding with an isolated POSIX pseudo-terminal."""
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
    assert .90 * expected <= len(pairs) <= 1.10 * expected + 3, (len(pairs), expected)
    gaps = [[b[board][0] - a[board][0] for a, b in zip(pairs, pairs[1:])] for board in (0, 1)]
    for intervals in gaps:
        assert .031 <= statistics.median(intervals) <= .055 and max(intervals) <= .120, intervals
    elapsed = pairs[-1][0][0] - pairs[0][0][0]
    assert abs(elapsed - reference["duration"] / 1000) < .20, elapsed
    return len(pairs), statistics.median(gaps[0]), max(map(max, gaps))


def main():
    import pty
    import tty
    master, slave = pty.openpty()
    tty.setraw(slave)
    env = dict(os.environ, ROBOTHEAD_TEST_PTY=os.ttyname(slave),
               npm_config_cache=str(ROOT / ".cache/npm"),
               ELECTRON_CACHE=str(ROOT / ".cache/electron"),
               ELECTRON_BUILDER_CACHE=str(ROOT / ".cache/electron-builder"))
    proc = subprocess.Popen(["node", "scripts/run.cjs", "smoke"], cwd=ROOT / "app", env=env)
    incoming, lines, frames = b"", [], []
    stopped, online = True, 3
    expected = homed = attempts = 0

    def reply(message):
        os.write(master, (message + "\n").encode("ascii"))

    deadline = time.monotonic() + 75
    try:
        while proc.poll() is None:
            if time.monotonic() > deadline:
                raise TimeoutError("Electron 串口验收超时")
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
                    online = 3  # The disconnected board is restored before the recovery PING.
                    reply(f"PONG,B0:{online & 1},B1:{online >> 1},STOP:{int(stopped)},PWM:500-2500")
                    if line.startswith("ADDR,"):
                        reply("OK:ADDR")
                elif line == "STOP":
                    stopped, expected, homed = True, 0, 0
                    reply("OK:STOP")
                elif line == "HOME" or line.startswith("HOME,"):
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
                    if line.startswith("F,"):
                        frames.append((time.monotonic(), line))
                    reply(f"OK:{line[0]},B{line[2]}")
                else:
                    raise AssertionError(line)
        assert proc.returncode == 0
        assert {"PING", "ADDR,40,41", "J,0,0,120", "STOP"} <= set(lines)
        assert lines.count("HOME,3") == 2 and lines.count("RESUME") == 1
        failed = lines.index("HOME,3")
        assert lines[failed + 1] == "PING" and stopped, lines[failed:failed + 4]
        reference = json.loads((ROOT / ".cache/studio-smoke/fixtures/serial-reference.json").read_text())
        count, median, longest = verify_stream(frames, reference)
        print(f"虚拟串口通过：每板 {count} 帧，中位间隔 {median*1000:.1f} ms，最大间隔 {longest*1000:.1f} ms")
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait()
        os.close(slave)
        os.close(master)


if __name__ == "__main__":
    main()
