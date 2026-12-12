import assert from "node:assert/strict";
import test from "node:test";
import { projectWithPresets } from "../shared/demonstration";
import { BufferAttribute, CatmullRomCurve3, CircleGeometry, Matrix4, Mesh, Object3D, Quaternion, Raycaster, Vector3, Vector4 } from "three";
import { loadModel } from "./modelFixture";
import { angle, defaults, endpoint } from "../shared/hardware";
import { jointsFor, type Point, solveFiveBar } from "../shared/kinematics";
import { dofs, rest, type Pose } from "../shared/model";
import { modelDegrees, modelLimits } from "../shared/modelTravel";
import { servoSpecs } from "../shared/servoSpecs";
import { applyPose, limitFan, mountFor } from "../src/Viewport";
import { calibrationReference } from "../src/hardwareDraft";
import { servoShaftDeltaRad } from "../src/servoLayout";

async function load() {
  const scene = await loadModel();
  scene.updateMatrixWorld(true);
  return scene;
}
const profile = defaults();
const cad = { ...rest };
for (const s of profile.servos) cad[s.dof] = servoSpecs[s.id].cadZeroValue;
const uniform = (v: number) =>
  Object.fromEntries(dofs.map((d) => [d, v])) as Pose;

test("calibration references use each of the 21 motor directions and keep every other axis at Home without changing commands", async () => {
  const scene = await load();
  const wiring = defaults();
  const start = uniform(0.37);
  const shafts = wiring.servos.map(servo => scene.getObjectByName("servo_shaft_" + servo.id)!);
  for (const reversed of [false, true]) {
    for (const servo of wiring.servos) {
      servo.reverse = reversed;
      Object.assign(servo, { min: 61, mid: 77, max: 147 });
    }
    const commands = Object.fromEntries(wiring.servos.map(servo => [endpoint(servo), angle(servo, 0.29)]));
    const before = { ...commands };
    for (const servo of wiring.servos) {
      for (const key of ["min", "home", "max"] as const) {
        const value = key === "home" ? rest[servo.dof] : key === "min" ? (reversed ? 1 : 0) : (reversed ? 0 : 1);
        applyPose(scene, { ...rest, [servo.dof]: value }, wiring);
        const expected = shafts.map(shaft => shaft.quaternion.clone());
        applyPose(scene, start, wiring, commands, calibrationReference(servo, key));
        for (const [i, shaft] of shafts.entries()) {
          assert.ok(shaft.quaternion.angleTo(expected[i]) < 1e-7, `${servo.id} ${key}: ${shaft.name}`);
        }
      }
    }
    assert.deepEqual(commands, before);
  }
});

test("all 21 shafts reach the independent CAD stops with other controls at rest", async () => {
  const scene = await load();
  for (const servo of profile.servos) {
    const shaft = scene.getObjectByName("servo_shaft_" + servo.id)!;
    applyPose(scene, { ...rest, [servo.dof]: 0 }, profile);
    const start = shaft.quaternion.clone();
    const [lo] = modelLimits[servo.dof];
    for (const v of [0.25, 0.5, 0.8, 1]) {
      applyPose(scene, { ...rest, [servo.dof]: v }, profile);
      const mechanical = start.angleTo(shaft.quaternion) * 180 / Math.PI;
      const degrees = modelDegrees(servo.dof, v) - lo;
      assert.ok(Math.abs(mechanical - degrees) < 1e-7, servo.id);
    }
  }
});

test("every calibrated motor reaches the same CAD stops and resting geometry in both directions", async () => {
  const scene = await load(), calibrated = defaults();
  const shafts = profile.servos.map(s => scene.getObjectByName("servo_shaft_" + s.id)!);
  for (const reverse of [false, true]) {
    for (const [i, servo] of calibrated.servos.entries()) {
      servo.reverse = reverse !== profile.servos[i].reverse;
      servo.min = 74;
      servo.mid = 93;
      servo.max = 112;
    }
    for (const pose of [uniform(0), rest, uniform(1)]) {
      applyPose(scene, pose, profile);
      const expected = shafts.map(shaft => shaft.quaternion.clone());
      const commands = Object.fromEntries(calibrated.servos.map(s => [endpoint(s), angle(s, pose[s.dof])]));
      for (const angles of [undefined, commands]) {
        applyPose(scene, angles ? uniform(0.5) : pose, calibrated, angles);
        for (const [i, shaft] of shafts.entries())
          assert.ok(shaft.quaternion.angleTo(expected[i]) < 1e-7, shaft.name + " reverse=" + reverse);
      }
    }
  }
});

test("74° becomes the original 60° gaze limit as soon as the preview profile changes", async () => {
  const scene = await load(), draft = defaults(), eye = scene.getObjectByName("eye_R")!;
  const gaze = draft.servos.find(s => s.id === "gaze_ud")!;
  const route = endpoint(gaze);
  const orientation = (degrees: number, applied = profile) => {
    applyPose(scene, rest, applied, { [route]: degrees });
    return eye.getWorldQuaternion(new Quaternion());
  };
  const limit = orientation(60), level = orientation(90), opposite = orientation(124);
  assert.ok(orientation(74).angleTo(limit) > 0.01);
  Object.assign(gaze, { min: 74, mid: 93, max: 112 });
  for (const [degrees, expected] of [[0, limit], [74, limit], [93, level], [112, opposite], [180, opposite]] as const)
    assert.ok(orientation(degrees, draft).angleTo(expected) < 1e-7, String(degrees));
  assert.ok(orientation(74).angleTo(limit) > 0.01);
});

