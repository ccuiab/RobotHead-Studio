// Run in app/ with npm run build:interference after changing CAD or travel.
// The editor only reads the generated tables. This script never reads the
// user's calibration file and does not import any serial or renderer code.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Mesh, type Object3D } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { rest, type Dof, type Sparse } from "../shared/model";
import { modelInput, modelLimits } from "../shared/modelTravel";
import { applyRigKinematics } from "../shared/kinematics";
import { intersects, snapshot } from "./cadContact";

function grid(d: Dof, step = 4) {
  const [lo, hi] = modelLimits[d];
  const values = new Set<number>([lo, hi, 0]);
  for (let i = Math.ceil(lo / step) * step; i <= hi; i += step) values.add(i);
  return [...values].sort((a, b) => a - b);
}
const axes = {
  pan: grid("gaze_lr"), tilt: grid("gaze_ud"),
  head: grid("brow_l_head"), tail: grid("brow_l_tail"),
  // Use a finer spacing where the corner bars sweep across the lips.
  upper: grid("cheek_ul", 2),
  lower: grid("cheek_ll", 2).filter(x => x >= 0 || x % 4 === 0),
  lip: grid("lip_ll"),
};

type Pieces = ReturnType<typeof snapshot>[];
// Zero is clear. Reuse the same [threshold, part A, part B] entry across
// cells so the viewer can identify a measured pair without a mesh query.
const parts: string[] = [];
const hits: number[][] = [[]];
function part(name: string) {
  const i = parts.indexOf(name);
  return i < 0 ? parts.push(name) - 1 : i;
}
function hit(a: Pieces, b: Pieces, threshold = 0) {
  for (const x of a) for (const y of b) if (intersects(x, y)) {
    const i = part(x.name), j = part(y.name);
    const code = hits.findIndex(([t, u, v]) => t === threshold && u === i && v === j);
    return code < 0 ? hits.push([threshold, i, j]) - 1 : code;
  }
  return 0;
}
function buildSide(root: Object3D, side: "l" | "r") {
  const S = side.toUpperCase();
  const lid = `lid_t${side}` as const, head = `brow_${side}_head` as const, tail = `brow_${side}_tail` as const;
  const up = `cheek_u${side}` as const, down = `cheek_l${side}` as const;
  const lipU = `lip_u${side}` as const, lipL = `lip_l${side}` as const;
  function move(degrees: Sparse) {
    const pose = { ...rest };
    for (const d of Object.keys(degrees) as Dof[]) pose[d] = modelInput(d, degrees[d]!);
    assert(applyRigKinematics(root, pose));
    root.updateMatrixWorld(true);
  }
  const pieces = (...names: string[]) => names.flatMap(name => {
    const node = root.getObjectByName(name);
    assert(node, "Missing CAD group " + name);
    const meshes: Pieces = [];
    node.traverse(m => {
      if (m instanceof Mesh && !/ShaftMarker|CAD_pin/.test(m.name)) meshes.push(snapshot(m));
    });
    assert(meshes.length > 0, "Empty CAD group " + name);
    return meshes;
  });

  const lids = grid(lid, 1).map(t => {
    move({ [lid]: t });
    return pieces("lid_T" + S, "link_" + lid);
  });
  // Record the first contact when opening the top lid and, independently,
  // the last contact on closure against the deforming brow.
  console.log(S, "eye carrier and tie rod");
  const eye = axes.pan.map(x => axes.tilt.map(y => {
    move({ gaze_lr: x, gaze_ud: y });
    const moving = pieces("eye_" + S, "link_gaze_lr");
    for (let i = 0; i < lids.length; i++) {
      const code = hit(lids[i], moving, i);
      if (code) return code;
    }
    return 0;
  }));
  console.log(S, "brow");
  const brow = axes.head.map(h => axes.tail.map(t => {
    move({ [head]: h, [tail]: t });
    const moving = pieces("brow_" + S);
    for (let i = lids.length - 1; i >= 0; i--) {
      const code = hit(lids[i], moving, i);
      if (code) return code;
    }
    return 0;
  }));

  // The two bars share a joint. Snapshot them together, then vary the lips
  // and jaw independently instead of solving the whole rig for every pair.
  console.log(S, "corner linkage");
  const corners = axes.upper.map(h => axes.lower.map(w => {
    move({ [up]: h, [down]: w });
    const a = pieces("cheek_U" + S), b = pieces("cheek_L" + S);
    const blocked = hit(a, b) || hit(a, pieces("servo_shaft_" + down, "servo_" + down))
      || hit(b, pieces("servo_shaft_" + up, "servo_" + up));
    return { blocked, bars: [...a, ...b] };
  }));
  const cheek = corners.map(row => row.map(c => c.blocked));
  // Store the highest colliding upper-lip angle and the minimum jaw
  // clearance for each lower-lip position.
  console.log(S, "upper lip");
  const upperLip = corners.map(row => row.map(() => 0));
  for (const u of grid(lipU, 1)) {
    move({ [lipU]: u });
    const moving = pieces("lip_U" + S, "link_" + lipU, "servo_shaft_" + lipU);
    corners.forEach((row, i) => row.forEach((c, k) => {
      upperLip[i][k] = hit(c.bars, moving, u) || upperLip[i][k];
    }));
  }
  console.log(S, "lower lip and jaw");
  const lowerLip = corners.map(row => row.map(() => axes.lip.map(() => 0)));
  for (const jaw_open of grid("jaw_open", 1)) {
    for (const [l, value] of axes.lip.entries()) {
      move({ [lipL]: value, jaw_open });
      const moving = pieces("lip_L" + S, "link_" + lipL, "servo_shaft_" + lipL);
      corners.forEach((row, i) => row.forEach((c, k) => {
        lowerLip[i][k][l] = hit(c.bars, moving, jaw_open) || lowerLip[i][k][l];
      }));
    }
  }
  // Most corner positions clear the lower lip at every angle.
  for (const row of lowerLip)
    for (const cell of row) if (!cell.some(Boolean)) cell.length = 0;
  return { eye, brow, cheek, upperLip, lowerLip };
}

// One line per grid row keeps the numeric table readable and diffable.
function rows(table: ReturnType<typeof buildSide>) {
  return "{\n" + Object.entries(table).map(([key, values]) =>
    `    "${key}": [\n      ${values.map(row => JSON.stringify(row)).join(",\n      ")}\n    ]`).join(",\n") + "\n  }";
}
async function main() {
  const bytes = await readFile("public/models/robot_head.glb");
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const left = rows(buildSide(scene, "l")), right = rows(buildSide(scene, "r"));
  const output = `{
  "modelSha256": "${hash}",
  "limits": ${JSON.stringify(modelLimits)},
  "axes": ${JSON.stringify(axes)},
  "parts": ${JSON.stringify(parts)},
  "hits": ${JSON.stringify(hits)},
  "l": ${left},
  "r": ${right}
}
`;
  const file = "shared/interferenceTable.json";
  if (process.argv.includes("--check")) {
    assert(output === await readFile(file, "utf8"), "Stale interference table");
  } else await writeFile(file, output);
  console.log(file, output.length, "bytes");
}
void main();
