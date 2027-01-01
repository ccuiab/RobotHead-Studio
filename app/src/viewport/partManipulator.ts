import * as T from "three";
import type { Profile } from "../../core/hardware";
import { applyPose } from "./modelPose";
import { clamp, groups, trackOf, type Dof, type Group, type Pose, type Sparse } from "../../core/model";

const controls = new Map<string, readonly Dof[]>([
  ["eye_L", groups.gaze], ["eye_R", groups.gaze],
  ["lid_TL", ["lid_tl"]], ["lid_BL", ["lid_bl"]],
  ["lid_TR", ["lid_tr"]], ["lid_BR", ["lid_br"]],
  ["brow_L", ["brow_l_head", "brow_l_tail"]], ["brow_R", ["brow_r_head", "brow_r_tail"]],
  ["jaw_group", groups.jaw],
  ["lip_UL", ["lip_ul"]], ["lip_UR", ["lip_ur"]],
  ["lip_LL", ["lip_ll"]], ["lip_LR", ["lip_lr"]],
  ["cheek_UL", ["cheek_ul"]], ["cheek_UR", ["cheek_ur"]],
  ["cheek_LL", ["cheek_ll"]], ["cheek_LR", ["cheek_lr"]],
  ["tongue", groups.tongue],
]);
const hardwareNode = /^(servo|link|carrier|horn)_/;
const shellNode = /FrontPlate|RearPlate|FrontVent|RearVent|SkullFrame|FanBracket|CheekBone/i;

function isMesh(node: T.Object3D): node is T.Mesh {
  return (node as T.Mesh).isMesh === true;
}

function controlledPart(hit: T.Object3D, root: T.Object3D, group: Group) {
  if (isMesh(hit)) {
    const material = hit.material;
    if (Array.isArray(material) ? !material.some(m => m.visible) : !material.visible) return null;
  }
  let owner: { nodeName: string; dofs: readonly Dof[] } | null = null;
  for (let node: T.Object3D | null = hit; node; node = node.parent) {
    if (!node.visible || node.userData.shell === true || hardwareNode.test(node.name) || shellNode.test(node.name))
      return null;
    if (!owner) {
      const dofs = controls.get(node.name);
      if (dofs) {
        if (trackOf(dofs[0]) !== group) return null;
        owner = { nodeName: node.name, dofs };
      }
    }
    if (node === root) return owner;
  }
  return null;
}

export function highlightedMeshesForGroup(root: T.Object3D, group: Group): T.Mesh[] {
  const meshes: T.Mesh[] = [];
  root.traverseVisible(node => {
    if (isMesh(node) && controlledPart(node, root, group)) meshes.push(node);
  });
  return meshes;
}

export interface PartDragTarget {
  readonly group: Group;
  readonly nodeName: string;
  readonly dofs: readonly Dof[];
  readonly field: string;
  readonly mode: "gaze2d" | "axis1d";
}

function hitMesh(object: T.Object3D) {
  return object.getObjectByProperty("isMesh", true) as T.Mesh | undefined;
}

function browDofs(hit: T.Object3D, worldPoint: T.Vector3, name: string, dofs: readonly Dof[]) {
  const mesh = hitMesh(hit);
  if (!mesh) return dofs;
  // The deformer maintains a conservative culling box. Measure the current
  // surface itself so compression or lift cannot move the picking boundaries.
  const positions = mesh.geometry.getAttribute("position");
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    min = Math.min(min, x);
    max = Math.max(max, x);
  }
  if (max <= min) return dofs;
  const x = mesh.worldToLocal(worldPoint.clone()).x;
  const u = (name === "brow_L" ? x - min : max - x) / (max - min);
  // Allow for the round trip through world space at the inclusive boundaries.
  if (u < .35 - 1e-12) return [dofs[0]];
  if (u > .65 + 1e-12) return [dofs[1]];
  return dofs;
}

export function resolvePartDragTarget(
  hitObject: T.Object3D, hitWorldPoint: T.Vector3, root: T.Object3D, activeGroup: Group,
): PartDragTarget | null {
  const part = controlledPart(hitObject, root, activeGroup);
  if (!part) return null;
  const dofs = activeGroup === "brows"
    ? browDofs(hitObject, hitWorldPoint, part.nodeName, part.dofs)
    : part.dofs;
  return Object.freeze({
    group: activeGroup, nodeName: part.nodeName, dofs: Object.freeze([...dofs]),
    field: "3d:" + dofs.join(","), mode: activeGroup === "gaze" ? "gaze2d" : "axis1d",
  });
}

type ScreenVector = Readonly<{ x: number; y: number }>;

export interface PartDragSession {
  readonly target: PartDragTarget;
  readonly startX: number;
  readonly startY: number;
  readonly basePose: Readonly<Pose>;
  /** CSS pixels per unit of travel. Gaze has yaw and pitch columns in DOF order. */
  readonly vectors: readonly ScreenVector[];
}

