import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three";
import { hasCad, loadModel } from "./modelFixture";
import { defaults } from "../core/hardware";
import { poseInterferences } from "../core/interference";
import table from "../core/interferenceTable.json";
import { rest } from "../core/model";
import { createContactHighlight, createServoHighlight, servoCase } from "../src/viewport/servoHighlight";

test("selected case follows the loaded model, excluding wires, shafts, and previous selections", { skip: !hasCad }, async () => {
  const scene = await loadModel();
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

test("yellow overlays resolve every lookup pair and detach without touching the source meshes", { skip: !hasCad }, async () => {
  const scene = await loadModel();
  const highlight = createContactHighlight();
  const meshes = table.parts.map(name => {
    const object = scene.getObjectByName(name);
    assert.ok(object instanceof T.Mesh, name);
    return object;
  });
  const parts = new Set<string>();
  poseInterferences({ ...rest, gaze_ud: 0, lid_tl: 1 }, undefined, parts);
  assert.deepEqual([...parts], ["LidBR_85", "EyeAdaptor_95"]);
  const materials = new Set<T.Material>();
  for (const mesh of meshes) {
    const count = mesh.children.length;
    highlight.select([mesh]);
    const passes = mesh.children.slice(count);
    highlight.select([mesh]);
    assert.equal(mesh.children.length, count + 2);
    for (const [i, pass] of passes.entries()) {
      assert.ok(pass instanceof T.Mesh);
      assert.equal(pass.geometry, mesh.geometry);
      assert.equal(pass.layers.test(new T.Raycaster().layers), false);
      assert.equal(pass.material.color.getHex(), i ? 0xffdb00 : 0xffde18);
      assert.equal(pass.material.depthFunc, i ? T.GreaterDepth : T.EqualDepth);
      assert.equal(pass.material.depthWrite, false);
      materials.add(pass.material);
    }
    highlight.select([]);
    assert.equal(mesh.children.length, count);
  }
  let disposed = 0;
  for (const m of materials) m.addEventListener("dispose", () => disposed++);
  highlight.dispose();
  assert.equal(disposed, 2);
});
