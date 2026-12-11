import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { CircleGeometry, Group, Mesh, PerspectiveCamera, Quaternion, Vector3 } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { defaults, validProfile } from "../shared/hardware";
import { servoSpecs } from "../shared/servoSpecs";
import { rest } from "../shared/model";
import { applyPose, mountFor, limitFan, resetFrontView } from "../src/Viewport";
import {
  applyServoIdEdit,
  layoutCallouts,
  safeJog,
  servoShaftDeltaRad,
} from "../src/servoLayout";

test("the startup camera and repeated front resets have the same position and target", () => {
  const camera = new PerspectiveCamera();
  const controls = new OrbitControls(camera);
  controls.enableDamping = true;
  for (const start of [new Vector3(), new Vector3(4, 2, -1)]) {
    camera.position.copy(start);
    controls.target.set(1, .3, 1);
    controls.update();
    resetFrontView(camera, controls);
    controls.update();
    assert.ok(camera.position.distanceTo(new Vector3(0, .05, 5.35)) < 1e-12);
    assert.deepEqual(controls.target.toArray(), [0, -.03, 0]);
    assert.ok(controls.enableDamping);
  }
});

test("all 21 clustered shaft labels fit without overlap at desktop and compact sizes", () => {
  for (const [width, height] of [
    [1100, 540],
    [690, 245],
    [450, 210],
  ]) {
    const anchors = defaults().servos.map(({ id }, i) => ({
      id,
      x: width / 2 + (i % 2),
      y: height / 2 + (i % 3),
    }));
    const boxes = layoutCallouts(anchors, width, height);
    assert.deepEqual(
      new Set(boxes.map((b) => b.id)),
      new Set(anchors.map((a) => a.id)),
    );
    assert.deepEqual(
      boxes,
      layoutCallouts([...anchors].reverse(), width, height),
    );
    for (const [i, a] of boxes.entries()) {
      assert.ok(a.width > 0 && a.height > 0 && a.x >= 0 && a.y >= 0);
      assert.ok(a.x + a.width <= width && a.y + a.height <= height);
      for (const b of boxes.slice(i + 1))
        assert.ok(
          a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y,
          a.id + " overlaps " + b.id,
        );
    }
  }
});

test("editing an occupied endpoint reports its owner and can swap across boards atomically", () => {
  const p = defaults(),
    before = structuredClone(p);
  const source = p.servos.find((s) => s.id === "gaze_lr")!;
  const other = p.servos.find(
    (s) => s.board !== source.board && s.dof !== "jaw_open",
  )!;
  const patch = { board: other.board, ch: other.ch, reverse: !source.reverse };
  assert.equal(applyServoIdEdit(p, source.id, patch).conflict?.id, other.id);
  const swapped = applyServoIdEdit(p, source.id, patch, true).profile!;
  assert.deepEqual(
    validProfile(swapped).servos,
    p.servos.map((s) => {
      if (s.id === other.id)
        return { ...s, board: source.board, ch: source.ch };
      if (s.id === source.id) return { ...s, ...patch };
      return s;
    }),
  );
  assert.deepEqual(p, before);
});

test("both the edited and displaced jaw servo stay on the linked board", () => {
  const p = defaults(),
    jaw = p.servos.find((s) => s.id === "JL")!,
    partner = p.servos.find((s) => s.id === "JR")!;
  const other = p.servos.find((s) => s.board !== jaw.board)!;
  for (const swap of [true, false]) {
    assert.match(
      applyServoIdEdit(p, jaw.id, { board: other.board }, swap).error!,
      /JL.*JR/,
    );
  }
  assert.match(
    applyServoIdEdit(p, other.id, { board: jaw.board, ch: jaw.ch }, true)
      .error!,
    /JL.*JR/,
  );
  const moved = applyServoIdEdit(p, jaw.id, { ch: partner.ch }, true).profile!;
  assert.equal(moved.servos.find((s) => s.id === partner.id)!.ch, jaw.ch);
  assert.equal(validProfile(moved), moved);
});

test("calibration accepts integer limits with strict ordering including full travel", () => {
  const p = defaults(),
    id = "gaze_lr";
  for (const patch of [
    { min: -1 },
    { min: 90 },
    { mid: 150 },
    { max: 181 },
    { min: 5.5 },
    { mid: NaN },
  ])
    assert.ok(applyServoIdEdit(p, id, patch).error);
  assert.ok(applyServoIdEdit(p, id, { min: 0, mid: 22, max: 180 }).profile);
});

test("mechanical travel starts at CAD zero and follows the mounted axis", () => {
  const s = defaults().servos.find((s) => s.id === "lip_ul")!;
  const calibrated = { ...s, min: 13, mid: 61, max: 177 };
  assert.ok(servoShaftDeltaRad(calibrated, 0.5) === 0);
  assert.ok(
    Math.abs(servoShaftDeltaRad(calibrated, 1) + (48 * Math.PI) / 180) < 1e-12,
  );
  assert.equal(
    servoShaftDeltaRad({ ...calibrated, reverse: !s.reverse }, 1),
    (116 * Math.PI) / 180,
  );
  for (const servo of defaults().servos)
    assert.ok(
      Math.abs(servoShaftDeltaRad(servo, servoSpecs[servo.id].cadZeroValue)) ===
        0,
    );
});

test("safe jog saturates at applied limits and only addresses the two jaw channels in a linked frame", () => {
  const p = defaults(),
    single = p.servos[0];
  assert.equal(
    safeJog(p, single, -9).command,
    `J,${single.board},${single.ch},${single.min}`,
  );
  const left = p.servos.find((s) => s.id === "JL")!,
    right = p.servos.find((s) => s.id === "JR")!;
  assert.notEqual(left.reverse, right.reverse);
  assert.equal(
    safeJog(p, right, 250).command,
    `F,${left.board}:${left.ch}=${left.min},${right.ch}=${right.max}`,
  );
});

