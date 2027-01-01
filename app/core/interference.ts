import table from "./interferenceTable.json";
import type { Profile, Servo } from "./hardware";
import { crankDegrees } from "./modelCalibration";
import { rest, type Dof, type Item, type Pose } from "./model";
import { transitionIndex, type Motion } from "./motion";
import { modelDegrees, modelInput, modelLimits } from "./modelTravel";

const { axes } = table;
const sides = ["l", "r"] as const;
type Side = typeof sides[number];
type Kind = keyof typeof table.l;

export interface Contact {
  side: Side;
  kind: Kind;
  label: string;
  dofs: Dof[];
}

function mechanisms(side: Side) {
  const prefix = side.toUpperCase() + " ";
  const lid = `lid_t${side}` as const, upper = `cheek_u${side}` as const, lower = `cheek_l${side}` as const;
  function pair(kind: Kind, label: string, ...dofs: Dof[]): Contact {
    return { kind, side, label: prefix + label, dofs };
  }
  return {
    eye: pair("eye", "upper lid / eye linkage", lid, "gaze_lr", "gaze_ud"),
    brow: pair("brow", "brow / upper lid", `brow_${side}_head`, `brow_${side}_tail`, lid),
    cheek: pair("cheek", "cheek links", upper, lower),
    upperLip: pair("upperLip", "cheek / upper lip", upper, lower, `lip_u${side}`),
    lowerLip: pair("lowerLip", "cheek / lower lip", upper, lower, `lip_l${side}`, "jaw_open"),
  };
}
const contacts = { l: mechanisms("l"), r: mechanisms("r") };

// At an exact node use its own measurement. In between, use both neighbors
// so interpolating across a thin occupied cell cannot create a free path.
function bracket(grid: number[], value: number) {
  let i = 0;
  while (i < grid.length && grid[i] < value - 1e-9) i++;
  if (i === grid.length) return [grid.length - 1];
  if (i === 0 || grid[i] <= value + 1e-9) return [i];
  // Prefer the pair from the closest measured pose when both cells hit.
  return grid[i] - value < value - grid[i - 1] ? [i, i - 1] : [i - 1, i];
}

function customAxes(profile?: Profile) {
  const axes = new Map<Dof, Servo>();
  for (const servo of profile?.servos ?? []) if (servo.cadAngles) axes.set(servo.dof, servo);
  return axes;
}

export function outsideTable(pose: Pose, profile: Profile) {
  return profile.servos.some(s => {
    if (!s.cadAngles) return false;
    const [lo, hi] = modelLimits[s.dof], deg = crankDegrees(s, pose[s.dof]);
    return deg < lo || deg > hi;
  });
}

export function poseInterferences(pose: Pose, profile?: Profile, parts?: Set<string>) {
  return lookup(pose, customAxes(profile), parts);
}

// Thresholds are measured at whole degrees. Include the interval immediately
// before first contact. Outside the sampled range only check the nearest
// boundary. Never clamp the actual preview or the commands.
function lookup(pose: Pose, custom: Map<Dof, Servo>, parts?: Set<string>) {
  const result: Contact[] = [];
  const deg = (d: Dof) => {
    const s = custom.get(d);
    if (!s) return modelDegrees(d, pose[d]);
    const [lo, hi] = modelLimits[d];
    return Math.max(lo, Math.min(hi, crankDegrees(s, pose[d])));
  };
  const hit = (code: number, degrees?: number, opening = false) => {
    if (!code) return false;
    const [limit, a, b] = table.hits[code];
    if (degrees !== undefined && (opening ? degrees <= limit - 1 : degrees >= limit + 1)) return false;
    parts?.add(table.parts[a]).add(table.parts[b]);
    return true;
  };
  // Visit the closest cell first, including when highlighting a single pair of parts.
  function hits(grid: number[][], rows: number[], columns: number[], angle?: number, opening = false) {
    for (const i of rows) for (const j of columns)
      if (hit(grid[i][j], angle, opening)) return true;
    return false;
  }
  const pan = bracket(axes.pan, deg("gaze_lr")), tilt = bracket(axes.tilt, deg("gaze_ud"));
  const jaw = deg("jaw_open");
  for (const side of sides) {
    const data = table[side], pair = contacts[side];
    const lid = deg(`lid_t${side}`);
    if (hits(data.eye, pan, tilt, lid, true)) result.push(pair.eye);
    const head = bracket(axes.head, deg(`brow_${side}_head`)), tail = bracket(axes.tail, deg(`brow_${side}_tail`));
    if (hits(data.brow, head, tail, lid)) result.push(pair.brow);

    const h = bracket(axes.upper, deg(`cheek_u${side}`)), w = bracket(axes.lower, deg(`cheek_l${side}`));
    const upper = deg(`lip_u${side}`), lower = bracket(axes.lip, deg(`lip_l${side}`));
    if (hits(data.cheek, h, w)) result.push(pair.cheek);
    if (hits(data.upperLip, h, w, upper)) result.push(pair.upperLip);
    if (h.some(i => hits(data.lowerLip[i], w, lower, jaw))) result.push(pair.lowerLip);
  }
  return result;
}

export interface Interference extends Contact {
  startMs: number;
  endMs: number;
  sources: { item: Item; stepIndex: number }[];
}
export const inspectionTime = (issue: Interference) => (issue.startMs + issue.endMs) / 2;

// Split transitions where a grid index or a measured threshold can change.
const thresholds = (codes: number[], offset = 1) =>
  [...new Set(codes.filter(Boolean).map(i => table.hits[i][0] + offset))];
