import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Matrix4, Quaternion, Vector3 } from "three";
import profile from "../shared/hardware_profile.json";
import { servoSpecs, servoSpecList } from "../shared/servoSpecs";

type Vec = [number, number, number];
interface CadNode {
  name: string;
  children?: number[];
  mesh?: number;
  matrix?: number[];
  translation?: Vec;
  rotation?: [number, number, number, number];
  scale?: Vec;
  extras?: {
    servoId?: string;
    modelType?: string;
    parentFrame?: string;
    cadAxis?: string;
    axis?: Vec;
    hornDir?: Vec;
    mountNote?: string;
    shell?: boolean;
  };
}
interface Glb {
  nodes: CadNode[];
  meshes: { primitives: { indices: number; mode?: number; material: number; attributes: { POSITION: number; NORMAL: number } }[] }[];
  materials: { name: string }[];
  accessors: { count: number; type: string; bufferView: number; byteOffset?: number; componentType: number }[];
  bufferViews: { byteOffset?: number; byteStride?: number }[];
}

const bytes = readFileSync("public/models/robot_head.glb");
const jsonLength = bytes.readUInt32LE(12);
const glb: Glb = JSON.parse(bytes.toString("utf8", 20, 20 + jsonLength));
const nodes = new Map(glb.nodes.map((n, index) => [n.name, index]));
const parents = new Map<number, number>();
for (const [i, node] of glb.nodes.entries()) {
  for (const child of node.children ?? []) {
    assert.ok(!parents.has(child), "Each CAD node must have a single parent");
    parents.set(child, i);
  }
}

function index(name: string) {
  const i = nodes.get(name);
  assert.notEqual(i, undefined, name);
  return i!;
}

function worldMatrix(i: number): Matrix4 {
  const n = glb.nodes[i];
  const local = n.matrix
    ? new Matrix4().fromArray(n.matrix)
    : new Matrix4().compose(
        new Vector3(...n.translation ?? [0, 0, 0]),
        new Quaternion(...n.rotation ?? [0, 0, 0, 1]),
        new Vector3(...n.scale ?? [1, 1, 1]),
      );
  const parent = parents.get(i);
  return parent === undefined ? local : worldMatrix(parent).multiply(local);
}

function partMatches(n: CadNode, cadName: string) {
  return n.mesh !== undefined && n.name.startsWith(cadName + "_");
}

function triangles(mesh: number) {
  return glb.meshes[mesh].primitives.reduce((sum, p) => {
    const accessor = glb.accessors[p.indices];
    assert.equal(p.mode ?? 4, 4);
    assert.equal(accessor.type, "SCALAR");
    assert.equal(accessor.count % 3, 0);
    return sum + accessor.count / 3;
  }, 0);
}

// The bundled CAD file retains its original notes independently of the English UI.
const legacyMountNotes: Record<string, string> = {
  lid_tl: "左上眼睑轴朝左，闭合端避开眼球。",
  lid_bl: "左下眼睑轴朝左，抬升端避开上睑。",
  lid_tr: "右上眼睑轴朝右，闭合端避开眼球。",
  lid_br: "右下眼睑轴朝右，抬升端避开上睑。",
  gaze_ud: "俯仰轴朝右，行程两端避免眼球连杆顶死。",
  gaze_lr: "水平扫视轴朝上，左右端避开眼眶。",
  brow_l_head: "左眉头轴朝内，抬眉端避免连杆顶死。",
  brow_r_head: "右眉头轴朝内，抬眉端避免连杆顶死。",
  brow_l_tail: "左眉尾轴朝外，下降端避开眼睑。",
  brow_r_tail: "右眉尾轴朝外，下降端避开眼睑。",
  JL: "左下颌轴朝外，开合端与右轴配合限位。",
  JR: "右下颌轴朝外，开合端与左轴配合限位。",
  lip_ul: "左上唇轴朝外，下降端避开上齿。",
  lip_ur: "右上唇轴朝外，下降端避开上齿。",
  lip_ll: "左下唇轴随下颌朝外，抬升端避开下齿。",
  lip_lr: "右下唇轴随下颌朝外，抬升端避开下齿。",
  cheek_ul: "左上嘴角轴朝外，回收端避开颊骨。",
  cheek_ur: "右上嘴角轴朝外，回收端避开颊骨。",
  cheek_ll: "左下嘴角轴固定朝外，摆动端避开下颌。",
  cheek_lr: "右下嘴角轴固定朝外，摆动端避开下颌。",
  tongue_ud: "舌轴随下颌朝右，抬舌端避开上齿。",
};

