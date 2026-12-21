import assert from "node:assert/strict";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const python = process.env.PYTHON;
const prefix = python ? [] : ["run", "--locked", "python"];
for (const method of ["SimplifierTests.test_missing_library", "SimplifierTests.test_unusable_library",
  "StreamTests.test_cadence_and_endpoints", "StreamTests.test_faults_are_detected"]) {
  test(method, () => {
    const result = spawnSync(python || "pixi", [...prefix, "-B", "-m", "unittest", "test_safety_tools." + method], {
      cwd: resolve("../tools"), encoding: "utf8",
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
  });
}