interface PartDragParams {
  root: T.Object3D;
  camera: T.Camera;
  width: number;
  height: number;
  pose: Pose;
  profile: Profile;
  hitObject: T.Object3D;
  hitWorldPoint: T.Vector3;
  activeGroup: Group;
  clientX: number;
  clientY: number;
}

function anchorFor(hit: T.Object3D, point: T.Vector3, group: Group) {
  const brow = group === "brows" ? hitMesh(hit) : undefined;
  const local = (brow ?? hit).worldToLocal(point.clone());
  if (!brow) return () => hit.localToWorld(local.clone());

  // The spring's Object3D is stationary. Follow the same material vertex
  // as its geometry deforms (the first rig bind can replace the buffer).
  const positions = brow.geometry.getAttribute("position");
  const sample = new T.Vector3();
  let nearest = 0, best = Infinity;
  for (let i = 0; i < positions.count; i++) {
    const distance = sample.fromBufferAttribute(positions, i).distanceToSquared(local);
    if (distance < best) {
      best = distance;
      nearest = i;
    }
  }
  return () => brow.localToWorld(sample.fromBufferAttribute(brow.geometry.getAttribute("position"), nearest));
}

export function beginPartDrag(params: PartDragParams): PartDragSession | null {
  const { root, camera, width, height, pose, profile, hitObject, hitWorldPoint, activeGroup } = params;
  const target = resolvePartDragTarget(hitObject, hitWorldPoint, root, activeGroup);
  if (!target || width <= 0 || height <= 0) return null;
  const basePose = Object.freeze({ ...pose });
  const anchor = anchorFor(hitObject, hitWorldPoint, target.group);
  camera.updateWorldMatrix(true, false);
  function projectAnchor() {
    const p = anchor().project(camera);
    return new T.Vector2((p.x + 1) * width / 2, (1 - p.y) * height / 2);
  }
  function setPose(sample: Pose) {
    applyPose(root, sample, profile);
    root.updateWorldMatrix(true, true);
  }
  try {
    setPose(basePose);
    const start = projectAnchor();
    const gaze = target.mode === "gaze2d";
    const axes = gaze ? target.dofs.map(d => [d]) : [target.dofs];
    const vectors = axes.map(dofs => {
      // Probe a visible distance on the rig and step inward at a stop.
      const probe = .08;
      const step = dofs.every(d => basePose[d] <= 1 - probe) ? probe : -probe;
      const sample = { ...basePose };
      for (const d of dofs) sample[d] = clamp(basePose[d] + step);
      setPose(sample);
      let axis = projectAnchor().sub(start).divideScalar(step);
      if (target.group === "jaw" && basePose.jaw_open > 0.5) {
        // Near full opening the teeth recede from the camera and their local
        // screen tangent can reverse. Drag back along the overall opening arc.
        setPose({ ...basePose, jaw_open: 0 });
        const chord = start.clone().sub(projectAnchor()).divideScalar(basePose.jaw_open);
        if (axis.dot(chord) <= 0) axis = chord;
      }
      const length = axis.length();
      if (!Number.isFinite(length) || length < 1e-3) {
        const d = dofs[0];
        if (d === "gaze_lr") axis.set(110, 0);
        else axis.set(0, d === "jaw_open" || d === "lid_bl" || d === "lid_br" ? 110 : -110);
      } else {
        axis.setLength(gaze ? clamp(length, 70, 180) : clamp(length, 55, 220));
      }
      return Object.freeze({ x: axis.x, y: axis.y });
    });
    return Object.freeze({
      target, startX: params.clientX, startY: params.clientY, basePose, vectors: Object.freeze(vectors),
    });
  } finally {
    setPose(basePose);
  }
}

function dot(a: ScreenVector, b: ScreenVector) {
  return a.x * b.x + a.y * b.y;
}

export function updatePartDrag(
  session: PartDragSession, clientX: number, clientY: number,
): { patch: Sparse; field: string } {
  const drag = { x: clientX - session.startX, y: clientY - session.startY };
  const [axis, pitch] = session.vectors;
  const xx = dot(axis, axis), along = dot(drag, axis);
  const patch: Sparse = {};
  if (pitch) {
    // Invert both projected axes together. From a grazing angle the two
    // directions can coincide. Damping there bounds the ambiguous motion.
    const yy = dot(pitch, pitch), xy = dot(axis, pitch), up = dot(drag, pitch);
    const cosine = Math.abs(xy) / Math.sqrt(xx * yy);
    const weight = 1 + Math.max(0, cosine - .95);
    const det = xx * yy * weight * weight - xy * xy;
    patch.gaze_lr = clamp(session.basePose.gaze_lr + (along * yy * weight - up * xy) / det);
    patch.gaze_ud = clamp(session.basePose.gaze_ud + (up * xx * weight - along * xy) / det);
  } else {
    const delta = along / xx;
    for (const d of session.target.dofs) patch[d] = clamp(session.basePose[d] + delta);
  }
  return { patch, field: session.target.field };
}
