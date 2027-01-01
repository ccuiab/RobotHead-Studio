import { Object3D, Vector3 } from "three";
import { bindElasticBrow } from "./elasticBrow";
import { defaults, endpoint, normalized, type Profile, type Servo } from "../../core/hardware";
import type { Pose } from "../../core/model";
import { shaftDegrees } from "../../core/modelCalibration";
import { servoSpecs } from "../../core/servoSpecs";

// Points are in the assembly's glTF bind frame. X identifies the station
// along a pin; only Y and Z enter revolute constraints or bar lengths.
export type Point = [number, number, number];
interface Four {
  os: Point;
  oe: Point;
  a: Point;
  b: Point;
  rim?: Point;
  rocker: string;
  coupler: string;
  crankRadius: number;
  rockerRadius: number;
  barLength: number;
}
interface Five {
  ou: Point;
  ol: Point;
  a: Point;
  b: Point;
  c: Point;
  upperRadius: number;
  lowerRadius: number;
  upperLength: number;
  lowerLength: number;
}
export interface RigJoints {
  four: Record<string, Four>;
  five: Record<string, Five>;
  brows: Record<string, { inner: Point; outer: Point }>;
  jaw: Point;
  yaw: Point;
  eyes: Record<string, Point>;
  direct: Record<string, { pivot: Point; pin: Point; radius: number }>;
  yawPins: Record<string, Point>;
}

function distance(a: Point, b: Point) {
  return Math.hypot(b[1] - a[1], b[2] - a[2]);
}
function rotate(o: Point, p: Point, angle: number, out: Point) {
  const y = p[1] - o[1],
    z = p[2] - o[2];
  const c = Math.cos(angle),
    s = Math.sin(angle);
  out[0] = p[0];
  out[1] = o[1] + y * c - z * s;
  out[2] = o[2] + y * s + z * c;
}
function chordAngle(a0: Point, b0: Point, a: Point, b: Point) {
  const y0 = b0[1] - a0[1],
    z0 = b0[2] - a0[2];
  const y = b[1] - a[1],
    z = b[2] - a[2];
  return Math.atan2(y0 * z - z0 * y, y0 * y + z0 * z);
}

function intersection(
  u: Point,
  v: Point,
  u0: Point,
  v0: Point,
  tip: Point,
  out: Point,
) {
  const r = distance(u0, tip),
    s = distance(v0, tip);
  const d = distance(u, v);
  out[0] = tip[0];
  if (d < 1e-12) {
    out[1] = u[1] + tip[1] - u0[1];
    out[2] = u[2] + tip[2] - u0[2];
    return;
  }
  const ey = (v[1] - u[1]) / d,
    ez = (v[2] - u[2]) / d;
  // At a toggle or an unreachable command, return the nearest tangency on
  // the first circle. Keeping the bind-pose branch avoids elbow flips.
  const along = Math.max(-r, Math.min(r, (d * d + r * r - s * s) / (2 * d)));
  const cross =
    (v0[1] - u0[1]) * (tip[2] - u0[2]) - (v0[2] - u0[2]) * (tip[1] - u0[1]);
  const height =
    (cross < 0 ? -1 : 1) * Math.sqrt(Math.max(0, r * r - along * along));
  out[1] = u[1] + along * ey - height * ez;
  out[2] = u[2] + along * ez + height * ey;
}

const point = (): Point => [0, 0, 0];
const fourResult = () => ({ a: point(), b: point(), psi: 0, bar: 0 });
const fiveResult = () => ({ a: point(), b: point(), c: point(), upper: 0, lower: 0 });
function copyPoint(out: Point, src: Point) {
  out[0] = src[0];
  out[1] = src[1];
  out[2] = src[2];
}

export function solveFourBar(
  os: Point,
  oe: Point,
  a0: Point,
  b0: Point,
  phi: number,
  out = fourResult(),
) {
  rotate(os, a0, phi, out.a);
  if (phi === 0) copyPoint(out.b, b0);
  else intersection(oe, out.a, oe, a0, b0, out.b);
  out.psi = chordAngle(oe, b0, oe, out.b);
  out.bar = chordAngle(a0, b0, out.a, out.b);
  return out;
}

export function solveFiveBar(
  ou: Point,
  ol: Point,
  a0: Point,
  b0: Point,
  c0: Point,
  phiU: number,
  phiL: number,
  out = fiveResult(),
) {
  rotate(ou, a0, phiU, out.a);
  rotate(ol, b0, phiL, out.b);
  if (phiU === 0 && phiL === 0) copyPoint(out.c, c0);
  else intersection(out.a, out.b, a0, b0, c0, out.c);
  out.upper = chordAngle(a0, c0, out.a, out.c);
  out.lower = chordAngle(b0, c0, out.b, out.c);
  return out;
}

// The GLB's bind pose is fixed. Only the model anchors change CAD travel.
const factory = defaults();
export function servoMechDeltaRad(servo: Servo, value: number, spec = servoSpecs[servo.id]) {
  return shaftDegrees(servo, value, spec) * Math.PI / 180;
}
export function shaftRotationAtAngle(servo: Servo, degrees: number, spec = servoSpecs[servo.id]) {
  return servoMechDeltaRad(servo, normalized(servo, degrees), spec);
}