// Fit the two physical circular rims in X/Z. Only the two populated height
// levels belong to the pin barrel (or bore wall), excluding the snap lip.
function yawBarrel(node: Object3D, prefix: string, datum: Point, radius: number) {
  const mesh = node.children.find(n => n.name.startsWith(prefix)) as Mesh;
  assert.ok(mesh?.isMesh, node.name + " / " + prefix);
  const position = mesh.geometry.getAttribute("position");
  const layers = new Map<number, Map<string, Vector3>>();
  for (let i = 0; i < position.count; i++) {
    const v = mesh.localToWorld(new Vector3().fromBufferAttribute(position, i));
    if (Math.abs(Math.hypot(v.x - datum[0], v.z - datum[2]) * 100 - radius) > 0.003) continue;
    const height = Math.round(v.y * 100_000);
    if (!layers.has(height)) layers.set(height, new Map());
    layers.get(height)!.set(`${v.x},${v.z}`, v);
  }
  const rims = [...layers.values()].filter(r => r.size >= 40);
  assert.equal(rims.length, 2, node.name);
  const points = [...rims[0].values()];
  let x = datum[0], z = datum[2];
  for (let pass = 0; pass < 3; pass++) {
    let xx = 0, xz = 0, zz = 0, dx = 0, dz = 0;
    for (const v of points) {
      const length = Math.hypot(v.x - x, v.z - z);
      const nx = (v.x - x) / length, nz = (v.z - z) / length;
      xx += nx * nx; xz += nx * nz; zz += nz * nz;
      dx += nx * (length - radius / 100); dz += nz * (length - radius / 100);
    }
    const det = xx * zz - xz * xz;
    x += (zz * dx - xz * dz) / det;
    z += (xx * dz - xz * dx) / det;
  }
  const heights = rims.map(r => [...r.values()][0].y).sort((a, b) => a - b);
  return { center: node.worldToLocal(new Vector3(x, (heights[0] + heights[1]) / 2, z)), heights };
}

test("the raw LateralFrame stays seated on all three yaw pins across combined yaw and pitch", async (t) => {
  const scene = await load(), rig = jointsFor(scene)!;
  const link = scene.getObjectByName("link_gaze_lr")!;
  assert.equal(link?.parent?.name, "eye_pitch_yoke");
  const seats = [
    ["eye_L", "EyeAdaptor", rig.yawPins.L],
    ["servo_shaft_gaze_lr", "CentralServoHorn", rig.direct.gaze_lr.pin],
    ["eye_R", "EyeAdaptor", rig.yawPins.R],
  ] as const;
  const measured = seats.map(([name, part, datum]) => {
    const owner = scene.getObjectByName(name)!;
    const pin = yawBarrel(owner, part, datum, 3);
    const bore = yawBarrel(link, "LateralFrame", datum, 3.15);
    for (const gap of [bore.heights[0] - pin.heights[0], pin.heights[1] - bore.heights[1]])
      assert.ok(Math.abs(100 * gap - 0.15) < 0.001, name + " axial clearance");
    return { owner, pin: pin.center, bore: bore.center, max: 0 };
  });
  for (let pitch = 0; pitch <= 8; pitch++)
    for (let yaw = 0; yaw <= 60; yaw++) {
      applyPose(scene, { ...cad, gaze_lr: yaw / 60, gaze_ud: pitch / 8 }, profile);
      assert.ok(link.quaternion.angleTo(new Quaternion()) < 1e-10);
      for (const seat of measured) {
        const gap = 100 * link.localToWorld(seat.bore.clone())
          .distanceTo(seat.owner.localToWorld(seat.pin.clone()));
        seat.max = Math.max(seat.max, gap);
        assert.ok(gap < 0.4, `${seat.owner.name} gap ${gap} mm`);
      }
    }
  t.diagnostic(measured.map(s => `${s.owner.name} ${s.max.toFixed(6)} mm`).join(", "));
});

function poses() {
  const suite = [cad, rest, uniform(0.5), uniform(0), uniform(1)];
  for (const d of dofs) for (const v of [0, 1]) suite.push({ ...cad, [d]: v });
  for (const name of ["Laugh", "Startled"]) {
    const clip = projectWithPresets().clips.find((c) => c.name === name)!;
    suite.push({ ...rest, ...clip.steps[0].values });
  }
  // Independent counter-travel of the two cheek cranks, also while the jaw
  // and gimbal move and the upper and lower facial mechanisms counter-rotate.
  for (let i = 0; i <= 20; i++)
    for (let j = 0; j <= 20; j++) {
      const u = i / 20,
        v = j / 20;
      const mixed = { ...cad };
      dofs.forEach((d, k) => {
        mixed[d] = [u, v, 1 - u, 1 - v][k % 4];
      });
      suite.push({
        ...mixed,
        cheek_ul: u,
        cheek_ll: v,
        cheek_ur: 1 - v,
        cheek_lr: 1 - u,
      });
    }
  return suite;
}

