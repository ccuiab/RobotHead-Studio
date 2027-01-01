import { BufferAttribute, DynamicDrawUsage, Mesh, Object3D, Quaternion, Sphere, Vector3 } from "three";
import type { Point } from "./kinematics";

// Raw Part 14 coordinates in mm. Part 11 mirrors X. Each end plane cuts only
// the narrow ligament at the crown of the first/last slot (upper/lower edge).
// Both planes bisect the open slot between the straight walls (0.23/0.20 mm
// clearance); the middle plane cuts a full-height web. Intersect the actual
// triangles on each side: the mating faces and tessellations differ slightly.
const cuts = [
  { at: [-10.75874, 11.63160, 17.89018], normal: [.932488, -.267721, -.242470] },
  { at: [9.60, -.10, 6.60], normal: [.724, -.24, -.645] },
  { at: [22.32246, -11.00853, -12.76046], normal: [.174920, -.170325, -.969738] },
];
const spans = 96;
const waves = 13;
const stations = () => Array.from({ length: spans + 1 }, () => new Vector3());
const rotations = () => Array.from({ length: spans + 1 }, () => new Quaternion());
const arcTable = () => new Float64Array(spans + 1);
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const clampedBlend = (s: number) => s * s * s * (10 + s * (-15 + 6 * s));

function sectionCenter(mesh: Mesh, point: Vector3, normal: Vector3) {
  const positions = mesh.geometry.getAttribute("position"), index = mesh.geometry.index!;
  const center = new Vector3(), corners = [new Vector3(), new Vector3(), new Vector3()];
  const hits = [new Vector3(), new Vector3()];
  const planeOffset = normal.dot(point);
  let perimeter = 0;
  for (let i = 0; i < index.count; i += 3) {
    for (let j = 0; j < 3; j++) corners[j].fromBufferAttribute(positions, index.getX(i + j));
    let count = 0;
    for (let j = 0; j < 3; j++) {
      const a = corners[j], b = corners[(j + 1) % 3];
      const da = normal.dot(a) - planeOffset, db = normal.dot(b) - planeOffset;
      if ((da < 0) !== (db < 0)) hits[count++].lerpVectors(a, b, da / (da - db));
    }
    if (count !== 2) continue;
    const length = hits[0].distanceTo(hits[1]);
    center.addScaledVector(hits[0], length / 2).addScaledVector(hits[1], length / 2);
    perimeter += length;
  }
  if (!perimeter) throw new Error("Missing CAD brow cross section on " + mesh.name);
  return center.multiplyScalar(1 / perimeter);
}

// Constant series-spring strain along the arc, eased to zero over the end
// half-waves. Integrating the strain gives the material arc-length coordinate.
function strainIntegral(s: number) {
  const collar = 1 / (2 * waves), end = Math.min(s, 1 - s), x = end / collar;
  const integral = end < collar ? collar * x ** 3 * (1 - x / 2) : end - collar / 2;
  const fraction = integral / (1 - collar);
  return s <= .5 ? fraction : 1 - fraction;
}

interface Mount {
  node: Object3D;
  a: Point;
  os: Point;
}

