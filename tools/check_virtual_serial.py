"""Exercise the real Electron serial binding with an isolated POSIX pseudo-terminal."""
import os
from pathlib import Path
import pty
import select
import statistics
import subprocess
import time
import tty

ROOT = Path(__file__).resolve().parents[1]


def main():
    master, slave = pty.openpty()
    tty.setraw(slave)
    env = dict(os.environ, ROBOTHEAD_TEST_PTY=os.ttyname(slave),
               npm_config_cache=str(ROOT / ".cache/npm"),
               ELECTRON_CACHE=str(ROOT / ".cache/electron"),
               ELECTRON_BUILDER_CACHE=str(ROOT / ".cache/electron-builder"))
    proc = subprocess.Popen(["node", "scripts/run.cjs", "smoke"], cwd=ROOT / "app", env=env)
    incoming, lines, stamps = b"", [], []
    deadline = time.monotonic() + 60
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
                    os.write(master, b"PONG,B0:1,B1:0\n")
                if line == "STOP":
                    os.write(master, b"OK:STOP\n")
                if line.startswith("F,0:"):
                    stamps.append(time.monotonic())
        assert proc.returncode == 0
        assert {"PING", "ADDR,40,41", "J,0,0,72", "STOP"} <= set(lines)
        assert len(stamps) >= 10 and sum(s.startswith("F,1:") for s in lines) == len(stamps)
        interval = statistics.median(b-a for a,b in zip(stamps, stamps[1:]))
        assert .031 <= interval <= .055, interval
        print(f"虚拟串口通过：每块板 {len(stamps)} 帧，中位间隔 {interval*1000:.1f} ms")
    finally:
        if proc.poll() is None:
            proc.terminate()
        os.close(slave)
        os.close(master)


if __name__ == "__main__":
    main()
