import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { defaults } from "../shared/hardware";
import { applyRigKinematics } from "../shared/kinematics";
import { groupIds, rest, type Dof, type Group, type Pose } from "../shared/model";
import {
  beginPartDrag, highlightedMeshesForGroup, resolvePartDragTarget, updatePartDrag, type PartDragSession,
} from "../src/partManipulator";

async function load() {
  const bytes = await readFile("public/models/robot_head.glb");
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "");
  scene.updateMatrixWorld(true);
  return scene;
}

const partNames: Record<Group, readonly string[]> = {
  gaze: ["eye_L", "eye_R"],
  lids: ["lid_TL", "lid_BL", "lid_TR", "lid_BR"],
  brows: ["brow_L", "brow_R"],
  jaw: ["jaw_group"],
  lips: ["lip_UL", "lip_UR", "lip_LL", "lip_LR"],
  cheeks: ["cheek_UL", "cheek_UR", "cheek_LL", "cheek_LR"],
  tongue: ["tongue"],
};

function node(root: T.Object3D, name: string) {
  const found = root.getObjectByName(name);
  assert.ok(found, name);
  return found;
}

function surface(root: T.Object3D, name: string) {
  const mesh = node(root, name).children.find(child => (child as T.Mesh).isMesh);
  assert.ok(mesh, name);
  return mesh as T.Mesh;
}

function browPoint(mesh: T.Mesh, u: number) {
  const positions = mesh.geometry.getAttribute("position") as T.BufferAttribute;
  const box = new T.Box3().setFromBufferAttribute(positions);
  const point = box.getCenter(new T.Vector3());
  point.x = T.MathUtils.lerp(box.min.x, box.max.x, mesh.parent!.name === "brow_L" ? u : 1 - u);
  return mesh.localToWorld(point);
}

const width = 960, height = 640, clientX = 385, clientY = 281;
const profile = defaults();
const neutral: Pose = { ...rest, jaw_open: .5, lid_tl: .5, lid_bl: .5, lid_tr: .5, lid_br: .5 };
const views = { front: [0, .05, 5.35], threeQuarter: [3.5, 1.2, 4.1] } as const;

function cameraAt(position: readonly [number, number, number]) {
  const camera = new T.PerspectiveCamera(32, width / height, .02, 60);
  camera.position.fromArray(position);
  camera.lookAt(0, -.03, 0);
  camera.updateMatrixWorld();
  return camera;
}

function setPose(root: T.Object3D, pose: Pose, rigProfile = profile) {
  assert.ok(applyRigKinematics(root, pose, rigProfile));
  root.updateMatrixWorld(true);
}

function vertex(mesh: T.Mesh, index: number) {
  const positions = mesh.geometry.getAttribute("position");
  return mesh.localToWorld(new T.Vector3().fromBufferAttribute(positions, index));
}

function frontVertex(mesh: T.Mesh) {
  const positions = mesh.geometry.getAttribute("position");
  let tip = 0;
  for (let i = 1; i < positions.count; i++)
    if (positions.getZ(i) > positions.getZ(tip)) tip = i;
  return tip;
}

function browVertex(mesh: T.Mesh, u: number) {
  const x = mesh.worldToLocal(browPoint(mesh, u)).x;
  const positions = mesh.geometry.getAttribute("position");
  let closest = 0;
  for (let i = 1; i < positions.count; i++)
    if (Math.abs(positions.getX(i) - x) < Math.abs(positions.getX(closest) - x)) closest = i;
  return closest;
}

function screen(world: T.Vector3, camera: T.Camera) {
  const p = world.clone().project(camera);
  return new T.Vector2((p.x + 1) * width / 2, (1 - p.y) * height / 2);
}

function dragParams(root: T.Object3D, camera: T.Camera, hitObject: T.Mesh, hitWorldPoint: T.Vector3,
  activeGroup: Group, pose = neutral) {
  return { root, camera, width, height, profile, pose, hitObject, hitWorldPoint, activeGroup, clientX, clientY };
}

