import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const local = resolve(process.platform === "win32" ? "../.venv/Scripts/python.exe" : "../.venv/bin/python");
const python = process.env.PYTHON || (existsSync(local) ? local : "python3");
for (const method of ["SimplifierTests.test_missing_library", "SimplifierTests.test_unusable_library",
  "StreamTests.test_cadence_and_endpoints", "StreamTests.test_faults_are_detected"]) {
  test(method, () => {
    const result = spawnSync(python, ["-B", "-m", "unittest", "test_safety_tools." + method], {
      cwd:resolve("../tools"), encoding:"utf8",
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
  });
}