export function modelPose(pose: Pose, profile: Profile = factory, angles?: Record<string, number>) {
  const requested = angles ? { ...pose } : pose;
  let rightJaw = pose.jaw_open;
  if (angles) for (const servo of profile.servos) {
    const degrees = angles[endpoint(servo)];
    if (degrees === undefined) continue;
    // The left disc drives the jaw group. Single-motor calibration can move
    // the disconnected right disc independently of the jaw.
    if (servo.id === "JR") rightJaw = normalized(servo, degrees);
    else requested[servo.dof] = normalized(servo, degrees);
  }
  return { pose: requested, rightJaw };
}

export function displayedShaftRotation(servo: Servo, resolved: ReturnType<typeof modelPose>) {
  return servoMechDeltaRad(servo, servo.id === "JR" ? resolved.rightJaw : resolved.pose[servo.dof]);
}

const bindings = new WeakMap<Object3D, ReturnType<typeof bind>>();
function bind(root: Object3D) {
  const nodes = new Map<string, Object3D>();
  root.traverse((node) => nodes.set(node.name, node));
  const joints = nodes.get("assembly")?.userData.rigJoints as
    | RigJoints
    | undefined;
  if (!joints) return { joints };
  const get = (name: string) => nodes.get(name)!;
  const body = (name: string) => ({ node: get(name), base: get(name).position.clone() });
  const drives = Object.fromEntries(Object.values(servoSpecs).map(spec => {
    const id = spec.id, four = joints.four[id];
    return [id, {
      spec, phi: 0, axis: new Vector3(...spec.axis), shaft: get("servo_shaft_" + id),
      linkage: four && { four, rocker: get(four.rocker), coupler: body(four.coupler) },
    }];
  }));
  const sides = ["L", "R"].map(side => {
    const suffix = side.toLowerCase();
    const head = drives["brow_" + suffix + "_head"], tail = drives["brow_" + suffix + "_tail"];
    const mount = (drive: typeof head) => ({
      ...drive.linkage.four, node: drive.linkage.coupler.node,
    });
    return {
      five: joints.five[side], upper: body("cheek_U" + side), lower: body("cheek_L" + side),
      upperDrive: drives["cheek_u" + suffix], lowerDrive: drives["cheek_l" + suffix],
      head, tail, deform: bindElasticBrow(get("brow_" + side), side === "L" ? 1 : -1, mount(head), mount(tail)),
    };
  });
  return { joints, drives, sides, four: fourResult(), five: fiveResult(),
    eyeL: get("eye_L"), eyeR: get("eye_R"), jaw: get("jaw_group"),
    yawLink: nodes.has("link_gaze_lr") ? body("link_gaze_lr") : undefined };
}
function binding(root: Object3D) {
  let rig = bindings.get(root);
  if (!rig) {
    rig = bind(root);
    bindings.set(root, rig);
  }
  return rig;
}
export function jointsFor(root: Object3D) {
  return binding(root).joints;
}

function place(body: { node: Object3D; base: Vector3 }, a0: Point, a: Point, angle: number) {
  body.node.position.set(body.base.x + (a[0] - a0[0]), body.base.y + (a[1] - a0[1]), body.base.z + (a[2] - a0[2]));
  body.node.rotation.set(angle, 0, 0);
}

export function applyRigKinematics(root: Object3D, pose: Pose, profile: Profile = factory, angles?: Record<string, number>) {
  return applyModelPose(root, modelPose(pose, profile, angles), profile);
}

export function applyModelPose(root: Object3D, resolved: ReturnType<typeof modelPose>, profile: Profile = factory) {
  const rig = binding(root);
  if (!rig.joints) return false;
  for (let i = 0; i < profile.servos.length; i++) {
    const servo = profile.servos[i], drive = rig.drives[servo.id];
    const turn = displayedShaftRotation(servo, resolved);
    drive.shaft.quaternion.setFromAxisAngle(drive.axis, turn);
    if (servo.id === "gaze_lr") {
      rig.eyeL.rotation.y = rig.eyeR.rotation.y = turn;
      if (rig.yawLink) {
        const { pin, pivot } = rig.joints.direct.gaze_lr;
        const x = pin[0] - pivot[0], z = pin[2] - pivot[2];
        const sin = Math.sin(turn), cosDelta = Math.cos(turn) - 1;
        const { node, base } = rig.yawLink;
        node.position.set(base.x + cosDelta * x + sin * z, base.y, base.z - sin * x + cosDelta * z);
      }
      continue;
    }
    drive.phi = turn * drive.spec.axis[0];
    if (servo.id === "JL") rig.jaw.rotation.x = drive.phi;
    if (drive.linkage) {
      const { four, coupler, rocker } = drive.linkage;
      const { a, psi, bar } = solveFourBar(four.os, four.oe, four.a, four.b, drive.phi, rig.four);
      rocker.rotation.x = psi;
      place(coupler, four.a, a, bar);
    }
  }
  for (let i = 0; i < rig.sides.length; i++) {
    const side = rig.sides[i], f = side.five;
    const five = solveFiveBar(f.ou, f.ol, f.a, f.b, f.c, side.upperDrive.phi, side.lowerDrive.phi, rig.five);
    place(side.upper, f.a, five.a, five.upper);
    place(side.lower, f.b, five.b, five.lower);
    side.deform(side.head.phi, side.tail.phi);
  }
  return true;
}
