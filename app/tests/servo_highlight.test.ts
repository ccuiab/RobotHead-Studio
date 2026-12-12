import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { defaults } from "../shared/hardware";
import { createServoHighlight, servoCase } from "../src/servoHighlight";

test("selected case follows the actual GLB, excluding wires, shafts, and previous selections", async () => {
  const bytes = await readFile("public/models/robot_head.glb");
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "");
  const highlight = createServoHighlight();
  let previous: T.Mesh | undefined;
  const materials = new Set<T.Material>();
  let disposed = 0;
  for (const { id } of defaults().servos) {
    const body = scene.getObjectByName("servo_" + id)!;
    highlight.select(body);
    if (previous) assert.equal(previous.children.length, 0);
    const casing = servoCase(body)!;
    assert.match(casing.name, /^J[LR]$/.test(id) ? /^Component2_/ : /^(SG90|MG90S)_case_/);
    assert.equal(casing.children.length, 2);
    for (const pass of casing.children) {
      assert.ok(pass instanceof T.Mesh);
      assert.equal(pass.geometry, casing.geometry);
      assert.equal(pass.layers.test(new T.Raycaster().layers), false);
      assert.equal(pass.material.depthWrite, false);
      materials.add(pass.material);
    }
    assert.equal((casing.children[1] as T.Mesh<T.BufferGeometry, T.Material>).material.depthFunc, T.GreaterDepth);
    previous = casing;
  }
  assert.equal(materials.size, 2);
  for (const m of materials) m.addEventListener("dispose", () => disposed++);
  highlight.select();
  assert.equal(previous?.children.length, 0);
  highlight.select(scene.getObjectByName("servo_JL"));
  highlight.dispose();
  assert.equal(servoCase(scene.getObjectByName("servo_JL")!)?.children.length, 0);
  assert.equal(disposed, 2);
});