// Measure each bore on the rendered mesh independently of its mating part.
// The bind point selects the feature and its X station on the shared pin axis.
// Fit Y/Z from the tessellated cylindrical rim using fixed-radius least squares.
function meshBore(
  node: Object3D,
  prefix: string,
  datum: Point,
  mm: number,
  search = 0.24,
) {
  const mesh = node.children.find(
    (c) => c instanceof Mesh && c.name.startsWith(prefix),
  ) as Mesh;
  assert.ok(mesh, node.name + " / " + prefix);
  const attr = mesh.geometry.getAttribute("position");
  const v = new Vector3(),
    samples = new Map<string, [number, number]>();
  for (let i = 0; i < attr.count; i++) {
    mesh.localToWorld(v.fromBufferAttribute(attr, i));
    const y = (v.y - datum[1]) * 100,
      z = (v.z - datum[2]) * 100;
    if (
      Math.abs(Math.hypot(y, z) - mm) < search &&
      Math.abs(v.x - datum[0]) < 0.24
    )
      samples.set(y.toFixed(4) + "," + z.toFixed(4), [y, z]);
  }
  let cy = 0,
    cz = 0;
  for (const tol of [search, 0.24, 0.16, 0.09, 0.05, 0.03]) {
    let yy = 0,
      yz = 0,
      zz = 0,
      dy = 0,
      dz = 0,
      count = 0;
    for (const [y, z] of samples.values()) {
      const r = Math.hypot(y - cy, z - cz),
        err = r - mm;
      if (Math.abs(err) > tol) continue;
      const ny = (y - cy) / r,
        nz = (z - cz) / r;
      yy += ny * ny;
      yz += ny * nz;
      zz += nz * nz;
      dy += err * ny;
      dz += err * nz;
      count++;
    }
    const det = yy * zz - yz * yz;
    assert.ok(
      count >= 5 && det > 1,
      `${node.name} / ${prefix} lacks a measurable ${mm} mm rim (${count})`,
    );
    cy += (zz * dy - yz * dz) / det;
    cz += (yy * dz - yz * dy) / det;
  }
  return new Vector3(datum[0], datum[1] + cy / 100, datum[2] + cz / 100);
}

test("every registered pin and independently measured GLB bore closes through the full travel", async (t) => {
  const scene = await load(),
    rig = jointsFor(scene)!;
  const get = (n: string) => {
    const obj = scene.getObjectByName(n);
    assert.ok(obj, n);
    return obj;
  };
  const pairs: {
    label: string;
    mesh: boolean;
    first: Object3D;
    second: Object3D;
    a: Vector3;
    b: Vector3;
  }[] = [];
  function pair(
    label: string,
    first: Object3D,
    second: Object3D,
    p: Point,
    feature?: [string, number, string, number],
  ) {
    function add(mesh: boolean, a: Vector3, b: Vector3) {
      pairs.push({
        label,
        mesh,
        first,
        second,
        a: first.worldToLocal(a),
        b: second.worldToLocal(b),
      });
    }
    add(false, new Vector3(...p), new Vector3(...p));
    if (feature)
      add(
        true,
        meshBore(first, feature[0], p, feature[1]),
        meshBore(second, feature[2], p, feature[3]),
      );
  }
  function bearing(
    label: string,
    fixed: Object3D,
    moving: Object3D,
    datum: Point,
    bore: string,
    r: number,
    socket?: [string, number],
  ) {
    const a = socket
      ? meshBore(fixed, socket[0], datum, socket[1], 0.6)
      : new Vector3(...datum);
    const b = meshBore(moving, bore, datum, r);
    pairs.push({
      label,
      mesh: true,
      first: fixed,
      second: moving,
      a: fixed.worldToLocal(a),
      b: moving.worldToLocal(b),
    });
  }
  assert.equal(Object.keys(rig.four).length, 14);
  assert.equal(Object.keys(rig.five).length, 2);
  for (const [id, f] of Object.entries(rig.four)) {
    const shaft = get("servo_shaft_" + id),
      link = get(f.coupler),
      rocker = get(f.rocker);
    const ground = get(servoSpecs[id].parentFrame);
    const horn = servoSpecs[id].hornPart.replaceAll(" ", "_");
    const lid = id.startsWith("lid_"),
      gaze = id === "gaze_ud",
      brow = id.startsWith("brow"),
      tongue = id === "tongue_ud";
    const bar = lid
      ? "2x"
      : gaze
        ? "VerticalLever"
        : tongue
          ? "Part_21"
          : brow
            ? "Part"
            : link.children[0].name;
    const arm = lid
      ? "Lid"
      : gaze
        ? "EyeCorePivotHolder"
        : rocker.children[0].name;
    pair(id + " shaft", ground, shaft, f.os);
    pair(id + " rocker ground", ground, rocker, f.oe);
    bearing(
      id + " spline to crank",
      ground,
      shaft,
      f.os,
      horn,
      lid || gaze ? 1.3 : 1.5,
    );
    if (brow)
      bearing(id + " bracket", ground, rocker, f.oe, arm, 2.6, [
        "Part_4_",
        2.675,
      ]);
    else if (lid || gaze)
      bearing(id + " eye axle", ground, rocker, f.oe, arm, 3.15);
    else
      bearing(id + " mounting bore", ground, rocker, f.oe, arm, 2.65, [
        ground.name === "jaw_group" ? "JawBase" : "TopBase",
        2.675,
      ]);
    pair(id + " A", shaft, link, f.a, [
      horn,
      lid || gaze ? 3 : 2.15,
      bar,
      lid || gaze ? 3.15 : brow ? 1.7 : tongue ? 2.15 : 1.8,
    ]);
    pair(id + " B", rocker, link, f.b, [
      arm,
      lid ? 2.6 : gaze ? 3 : 2.15,
      bar,
      lid ? 2.75 : gaze ? 3.15 : brow ? 1.7 : tongue ? 2.15 : 1.8,
    ]);
  }
  for (const [side, f] of Object.entries(rig.five)) {
    const up = get("cheek_U" + side),
      low = get("cheek_L" + side);
    for (const [id, link, p, o] of [
      ["cheek_u", up, f.a, f.ou],
      ["cheek_l", low, f.b, f.ol],
    ] as const) {
      const shaft = get("servo_shaft_" + id + side.toLowerCase());
      pair(id + side + " shaft", get("skull_static"), shaft, o);
      bearing(
        id + side + " spline to crank",
        get("skull_static"),
        shaft,
        o,
        "Part",
        1.5,
      );
      pair(id + side, shaft, link, p, ["Part", 2.15, "Part", 1.8]);
    }
    pair(side + " corner", up, low, f.c, ["Part", 1.8, "Part", 2.15]);
  }
  // Follow a physical disc bolt away from the axis. Equal disc and jaw
  // quaternions alone would miss a parallel, displaced hinge.
  for (const id of ["JL", "JR"]) {
    const disc = get("servo_shaft_" + id);
    const point = meshBore(disc, "Component1", rig.direct[id].pin, 1);
    pair(id + " disc bolt", disc, get("jaw_group"), point.toArray());
  }
  const suite = poses();
  let maxAxis = 0,
    maxBore = 0,
    worst = "";
  for (const pose of suite) {
    applyPose(scene, pose, profile);
    scene.updateMatrixWorld(true);
    for (const p of pairs) {
      const mm =
        p.a
          .clone()
          .applyMatrix4(p.first.matrixWorld)
          .distanceTo(p.b.clone().applyMatrix4(p.second.matrixWorld)) * 100;
      if (p.mesh && mm > maxBore) {
        maxBore = mm;
        worst = p.label;
      }
      if (!p.mesh) maxAxis = Math.max(maxAxis, mm);
      assert.ok(mm < 0.5, `${p.label} gap ${mm} mm, mesh=${p.mesh}`);
    }
    const jaw = get("jaw_group");
    for (const id of ["JL", "JR"]) {
      const disc = get("servo_shaft_" + id);
      assert.ok(disc.quaternion.angleTo(jaw.quaternion) < 1e-6);
      assert.ok(
        Math.abs(jaw.rotation.x - servoShaftDeltaRad(profile.servos.find(s => s.id === "JL")!, pose.jaw_open)) < 1e-10,
      );
    }
  }
  t.diagnostic(
    `${suite.length} poses, maximum joint axis gap ${maxAxis.toExponential(3)} mm; measured mesh bore gap ${maxBore.toFixed(4)} mm (${worst})`,
  );
});