const grids = new Map<Dof, number[]>([
  ["gaze_lr", axes.pan], ["gaze_ud", axes.tilt],
  ["jaw_open", thresholds(sides.flatMap(s => table[s].lowerLip.flat(2)))],
]);
for (const s of sides) {
  const data = table[s];
  grids.set(`lid_t${s}`, [...thresholds(data.eye.flat(), -1), ...thresholds(data.brow.flat())]);
  grids.set(`brow_${s}_head`, axes.head);
  grids.set(`brow_${s}_tail`, axes.tail);
  grids.set(`cheek_u${s}`, axes.upper);
  grids.set(`cheek_l${s}`, axes.lower);
  grids.set(`lip_l${s}`, axes.lip);
  grids.set(`lip_u${s}`, thresholds(data.upperLip.flat()));
}

const standard = new Map([...grids].map(([d, grid]) => [d, grid.map(v => modelInput(d, v))]));
function crossingsFor(custom: Map<Dof, Servo>) {
  if (!custom.size) return standard;
  const crossings = new Map(standard);
  for (const [d, servo] of custom) {
    const grid = grids.get(d);
    if (!grid) continue;
    // Either side of Home may be flat or reversed. Invert each separately.
    const knots = [0.5];
    for (const x of [0, 0.5]) {
      const a = crankDegrees(servo, x), b = crankDegrees(servo, x + 0.5);
      if (a === b) continue;
      for (const v of grid) {
        const t = (v - a) / (b - a);
        if (t > 0 && t < 1) knots.push(x + t * 0.5);
      }
    }
    crossings.set(d, knots);
  }
  return crossings;
}

// With gaze follow, each upper lid is the product of two linear ramps on
// either side of gaze center. Solve the quadratic, including a possible
// turnaround between two identical endpoint values.
function cellCuts(a: Pose, mid: Pose, b: Pose, crossings: Map<Dof, number[]>) {
  const cuts = [0, 1];
  const add = (x: number) => { if (x > 0 && x < 1) cuts.push(x); };
  for (const [d, knots] of crossings) {
    const start = a[d], end = b[d];
    const q = 2 * (start + end - 2 * mid[d]);
    if (Math.abs(q) < 1e-12) {
      if (start === end) continue;
      for (const value of knots) if (value > Math.min(start, end) && value < Math.max(start, end))
        add((value - start) / (end - start));
    } else {
      const slope = end - start - q;
      for (const value of knots) {
        const det = slope * slope - 4 * q * (start - value);
        if (det < 0) continue;
        const root = Math.sqrt(det);
        add((-slope + root) / (2 * q));
        add((-slope - root) / (2 * q));
      }
    }
  }
  return cuts.sort((x, y) => x - y);
}

function boundaries(at: Motion) {
  const times = new Set<number>([0]);
  for (const [d, lane] of at.lanes) {
    if (!grids.has(d)) continue;
    for (const [i, t] of lane.entries()) {
      const end = Math.min(t.end, lane[i + 1]?.start ?? t.end);
      times.add(t.start);
      times.add(end);
      if (at.follow && d === "gaze_ud" && t.from !== t.to) {
        const center = t.start + t.duration * (0.5 - t.from) / (t.to - t.from);
        if (center > t.start && center < end) times.add(center);
      }
    }
  }
  return [...times].sort((a, b) => a - b);
}

function attribute(issue: Interference, at: Motion, ms: number, pose: Pose) {
  // A held target remains responsible across gaps and other tracks. While
  // moving, include the preceding non-neutral target on the same axis too.
  const keys = at.follow && issue.kind === "brow" && pose.gaze_ud < 0.5
    ? [...issue.dofs, "gaze_ud" as const] : issue.dofs;
  for (const d of keys) {
    const lane = at.lanes.get(d);
    if (!lane) continue;
    const index = transitionIndex(lane, ms);
    if (index < 0) continue;
    const current = lane[index];
    const ramp = current.end > ms && current.from !== current.to;
    if (!ramp && current.to === rest[d]) continue;
    const include = ({ item, stepIndex }: typeof current) => {
      if (!issue.sources.some(s => s.item === item && s.stepIndex === stepIndex))
        issue.sources.push({ item, stepIndex });
    };
    if (ramp && index > 0 && current.from !== rest[d]) include(lane[index - 1]);
    include(current);
  }
}

export function timelineInterferences(at: Motion) {
  const custom = customAxes(at.profile), crossings = crossingsFor(custom);
  const result: Interference[] = [];
  const latest = new Map<Contact, Interference>();
  const times = boundaries(at);
  let a = at(0);
  for (let i = 1; i < times.length; i++) {
    const begin = times[i - 1], end = times[i], duration = end - begin;
    const b = at(end), cuts = cellCuts(a, at(begin + duration / 2), b, crossings);
    // One interior point represents the entire open cell. The table uses
    // strict thresholds and never adds a restriction at an exact grid node.
    let left = begin;
    for (let k = 1; k < cuts.length; k++) {
      const right = cuts[k] === 1 ? end : begin + duration * cuts[k];
      if (right <= left) continue;
      const ms = left + (right - left) / 2, pose = at(ms);
      for (const contact of lookup(pose, custom)) {
        let issue = latest.get(contact);
        if (!issue || issue.endMs !== left) {
          issue = { ...contact, startMs: left, endMs: right, sources: [] };
          latest.set(contact, issue);
          result.push(issue);
        }
        issue.endMs = right;
        // The responsible action changes only at a transition boundary.
        if (left === begin || issue.startMs === left) attribute(issue, at, ms, pose);
      }
      left = right;
    }
    a = b;
  }
  return result;
}