test("real GLB face animates with a profile, including legacy assets without shaft nodes", async () => {
  const bytes = await readFile("public/models/robot_head.glb");
  const { scene } = await new GLTFLoader().parseAsync(
    Uint8Array.from(bytes).buffer,
    "",
  );
  applyPose(scene, { ...rest, gaze_lr: 1, jaw_open: 1 }, defaults());
  for (const s of defaults().servos.filter(s => s.id.startsWith("cheek_"))) {
    const note = mountFor(scene, s).info?.mountNote;
    assert.equal(note, servoSpecs[s.id].mountNote);
    assert.match(note!, /嘴角/);
  }
  assert.equal(scene.getObjectByName("eye_R")?.rotation.y, Math.PI / 6);
  assert.equal(
    scene.getObjectByName("jaw_group")?.rotation.x,
    (36 * Math.PI) / 180,
  );
});

test("21 mounted shafts always rotate from neutral about their local unit axes", () => {
  const root = new Group(),
    p = defaults();
  const neutral = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.52);
  for (const s of p.servos) {
    const body = new Group(),
      shaft = new Group();
    body.name = "servo_" + s.id;
    shaft.name = "servo_shaft_" + s.id;
    if (s.id !== "JL") shaft.userData.axis = [0, -4, 0];
    shaft.quaternion.copy(neutral);
    body.add(shaft);
    root.add(body);
  }
  for (const value of [1, 0, 0.5, 0.25, 0.25]) {
    const pose = { ...rest };
    for (const s of p.servos) pose[s.dof] = value;
    applyPose(root, pose, p);
    for (const s of p.servos) {
      const axis = s.id === "JL" ? new Vector3(1, 0, 0) : new Vector3(0, -1, 0);
      const expected = neutral
        .clone()
        .multiply(
          new Quaternion().setFromAxisAngle(axis, servoShaftDeltaRad(s, value)),
        );
      assert.ok(
        root
          .getObjectByName("servo_shaft_" + s.id)!
          .quaternion.angleTo(expected) < 1e-7,
      );
    }
  }
});

test("legacy anchors use mechanism pivots, including jaw-mounted lower lips", () => {
  const root = new Group();
  for (const name of ["jaw_group", "lip_LL", "eye_L"]) {
    const group = new Group();
    group.name = name;
    root.add(group);
  }
  const profile = defaults();
  for (const s of profile.servos) {
    const { mount, info } = mountFor(root, s);
    assert.equal(info, undefined);
    if (s.id === "lip_ll") assert.equal(mount.parent?.name, "lip_LL");
    if (s.dof === "jaw_open") assert.equal(mount.parent?.name, "jaw_group");
    if (s.id.startsWith("gaze")) assert.equal(mount.parent?.name, "eye_L");
    assert.ok(
      mount.getWorldPosition(new Vector3()).toArray().every(Number.isFinite),
    );
  }
});

test("fan lies in the neutral physical shaft plane and spans the applied asymmetric stops", () => {
  const servo = defaults().servos.find((s) => s.id === "gaze_ud")!;
  const root = new Group(),
    body = new Group(),
    shaft = new Group();
  body.name = "servo_" + servo.id;
  shaft.name = "servo_shaft_" + servo.id;
  body.rotation.set(0.1, 0.5, -0.62);
  shaft.position.set(2, -3, 1);
  shaft.rotation.set(0.33, 0.27, 0.69);
  shaft.userData = {
    axis: [0, -1, 0],
    hornDir: [0, 0, 1],
    cadAxis: "-X",
    modelType: "SG90",
    parentFrame: "jaw_group",
  };
  body.add(shaft);
  root.add(body);
  const neutral = shaft.getWorldQuaternion(new Quaternion());
  const { mount, info } = mountFor(root, servo);
  assert.equal(info?.cadAxis, "-X");
  assert.equal(info?.modelType, "SG90");
  assert.equal(mount.parent, body);
  assert.equal(mount.position.distanceTo(shaft.position), 0);
  applyPose(root, { ...rest, gaze_ud: 1 }, defaults());
  const orientation = mount.getWorldQuaternion(new Quaternion());
  for (const [local, expected] of [
    [new Vector3(1, 0, 0), new Vector3(0, 0, 1)],
    [new Vector3(0, 0, 1), new Vector3(0, -1, 0)],
  ])
    assert.ok(
      local
        .applyQuaternion(orientation)
        .distanceTo(expected.applyQuaternion(neutral)) < 1e-7,
    );
  const { fan } = limitFan(servo);
  const shape = (fan.children[0] as Mesh<CircleGeometry>).geometry.parameters;
  const ends = [0, 1].map((v) => servoShaftDeltaRad(servo, v));
  assert.ok(Math.abs(shape.thetaStart - Math.min(...ends)) < 1e-10);
  assert.ok(Math.abs(shape.thetaLength - Math.abs(ends[1] - ends[0])) < 1e-10);
});

test("a narrowed 80/90/100 calibration displays a 20 degree fan and matching shaft travel", () => {
  const s = {...defaults().servos.find(s => s.id === "gaze_ud")!, min:80, mid:90, max:100};
  const { fan } = limitFan(s);
  const shape = (fan.children[0] as Mesh<CircleGeometry>).geometry.parameters;
  assert.ok(Math.abs(shape.thetaLength * 180 / Math.PI - 20) < 1e-10);
  assert.ok(Math.abs(Math.abs(servoShaftDeltaRad(s, .75)) * 180 / Math.PI - 5) < 1e-10);
});