test("GLB header, binary payload, original animation rig and HD mesh budget", () => {
  assert.equal(bytes.toString("ascii", 0, 4), "glTF");
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  assert.equal(bytes.toString("ascii", 16, 20), "JSON");
  assert.equal(jsonLength % 4, 0);
  const bin = 20 + jsonLength;
  assert.equal(bytes.toString("ascii", bin + 4, bin + 8), "BIN\0");
  assert.equal(bin + 8 + bytes.readUInt32LE(bin), bytes.length);
  assert.ok(bytes.length <= 16_000_000);

  for (const mesh of glb.meshes)
    for (const { attributes } of mesh.primitives) {
      const a = glb.accessors[attributes.NORMAL], view = glb.bufferViews[a.bufferView];
      assert.equal(a.componentType, 5126);
      const start = bin + 8 + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
      for (let i = 0; i < a.count; i++) {
        const p = start + i * (view.byteStride ?? 12);
        const norm = Math.hypot(bytes.readFloatLE(p), bytes.readFloatLE(p + 4), bytes.readFloatLE(p + 8));
        assert.ok(Math.abs(norm - 1) < 1e-5, "All split normals must be finite unit vectors");
      }
    }
  assert.equal(nodes.size, glb.nodes.length);
  for (const name of [
    "assembly", "skull_static", "jaw_group", "tongue", "eye_L", "eye_R",
    "lid_TL", "lid_BL", "lid_TR", "lid_BR", "brow_L", "brow_R",
    "lip_UL", "lip_UR", "lip_LL", "lip_LR", "cheek_UL", "cheek_UR", "cheek_LL", "cheek_LR",
  ]) index(name);

  const unique = glb.meshes.reduce((sum, _, i) => sum + triangles(i), 0);
  const rendered = glb.nodes.reduce((sum, n) => sum + (n.mesh === undefined ? 0 : triangles(n.mesh)), 0);
  assert.ok(unique >= 260_000 && unique <= 420_000, `GLB stores ${unique} triangles`);
  assert.ok(rendered >= 240_000 && rendered <= 460_000, `Assembly draws ${rendered} triangles`);
});

