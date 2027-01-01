import * as T from "three";
import type { Profile } from "../../core/hardware";
import { applyModelPose, displayedShaftRotation, modelPose } from "./kinematics";
import { gazeYaw, rest, type Pose } from "../../core/model";
import { crankDegrees } from "../../core/modelCalibration";
import { modelDegrees, modelInput } from "../../core/modelTravel";
import { servoSpecs } from "../../core/servoSpecs";
import type { CalibrationReference } from "../hardware/hardwareDraft";

export function unitAxis(shaft: T.Object3D) {
  const axis = new T.Vector3().fromArray(shaft.userData.axis ?? [1, 0, 0]);
  return axis.lengthSq() > 0 ? axis.normalize() : axis.set(1, 0, 0);
}

const rigNodes = new WeakMap<T.Object3D, Map<string, T.Object3D>>();
export function nodesFor(root: T.Object3D) {
  let nodes = rigNodes.get(root);
  if (!nodes) {
    nodes = new Map();
    root.traverse((o) => {
      if (o.name) nodes!.set(o.name, o);
    });
    rigNodes.set(root, nodes);
  }
  return nodes;
}
function basePosition(node: T.Object3D): T.Vector3 {
  return (node.userData.base ??= node.position.clone());
}
export function applyPose(root: T.Object3D, p: Pose, profile?: Profile, angles?: Record<string, number>, reference?: CalibrationReference) {
  // The reference is always a single-axis excursion from Home, even if a
  // previous command is still shown in the hardware readout.
  if (reference) {
    p = { ...rest, [reference.dof]: reference.value };
    angles = undefined;
  }
  const resolved = modelPose(p, profile, angles);
  if (applyModelPose(root, resolved, profile)) return resolved;
  p = { ...resolved.pose };
  for (const s of profile?.servos ?? []) {
    if (s.cadAngles) p[s.dof] = modelInput(s.dof, crankDegrees(s, resolved.pose[s.dof]));
  }
  const nodes = nodesFor(root);
  for (const side of ["L", "R"] as const) {
    const s = side === "L" ? "l" : "r",
      sign = side === "L" ? 1 : -1;
    const eye = nodes.get("eye_" + side);
    eye?.rotation.set(T.MathUtils.degToRad(-modelDegrees("gaze_ud", p.gaze_ud)), gazeYaw(p.gaze_lr), 0, "YXZ");
    for (const level of ["T", "B"] as const) {
      const id = `lid_${level === "T" ? "t" : "b"}${s}` as const;
      const spec = servoSpecs[id];
      const lid = nodes.get("lid_" + level + side);
      if (lid)
        lid.rotation.x =
          (level === "T" ? -1 : 1) *
          T.MathUtils.degToRad(modelDegrees(id, p[id]) - modelDegrees(id, spec.cadZeroValue));
    }
    const brow = nodes.get("brow_" + side);
    const h = p[`brow_${s}_head`],
      t = p[`brow_${s}_tail`];
    if (brow) {
      brow.position.y = basePosition(brow).y + (h + t - 1) * 0.105;
      brow.rotation.z = sign * (t - h) * 0.38;
    }
    for (const level of ["U", "L"] as const) {
      const suffix =
        level === "U" ? (s === "l" ? "ul" : "ur") : s === "l" ? "ll" : "lr";
      const lip = nodes.get("lip_" + level + side),
        cheek = nodes.get("cheek_" + level + side);
      const lift = p[`lip_${suffix}`] - 0.5,
        corner = p[`cheek_${suffix}`] - 0.5;
      if (cheek) {
        cheek.rotation.z = sign * corner * 0.45;
        cheek.position.y = basePosition(cheek).y + corner * 0.07;
      }
      if (!lip) continue;
      lip.rotation.set(
        -lift * 0.7,
        sign * corner * 0.25,
        -sign * corner * 0.27,
      );
      const neutral = basePosition(lip);
      lip.position
        .copy(neutral)
        .add(
          new T.Vector3(sign * corner * 0.115, corner * 0.11, -corner * 0.045),
        );
    }
  }
  const jaw = nodes.get("jaw_group"),
    tongue = nodes.get("tongue");
  if (jaw) jaw.rotation.x = T.MathUtils.degToRad(p.jaw_open * servoSpecs.JL.mechSpanDeg);
  if (tongue) tongue.rotation.x = (0.5 - p.tongue_ud) * 0.56;
  for (const s of profile?.servos ?? []) {
    const shaft = nodes.get("servo_shaft_" + s.id);
    if (!shaft) continue;
    const base = (shaft.userData.baseQuat ??= shaft.quaternion.clone());
    const axis = (shaft.userData.unitAxis ??= unitAxis(shaft));
    shaft.quaternion
      .setFromAxisAngle(axis, displayedShaftRotation(s, resolved))
      .premultiply(base);
  }
  return resolved;
}
