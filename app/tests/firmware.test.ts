import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { firmware } from "../scripts/firmware";

const scratch = mkdtempSync(join(tmpdir(), "nano-wire-"));
const harness = resolve("tests/firmware");
const compiler = process.env.CXX || "c++";
function run(bin: string, args: string[]) {
  const result = spawnSync(bin, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || String(result.signal));
}
before(() => {
  writeFileSync(join(scratch, "robot_head_nano.ino"), firmware.live);
  for (const variant of ["live", "auto", "trigger", "single", "timing", "alternate"]) {
    // The one-board fixture exercises the player's channel-derived mask independently
    // of Studio's 21-channel, two-board profile validator.
    writeFileSync(join(scratch, "player.inc"), [
      "const uint8_t address[2] = {" + (variant === "alternate" ? "0x71,0x72" : "0x40,0x41") + "};",
      "const uint32_t START_DELAY_MS = 10;",
      "const uint8_t LOOP_SHOW = " + Number(variant === "timing") + ", AUTO_START = " + Number(variant === "auto") + ";",
      "const uint8_t REST_POSE[] = {" + (variant === "single" ? "16,90" : "0,90,16,90") + "};",
      "const uint8_t EVENTS[] = {" + (variant === "timing"
        ? "40, 1,32,110,80, 33,3,16,95, 65,88,2,0,90"
        : "40, 2,0,110,16,80") + "};",
      firmware.standalone,
    ].join("\n"));
    run(compiler, ["-std=c++17", "-I", harness, "-I", scratch,
      ...(variant === "live" ? ["-DLIVE"] : []),
      join(harness, "exercise.cpp"), "-o", join(scratch, variant)]);
  }
});
after(() => rmSync(scratch, { recursive: true, force: true }));

for (const [variant, scenario, description] of [
  ["live", "reciprocal", "reciprocal factory SUB aliases block CAL and HOME without register changes"],
  ["alternate", "reciprocal", "offline playback checks independent addressing before setup and HOME"],
  ["live", "sequence", "CAL:2 echoes a distinct sequence for repeated angles and rejects unnumbered or invalid requests"],
  ["live", "alias", "active ALLCALL and SUB aliases cannot hide behind merged MODE1 reads or receive a second PWM write"],
  ["live", "cal", "CAL acknowledges only the chosen channel and keeps whole-head motion locked"],
  ["live", "retained", "Nano restart preserves running PWM and refuses to revive sleeping channels"],
  ["live", "calFault", "CAL rejects stale, malformed, unprobed and out-of-mode writes"],
  ["live", "collision", "HOME freshly probes both addresses and writes zero PWM registers if a required board is missing"],
  ["live", "interlock", "reset, malformed masks and repeated writes to one board cannot unlock the full head"],
  ["live", "bench", "both single-board masks isolate all H, J and F writes"],
  ["live", "unplug", "a board disappearing after preflight or after RESUME locks the other board before its next PWM write"],
  ["live", "fault", "a mid-frame I2C failure aborts homing and invalidates both board acknowledgements"],
  ["auto", "missing", "standalone boot with a missing board locks out auto-start and writes zero rest angles"],
  ["live", "angles", "live firmware matches the same 500–2500 µs, 50 Hz reference for every degree"],
  ["trigger", "angles", "all integer angles retain both PWM truncations on both boards and serial status stays exact"],
  ["trigger", "recovery", "an event NACK stops the player, blocks GO and D2, and HOME retries failed rest writes"],
  ["single", "single", "standalone HOME initializes only the boards addressed by the rest table"],
  ["timing", "timing", "compact runs and all delay widths keep exact PWM order across pause, wrap and loop"],
]) test(description, () => run(join(scratch, variant), [scenario]));