// Independently command the rig through a tenth of its travel and observe a
// physical vertex. This reference never reads the manipulator's vectors.
function observedAxis(root: T.Object3D, camera: T.Camera, mesh: T.Mesh, i: number, pose: Pose, dofs: readonly Dof[]) {
  const before = screen(vertex(mesh, i), camera), moved = { ...pose };
  for (const d of dofs) moved[d] += .1;
  setPose(root, moved);
  const travel = screen(vertex(mesh, i), camera).sub(before).divideScalar(.1);
  setPose(root, pose);
  return travel;
}

function checkAxis(session: PartDragSession, travel: T.Vector2) {
  const d = session.target.dofs[0], base = session.basePose[d];
  assert.ok(travel.length() > .01, d + " test vertex must move");
  const along = travel.clone().setLength(10);
  const forward = updatePartDrag(session, clientX + along.x, clientY + along.y).patch[d]! - base;
  const across = updatePartDrag(session, clientX - along.y, clientY + along.x).patch[d]! - base;
  assert.ok(forward > 0 && Math.abs(across) < .12 * forward, d + " must follow the projected surface");
  const expected = T.MathUtils.clamp(travel.length(), 55, 220);
  assert.ok(Math.abs(10 / forward - expected) < .18 * expected, d + " full-travel pixel length");
}

test("each mechanism highlights exactly its visible CAD surfaces and shares none with another group", async () => {
  const root = await load(), seen = new Set<T.Mesh>();
  for (const group of groupIds) {
    // The exported surfaces are immediate mesh children. The jaw also parents
    // independent lip, tongue and hardware assemblies, each with its own meshes.
    const expected = partNames[group].flatMap(name =>
      node(root, name).children.filter(child => (child as T.Mesh).isMesh));
    const meshes = highlightedMeshesForGroup(root, group);
    assert.ok(meshes.length > 0, group);
    assert.deepEqual(meshes.map(m => m.name).sort(), expected.map(m => m.name).sort(), group);
    for (const mesh of meshes) {
      assert.ok(!seen.has(mesh), mesh.name);
      seen.add(mesh);
    }
  }
  const jaw = node(root, "jaw_group"), teeth = node(root, "Part_1_121") as T.Mesh;
  assert.ok(highlightedMeshesForGroup(root, "jaw").includes(teeth));
  for (const name of ["servo_test", "link_test", "carrier_test", "horn_test", "shell", "SkullFrame_60"]) {
    const parent = new T.Group();
    parent.name = name;
    parent.userData.shell = name === "shell";
    const copy = teeth.clone() as T.Mesh;
    parent.add(copy);
    jaw.add(parent);
    assert.ok(!highlightedMeshesForGroup(root, "jaw").includes(copy), name);
    assert.equal(resolvePartDragTarget(copy, new T.Vector3(), root, "jaw"), null, name);
  }
  const nested = new T.Group(), copy = teeth.clone();
  jaw.add(nested);
  nested.add(copy);
  assert.ok(highlightedMeshesForGroup(root, "jaw").includes(copy));
  copy.material = new T.MeshBasicMaterial({ visible: false });
  assert.ok(!highlightedMeshesForGroup(root, "jaw").includes(copy));
  assert.equal(resolvePartDragTarget(copy, new T.Vector3(), root, "jaw"), null);
  teeth.visible = false;
  assert.ok(!highlightedMeshesForGroup(root, "jaw").includes(teeth));
  jaw.visible = false;
  assert.deepEqual(highlightedMeshesForGroup(root, "jaw"), []);
  assert.deepEqual(highlightedMeshesForGroup(root, "tongue"), []);
});