test("every brow and the yaw tie rod retain all original faces and distinct CAD vertices", () => {
  // Independent OBJ/3MF counts. Normal splits at sharp edges can duplicate
  // POSITION entries, so weld by exact float32 coordinates for this comparison.
  const raw: Record<string, [number, number, number]> = {
    "Part 2": [4, 708, 352], "Part 3": [4, 1176, 586], "Part 4": [1, 10680, 5328],
    "Part 8": [1, 2930, 1461], "Part 9": [1, 3796, 1894], "Part 11": [1, 16724, 8356],
    "Part 12": [1, 3662, 1827], "Part 13": [1, 4494, 2243], "Part 14": [1, 16680, 8332],
    LateralFrame: [1, 4096, 2044],
  };
  // SHA-256 of every raw OBJ triangle's three float32 positions in the
  // part's bounding-box-centered glTF basis. Sorting corners and triangles
  // permits normal splitting/reindexing while pinning every bore and slot.
  const browFaces: Record<string, string[]> = {
    "Part 2": [
      "158d7ac26d39aafe67d46718fd38283db233b2d5eead29c6eba4cfae5698c11a",
      "7bb7d6cb751aa3e4ade92e80fbe3434aa29bc5f31dd842a293312d739d9e552f",
      "833c9fe4949f196581f75a2b706d5a01350cfa6679639aeb5bfcee09199538cd",
      "85bdbe165f2a9a7702fef2aab483dddb796df2e3c27aab38dbd6a89c94c41f04"
    ],
    "Part 3": [
      "44c6405c943798b6f68ebac9422c8b11c42ea1a1a7eed55e023af0c102cbc0d7",
      "d8f2cca4d1ac0c61b600389c5aa64ebea8c02da3d049aa79c27c0172e3b2e66d",
      "63dd203f54a563dd25b881fc55b631357a376c594d41f7b46f7b2982c6598b26",
      "723a469740050cf38e073d66bf813197f74d9abfbb91e29126ef0f664ff76aab"
    ],
    "Part 4": [
      "81f4fbaa0949f63923b236a060c45a72b2080bfe48a014b055d520df7563567e"
    ],
    "Part 8": [
      "a8f3b326f15abc25f4edcff2da945868813691f5b2fbe3c235870ab84399586e"
    ],
    "Part 9": [
      "2bf1268a33515696631fe081b14de81a22d0880e6502fce4cb436afe949bc50f"
    ],
    "Part 11": [
      "3d3812426b700fd06912265f691380d49785d89e7441144b5dada68c1528e455"
    ],
    "Part 12": [
      "34238039853a09435684e44536782dedf759633b771ab99e86d879e1b413afec"
    ],
    "Part 13": [
      "64f06e3429c0272d75652524530aa737c0a6fe271003cff1f00ba11c2bbca07f"
    ],
    "Part 14": [
      "36ac8d03569adcc3f11d3ad3988ce0f771d4df62522bb291a3b1c8d2c827f9b3"
    ]
  };
  for (const [name, [instances, faces, vertices]] of Object.entries(raw)) {
    const matches = glb.nodes.filter(n => partMatches(n, name));
    assert.equal(matches.length, instances, name);
    for (const n of matches) {
      assert.equal(triangles(n.mesh!), faces, n.name);
      const positions = new Set<string>();
      const trianglesByPosition: string[] = [];
      for (const prim of glb.meshes[n.mesh!].primitives) {
        const a = glb.accessors[prim.attributes.POSITION], v = glb.bufferViews[a.bufferView];
        assert.equal(a.componentType, 5126);
        const offset = 28 + jsonLength + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
        const corners: string[] = [];
        for (let i = 0; i < a.count; i++) {
          const p = offset + i * (v.byteStride ?? 12);
          const xyz = Buffer.from(bytes.subarray(p, p + 12));
          for (const d of [0, 4, 8])
            if (xyz.readFloatLE(d) === 0) xyz.writeFloatLE(0, d);
          const key = xyz.toString("hex");
          positions.add(key);
          corners.push(key);
        }
        const idx = glb.accessors[prim.indices], view = glb.bufferViews[idx.bufferView];
        const width = ({ 5121: 1, 5123: 2, 5125: 4 })[idx.componentType];
        assert.ok(width);
        const start = 28 + jsonLength + (view.byteOffset ?? 0) + (idx.byteOffset ?? 0);
        for (let i = 0; i < idx.count; i += 3) {
          const face = [i, i + 1, i + 2].map(j => corners[bytes.readUIntLE(start + j * width, width)]);
          trianglesByPosition.push(face.sort().join(""));
        }
      }
      assert.equal(positions.size, vertices, n.name);
      if (browFaces[name]) {
        const digest = createHash("sha256").update(trianglesByPosition.sort().join("")).digest("hex");
        assert.ok(browFaces[name].includes(digest), n.name + " differs from the original OBJ surface");
        browFaces[name] = browFaces[name].filter(h => h !== digest);
        const matrix = worldMatrix(index(n.name));
        const axes = [0, 1, 2].map(i => new Vector3().setFromMatrixColumn(matrix, i));
        assert.ok(Math.abs(matrix.determinant() - 1) < 1e-8);
        assert.ok(axes.every(v => Math.abs(v.length() - 1) < 1e-8), n.name);
      }
    }
  }
});

