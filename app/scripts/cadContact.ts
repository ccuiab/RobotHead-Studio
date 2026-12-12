// Offline only. Reuse a triangle hierarchy across poses of the same GLB
// geometry. Refit it in world space so the elastic brows work like rigid parts.
import { Box3, Mesh, Vector3, type BufferGeometry } from "three";

interface Node {
  start: number;
  end: number;
  left?: number;
  right?: number;
}
interface Topology {
  indices: number[];
  nodes: Node[];
}
const cache = new WeakMap<BufferGeometry, Topology>();

function partition(geometry: BufferGeometry): Topology {
  const cached = cache.get(geometry);
  if (cached) return cached;
  const positions = geometry.getAttribute("position");
  const ids = geometry.index?.array ?? Array.from({ length: positions.count }, (_, i) => i);
  const faces = Array.from({ length: ids.length / 3 }, (_, i) => i * 3);
  const center = faces.map(i => new Vector3().fromBufferAttribute(positions, ids[i])
    .add(new Vector3().fromBufferAttribute(positions, ids[i + 1]))
    .add(new Vector3().fromBufferAttribute(positions, ids[i + 2])));
  const nodes: Node[] = [];
  function split(start: number, end: number): number {
    const node: Node = { start: start * 3, end: end * 3 };
    const index = nodes.push(node) - 1;
    if (end - start > 5) {
      const range = new Box3();
      for (let i = start; i < end; i++) range.expandByPoint(center[faces[i] / 3]);
      const size = range.getSize(new Vector3());
      const axis = size.x > size.y ? size.x > size.z ? "x" : "z" : size.y > size.z ? "y" : "z";
      const ordered = faces.slice(start, end).sort((a, b) => center[a / 3][axis] - center[b / 3][axis]);
      for (let i = start; i < end; i++) faces[i] = ordered[i - start];
      const half = (start + end) >> 1;
      node.left = split(start, half);
      node.right = split(half, end);
    }
    return index;
  }
  split(0, faces.length);
  const result = { indices: faces.flatMap(i => [ids[i], ids[i + 1], ids[i + 2]]), nodes };
  cache.set(geometry, result);
  return result;
}

export function snapshot(mesh: Mesh) {
  const { indices, nodes } = partition(mesh.geometry);
  const attr = mesh.geometry.getAttribute("position");
  const vertices = Array.from({ length: attr.count }, (_, i) =>
    new Vector3().fromBufferAttribute(attr, i).applyMatrix4(mesh.matrixWorld));
  const boxes = nodes.map(() => new Box3());
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i], box = boxes[i];
    if (node.left !== undefined) box.union(boxes[node.left]).union(boxes[node.right!]);
    else for (let j = node.start; j < node.end; j++) box.expandByPoint(vertices[indices[j]]);
  }
  return { name: mesh.name, vertices, indices, nodes, boxes };
}

type Shape = ReturnType<typeof snapshot>;
const u = new Vector3(), v = new Vector3(), normal = new Vector3();
const a0 = new Vector3(), a1 = new Vector3(), b0 = new Vector3(), b1 = new Vector3();

// Intersect a triangle with the other triangle's plane. Coplanar faces and
// isolated tangencies are not counted as strict penetration.
function slice(a: Vector3, b: Vector3, c: Vector3, p: Vector3, q: Vector3, r: Vector3,
  out0: Vector3, out1: Vector3) {
  normal.crossVectors(u.subVectors(q, p), v.subVectors(r, p));
  const offset = normal.dot(p);
  let x = normal.dot(a) - offset, y = normal.dot(b) - offset, z = normal.dot(c) - offset;
  const eps = 1e-9 * normal.length();
  if (Math.min(x, y, z) >= -eps || Math.max(x, y, z) <= eps) return false;
  if ((x < 0) === (y < 0)) { [a, c] = [c, a]; [x, z] = [z, x]; }
  else if ((x < 0) === (z < 0)) { [a, b] = [b, a]; [x, y] = [y, x]; }
  out0.lerpVectors(a, b, x / (x - y));
  out1.lerpVectors(a, c, x / (x - z));
  return true;
}

function crosses(a: Vector3, b: Vector3, c: Vector3, p: Vector3, q: Vector3, r: Vector3) {
  if (!slice(a, b, c, p, q, r, a0, a1) || !slice(p, q, r, a, b, c, b0, b1)) return false;
  const length = u.subVectors(a1, a0).lengthSq();
  const start = u.dot(v.subVectors(b0, a0)), end = u.dot(v.subVectors(b1, a0));
  return Math.min(length, Math.max(start, end)) - Math.max(0, Math.min(start, end)) > 1e-8 * Math.sqrt(length);
}

export function intersects(a: Shape, b: Shape, i = 0, j = 0): boolean {
  if (!a.boxes[i].intersectsBox(b.boxes[j])) return false;
  const x = a.nodes[i], y = b.nodes[j];
  if (x.left !== undefined && (y.left === undefined || x.end - x.start >= y.end - y.start))
    return intersects(a, b, x.left, j) || intersects(a, b, x.right!, j);
  if (y.left !== undefined) return intersects(a, b, i, y.left) || intersects(a, b, i, y.right!);
  for (let k = x.start; k < x.end; k += 3) {
    const p = a.vertices[a.indices[k]], q = a.vertices[a.indices[k + 1]], r = a.vertices[a.indices[k + 2]];
    for (let l = y.start; l < y.end; l += 3) {
      if (crosses(p, q, r, b.vertices[b.indices[l]], b.vertices[b.indices[l + 1]], b.vertices[b.indices[l + 2]]))
        return true;
    }
  }
  return false;
}