test("a hit belongs only to its nearest active mechanism, including the lips and tongue inside the jaw", async () => {
  const root = await load();
  for (const group of groupIds) {
    for (const name of partNames[group]) {
      const mesh = surface(root, name);
      const point = group === "brows" ? browPoint(mesh, .5) : mesh.getWorldPosition(new T.Vector3());
      const id = name.toLowerCase();
      const dofs = group === "gaze" ? ["gaze_lr", "gaze_ud"]
        : group === "brows" ? [id + "_head", id + "_tail"]
        : group === "jaw" ? ["jaw_open"] : group === "tongue" ? ["tongue_ud"] : [id];
      for (const active of groupIds) {
        assert.deepEqual(resolvePartDragTarget(mesh, point, root, active), active === group ? {
          group, nodeName: name, dofs, field: "3d:" + dofs.join(","),
          mode: group === "gaze" ? "gaze2d" : "axis1d",
        } : null, name + " / " + active);
      }
    }
  }
  for (const name of ["servo_lip_ll", "servo_shaft_tongue_ud", "link_lip_lr", "carrier_brow_r_tail", "skull_static"]) {
    const mesh = surface(root, name);
    for (const group of groupIds)
      assert.equal(resolvePartDragTarget(mesh, new T.Vector3(), root, group), null, mesh.name);
  }
  const lowerLip = surface(root, "lip_LL");
  assert.equal(resolvePartDragTarget(lowerLip, new T.Vector3(), node(root, "eye_L"), "lips"), null);
  node(root, "jaw_group").visible = false;
  assert.equal(resolvePartDragTarget(lowerLip, new T.Vector3(), root, "lips"), null);
});

test("both brow hit zones run from nose to temple, including the two boundaries in the linked middle", async () => {
  const root = await load();
  root.position.set(2, -.7, 1);
  root.rotation.set(.2, 1.1, -.3);
  root.scale.set(1.5, .9, 1.2);
  for (const name of partNames.brows) {
    const mesh = surface(root, name);
    const head = name.toLowerCase() + "_head", tail = name.toLowerCase() + "_tail";
    for (const u of [.1, .3499, .35, .5, .65, .6501, .9]) {
      const expected = u < .35 ? [head] : u > .65 ? [tail] : [head, tail];
      const target = resolvePartDragTarget(mesh, browPoint(mesh, u), root, "brows");
      assert.ok(target);
      assert.deepEqual(target.dofs, expected, name + " at " + u);
      assert.equal(target.field, "3d:" + expected.join(","));
    }
  }
});