test("CAD zero restores every rigid body after extreme commands; yaw, pitch and lift follow the face", async () => {
  const scene = await load(),
    rig = jointsFor(scene)!;
  const get = (n: string) => scene.getObjectByName(n)!;
  const bind = new Map<Object3D, { p: Vector3; q: Quaternion }>();
  scene.traverse((n) =>
    bind.set(n, { p: n.position.clone(), q: n.quaternion.clone() }),
  );
  applyPose(scene, uniform(1), profile);
  applyPose(scene, cad, profile);
  for (const [node, { p, q }] of bind) {
    assert.ok(node.quaternion.angleTo(q) < 1e-7, node.name);
    assert.ok(node.position.distanceTo(p) < 1e-10, node.name);
  }
  for (const value of [0, 1]) {
    applyPose(scene, { ...cad, gaze_lr: value, gaze_ud: value }, profile);
    for (const name of ["eye_L", "eye_R", "servo_shaft_gaze_lr"])
      assert.ok(Math.abs(get(name).rotation.y - (value ? 40 : -46) * Math.PI / 180) < 1e-10);
    assert.ok((value - 0.5) * get("eye_pitch_yoke").rotation.x < 0);
    assert.ok(Math.abs(get("eye_pitch_yoke").rotation.x - (value ? -34 : 30) * Math.PI / 180) < 1e-9);
  }
  for (const [id, f] of Object.entries(rig.four)) {
    if (!/^(brow_|lip_|tongue_)/.test(id)) continue;
    const n = get(f.coupler);
    for (const value of [0, 1]) {
      applyPose(scene, { ...cad, [id]: value }, profile);
      assert.ok((n.position.y - bind.get(n)!.p.y) * (value - 0.5) > 0, id);
    }
  }
});

function browPose(head: number, tail: number): Pose {
  return { ...cad, brow_l_head: head, brow_l_tail: tail, brow_r_head: 1 - head, brow_r_tail: 1 - tail };
}
const browMesh = (scene: Object3D, side: string) => scene.getObjectByName("brow_" + side)!.children[0] as Mesh;

test("playback reuses the bound brow buffers and skips uploads during unrelated motion", async t => {
  const scene = await load();
  applyPose(scene, cad, profile);
  const meshes = ["L","R"].map(side => browMesh(scene, side));
  const attributes = meshes.flatMap(m => ["position","normal"].map(k => m.geometry.getAttribute(k) as BufferAttribute));
  const versions = attributes.map(a => a.version);
  applyPose(scene, { ...cad, jaw_open: 1 }, profile);
  assert.deepEqual(attributes.map(a => a.version), versions);
  const grid = Array.from({length:121}, (_, i) => browPose(Math.floor(i/11)/10, (i%11)/10));
  for (const pose of grid) applyPose(scene, pose, profile);
  const elapsed: number[] = [];
  for (let round = 0; round < 4; round++) for (const pose of grid) {
    const start = performance.now();
    applyPose(scene, pose, profile);
    elapsed.push(performance.now() - start);
  }
  meshes.forEach((m,i) => {
    assert.equal(m.geometry.getAttribute("position"), attributes[2*i]);
    assert.equal(m.geometry.getAttribute("normal"), attributes[2*i + 1]);
  });
  assert.ok(attributes.every((a,i) => a.version > versions[i]));
  elapsed.sort((a,b) => a-b);
  const median = elapsed[elapsed.length >> 1], p95 = elapsed[Math.floor(elapsed.length * .95)];
  t.diagnostic(`Complete rig including both brows over ${elapsed.length} changing poses: median ${median.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms`);
  assert.ok(median < 1, `warmed median pose update took ${median.toFixed(3)} ms`);
});

