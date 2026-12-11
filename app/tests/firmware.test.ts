import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { arduinoPlayer } from "../shared/arduinoPlayer";

const scratch = mkdtempSync(join(tmpdir(), "nano-wire-"));
const harness = resolve("tests/firmware");
const compiler = process.env.CXX || "c++";
function run(bin: string, args: string[]) {
  const result = spawnSync(bin, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || String(result.signal));
}
before(() => {
  for (const variant of ["live", "auto", "trigger", "single"]) {
    // The one-board fixture exercises the player's channel-derived mask independently
    // of Studio's 21-channel, two-board profile validator.
    writeFileSync(join(scratch, "player.inc"), [
      "const uint8_t address[2] = {0x40,0x41};",
      "const uint32_t START_DELAY_MS = 10;",
      "const uint8_t LOOP_SHOW = 0, AUTO_START = " + Number(variant === "auto") + ";",
      "const uint8_t REST_POSE[] = {" + (variant === "single" ? "16,90" : "0,90,16,90") + "};",
      "const uint8_t EVENTS[] = {40,0,2,0,110,16,80};",
      arduinoPlayer,
    ].join("\n"));
    run(compiler, ["-std=c++17", "-I", harness, "-I", scratch,
      "-I", resolve("../firmware/robot_head_nano"), ...(variant === "live" ? ["-DLIVE"] : []),
      join(harness, "exercise.cpp"), "-o", join(scratch, variant)]);
  }
});
after(() => rmSync(scratch, { recursive: true, force: true }));

for (const [variant, scenario, description] of [
  ["live", "collision", "HOME freshly probes both addresses and writes zero PWM registers if a required board is missing"],
  ["live", "interlock", "reset, malformed masks and repeated writes to one board cannot unlock the full head"],
  ["live", "bench", "both single-board masks isolate all H, J and F writes"],
  ["live", "unplug", "a board disappearing after preflight or after RESUME locks the other board before its next PWM write"],
  ["live", "fault", "a mid-frame I2C failure aborts homing and invalidates both board acknowledgements"],
  ["auto", "missing", "standalone boot with a missing board locks out auto-start and writes zero rest angles"],
  ["trigger", "recovery", "an event NACK stops the player, blocks GO and D2, and HOME retries failed rest writes"],
  ["single", "single", "standalone HOME initializes only the boards addressed by the rest table"],
]) test(description, () => run(join(scratch, variant), [scenario]));