for (const [view, position] of Object.entries(views)) {
  test(view + " camera opens the jaw down, upper lids up and lower lids down", async () => {
    const root = await load(), camera = cameraAt(position);
    for (const [name, dof, group, openY] of [
      ["Part_1_121", "jaw_open", "jaw", 1],
      ["lid_TL", "lid_tl", "lids", -1], ["lid_BL", "lid_bl", "lids", 1],
      ["lid_TR", "lid_tr", "lids", -1], ["lid_BR", "lid_br", "lids", 1],
    ] as const) {
      setPose(root, neutral);
      const mesh = group === "jaw" ? node(root, name) as T.Mesh : surface(root, name);
      const tip = frontVertex(mesh), point = vertex(mesh, tip), before = screen(point, camera);
      const params = dragParams(root, camera, mesh, point, group);
      assert.equal(beginPartDrag({ ...params, activeGroup: "tongue" }), null);
      const session = beginPartDrag(params);
      assert.ok(session, name);
      assert.ok(vertex(mesh, tip).distanceTo(point) < 1e-10, name + " restored after calibration");
      for (const sign of [-1, 1]) {
        const { patch, field } = updatePartDrag(session, clientX, clientY + sign * openY * 16);
        assert.equal(field, "3d:" + dof);
        assert.deepEqual(Object.keys(patch), [dof]);
        assert.ok(sign * (patch[dof]! - neutral[dof]) > .01, name);
        setPose(root, { ...neutral, ...patch });
        const moved = screen(vertex(mesh, tip), camera);
        assert.ok(sign * openY * (moved.y - before.y) > .2, name + " surface follows the pointer");
        const limit = updatePartDrag(session, clientX, clientY + sign * openY * 10000);
        assert.equal(limit.patch[dof], sign > 0 ? 1 : 0);
      }
      assert.equal(updatePartDrag(session, clientX, clientY).patch[dof], neutral[dof]);
    }
  });

  test(view + " camera lifts the grabbed elastic brow vertex at the head, middle and tail", async () => {
    const root = await load(), camera = cameraAt(position);
    const pose = { ...neutral, brow_l_head: .39, brow_r_head: .39, brow_l_tail: .54, brow_r_tail: .54 };
    for (const side of ["l", "r"] as const) {
      const mesh = surface(root, "brow_" + side.toUpperCase());
      const head = `brow_${side}_head` as const, tail = `brow_${side}_tail` as const;
      for (const u of [.1, .5, .9]) {
        setPose(root, pose);
        const i = browVertex(mesh, u), point = vertex(mesh, i), before = screen(point, camera);
        const localBefore = mesh.worldToLocal(point.clone());
        const dofs = u < .35 ? [head] : u > .65 ? [tail] : [head, tail];
        const travel = observedAxis(root, camera, mesh, i, pose, dofs);
        const session = beginPartDrag(dragParams(root, camera, mesh, point, "brows", pose));
        assert.ok(session);
        assert.deepEqual(session.target.dofs, dofs);
        assert.ok(vertex(mesh, i).distanceTo(point) < 1e-10);
        checkAxis(session, travel);
        const { patch, field } = updatePartDrag(session, clientX, clientY - 16);
        assert.equal(field, "3d:" + dofs.join(","));
        assert.deepEqual(Object.keys(patch), dofs);
        for (const d of dofs) {
          assert.ok(patch[d]! > pose[d]);
          assert.ok(Math.abs((patch[d]! - pose[d]) - (patch[dofs[0]]! - pose[dofs[0]])) < 1e-10);
        }
        setPose(root, { ...pose, ...patch });
        const after = vertex(mesh, i);
        assert.ok(mesh.worldToLocal(after.clone()).distanceTo(localBefore) > .0001);
        assert.ok(screen(after, camera).y < before.y - .2, field + " raises the geometry");
      }
    }
  });

  test(view + " camera steers either eye right and up and separates yaw and pitch on oblique drags", async () => {
    const root = await load(), camera = cameraAt(position);
    setPose(root, neutral);
    for (const name of partNames.gaze) {
      const mesh = surface(root, name), i = frontVertex(mesh), point = vertex(mesh, i);
      const yaw = observedAxis(root, camera, mesh, i, neutral, ["gaze_lr"]);
      const pitch = observedAxis(root, camera, mesh, i, neutral, ["gaze_ud"]);
      const session = beginPartDrag(dragParams(root, camera, mesh, point, "gaze"));
      assert.ok(session);
      assert.ok(vertex(mesh, i).distanceTo(point) < 1e-10);
      assert.ok(updatePartDrag(session, clientX + 14, clientY).patch.gaze_lr! > .5);
      assert.ok(updatePartDrag(session, clientX, clientY - 14).patch.gaze_ud! > .5);
      for (const axis of [yaw, pitch]) axis.clampLength(70, 180);
      for (const [lr, ud] of [[.16, 0], [0, .14], [.15, -.17]]) {
        const drag = yaw.clone().multiplyScalar(lr).addScaledVector(pitch, ud);
        const { patch, field } = updatePartDrag(session, clientX + drag.x, clientY + drag.y);
        assert.equal(field, "3d:gaze_lr,gaze_ud");
        assert.deepEqual(Object.keys(patch), ["gaze_lr", "gaze_ud"]);
        assert.ok(Math.abs(patch.gaze_lr! - (.5 + lr)) < .012, name + " yaw");
        assert.ok(Math.abs(patch.gaze_ud! - (.5 + ud)) < .012, name + " pitch");
      }
      const diagonal = yaw.clone().add(pitch).multiplyScalar(10);
      assert.deepEqual(updatePartDrag(session, clientX + diagonal.x, clientY + diagonal.y).patch,
        { gaze_lr: 1, gaze_ud: 1 });
    }
  });

  test(view + " camera drags every lip, mouth corner and tongue along its measured travel", async () => {
    const root = await load(), camera = cameraAt(position);
    const pose = { ...neutral, jaw_open: .72, cheek_ll: .42, cheek_ur: .58 };
    for (const group of ["lips", "cheeks", "tongue"] as const) {
      for (const name of partNames[group]) {
        setPose(root, pose);
        const mesh = group === "tongue" ? node(root, "TongueSculpt_129") as T.Mesh : surface(root, name);
        const i = frontVertex(mesh), point = vertex(mesh, i), before = screen(point, camera);
        const d = (group === "tongue" ? "tongue_ud" : name.toLowerCase()) as Dof;
        const travel = observedAxis(root, camera, mesh, i, pose, [d]);
        const session = beginPartDrag(dragParams(root, camera, mesh, point, group, pose));
        assert.ok(session);
        assert.ok(vertex(mesh, i).distanceTo(point) < 1e-10, d + " restored after calibration");
        checkAxis(session, travel);
        for (const sign of [-1, 1]) {
          // With an open jaw the tongue tip can turn back in the front projection.
          // Check motion local to this grab on each side of its starting pose.
          const drag = travel.clone().setLength(sign * 4);
          const { patch, field } = updatePartDrag(session, clientX + drag.x, clientY + drag.y);
          assert.deepEqual(Object.keys(patch), [d]);
          assert.equal(field, "3d:" + d);
          assert.ok(sign * (patch[d]! - pose[d]) > .01);
          setPose(root, { ...pose, ...patch });
          const moved = screen(vertex(mesh, i), camera).sub(before);
          const alignment = moved.clone().normalize().dot(drag.clone().normalize());
          assert.ok(alignment > .9, `${name} ${pose[d]} → ${patch[d]}: ${moved.toArray()} px for ${drag.toArray()} px`);
        }
      }
    }
  });
}