test("both accordion meshes restore the exact CAD buffers, retain their bind frame and remain pickable", async () => {
  const scene = await load(), meshes = ["L", "R"].map(side => browMesh(scene, side));
  const original = meshes.map(m => ({
    position: m.geometry.getAttribute("position").array.slice(),
    normal: m.geometry.getAttribute("normal").array.slice(),
    frame: m.matrixWorld.clone(),
  }));
  applyPose(scene, browPose(1, 0), profile);
  scene.updateMatrixWorld(true);
  meshes.forEach((m, i) => {
    const p = m.geometry.getAttribute("position"), n = m.geometry.getAttribute("normal");
    assert.notDeepEqual(p.array, original[i].position);
    assert.notDeepEqual(n.array, original[i].normal);
    assert.ok(m.matrixWorld.equals(original[i].frame));
    const index = m.geometry.index!, v = new Vector3(), a = new Vector3(), b = new Vector3();
    // Cast from just outside a deformed wave face in world coordinates.
    const face = 5000 * 3;
    const at = (k: number) => m.localToWorld(v.fromBufferAttribute(p, index.getX(face + k))).clone();
    const p0 = at(0), p1 = at(1), p2 = at(2);
    const normal = a.subVectors(p1, p0).cross(b.subVectors(p2, p0)).normalize();
    const center = p0.add(p1).add(p2).divideScalar(3);
    const ray = new Raycaster(center.addScaledVector(normal, .0001), normal.negate(), 0, .0002);
    assert.ok(ray.intersectObject(m, false).some(hit => hit.faceIndex === 5000));
  });
  applyPose(scene, cad, profile);
  meshes.forEach((m, i) => {
    assert.deepEqual(m.geometry.getAttribute("position").array, original[i].position);
    assert.deepEqual(m.geometry.getAttribute("normal").array, original[i].normal);
  });
});

// Fit the flat circular mouth in each posed mesh. The far end follows the
// sculpted part: its median depth is the independently registered mating point.
function screwGauge(mesh: Mesh, center: Point, normal: Point, count: number) {
  const c = new Vector3(...center), axis = new Vector3(...normal).normalize();
  const u = new Vector3(0, 1, 0).cross(axis).normalize(), v = axis.clone().cross(u);
  const source = mesh.geometry.getAttribute("position");
  const near = new Map<string, { i: number; angle: number }>();
  const far = new Map<string, number>();
  for (let i = 0; i < source.count; i++) {
    const p = new Vector3().fromBufferAttribute(source, i).multiplyScalar(100).sub(c);
    const key = p.toArray().join(","), depth = p.dot(axis);
    p.addScaledVector(axis, -depth);
    const error = Math.abs(p.length() - 1.75);
    if (error < .02 && Math.abs(depth) < .01) near.set(key, { i, angle: Math.atan2(p.dot(v), p.dot(u)) });
    if (error < .002 && Math.abs(depth) > .5 && Math.abs(depth) < 4) far.set(key, i);
  }
  assert.equal(near.size, count, mesh.name);
  assert.ok(far.size >= 50);
  const rim = [...near.values()].sort((a, b) => a.angle - b.angle);
  assert.ok(rim.every((r, i) => ((rim[(i + 1) % rim.length].angle - r.angle + 2*Math.PI) % (2*Math.PI)) < .12));
  function read() {
    const attr = mesh.geometry.getAttribute("position");
    const point = (i: number) => new Vector3().fromBufferAttribute(attr, i).applyMatrix4(mesh.matrixWorld).multiplyScalar(100);
    const ring = rim.map(r => point(r.i));
    const center = ring.reduce((a, p) => a.add(p), new Vector3()).divideScalar(ring.length);
    const normal = new Vector3(), a = new Vector3(), b = new Vector3();
    ring.forEach((p, i) => normal.add(a.subVectors(p, center).cross(b.subVectors(ring[(i+1)%ring.length], center))));
    normal.normalize();
    const x = a.subVectors(ring[0], center).normalize().clone(), y = b.crossVectors(normal, x).normalize().clone();
    for (let pass = 0; pass < 3; pass++) {
      let xx = 0, xy = 0, yy = 0, dx = 0, dy = 0;
      for (const p of ring) {
        a.subVectors(p, center);
        const radius = a.length(), nx = a.dot(x)/radius, ny = a.dot(y)/radius;
        xx += nx*nx; xy += nx*ny; yy += ny*ny;
        dx += nx*(radius-1.75); dy += ny*(radius-1.75);
      }
      const det = xx*yy - xy*xy;
      center.addScaledVector(x, (yy*dx-xy*dy)/det).addScaledVector(y, (xx*dy-xy*dx)/det);
    }
    const depths: number[] = [];
    const radii = [...far.values()].map(i => {
      a.copy(point(i)).sub(center);
      const depth = a.dot(normal);
      depths.push(depth);
      return a.addScaledVector(normal, -depth).length();
    });
    depths.sort((a, b) => a-b);
    const radialError = Math.max(...ring.map(p => Math.abs(p.distanceTo(center) - 1.75)));
    const median = (depths[(depths.length-1)>>1] + depths[depths.length>>1])/2;
    return { center: center.addScaledVector(normal, median), normal, radialError, radii };
  }
  return read;
}