test("servo specifications cover the factory calibration and the actual shaft metadata", () => {
  const ids = profile.servos.map((s) => s.id);
  assert.equal(ids.length, 21);
  assert.deepEqual(Object.keys(servoSpecs).sort(), ids.slice().sort());
  assert.deepEqual(servoSpecList.map((s) => s.id), ids);
  const counts = { SG90: 0, MG90S: 0, MG996R: 0 };
  const loadedLimits = { SG90: 400, MG90S: 450, MG996R: 250 };
  const allHorns = new Map<string, number>();
  for (const { id, min, mid, max } of profile.servos) {
    const spec = servoSpecs[id];
    counts[spec.modelType]++;
    assert.deepEqual([spec.safeMin, spec.safeMid, spec.safeMax], [min, mid, max]);
    assert.equal(spec.mechSpanDeg, max - min, id);
    assert.equal(spec.maxDegPerSec, loadedLimits[spec.modelType], id);
    const frame = ["lip_ll", "lip_lr", "tongue_ud"].includes(id) ? "jaw_group" : id === "gaze_lr" ? "eye_pitch_yoke" : "skull_static";
    assert.equal(spec.parentFrame, frame);
    const body = index(`servo_${id}`), shaft = index(`servo_shaft_${id}`);
    assert.equal(parents.get(body), index(frame), id);
    assert.equal(parents.get(shaft), body, id);

    for (const i of [body, shaft]) {
      const e = glb.nodes[i].extras;
      assert.ok(e && e.axis && e.hornDir, id);
      assert.equal(e.servoId, id);
      assert.equal(e.modelType, spec.modelType);
      assert.equal(e.parentFrame, frame);
      assert.equal(e.cadAxis, spec.cadAxis);
      // Older GLBs use the original shorter names for the four corner shafts.
      assert.equal(e.mountNote?.replace(/([上下])颊轴/, "$1嘴角轴"), legacyMountNotes[id]);
      assert.match(spec.mountNote, /[A-Za-z]/);
      assert.doesNotMatch(spec.mountNote, /\p{Script=Han}/u);
      assert.deepEqual(e.axis, spec.axis);
      assert.ok(Math.abs(Math.hypot(...e.axis) - 1) < 1e-6);
      assert.ok(Math.abs(Math.hypot(...e.hornDir) - 1) < 1e-6);
      assert.ok(Math.abs(new Vector3(...e.axis).dot(new Vector3(...e.hornDir))) < 1e-6);
    }
    assert.deepEqual(glb.nodes[body].extras, glb.nodes[shaft].extras);
    const fixedMeshes = glb.nodes[body].children!
      .map((i) => glb.nodes[i].mesh)
      .filter((m): m is number => m !== undefined);
    const caseColors = fixedMeshes.flatMap((m) =>
      glb.meshes[m].primitives.map((p) => glb.materials[p.material].name),
    );
    const bodyTriangles = fixedMeshes.reduce((sum, m) => sum + triangles(m), 0);
    if (spec.modelType === "MG996R") {
      assert.deepEqual(caseColors.sort(), ["mg996r_body", "wire_brown", "wire_grey", "wire_orange", "wire_red"]);
      assert.ok(bodyTriangles >= 3100 && bodyTriangles <= 3200, id);
    } else {
      assert.deepEqual(caseColors, [spec.modelType.toLowerCase() + "_body"]);
      assert.ok(bodyTriangles >= 2400 && bodyTriangles <= 2800, id);
    }
    const children = glb.nodes[shaft].children!.map((i) => glb.nodes[i]);
    for (const horn of spec.hornPart.split(" + ")) {
      assert.equal(children.filter((n) => partMatches(n, horn)).length, 1, `${id} / ${horn}`);
      allHorns.set(horn, (allHorns.get(horn) ?? 0) + 1);
    }
    const marker = children.find((n) => partMatches(n, "ShaftMarker"));
    assert.ok(marker?.mesh !== undefined, id);
    assert.equal(triangles(marker.mesh), 124);
    const primitive = glb.meshes[marker.mesh].primitives[0];
    assert.equal(glb.materials[primitive.material].name, "servo_shaft_metal");
  }
  assert.deepEqual(counts, { SG90: 6, MG90S: 13, MG996R: 2 });
  for (const [name, count] of allHorns) {
    assert.equal(glb.nodes.filter((n) => partMatches(n, name)).length, count, `Duplicate ${name}`);
  }
});

test("all shaft pivots coincide with the measured CAD spline tip in assembly coordinates", () => {
  // CAD millimetres. The two gaze servos are registered to their parallel
  // cranks. The jaw hinge supplies an independent assembly datum.
  const tips: Record<string, Vec> = {
    lid_tl: [58.1861, -23.3624, -.12563], lid_bl: [58.227, 6.9173, .15],
    lid_tr: [-57.9, -23.475, 0], lid_br: [-57.95, 7.08158, .075],
    gaze_ud: [-16, -23.40044, .05001], gaze_lr: [0, -68.7, 13.15],
    brow_r_head: [-13.15, -57.25, 49.75], brow_l_head: [13.15, -57.25, 49.75],
    brow_r_tail: [-63.95, -21.99775, 49.91915], brow_l_tail: [63.95, -21.99775, 49.91915],
    JL: [48.1, -2.35608, -40.6576], JR: [-48.1, -2.35608, -40.6576],
    lip_ul: [33.8464, -52.74075, -34.5], lip_ur: [-34.3464, -52.74075, -34.5],
    lip_ll: [34.2264, -43.6889, -96.81435], lip_lr: [-34.0664, -43.6889, -96.81435],
    cheek_ul: [43.9, -20.25605, -44.35765], cheek_ur: [-43.9, -20.25605, -44.35765],
    cheek_ll: [41.3, -23.29495, -61.59175], cheek_lr: [-41.6, -23.29495, -61.59175],
    tongue_ud: [-14.57, -12.79485, -93.2025],
  };
  const jaw = new Vector3().setFromMatrixPosition(worldMatrix(index("jaw_group")));
  assert.deepEqual(Object.keys(tips).sort(), Object.keys(servoSpecs).sort());
  for (const [id, [x, y, z]] of Object.entries(tips)) {
    const relative = new Vector3().setFromMatrixPosition(worldMatrix(index("servo_shaft_" + id))).sub(jaw);
    const expected = new Vector3(x, z + 40.6576, -(y + 2.35608)).multiplyScalar(.01);
    assert.ok(relative.distanceTo(expected) < .00001, id);
  }
});