test("calibration restores the whole posed rig and pointer updates use an immutable snapshot", async () => {
  const root = await load(), camera = cameraAt(views.threeQuarter);
  const pose = { ...neutral, jaw_open: .76, gaze_lr: .98, gaze_ud: .03, brow_l_head: .24, brow_l_tail: .71 };
  setPose(root, pose);
  const frames = new Map<T.Object3D, T.Matrix4>();
  root.traverse(n => frames.set(n, n.matrixWorld.clone()));
  const buffers = partNames.brows.flatMap(name => {
    const geometry = surface(root, name).geometry;
    return ["position", "normal"].map(key => ({ geometry, key, bytes: geometry.getAttribute(key).array.slice() }));
  });
  for (const group of groupIds) {
    const mesh = surface(root, partNames[group][0]);
    const i = group === "brows" ? browVertex(mesh, .5) : frontVertex(mesh);
    const point = vertex(mesh, i), hit = point.clone(), input = { ...pose };
    const session = beginPartDrag(dragParams(root, camera, mesh, point, group, input));
    assert.ok(session);
    assert.deepEqual(point, hit);
    assert.deepEqual(input, pose);
    const result = updatePartDrag(session, clientX + 12, clientY - 10);
    input[session.target.dofs[0]] = 1;
    assert.deepEqual(session.basePose, pose);
    assert.deepEqual(updatePartDrag(session, clientX + 12, clientY - 10), result);
    assert.ok([session, session.basePose, session.target, session.target.dofs, session.vectors,
      ...session.vectors].every(Object.isFrozen));
    for (const [n, saved] of frames) assert.ok(n.matrixWorld.equals(saved), group + " left " + n.name + " moved");
    for (const { geometry, key, bytes } of buffers) assert.deepEqual(geometry.getAttribute(key).array, bytes);
  }
});