test("all four planar carriers keep their rigid 3.5 mm screw bores seated across 121 independent poses", async t => {
  const scene = await load();
  const owner = (name: string) => scene.getObjectByName(name)!;
  const seat = (group: string, c: Point, n: Point, count: number) => screwGauge(owner(group).children[0] as Mesh, c, n, count);
  const pairs = [
    [seat("brow_L", [-19.37902,6.15301,19.94553], [.2299742,-.0462172,.9720987], 58),
     seat("carrier_brow_l_head", [-5.08510,-12.86272,9.67132], [.2492367,-.047919,.9672563], 59)],
    [seat("brow_L", [23.90267,-6.42669,-17.75656], [-.9825514,.0966119,-.1589307], 58),
     seat("carrier_brow_l_tail", [4.08572,-19.27781,7.73916], [.9859604,-.0963639,.1363677], 58)],
    [seat("brow_R", [19.37902,6.15276,19.94553], [.2299742,.0462172,-.9720987], 58),
     seat("carrier_brow_r_head", [6.18755,-12.79827,10.73533], [.2299766,.0462171,-.9720981], 59)],
    [seat("brow_R", [-23.90267,-6.42694,-17.75656], [.9825514,.0966119,-.1589307], 58),
     seat("carrier_brow_r_tail", [-5.44589,-19.29015,8.28426], [.9825511,.095631,-.1595247], 58)],
  ];
  const axisAngle = (a: Vector3, b: Vector3) => Math.atan2(a.clone().cross(b).length(), Math.abs(a.dot(b))) * 180/Math.PI;
  const neutral = pairs.map(([a,b]) => {
    const ring = a();
    return { angle: axisAngle(ring.normal, b().normal), radii: ring.radii };
  });
  const carriers = ["l_head","l_tail","r_head","r_tail"].map(end => owner("carrier_brow_" + end));
  let gap = 0, radial = 0, tilt = 0, change = 0;
  for (let h = 0; h <= 10; h++) for (let e = 0; e <= 10; e++) {
    applyPose(scene, browPose(h/10, e/10), profile);
    scene.updateMatrixWorld(true);
    for (const c of carriers) {
      assert.ok(Math.abs(c.rotation.y) < 1e-12 && Math.abs(c.rotation.z) < 1e-12, c.name);
    }
    pairs.forEach(([a,b], i) => {
      const brow = a(), carrier = b();
      gap = Math.max(gap, brow.center.distanceTo(carrier.center));
      radial = Math.max(radial, brow.radialError, carrier.radialError);
      tilt = Math.max(tilt, Math.abs(axisAngle(brow.normal, carrier.normal) - neutral[i].angle));
      brow.radii.forEach((r, k) => { change = Math.max(change, Math.abs(r - neutral[i].radii[k])); });
    });
  }
  assert.ok(gap < .01 && tilt < .01 && radial < .0002 && change < .0002, JSON.stringify({gap, tilt, radial, change}));
  t.diagnostic(`Maximum center gap ${gap.toFixed(7)} mm, circular rim error ${radial.toFixed(7)} mm, added screw-axis tilt ${tilt.toFixed(7)} degrees, sculpted rim radial change ${change.toFixed(7)} mm`);
});