export function bindElasticBrow(brow: Object3D, sign: number, head: Mount, tail: Mount) {
  const mesh = brow.children[0] as Mesh;
  const source = mesh.geometry;
  const restP = source.getAttribute("position").array as Float32Array;
  const restN = source.getAttribute("normal").array as Float32Array;
  const geometry = mesh.geometry = source.clone();
  const pos = (geometry.getAttribute("position") as BufferAttribute).setUsage(DynamicDrawUsage);
  const norm = (geometry.getAttribute("normal") as BufferAttribute).setUsage(DynamicDrawUsage);
  const positions = pos.array as Float32Array, normals = norm.array as Float32Array;

  const directions = cuts.map(c => new Vector3(sign * c.normal[0], c.normal[1], c.normal[2]).normalize());
  const centers = cuts.map((c, i) => sectionCenter(mesh,
    new Vector3(sign * c.at[0], c.at[1], c.at[2]).multiplyScalar(.01), directions[i]));
  // The two skins are ruled surfaces. Measure their transverse generators
  // from the long CAD edges that span the straight walls. Giving both ends
  // of such an edge the same material station also preserves very thin
  // triangles in the original tessellation through compression.
  const across = new Vector3(), index = geometry.index!;
  let longEdges = 0;
  for (let f = 0; f < index.count; f += 3) {
    for (let j = 0; j < 3; j++) {
      const a = index.getX(f + j) * 3, b = index.getX(f + (j + 1) % 3) * 3;
      const dy = restP[b + 1] - restP[a + 1];
      if (Math.abs(dy) < .07) continue; // spans at least 7 mm of a 12 mm web
      across.x += (restP[b] - restP[a]) / dy;
      across.z += (restP[b + 2] - restP[a + 2]) / dy;
      longEdges++;
    }
  }
  across.divideScalar(longEdges);
  const [first, middle, last] = centers;
  const halfLength = (first.distanceTo(middle) + middle.distanceTo(last)) / 2;
  const d0 = directions[0].clone().multiplyScalar(halfLength);
  const d1 = directions[2].clone().multiplyScalar(halfLength);
  // Unique middle derivative of the two C2-connected clamped cubic spans.
  const dm = last.clone().sub(first).multiplyScalar(3).sub(d0).sub(d1).multiplyScalar(.25);
  const derivatives = [d0, dm, d1];
  const rest = stations(), tangent = stations(), planes = stations();
  const arc = arcTable(), blend = arcTable(), bow = arcTable(), strain = arcTable();
  for (let j = 0; j <= spans; j++) {
    const t = j / spans, k = t < .5 ? 0 : 1, x = 2 * t - k;
    const h = x * x * (3 - 2 * x);
    rest[j].lerpVectors(centers[k], centers[k + 1], h)
      .addScaledVector(derivatives[k], x * (1 - x) ** 2)
      .addScaledVector(derivatives[k + 1], -x * x * (1 - x));
    // Oblique material sections follow the straight flanks of the CAD slots
    // through both skins, including where the actual clamps are staggered.
    planes[j].copy(directions[0]).multiplyScalar((1 - t) * (1 - 2 * t))
      .addScaledVector(directions[1], 4 * t * (1 - t))
      .addScaledVector(directions[2], t * (2 * t - 1));
    const interior = clampedBlend(Math.min(1, waves * Math.min(t, 1 - t)));
    const plane = planes[j];
    plane.y += interior * (-plane.x * across.x - plane.z * across.z - plane.y);
    if (j) arc[j] = arc[j - 1] + rest[j].distanceTo(rest[j - 1]);
  }
  const restLength = arc[spans], step = new Quaternion();
  const inverseTransport = rotations();
  tangent[0].copy(directions[0]);
  tangent[spans].copy(directions[2]);
  for (let j = 0; j <= spans; j++) {
    if (j > 0 && j < spans) tangent[j].subVectors(rest[j + 1], rest[j - 1]).normalize();
    const s = arc[j] / restLength;
    blend[j] = clampedBlend(s);
    bow[j] = (4 * s * (1 - s)) ** 3;
    strain[j] = strainIntegral(s);
    if (j) inverseTransport[j].copy(inverseTransport[j - 1])
      .multiply(step.setFromUnitVectors(tangent[j], tangent[j - 1]));
  }

  // Fit the other section direction to the 2.5 mm through-wall edges.
  // A single station across both skins keeps the CAD ribs at full thickness.
  function interval(p: Vector3) {
    let lo = 0, hi = spans;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (p.dot(planes[mid]) < rest[mid].dot(planes[mid])) hi = mid;
      else lo = mid;
    }
    return lo;
  }
  const thickness = stations(), edge = new Vector3(), midpoint = new Vector3();
  for (let f = 0; f < index.count; f += 3) {
    for (let j = 0; j < 3; j++) {
      const a = index.getX(f + j) * 3, b = index.getX(f + (j + 1) % 3) * 3;
      midpoint.fromArray(restP, a);
      edge.fromArray(restP, b).sub(midpoint);
      if (Math.abs(edge.lengthSq() - .025 ** 2) > 5e-7 || Math.abs(edge.y) > .0045) continue;
      midpoint.addScaledVector(edge, .5);
      thickness[interval(midpoint)].addScaledVector(edge, Math.sign(sign * edge.x + edge.z));
    }
  }
  across.y = 1;
  for (let j = 1; j < spans; j++) {
    edge.set(0, 0, 0);
    for (let k = Math.max(0, j - 4); k <= Math.min(spans, j + 3); k++)
      edge.addScaledVector(thickness[k], 4.5 - Math.abs(k + .5 - j));
    if (edge.lengthSq()) {
      edge.crossVectors(across, edge).normalize().multiplyScalar(sign);
      const t = j / spans, interior = clampedBlend(Math.min(1, waves * Math.min(t, 1 - t)));
      planes[j].lerp(edge, interior);
    }
  }
  const lower = new Uint8Array(pos.count), weight = new Float32Array(pos.count);
  const offsets = new Float64Array(restP.length);
  const point = new Vector3(), offset = new Vector3();
  let radius = 0;
  for (let i = 0; i < pos.count; i++) {
    point.fromArray(restP, 3 * i);
    const lo = interval(point), hi = lo + 1;
    const d = offset.subVectors(point, rest[lo]).dot(planes[lo]);
    const e = offset.subVectors(point, rest[hi]).dot(planes[hi]);
    let u = clamp01(d / (d - e));
    // The derivative of the deformation (including frame rotation) vanishes
    // against each rigid plate, also between the last two discrete stations.
    if (lo === 0) u = u * u * (2 - u);
    if (hi === spans) u = 1 - (1 - u) ** 2 * (1 + u);
    lower[i] = lo;
    weight[i] = u;
    offset.lerpVectors(rest[lo], rest[hi], weight[i]).sub(point).negate();
    offset.toArray(offsets, 3 * i);
    radius = Math.max(radius, offset.length());
  }

  // The carrier groups and brow container share the skull frame. Conjugate
  // each carrier's pure X rotation into the unmodified raw part's local axes.
  const inverseMount = mesh.quaternion.clone().invert();
  const localX = new Vector3(1, 0, 0).applyQuaternion(inverseMount);
  function mountFrame(m: Mount) {
    const base = m.node.position.clone();
    const pivot = base.clone().sub(brow.position).sub(mesh.position).applyQuaternion(inverseMount);
    return { node: m.node, base, pivot, q: new Quaternion(), shift: new Vector3() };
  }
  const mounts = [mountFrame(head), mountFrame(tail)];
  const armY = (tail.a[1] - tail.os[1]) - (head.a[1] - head.os[1]);
  const armZ = (tail.a[2] - tail.os[2]) - (head.a[2] - head.os[2]);
  const outward = new Vector3(first.z - last.z, 0, last.x - first.x).normalize();
  if (outward.dot(offset.subVectors(middle, first)) < 0) outward.negate();

  const curve = stations(), posed = stations(), tangents = stations(), frames = rotations();
  const posedArc = arcTable(), common = new Vector3(), previous = new Vector3();
  const transport = new Quaternion(), correction = new Quaternion();
  // Per station: center XYZ, rotation XYZW, then their differences to the
  // next station. This layout keeps the vertex loop on contiguous scalars.
  const palette = new Float64Array((spans + 1) * 14);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const sphere = geometry.boundingSphere = box.getBoundingSphere(new Sphere());
  const restBox = box.clone(), restSphere = sphere.clone();
  let lastHead = NaN, lastTail = NaN;

  return function deform(headTurn: number, tailTurn: number) {
    if (headTurn === lastHead && tailTurn === lastTail) return;
    lastHead = headTurn;
    lastTail = tailTurn;
    if (headTurn === 0 && tailTurn === 0) {
      positions.set(restP);
      normals.set(restN);
      box.copy(restBox);
      sphere.copy(restSphere);
    } else {
      for (let i = 0; i < 2; i++) {
        const m = mounts[i];
        m.q.setFromAxisAngle(localX, m.node.rotation.x);
        m.shift.subVectors(m.node.position, m.base).applyQuaternion(inverseMount).add(m.pivot)
          .sub(point.copy(m.pivot).applyQuaternion(m.q));
      }
      // Equal input turns have slightly different fore/aft excursions because
      // the four CAD cranks have different clocking. Let the forehead arch
      // take that common motion in bending at constant unloaded length.
      const mean = (headTurn + tailTurn) / 2, sin = Math.sin(mean), cos = Math.cos(mean) - 1;
      common.set(0, cos * armY - sin * armZ, sin * armY + cos * armZ).applyQuaternion(inverseMount);
      let targetLength = 0;
      for (let j = 0; j <= spans; j++) {
        curve[j].copy(rest[j]).applyQuaternion(mounts[0].q).add(mounts[0].shift)
          .lerp(point.copy(rest[j]).applyQuaternion(mounts[1].q).add(mounts[1].shift), blend[j]);
        point.copy(curve[j]).addScaledVector(common, -blend[j]);
        if (j) targetLength += point.distanceTo(previous);
        previous.copy(point);
      }
      // One clamped transverse beam mode. Solve its amplitude against arc
      // length, then distribute the differential stroke over the series waves.
      let amplitude = 0;
      for (let pass = 0; pass < 5; pass++) {
        let slope = 0;
        for (let j = 1; j <= spans; j++) {
          const db = bow[j] - bow[j - 1];
          offset.subVectors(curve[j], curve[j - 1]).addScaledVector(outward, amplitude * db);
          const length = offset.length();
          posedArc[j] = posedArc[j - 1] + length;
          slope += offset.dot(outward) * db / length;
        }
        const error = targetLength - posedArc[spans];
        if (Math.abs(error) < 1e-9 || Math.abs(slope) < 1e-5 || pass === 4) break;
        amplitude += Math.max(-.025, Math.min(.025, error / slope));
      }
      for (let j = 0; j <= spans; j++) curve[j].addScaledVector(outward, amplitude * bow[j]);
      const extension = posedArc[spans] - restLength;
      let k = 0;
      for (let j = 0; j <= spans; j++) {
        const length = arc[j] + extension * strain[j];
        while (k < spans - 1 && posedArc[k + 1] < length) k++;
        posed[j].lerpVectors(curve[k], curve[k + 1], clamp01((length - posedArc[k]) / (posedArc[k + 1] - posedArc[k])));
      }
      // Discrete parallel transport along both spines; distribute the residual
      // end roll smoothly so both clamped cross sections match their carriers.
      transport.copy(mounts[0].q);
      for (let j = 0; j <= spans; j++) {
        if (j === 0 || j === spans)
          tangents[j].copy(tangent[j]).applyQuaternion(mounts[j === 0 ? 0 : 1].q);
        else tangents[j].subVectors(posed[j + 1], posed[j - 1]).normalize();
        if (j) transport.premultiply(step.setFromUnitVectors(tangents[j - 1], tangents[j]));
        frames[j].multiplyQuaternions(transport, inverseTransport[j]);
      }
      correction.copy(frames[spans]).invert().premultiply(mounts[1].q);
      const end = tangents[spans];
      const halfRoll = Math.atan2(correction.x * end.x + correction.y * end.y + correction.z * end.z, correction.w);
      const roll = Math.atan2(Math.sin(2 * halfRoll), Math.cos(2 * halfRoll));
      box.makeEmpty();
      for (let j = 0; j <= spans; j++) {
        const q = frames[j].premultiply(step.setFromAxisAngle(tangents[j], blend[j] * roll));
        if (j === 0 || j === spans) q.copy(mounts[j === 0 ? 0 : 1].q);
        if (j && q.dot(frames[j - 1]) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        const base = j * 14;
        posed[j].toArray(palette, base);
        q.toArray(palette, base + 3);
        if (j > 0) {
          const previous = base - 14;
          for (let h = 0; h < 7; h++) palette[previous + 7 + h] = palette[base + h] - palette[previous + h];
        }
        box.expandByPoint(posed[j]);
      }
      box.expandByScalar(radius + 1e-7);
      box.getBoundingSphere(sphere);

      for (let i = 0, v = 0; i < pos.count; i++, v += 3) {
        const b = lower[i] * 14, u = weight[i];
        // Normalized interpolation of the two adjacent transported frames.
        const x = palette[b + 3] + u * palette[b + 10], y = palette[b + 4] + u * palette[b + 11];
        const z = palette[b + 5] + u * palette[b + 12], w = palette[b + 6] + u * palette[b + 13];
        const scale = 2 / (x * x + y * y + z * z + w * w);
        // One orthonormal matrix rotates both the section offset and its CAD normal.
        const xx = scale * x * x, yy = scale * y * y, zz = scale * z * z;
        const xy = scale * x * y, xz = scale * x * z, yz = scale * y * z;
        const wx = scale * w * x, wy = scale * w * y, wz = scale * w * z;
        const r00 = 1 - yy - zz, r01 = xy - wz, r02 = xz + wy;
        const r10 = xy + wz, r11 = 1 - xx - zz, r12 = yz - wx;
        const r20 = xz - wy, r21 = yz + wx, r22 = 1 - xx - yy;
        const dx = offsets[v], dy = offsets[v + 1], dz = offsets[v + 2];
        positions[v] = palette[b] + u * palette[b + 7] + r00 * dx + r01 * dy + r02 * dz;
        positions[v + 1] = palette[b + 1] + u * palette[b + 8] + r10 * dx + r11 * dy + r12 * dz;
        positions[v + 2] = palette[b + 2] + u * palette[b + 9] + r20 * dx + r21 * dy + r22 * dz;
        const nx = restN[v], ny = restN[v + 1], nz = restN[v + 2];
        normals[v] = r00 * nx + r01 * ny + r02 * nz;
        normals[v + 1] = r10 * nx + r11 * ny + r12 * nz;
        normals[v + 2] = r20 * nx + r21 * ny + r22 * nz;
      }
    }
    pos.needsUpdate = true;
    norm.needsUpdate = true;
  };
}