test("full-travel sensitivity is bounded at both zoom extremes and keeps the same visual direction when wiring is reversed", async () => {
  const root = await load(), camera = cameraAt(views.front), custom = defaults();
  const yaw = custom.servos.find(s => s.dof === "gaze_lr")!;
  yaw.reverse = !yaw.reverse;
  const pose = { ...neutral, jaw_open: 1, gaze_lr: 1, gaze_ud: 0 };
  setPose(root, pose, custom);
  for (const [zoom, axisLength, gazeLength] of [[.05, 55, 70], [40, 220, 180]]) {
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    for (const group of ["jaw", "gaze"] as const) {
      const mesh = group === "jaw" ? node(root, "Part_1_121") as T.Mesh : surface(root, "eye_R");
      const point = vertex(mesh, frontVertex(mesh));
      camera.lookAt(point);
      const session = beginPartDrag({ ...dragParams(root, camera, mesh, point, group, pose), profile: custom });
      assert.ok(session);
      for (const v of session.vectors)
        assert.ok(Math.abs(Math.hypot(v.x, v.y) - (group === "jaw" ? axisLength : gazeLength)) < 1e-8);
      if (group === "jaw") assert.ok(updatePartDrag(session, clientX, clientY - 15).patch.jaw_open! < 1);
      else assert.ok(updatePartDrag(session, clientX - 15, clientY).patch.gaze_lr! < 1, "drag left from the visual right stop");
    }
  }
});

test("a middle brow grabbed at opposing limits can still be dragged in both directions", async () => {
  const root = await load(), camera = cameraAt(views.threeQuarter);
  const pose = { ...neutral, brow_r_head: 0, brow_r_tail: 1 };
  setPose(root, pose);
  const mesh = surface(root, "brow_R"), point = vertex(mesh, browVertex(mesh, .5));
  const session = beginPartDrag(dragParams(root, camera, mesh, point, "brows", pose));
  assert.ok(session);
  const up = updatePartDrag(session, clientX, clientY - 15).patch;
  const down = updatePartDrag(session, clientX, clientY + 15).patch;
  assert.ok(up.brow_r_head! > 0 && up.brow_r_tail === 1);
  assert.ok(down.brow_r_tail! < 1 && down.brow_r_head === 0);
});

test("a jaw moving straight down the sightline and collinear gaze axes stay controllable", async () => {
  const root = await load(), camera = new T.OrthographicCamera(-1.5, 1.5, 1, -1, .01, 20);
  setPose(root, neutral);
  const teeth = node(root, "Part_1_121") as T.Mesh, tip = frontVertex(teeth), point = vertex(teeth, tip);
  setPose(root, { ...neutral, jaw_open: .58 });
  const jawMotion = vertex(teeth, tip).sub(point);
  setPose(root, neutral);
  camera.position.copy(point).addScaledVector(jawMotion.normalize(), 4);
  camera.lookAt(point);
  const jaw = beginPartDrag(dragParams(root, camera, teeth, point, "jaw"));
  assert.ok(jaw);
  assert.equal(updatePartDrag(jaw, clientX + 20, clientY).patch.jaw_open, neutral.jaw_open);
  assert.ok(updatePartDrag(jaw, clientX, clientY + 12).patch.jaw_open! > neutral.jaw_open);

  const eye = surface(root, "eye_L"), i = frontVertex(eye), pupil = vertex(eye, i);
  setPose(root, { ...neutral, gaze_lr: .58 });
  const yawMotion = vertex(eye, i).sub(pupil).normalize();
  setPose(root, { ...neutral, gaze_ud: .58 });
  const pitchMotion = vertex(eye, i).sub(pupil).normalize();
  setPose(root, neutral);
  // Looking along a direction in their shared plane collapses these two
  // independent 3D motions onto a single line in the image.
  camera.position.copy(pupil).addScaledVector(yawMotion.add(pitchMotion).normalize(), 4);
  camera.lookAt(pupil);
  const gaze = beginPartDrag(dragParams(root, camera, eye, pupil, "gaze"));
  assert.ok(gaze);
  const [a, b] = gaze.vectors;
  assert.ok(Math.abs(a.x * b.y - a.y * b.x) < 1e-6);
  for (const [dx, dy] of [[1, 0], [0, 1], [-1, -1]]) {
    const { patch } = updatePartDrag(gaze, clientX + dx, clientY + dy);
    assert.ok(Math.abs(patch.gaze_lr! - .5) < .03 && Math.abs(patch.gaze_ud! - .5) < .03);
  }
  const { patch } = updatePartDrag(gaze, clientX + .2 * a.x, clientY + .2 * a.y);
  assert.ok(patch.gaze_lr! > .55 && patch.gaze_ud! < .45);
});