test("every CAD boss vertex follows its own carrier and all triangle windings and welded seams survive the pose grid", async t => {
  const scene = await load();
  const fixtures = ["L","R"].map(side => {
    const mesh = browMesh(scene, side), geometry = mesh.geometry, sign = side === "L" ? 1 : -1;
    const attr = geometry.getAttribute("position"), normals = geometry.getAttribute("normal");
    const rest = Array.from({length: attr.count}, (_, i) => new Vector3().fromBufferAttribute(attr, i));
    const restN = rest.map((_, i) => new Vector3().fromBufferAttribute(normals, i));
    const index = geometry.index!, faces = Array.from({length: index.count/3}, (_, i) => {
      const [a,b,c] = [0,1,2].map(k => index.getX(3*i+k));
      return { a,b,c, area: rest[b].clone().sub(rest[a]).cross(rest[c].clone().sub(rest[a])) };
    });
    assert.equal(faces.length, side === "L" ? 16680 : 16724);
    const first = new Map<string, number>();
    const welded = rest.map((v, i) => {
      const key = v.toArray().join(",");
      if (!first.has(key)) first.set(key, i);
      return first.get(key)!;
    });
    const bosses = [
      {end:"head", at:[-10.75874,11.63160,17.89018], normal:[.932488,-.267721,-.242470], direction:-1},
      {end:"tail", at:[22.32246,-11.00853,-12.76046], normal:[.174920,-.170325,-.969738], direction:1},
    ].map(({end, at, normal, direction}) => {
      const node = scene.getObjectByName("carrier_brow_" + side.toLowerCase() + "_" + end)!;
      const local = node.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
      const cut = (p: Vector3) => direction * ((sign*p.x-.01*at[0])*normal[0] + (p.y-.01*at[1])*normal[1] + (p.z-.01*at[2])*normal[2]);
      const vertices = rest.flatMap((p, i) => cut(p) >= 0 ? [i] : []);
      assert.ok(vertices.length > 950, "complete CAD pad and two bore rims");
      // Intersect every crossing triangle. Each measured cut passes through
      // just the terminal web, never across the full 12 mm boss plate.
      const heights: number[] = [];
      for (const {a,b,c} of faces) {
        const tri = [rest[a],rest[b],rest[c]];
        tri.forEach((v, i) => {
          const w = tri[(i+1)%3], d = cut(v), e = cut(w);
          if ((d < 0) !== (e < 0)) heights.push(100*(v.y + (w.y-v.y)*d/(d-e)));
        });
      }
      const height = Math.max(...heights) - Math.min(...heights);
      assert.ok(height > 1.5 && height < 1.9, end + " terminal web height " + height);
      return {node,local,vertices};
    });
    return {mesh, rest, restN, faces, welded, bosses};
  });
  let zeroArea = 0, maxBoss = 0, minCos = 1;
  const scratch = new Vector3(), edge = new Vector3(), matrix = new Matrix4();
  for (let h = 0; h <= 10; h++) for (let e = 0; e <= 10; e++) {
    applyPose(scene, browPose(h/10, e/10), profile);
    scene.updateMatrixWorld(true);
    for (const {mesh, rest, restN, faces, welded, bosses} of fixtures) {
      const g = mesh.geometry, p = g.getAttribute("position"), n = g.getAttribute("normal");
      const v = rest.map((_, i) => new Vector3().fromBufferAttribute(p, i));
      for (let i = 0; i < v.length; i++) {
        assert.ok(g.boundingBox!.containsPoint(v[i]) && g.boundingSphere!.containsPoint(v[i]));
        assert.ok(v[i].equals(v[welded[i]]), mesh.name + " split-normal seam");
        if (i !== welded[i]) {
          const dot = scratch.fromBufferAttribute(n, i).dot(edge.fromBufferAttribute(n, welded[i]));
          assert.ok(Math.abs(dot - restN[i].dot(restN[welded[i]])) < 3e-7);
        }
      }
      for (const {node,local,vertices} of bosses) {
        matrix.copy(mesh.matrixWorld).invert().multiply(node.matrixWorld).multiply(local);
        for (const i of vertices) {
          maxBoss = Math.max(maxBoss, 100*scratch.copy(rest[i]).applyMatrix4(matrix).distanceTo(v[i]));
          assert.ok(scratch.copy(restN[i]).transformDirection(matrix).distanceTo(edge.fromBufferAttribute(n, i)) < 2e-7);
        }
      }
      for (const {a,b,c,area} of faces) {
        const cross = scratch.subVectors(v[b], v[a]).cross(edge.subVectors(v[c], v[a]));
        if (area.lengthSq() === 0) {
          assert.equal(cross.lengthSq(), 0);
          if (h === 0 && e === 0) zeroArea++;
        } else {
          const cosine = cross.dot(area)/(cross.length()*area.length());
          assert.ok(cosine > 0, `${mesh.name} inverted/collapsed face at ${h},${e}`);
          minCos = Math.min(minCos, cosine);
        }
      }
    }
  }
  assert.ok(maxBoss < .00001);
  t.diagnostic(`Maximum rigid pad vertex error ${maxBoss.toFixed(7)} mm. Minimum signed triangle normal cosine ${minCos.toFixed(5)}. ${zeroArea} pre-existing zero-area CAD triangles stayed zero.`);
});

// A virtual extensometer follows the staggered clamps and the middle of the
// curved forehead. Interpolate its stations from actual nearby surface vertices
// (some stations lie in air between ribs). Affine weights reproduce rigid motion.
function extensometer(mesh: Mesh, sign: number) {
  const landmarks = [
    [-10.7587,11.6316,17.8902], [-4.1024,8.9543,15.8864], [1.8427,5.6024,12.7973],
    [9.662,-.147,6.687], [16.1909,-5.8369,-.5981], [19.6728,-8.9333,-6.2331], [22.3225,-11.0085,-12.7605],
  ].map(([x,y,z]) => new Vector3(sign*x,y,z));
  const gauges = new CatmullRomCurve3(landmarks).getPoints(52).map(center => {
    const p = mesh.geometry.getAttribute("position"), sample = new Vector3();
    const nearby: {i:number; basis:Vector4; weight:number}[] = [];
    const moment = new Matrix4().multiplyScalar(0);
    for (let i = 0; i < p.count; i++) {
      sample.fromBufferAttribute(p, i).multiplyScalar(100).sub(center);
      if (sample.lengthSq() > 16) continue;
      const weight = Math.exp(-sample.lengthSq()/2), basis = new Vector4(sample.x, sample.y, sample.z, 1);
      for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++)
        moment.elements[4*col+row] += weight * basis.getComponent(row) * basis.getComponent(col);
      nearby.push({i, basis, weight});
    }
    assert.ok(moment.determinant() > 1e-7);
    const fit = new Vector4(0,0,0,1).applyMatrix4(moment.invert());
    return nearby.map(v => ({i:v.i, weight:v.weight*v.basis.dot(fit)}));
  });
  return () => {
    const p = mesh.geometry.getAttribute("position"), v = new Vector3(), prev = new Vector3();
    let length = 0;
    gauges.forEach((g, j) => {
      const point = new Vector3();
      for (const {i,weight} of g) point.addScaledVector(v.fromBufferAttribute(p, i), weight);
      if (j) length += 100*point.distanceTo(prev);
      prev.copy(point);
    });
    return length;
  };
}