test("shell metadata, hero meshes and both raw three-material eyes survive export", () => {
  for (const [part, budget] of Object.entries({
    FrontPlate: 16000, FrontVent: 13000, RearPlate: 15000, RearVent: 16000,
    SkullFrame: 24000, FanBracket: 5500, CheekBone: 12562,
  })) {
    const matches = glb.nodes.filter((n) => partMatches(n, part));
    assert.equal(matches.length, 1, part);
    assert.equal(matches[0].extras?.shell, true, part);
    assert.ok(triangles(matches[0].mesh!) >= budget, part);
  }
  for (const eye of ["eye_L", "eye_R"]) {
    const surfaces = glb.nodes[index(eye)].children!.filter(i => partMatches(glb.nodes[i], "Component74")).map((i) => glb.nodes[i].mesh!);
    assert.equal(surfaces.reduce((sum, m) => sum + triangles(m), 0), 3212);
    const colors = surfaces.flatMap((m) => glb.meshes[m].primitives.map((p) => glb.materials[p.material].name));
    assert.deepEqual(colors.sort(), ["iris", "pupil", "white"]);
  }
});

test("export seats the corrected CAD parts on their mechanical parents", () => {
  const children = (name: string, cadName: string) =>
    (glb.nodes[index(name)].children ?? [])
      .map((i) => glb.nodes[i])
      .filter((n) => partMatches(n, cadName));
  const mount = (name: string, ...parts: string[]) => {
    for (const part of parts)
      assert.equal(children(name, part).length, 1, name + " / " + part);
  };
  mount("eye_pitch_yoke", "EyeCorePivotHolder");
  assert.equal(children("eye_pitch_yoke", "EyeAdaptor").length, 2);
  mount("eye_L", "EyeAdaptor");
  mount("eye_R", "EyeAdaptor");
  assert.equal(glb.nodes.filter((n) => partMatches(n, "EyeAdaptor")).length, 4);
  for (const side of ["l", "r"]) {
    for (const [level, lever] of [
      ["t", "2xTopLidLever"],
      ["b", "2xBottomLidLever"],
    ]) {
      mount("link_lid_" + level + side, lever);
      assert.equal(glb.nodes.filter((n) => partMatches(n, lever)).length, 2);
    }
    for (const end of ["head", "tail"])
      mount("link_brow_" + side + "_" + end, "Part 2");
    for (const node of ["cheek_U", "cheek_L"])
      assert.equal(
        parents.get(index(node + side.toUpperCase())),
        index("skull_static"),
      );
  }
  mount("link_gaze_ud", "VerticalLever");
  mount("link_gaze_lr", "LateralFrame");
  mount("brow_L", "Part 14");
  mount("brow_R", "Part 11");
  mount("carrier_brow_l_head", "Part 12");
  mount("carrier_brow_l_tail", "Part 13");
  mount("carrier_brow_r_head", "Part 8");
  mount("carrier_brow_r_tail", "Part 9");
  mount("servo_shaft_lip_ul", "ULLLinkA");
  mount("servo_shaft_lip_ur", "Part 35");
  mount("cheek_UL", "Part 30");
  mount("cheek_UR", "Part 41");
  mount("cheek_LL", "Part 29");
  mount("cheek_LR", "Part 40");
  mount("jaw_group", "JawLink", "Part 33", "JawBase");
  mount("link_tongue_rocker", "Part 19");
  mount("tongue", "Part 21", "TongueSculpt");
  assert.equal(children("jaw_group", "Part 1").length, 2);
  for (const name of [
    "tongue",
    "link_tongue_rocker",
    "lip_LL",
    "lip_LR",
    "link_lip_ll",
    "link_lip_lr",
  ])
    assert.equal(parents.get(index(name)), index("jaw_group"), name);
});
