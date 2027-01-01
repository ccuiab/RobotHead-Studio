import { readFileSync } from "node:fs";
import type { Firmware } from "../core/arduinoExport";

// Assemble the same self-contained sketches for Vite, the C++ harness and Nano checks.
const read = (name: string) => readFileSync(new URL(`../../firmware/${name}`, import.meta.url), "utf8");
const driver = read("common/pca9685.h").trimEnd();
function assemble(name: string) {
  const parts = read(name).split('#include "pca9685.h"');
  if (parts.length !== 2) throw Error(`Expected one PCA9685 driver include in ${name}`);
  return parts.join(driver);
}

export const firmware: Firmware = {
  live: assemble("live/live.ino"),
  standalone: assemble("standalone/player.h"),
};