test("the CAD spring lengthens under tension, shortens in reverse travel and keeps its length on common lift", async t => {
  const scene = await load();
  const gauges = ["L","R"].map((side,i) => {
    const read = extensometer(browMesh(scene,side), i === 0 ? 1 : -1);
    return { side, read, neutral:read(), min:0, max:0, common:0 };
  });
  for (let h = 0; h <= 10; h++) for (let e = 0; e <= 10; e++) {
    applyPose(scene, browPose(h/10, e/10), profile);
    for (const g of gauges) {
      const change = g.read() - g.neutral;
      const head = g.side === "L" ? h : 10-h, tail = g.side === "L" ? e : 10-e;
      if (head === 10 && tail === 0) { assert.ok(change > 3); g.max = change; }
      if (head === 0 && tail === 10) { assert.ok(change < -1); g.min = change; }
    }
  }
  // Equal crank lift now requires different slider values at the two ends.
  for (let degrees = -28; degrees <= 23; degrees++) {
    const head = .5 + degrees / (degrees < 0 ? 56 : 64);
    const tail = .5 + degrees / (degrees < 0 ? 68 : 46);
    applyPose(scene, { ...cad, brow_l_head: head, brow_r_head: head, brow_l_tail: tail, brow_r_tail: tail }, profile);
    for (const g of gauges) g.common = Math.max(g.common, Math.abs(g.read() - g.neutral));
  }
  for (const g of gauges) {
    assert.ok(g.common < .05);
    t.diagnostic(`${g.side} neutral arc ${g.neutral.toFixed(4)} mm, extension +${g.max.toFixed(4)} mm, compression ${g.min.toFixed(4)} mm, maximum common-lift change ${g.common.toFixed(5)} mm`);
  }
});

test("front optical rims meet on the closed horizontal seam and open to opposite sides", async () => {
  const scene = await load(),
    rig = jointsFor(scene)!;
  for (const side of ["L", "R"]) {
    const upper = rig.four["lid_t" + side.toLowerCase()],
      lower = rig.four["lid_b" + side.toLowerCase()];
    const lids = [upper, lower].map((f) => {
      const node = scene.getObjectByName(f.rocker)!;
      const rim = new Vector3(...f.rim!);
      const mesh = node.children[0] as Mesh;
      const verts = mesh.geometry.getAttribute("position");
      let nearest = Infinity;
      for (let i = 0; i < verts.count; i++)
        nearest = Math.min(
          nearest,
          mesh
            .localToWorld(new Vector3().fromBufferAttribute(verts, i))
            .distanceTo(rim),
        );
      assert.ok(nearest < 1e-6);
      const front: Vector3[] = [];
      for (let i = 0; i < verts.count; i++) {
        const vertex = mesh.localToWorld(
          new Vector3().fromBufferAttribute(verts, i),
        );
        if (vertex.z > f.oe[2] + 0.015 && Math.abs(vertex.x - f.oe[0]) < 0.15)
          front.push(node.worldToLocal(vertex));
      }
      assert.ok(front.length > 100);
      return { node, local: node.worldToLocal(rim), front };
    });
    for (const value of [0, 1, 0]) {
      applyPose(
        scene,
        {
          ...cad,
          ["lid_t" + side.toLowerCase()]: value,
          ["lid_b" + side.toLowerCase()]: value,
        },
        profile,
      );
      const [u, l] = lids.map(({ node, local }) =>
        node.localToWorld(local.clone()),
      );
      if (value === 0) {
        assert.ok(
          Math.abs(u.y - upper.oe[1]) < 1e-8 &&
            Math.abs(l.y - lower.oe[1]) < 1e-8,
        );
        assert.ok(u.distanceTo(l) < 0.005);
        for (const [i, { node, front }] of lids.entries())
          for (const vertex of front)
            assert.ok(
              (i === 0 ? 1 : -1) *
                (node.localToWorld(vertex.clone()).y - upper.oe[1]) >=
                -1e-6,
            );
      } else {
        assert.ok(u.y > upper.rim![1] && l.y < lower.rim![1]);
      }
    }
    applyPose(scene, cad, profile);
  }
});

test("fan endpoints and needle match the actual horn in the moving mount frame", async () => {
  const scene = await load();
  for (const s of profile.servos) {
    const shaft = scene.getObjectByName("servo_shaft_" + s.id)!;
    const { mount } = mountFor(scene, s);
    const { fan, needle } = limitFan(s);
    mount.add(fan);
    const shape = (fan.children[0] as Mesh<CircleGeometry>).geometry.parameters;
    for (const v of [0, 0.25, 0.8, 1]) {
      applyPose(
        scene,
        { ...cad, jaw_open: 0.72, gaze_ud: 0.91, [s.dof]: v },
        profile,
      );
      const turn = servoShaftDeltaRad(s, v);
      needle.rotation.z = turn;
      const pointer = new Vector3(
        ...(shaft.userData.hornDir as Point),
      ).applyQuaternion(shaft.getWorldQuaternion(new Quaternion()));
      const overlay = new Vector3(1, 0, 0).applyQuaternion(
        needle.getWorldQuaternion(new Quaternion()),
      );
      assert.ok(overlay.distanceTo(pointer) < 1e-9, s.id);
      if (v === 0 || v === 1)
        assert.ok(
          Math.min(
            Math.abs(turn - shape.thetaStart),
            Math.abs(turn - shape.thetaStart - shape.thetaLength),
          ) < 1e-10,
        );
    }
  }
});

test("five-bar near tangency remains finite and preserves the bind assembly branch", () => {
  const a: Point = [0, 0, 0],
    b: Point = [0, 1, 0],
    c: Point = [0, 0.5, 0.01];
  const out = solveFiveBar([0, -1, 0], [0, 2, 0], a, b, c, Math.PI, -Math.PI);
  assert.ok(out.c.every(Number.isFinite));
  const locked = solveFiveBar(a, a, a, a, c, 0.1, 0.1);
  assert.deepEqual(locked.c, c);
});
