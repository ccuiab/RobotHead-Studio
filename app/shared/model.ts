import { angle, curveMid, defaults, type Profile, type Servo } from "./hardware";
import { servoSpecs } from "./servoSpecs";
import { homeInput, modelDegrees } from "./modelTravel";
import { splitMouthTracks, type SavedProject } from "./migration";
export { migrateProject as validateProject } from "./migration";

export const groups = {
  gaze: ["gaze_lr", "gaze_ud"],
  lids: ["lid_tl", "lid_bl", "lid_tr", "lid_br"],
  brows: ["brow_l_head", "brow_r_head", "brow_l_tail", "brow_r_tail"],
  jaw: ["jaw_open"],
  lips: ["lip_ul", "lip_ur", "lip_ll", "lip_lr"],
  cheeks: ["cheek_ul", "cheek_ur", "cheek_ll", "cheek_lr"],
  tongue: ["tongue_ud"],
} as const;
export type Group = keyof typeof groups;
export type Dof = (typeof groups)[Group][number];
export type Pose = Record<Dof, number>;
export type Sparse = Partial<Pose>;
export const tracks = ["gaze", "lids", "brows", "jaw", "lips", "cheeks", "tongue"] as const;
export type Track = (typeof tracks)[number];
export const groupIds = tracks;
export const dofs = groupIds.flatMap((g) => [...groups[g]]) as Dof[];
export const groupNames: Record<Group, string> = {
  gaze: "Eyes",
  lids: "Lids",
  brows: "Brows",
  jaw: "Jaw",
  lips: "Lips",
  cheeks: "Cheeks",
  tongue: "Tongue",
};
export const labels = Object.fromEntries(
  dofs.map((d, i) => [
    d,
    [
      "Eye Pan",
      "Eye Tilt",
      "L Upper Lid",
      "L Lower Lid",
      "R Upper Lid",
      "R Lower Lid",
      "L Inner Brow",
      "R Inner Brow",
      "L Outer Brow",
      "R Outer Brow",
      "Jaw Open",
      "L Upper Lip",
      "R Upper Lip",
      "L Lower Lip",
      "R Lower Lip",
      "L Upper Cheek",
      "R Upper Cheek",
      "L Lower Cheek",
      "R Lower Cheek",
      "Tongue Lift",
    ][i],
  ]),
) as Record<Dof, string>;
export const rest = Object.fromEntries(
  dofs.map((d) => [d, homeInput(d)]),
) as Pose;
export const trackNames = groupNames;
export function trackOf(d: Dof): Track {
  return groupIds.find((g) => (groups[g] as readonly Dof[]).includes(d))!;
}
// Older project files can still contain these values.
const savedEasings = ["linear", "easeInOut", "easeIn", "easeOut", "step"] as const;
export type Easing = (typeof savedEasings)[number];
export type ActionMode = "delta" | "target" | "rest";
export const modeNames: Record<ActionMode, string> = {
  target: "Target",
  delta: "Delta",
  rest: "Home",
};
export interface StepTiming {
  offsetMs: number;
  durationMs: number;
}
export interface GazePoint {
  x: number;
  y: number;
}
export const MAX_GAZE_POINTS = 64;
export interface ActionStep extends StepTiming {
  gazePath?: GazePoint[];
  /** Old positive lid deltas stopped at the original fully open (now Home) pose. */
  legacyLidDelta?: true;
  mode: ActionMode;
  easing: Easing;
  values: Sparse;
}
export interface Clip {
  id: string;
  name: string;
  durationMs: number;
  steps: ActionStep[];
}
export interface Item {
  id: string;
  instanceId?: string;
  clipId: string;
  track: Track;
  startMs: number;
  durationMs: number;
  stepTimings?: StepTiming[];
  easingOverride?: Easing;
  /** Unmatched combined row retained when opening an older project. */
  legacyPlaceholder?: true;
}
export interface Project {
  version: 2;
  lidHome?: 0.5;
  name: string;
  follow: boolean;
  audioPath: string | null;
  clips: Clip[];
  items: Item[];
}
export const clamp = (n: number, min = 0, max = 1) =>
  Math.max(min, Math.min(max, n));
export const uid = () => crypto.randomUUID();
export const projectLimitMs = 86_400_000;
export const gazeYaw = (screenX: number) => modelDegrees("gaze_lr", screenX) * Math.PI / 180;

export const MAX_CLIP_STEPS = 4;
const maxTimingMs = 600_000;
function cleanMs(ms: number) {
  const nearest = Math.round(ms);
  return Math.abs(ms - nearest) <= 4 * Number.EPSILON * Math.abs(ms) ? nearest : ms;
}
const stepEnd = (step: StepTiming) => step.offsetMs + step.durationMs;
const stepsEnd = (steps: readonly StepTiming[]) =>
  steps.reduce((end, step) => Math.max(end, stepEnd(step)), 0);
const trailingHold = (steps: readonly StepTiming[], total: number) =>
  Math.max(0, total - stepsEnd(steps));
const gapBefore = (steps: readonly StepTiming[], i: number) =>
  i === 0 ? 0 : Math.max(0, steps[i].offsetMs - stepEnd(steps[i - 1]));
export const sequentialSteps = (steps: readonly StepTiming[]) => steps[0]?.offsetMs === 0 &&
  steps.every((s, i) => i === 0 || s.offsetMs + 1e-7 >= stepEnd(steps[i - 1]));

export function clipStepTiming(clip: Clip) {
  return {
    sequential: sequentialSteps(clip.steps),
    totalMs: clip.durationMs,
    stepDurations: clip.steps.map(s => s.durationMs),
    gaps: clip.steps.map((_, i) => gapBefore(clip.steps, i)),
  };
}

function packTimings<T extends StepTiming>(steps: readonly T[], gaps: readonly number[]): T[] {
  let end = 0;
  return steps.map((step, i) => {
    const offsetMs = end + gaps[i];
    end = offsetMs + step.durationMs;
    return { ...step, offsetMs };
  });
}
function packSteps(clip: Clip, steps: ActionStep[], gaps: number[]): Clip {
  const packed = packTimings(steps, gaps);
  const durationMs = stepEnd(packed.at(-1)!) + trailingHold(clip.steps, clip.durationMs);
  return durationMs <= projectLimitMs ? { ...clip, steps: packed, durationMs } : clip;
}

export function addClipStep(clip: Clip): { clip: Clip; selectedStep: number } {
  const steps = clip.steps;
  const prev = steps.at(-1)!;
  if (steps.length >= MAX_CLIP_STEPS) return { clip, selectedStep: steps.length - 1 };
  const awayFromRest = (Object.keys(prev.values) as Dof[]).some(d =>
    Math.abs(prev.values[d]! - rest[d]) > 1e-6);
  const step: ActionStep = {
    offsetMs: Math.max(clip.durationMs, stepsEnd(steps)) + Math.round(prev.durationMs * 0.5),
    durationMs: Math.max(20, Math.round(prev.durationMs)),
    mode: "target",
    easing: "linear",
    values: awayFromRest ? naturalValues(prev.values) : { ...prev.values },
  };
  if (stepEnd(step) > projectLimitMs) return { clip, selectedStep: steps.length - 1 };
  return { clip: { ...clip, steps: [...steps, step], durationMs: stepEnd(step) }, selectedStep: steps.length };
}

export function removeClipStep(clip: Clip, index: number): { clip: Clip; selectedStep: number } {
  const steps = clip.steps;
  if (steps.length <= 1 || !steps[index])
    return { clip, selectedStep: clamp(Math.trunc(index) || 0, 0, steps.length - 1) };
  const gaps = steps.map((_, i) => gapBefore(steps, i));
  gaps.splice(index, 1);
  gaps[0] = 0;
  const next = packSteps(clip, steps.filter((_, i) => i !== index), gaps);
  return { clip: next, selectedStep: Math.min(index, next.steps.length - 1) };
}

export function setClipStepDuration(clip: Clip, index: number, durationMs: number): Clip {
  if (!clip.steps[index] || Number.isNaN(durationMs)) return clip;
  const d = clamp(Math.round(durationMs), 20, maxTimingMs);
  const steps = clip.steps.map((s, i) => i === index ? { ...s, durationMs: d } : s);
  if (sequentialSteps(clip.steps))
    return packSteps(clip, steps, steps.map((_, i) => gapBefore(clip.steps, i)));
  const end = stepsEnd(steps) + trailingHold(clip.steps, clip.durationMs);
  return end <= projectLimitMs ? { ...clip, steps, durationMs: end } : clip;
}

export function setClipStepGap(clip: Clip, index: number, gapMs: number): Clip {
  if (index < 1 || !clip.steps[index] || Number.isNaN(gapMs) || !sequentialSteps(clip.steps)) return clip;
  const gaps = clip.steps.map((_, i) => i === index ?
    clamp(Math.round(gapMs), 0, maxTimingMs) : gapBefore(clip.steps, i));
  return packSteps(clip, clip.steps, gaps);
}

export function setClipTotalDuration(clip: Clip, totalDurationMs: number): Clip {
  const steps = clip.steps;
  if (Number.isNaN(totalDurationMs) || steps.length > maxTimingMs) return clip;
  const minTotal = clamp(steps.length * 20, 20, maxTimingMs);
  const total = clamp(Math.round(totalDurationMs), minTotal, maxTimingMs);
  if (steps.length === 1)
    return { ...clip, durationMs: total, steps: [{ ...steps[0], offsetMs: 0, durationMs: total }] };
  const minimum = total >= steps.length * 20 ? 20 : 1;
  if (!sequentialSteps(steps)) {
    // Imported parallel steps keep their overlap when the total changes.
    const start = steps.reduce((a, s) => Math.min(a, s.offsetMs), Infinity);
    const end = steps.reduce((a, s) => Math.max(a, stepEnd(s)), 0);
    const scaleTime = (ms: number) => Math.round((ms - start) / (end - start) * total);
    return { ...clip, durationMs: total, steps: steps.map(s => {
      const offsetMs = clamp(scaleTime(s.offsetMs), 0, total - minimum);
      const endMs = clamp(scaleTime(stepEnd(s)), offsetMs + minimum, total);
      return { ...s, offsetMs, durationMs: endMs - offsetMs };
    }) };
  }

  const gaps = steps.map((_, i) => gapBefore(steps, i));
  let remaining = total;
  let weight = steps.reduce((sum, s, i) => sum + s.durationMs + gaps[i], 0);
  // Pin short segments first. All other segments and pauses keep a common scale.
  for (const duration of steps.map(s => s.durationMs).sort((a, b) => a - b)) {
    if (duration * remaining >= minimum * weight) break;
    remaining -= minimum;
    weight -= duration;
  }
  const scale = weight > 0 ? remaining / weight : 0;
  let idealEnd = 0, end = 0;
  const scaled = steps.map((s, i) => {
    idealEnd += gaps[i] * scale;
    const latestStart = total - (steps.length - i) * minimum;
    const offsetMs = clamp(Math.round(idealEnd), end, latestStart);
    idealEnd += Math.max(minimum, s.durationMs * scale);
    end = i === steps.length - 1 ? total :
      clamp(Math.round(idealEnd), offsetMs + minimum, latestStart + minimum);
    return { ...s, offsetMs, durationMs: end - offsetMs };
  });
  return { ...clip, steps: scaled, durationMs: total };
}

export function channels(c: Clip) {
  return dofs.filter((d) => c.steps.some((s) => s.values[d] !== undefined));
}
export const samePose = (a: Pose, b?: Pose | null) =>
  a === b || (!!b && dofs.every(d => a[d] === b[d]));
export function clipTracks(c: Clip) {
  return [...new Set(channels(c).map(trackOf))];
}
export function ease(_curve: Easing, phase: number) {
  return clamp(phase);
}
function followFactor(d: Dof, gaze: number) {
  const delta = gaze - 0.5;
  return 1 + (d.startsWith("lid_t") ? Math.min(delta, 0) * 0.8 : -Math.max(delta, 0) * 0.4);
}
export function followLids(p: Pose, enabled: boolean): Pose {
  if (!enabled) return p;
  const result = { ...p };
  for (const d of groups.lids) result[d] = clamp(p[d] * followFactor(d, p.gaze_ud));
  return result;
}
function scaleTimings(steps: readonly StepTiming[], from: number, to: number): StepTiming[] {
  const at = (ms: number) => from === to ? ms : cleanMs(ms * to / from);
  return steps.map(s => {
    // Scale the duration directly: subtracting two large offsets can turn an
    // exact physical floor into an apparent violation. Pin a flush final edge.
    const flush = stepEnd(s) >= from;
    const durationMs = flush && s.offsetMs === 0 ? to : Math.min(to, at(s.durationMs));
    const offsetMs = flush && from !== to ? to - durationMs : at(s.offsetMs);
    return { offsetMs, durationMs };
  });
}
export function itemStepTimings(clip: Clip, item: Item): StepTiming[] {
  return item.stepTimings?.length === clip.steps.length
    ? item.stepTimings : scaleTimings(clip.steps, clip.durationMs, item.durationMs);
}
// Project each library step onto just the channels owned by this timeline row.
export function placedSteps(clip: Clip, item: Item) {
  const timings = itemStepTimings(clip, item);
  return clip.steps.flatMap((s, stepIndex) => {
    const values = Object.fromEntries(
      Object.entries(s.values).filter(
        ([d]) => trackOf(d as Dof) === item.track,
      ),
    );
    const timing = timings[stepIndex];
    const { gazePath, ...basic } = s;
    return Object.keys(values).length
      ? [
          {
            source: s,
            stepIndex,
            end: item.startMs + stepEnd(timing),
            step: {
              ...basic,
              ...(item.track === "gaze" && gazePath ? { gazePath } : {}),
              values,
              offsetMs: item.startMs + timing.offsetMs,
              durationMs: timing.durationMs,
              easing: "linear" as const,
            },
          },
        ]
      : [];
  });
}

interface Transition {
  source: ActionStep;
  stepIndex: number;
  start: number;
  end: number;
  duration: number;
  from: number;
  raw: number;
  to: number;
  item: Item;
}
function valueAt(s: Transition, ms: number) {
  if (ms >= s.end) return s.to;
  const phase = (ms - s.start) / s.duration;
  return s.from + (s.to - s.from) * ease("linear", phase);
}
// The connector from the current pose is part of the same arc-length
// clock. Both axes expose identical turning times to playback and export.
function gazeLegs(from: GazePoint, path: GazePoint[], start: number, end: number, duration: number) {
  let total = 0;
  const points = path.map((point, index) => {
    const previous = index ? path[index - 1] : from;
    const length = Math.hypot(point.x - previous.x, point.y - previous.y);
    total += length;
    return { point, distance: total, length };
  });
  let cursor = start;
  const legs: Array<{ point: GazePoint; start: number; end: number; duration: number }> = [];
  for (const { point, distance, length } of points) {
    if (!length) continue;
    const next = distance === total ? end : Math.min(end, start + duration * (distance / total));
    // Two vertices may land on the same representable timestamp far into
    // a show. Keep the final point at that instant without a zero-time ramp.
    if (next === cursor) {
      const last = legs.at(-1);
      if (last) last.point = point;
      continue;
    }
    legs.push({ point, start: cursor, end: next, duration: duration * (length / total) || next - cursor });
    cursor = next;
  }
  return legs;
}

function transitions(p: Project, startPose = rest) {
  const lanes = new Map<Dof, Transition[]>();
  const clips = new Map(p.clips.map((c) => [c.id, c]));
  const ordered = p.items
    .flatMap((item) =>
      placedSteps(clips.get(item.clipId)!, item).map(placed => ({ ...placed, item })),
    )
    .sort((a, b) => a.step.offsetMs - b.step.offsetMs);
  function begin(d: Dof, start: number) {
    const lane = lanes.get(d) ?? [];
    // An overlapping action supersedes future turns on this axis only.
    while (lane.length && lane.at(-1)!.start > start) lane.pop();
    const previous = lane.at(-1);
    lanes.set(d, lane);
    return { lane, from: previous ? valueAt(previous, start) : startPose[d] };
  }
  for (const { item, step, source, stepIndex, end } of ordered) {
    if (step.gazePath) {
      const horizontal = begin("gaze_lr", step.offsetMs);
      const vertical = begin("gaze_ud", step.offsetMs);
      const origin = { x: horizontal.from, y: vertical.from };
      const legs = gazeLegs(origin, step.gazePath, step.offsetMs, end, step.durationMs);
      for (const { point, start, end, duration } of legs) {
        const segment = { source, stepIndex, item, start, end, duration };
        horizontal.lane.push({ ...segment, from: horizontal.from, raw: point.x, to: point.x });
        vertical.lane.push({ ...segment, from: vertical.from, raw: point.y, to: point.y });
        horizontal.from = point.x;
        vertical.from = point.y;
      }
      continue;
    }
    for (const [key, v] of Object.entries(step.values)) {
      const d = key as Dof;
      const { lane, from } = begin(d, step.offsetMs);
      const raw =
        step.mode === "rest" ? rest[d] : step.mode === "target" ? v : from + v;
      const high = step.mode === "delta" && step.legacyLidDelta && d.startsWith("lid_") ? rest[d] : 1;
      lane.push({
        source, stepIndex, item, start: step.offsetMs, end, duration: step.durationMs,
        from, raw, to: clamp(raw, 0, high),
      });
    }
  }
  return lanes;
}
// An explicit base pose can still precede the optional hardware profile.
export function compileTimeline(
  p: Project,
  baseOrProfile: Pose | Profile = rest,
  profile?: Profile,
) {
  const basePose = "servos" in baseOrProfile ? rest : baseOrProfile;
  if ("servos" in baseOrProfile) profile = baseOrProfile;
  const lanes = transitions(p, basePose);
  function poseAt(ms: number): Pose {
    const pose = { ...basePose };
    for (const [d, lane] of lanes) {
      let lo = 0,
        hi = lane.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (lane[mid].start <= ms) lo = mid + 1;
        else hi = mid;
      }
      if (lo) pose[d] = valueAt(lane[lo - 1], ms);
    }
    return followLids(pose, p.follow);
  }
  return Object.assign(poseAt, { follow: p.follow, profile, lanes: lanes as ReadonlyMap<Dof, readonly Transition[]> });
}
export function evaluateTimeline(p: Project, ms: number, profile?: Profile): Pose {
  return compileTimeline(p, profile)(ms);
}
function clipProject(c: Clip): Project {
  return {
    version: 2,
    name: c.name,
    follow: false,
    audioPath: null,
    clips: [c],
    items: clipTracks(c).map((track) => ({
      id: track,
      instanceId: c.id,
      clipId: c.id,
      track,
      startMs: 0,
      durationMs: c.durationMs,
    })),
  };
}
export function compileClip(c: Clip, basePose: Pose = rest, follow = false, profile?: Profile) {
  const project = clipProject(c);
  if (!follow) return compileTimeline(project, basePose, profile);
  // The displayed baseline already includes gaze following. Recover the lid
  // inputs so an unrelated clip cannot apply that correction a second time.
  const base = { ...basePose };
  for (const d of groups.lids) base[d] /= followFactor(d, basePose.gaze_ud);
  return compileTimeline({ ...project, follow: true }, base, profile);
}

// Resolve legacy relative endpoints in the same rest-based context as a library preview.
export function targetDraft(c: Clip, _profile?: Profile): Clip {
  if (c.steps.every(s => s.mode === "target" && s.easing === "linear")) return c;
  const targets = new Map<ActionStep, Sparse>();
  for (const [d, lane] of transitions(clipProject(c))) {
    for (const { source, to } of lane) {
      const values = targets.get(source) ?? {};
      values[d] = to;
      targets.set(source, values);
    }
  }
  return {
    ...c,
    steps: c.steps.map(({ legacyLidDelta, ...s }, i) => ({
      ...s,
      mode: "target",
      easing: "linear",
      values: s.gazePath ? s.values : targets.get(c.steps[i]) ?? s.values,
    })),
  };
}

export interface LimitViolation {
  itemId: string;
  clipId: string;
  track: Track;
  dof: Dof;
  servoIds: string[];
  timeMs: number;
  rawValue: number;
  clampedValue: number;
  side: "min" | "max";
  limitDeg: Record<string, number>;
}
export interface SpeedWarning {
  itemId: string;
  dof: Dof;
  servoId: string;
  degPerSec: number;
  limitDegPerSec: number;
}
interface SpeedInfo {
  peakDegPerSec: number;
  maxLimitDegPerSec: number;
  overSpeed: boolean;
}
export interface MinDurationInfo {
  minMs: number;
  bottleneckServoId: string | null;
  bottleneckDof: Dof | null;
  travelDeg: number;
  maxDegPerSec: number;
  tooFast: boolean;
}
function stationaryMinimum(durationMs: number): MinDurationInfo {
  return {
    minMs: 1,
    bottleneckServoId: null,
    bottleneckDof: null,
    travelDeg: 0,
    maxDegPerSec: 0,
    tooFast: durationMs < 1,
  };
}
// Avoid turning a scaled integer boundary into an extra millisecond of travel.
const ceilMs = (ms: number) => Math.ceil(cleanMs(ms));
interface RelativeMinimum {
  info: MinDurationInfo;
  basisMs: number;
}
// Compare the stretch required by two segments before rounding to whole milliseconds.
function limitingMinimum(a: RelativeMinimum | undefined, b: RelativeMinimum): RelativeMinimum {
  if (!a) return b;
  const diff = b.info.minMs * a.basisMs - a.info.minMs * b.basisMs;
  const worst = diff > 0 || (diff === 0 && b.info.travelDeg > a.info.travelDeg) ? b : a;
  if (!worst.info.tooFast && (a.info.tooFast || b.info.tooFast))
    return { ...worst, info: { ...worst.info, tooFast: true } };
  return worst;
}
function scaledMinimum({ info, basisMs }: RelativeMinimum, durationMs: number): MinDurationInfo {
  return basisMs === durationMs ? info : { ...info, minMs: ceilMs(info.minMs * durationMs / basisMs) };
}
// Between takeovers and gaze midpoint crossings, lid position is a product
// of two linear ramps. Its slope is linear on either side of the servo midpoint.
function mappedPeak(servo: Servo, a: number, b: number, f: number, g: number) {
  const linear = (b - a) * f + (g - f) * a;
  const quadratic = (b - a) * (g - f);
  const slope = (t: number) => linear + 2 * quadratic * t;
  const cuts = [0, 1];
  const constant = a * f - 0.5;
  if (quadratic === 0) {
    if (linear) cuts.push(-constant / linear);
  } else {
    const discriminant = linear * linear - 4 * quadratic * constant;
    if (discriminant > 0) {
      // Obtain the second root from the product to avoid cancellation.
      const q = -0.5 * (linear + Math.sign(linear || 1) * Math.sqrt(discriminant));
      cuts.push(q / quadratic, constant / q);
    }
  }
  const edges = cuts.filter(t => t >= 0 && t <= 1).sort((x, y) => x - y);
  let peak = 0;
  for (let i = 1; i < edges.length; i++) {
    const left = edges[i - 1], right = edges[i];
    if (right <= left) continue;
    const mid = (left + right) / 2;
    const upper = constant + mid * (linear + mid * quadratic) > 0;
    const span = Math.abs(angle(servo, upper ? 1 : 0) - curveMid(servo));
    peak = Math.max(peak, 2 * span * Math.max(Math.abs(slope(left)), Math.abs(slope(right))));
  }
  const position = (t: number) => angle(servo, a * f + t * (linear + t * quadratic));
  const turn = quadratic ? -linear / (2 * quadratic) : 0;
  const middle = position(clamp(turn));
  const travel = Math.abs(position(0) - middle) + Math.abs(position(1) - middle);
  return { peak, travel };
}

function lidSpeeds(
  lanes: Map<Dof, Transition[]>, base: Pose, servo: Servo, follow: boolean,
  record: (source: Transition, peak: number, travel: number) => void,
) {
  const gaze = follow ? lanes.get("gaze_ud") ?? [] : [];
  const lids = lanes.get(servo.dof) ?? [];
  const cuts = new Set<number>();
  for (const lane of [gaze, lids]) {
    for (const [i, s] of lane.entries()) {
      const end = Math.min(s.end, lane[i + 1]?.start ?? s.end);
      cuts.add(s.start);
      cuts.add(end);
      if (lane === gaze && s.from !== s.to) {
        const cross = s.start + s.duration * (0.5 - s.from) / (s.to - s.from);
        if (cross > s.start && cross < end) cuts.add(cross);
      }
    }
  }
  const times = [...cuts].sort((x, y) => x - y);
  let gi = -1, li = -1;
  for (let i = 1; i < times.length; i++) {
    const start = times[i - 1], end = times[i];
    while (gi + 1 < gaze.length && gaze[gi + 1].start <= start) gi++;
    while (li + 1 < lids.length && lids[li + 1].start <= start) li++;
    const eye = gaze[gi], lid = lids[li];
    const at = (t: number) => lid ? valueAt(lid, t) : base[servo.dof];
    const factor = (t: number) => follow ? followFactor(servo.dof, eye ? valueAt(eye, t) : base.gaze_ud) : 1;
    const a = at(start), b = at(end), f = factor(start), g = factor(end);
    if (a === b && f === g) continue;
    const { peak, travel } = mappedPeak(servo, a, b, f, g);
    // Keep the original duration for whole ramps. Subtracting absolute times
    // can round an exact servo floor up by one millisecond.
    const duration = lid?.start === start && lid.end === end ? lid.duration :
      eye?.start === start && eye.end === end ? eye.duration : end - start;
    const speed = cleanMs(peak * 1000 / duration);
    if (a !== b) record(lid, speed, travel);
    if (f !== g && (a || b)) record(eye, speed, travel);
  }
}

export function evaluateTimelineDiagnostics(
  p: Project,
  profile: Profile,
  startPose = rest,
) {
  const violations: LimitViolation[] = [],
    speedWarnings: SpeedWarning[] = [];
  const speeds = new Map<string, SpeedInfo>();
  const clips = new Map(p.clips.map(c => [c.id, c]));
  const rows = new Map(p.items.map(item => {
    const timings = itemStepTimings(clips.get(item.clipId)!, item);
    return [item.id, { timings, minima: timings.map(t => stationaryMinimum(t.durationMs)) }];
  }));
  const lanes = transitions(p, startPose);
  function measure(s: Transition, m: Servo, travelDeg: number, degPerSec: number) {
    const itemId = s.item.id;
    const info = speeds.get(itemId) ?? { peakDegPerSec: 0, maxLimitDegPerSec: 0, overSpeed: false };
    const limitDegPerSec = servoSpecs[m.id].maxDegPerSec;
    const { timings, minima } = rows.get(itemId)!;
    const duration = timings[s.stepIndex].durationMs;
    const minMs = Math.max(20, ceilMs(degPerSec * duration / limitDegPerSec));
    if (degPerSec && minMs > minima[s.stepIndex].minMs) {
      minima[s.stepIndex] = {
        minMs, bottleneckServoId: m.id, bottleneckDof: m.dof, travelDeg,
        maxDegPerSec: limitDegPerSec, tooFast: cleanMs(duration) < minMs,
      };
    }
    info.peakDegPerSec = Math.max(info.peakDegPerSec, degPerSec);
    info.maxLimitDegPerSec = Math.max(info.maxLimitDegPerSec, limitDegPerSec);
    if (degPerSec > limitDegPerSec) {
      info.overSpeed = true;
      speedWarnings.push({ itemId, dof: m.dof, servoId: m.id, degPerSec, limitDegPerSec });
    }
    speeds.set(itemId, info);
  }
  // A path owns one logical duration and one warning per motor, regardless
  // of how many vertices were retained by the drawing tool.
  const pathMotion = new Map<string, { source: Transition; servo: Servo; peak: number; travel: number }>();
  function recordMotion(s: Transition, m: Servo, travel: number, speed: number) {
    if (s.item.track !== "gaze" || !s.source.gazePath) return measure(s, m, travel, speed);
    const key = JSON.stringify([s.item.id, s.stepIndex, m.id]);
    const motion = pathMotion.get(key) ?? { source: s, servo: m, peak: 0, travel: 0 };
    motion.peak = Math.max(motion.peak, speed);
    motion.travel += travel;
    pathMotion.set(key, motion);
  }
  for (const [dof, lane] of lanes) {
    const servos = profile.servos.filter((s) => s.dof === dof);
    for (const [index, s] of lane.entries()) {
      const itemId = s.item.id;
      if (Math.abs(s.raw - s.to) > 1e-4) {
        violations.push({
          itemId,
          clipId: s.item.clipId,
          track: s.item.track,
          dof,
          servoIds: servos.map((m) => m.id),
          timeMs: s.end,
          rawValue: s.raw,
          clampedValue: s.to,
          side: s.raw < 0 ? "min" : "max",
          limitDeg: Object.fromEntries(
            servos.map((m) => [
              m.id,
              angle(m, s.to),
            ]),
          ),
        });
      }
      if (s.item.track === "lids") continue;
      const end = Math.min(s.end, lane[index + 1]?.start ?? s.end);
      if (end <= s.start) continue;
      const duration = end === s.end ? s.duration : end - s.start;
      const to = valueAt(s, end);
      for (const m of servos) {
        // A straight, single-ramp command uses its rounded endpoint travel.
        // Unequal slopes need the actual peak. Keep sub-degree path edges
        // continuous so adding vertices cannot change the path speed.
        if (((m.dof === "jaw_open" && m.home !== undefined) || curveMid(m) * 2 === m.min + m.max) && !(s.item.track === "gaze" && s.source.gazePath)) {
          const travel = Math.abs(angle(m, to) - angle(m, s.from));
          measure(s, m, travel, travel * 1000 / duration);
        } else {
          const { travel, peak } = mappedPeak(m, s.from, to, 1, 1);
          recordMotion(s, m, travel, cleanMs(peak * 1000 / duration));
        }
      }
    }
  }
  for (const m of profile.servos.filter(m => trackOf(m.dof) === "lids")) {
    const motion = new Map<Transition, { peak: number; travel: number }>();
    for (const s of lanes.get(m.dof) ?? []) motion.set(s, { peak: 0, travel: 0 });
    lidSpeeds(lanes, startPose, m, p.follow, (source, peak, travel) => {
      const total = motion.get(source) ?? { peak: 0, travel: 0 };
      total.peak = Math.max(total.peak, peak);
      total.travel += travel;
      motion.set(source, total);
    });
    for (const [s, { travel, peak }] of motion) recordMotion(s, m, travel, peak);
  }
  for (const { source, servo, travel, peak } of pathMotion.values()) measure(source, servo, travel, peak);
  const minDurations = new Map<string, MinDurationInfo>();
  const instanceMinDurations = new Map<string, MinDurationInfo>();
  const resizeLimits = new Map<string, RelativeMinimum>();
  const segmentLimits = new Map<string, RelativeMinimum[]>();
  // Exploding a clip gives distinct clips a shared instance ID. Only rows of the
  // same clip share segment indices, while all rows still share the outer resize.
  const segmentKey = (item: Item) => JSON.stringify([instanceKey(item), item.clipId]);
  for (const item of p.items) {
    const key = instanceKey(item);
    const { timings, minima } = rows.get(item.id)!;
    const group = segmentKey(item);
    const linked = segmentLimits.get(group) ?? [];
    let rowLimit: RelativeMinimum | undefined;
    for (const [k, step] of minima.entries()) {
      linked[k] = limitingMinimum(linked[k], { info: step, basisMs: item.durationMs });
      rowLimit = limitingMinimum(rowLimit, { info: step, basisMs: timings[k].durationMs });
    }
    segmentLimits.set(group, linked);
    resizeLimits.set(key, limitingMinimum(resizeLimits.get(key), rowLimit!));
    const floor = scaledMinimum(rowLimit!, item.durationMs);
    const info = { ...floor, tooFast: item.durationMs < floor.minMs };
    minDurations.set(item.id, info);
    const previous = instanceMinDurations.get(key);
    const worst = !previous || info.minMs > previous.minMs ? info : previous;
    instanceMinDurations.set(key, {
      ...worst,
      tooFast: !!previous?.tooFast || info.tooFast,
    });
  }
  // Both editing floors are keyed by row ID and expressed in that anchor's milliseconds.
  // Normal linked rows share timing. Legacy rows may have unequal lengths.
  const resizeMinDurations = new Map<string, MinDurationInfo>();
  const stepMinDurations = new Map<string, MinDurationInfo[]>();
  for (const item of p.items) {
    const floor = scaledMinimum(resizeLimits.get(instanceKey(item))!, item.durationMs);
    resizeMinDurations.set(item.id, { ...floor, tooFast: item.durationMs < floor.minMs });
    stepMinDurations.set(item.id, segmentLimits.get(segmentKey(item))!.map(s => scaledMinimum(s, item.durationMs)));
  }
  return {
    violations,
    speedWarnings,
    speeds,
    minDurations,
    stepMinDurations,
    instanceMinDurations,
    resizeMinDurations,
  };
}
export function clipMinDuration(
  clip: Clip,
  profile: Profile,
  startPose = rest,
): MinDurationInfo {
  const p = clipProject(clip);
  return (
    evaluateTimelineDiagnostics(p, profile, startPose)
      .instanceMinDurations.values()
      .next().value ?? stationaryMinimum(clip.durationMs)
  );
}
export function computeItemMinDuration(
  p: Project,
  item: Item,
  profile: Profile,
): MinDurationInfo {
  return evaluateTimelineDiagnostics(
    withItem(p, item),
    profile,
  ).minDurations.get(item.id)!;
}
function withItem(p: Project, item: Item): Project {
  const items = p.items.some((i) => i.id === item.id)
    ? p.items.map((i) => (i.id === item.id ? item : i))
    : [...p.items, item];
  return { ...p, items };
}
export function itemSpeedInfo(
  p: Project,
  item: Item,
  profile: Profile,
): SpeedInfo {
  return (
    evaluateTimelineDiagnostics(withItem(p, item), profile).speeds.get(
      item.id,
    ) ?? { peakDegPerSec: 0, maxLimitDegPerSec: 0, overSpeed: false }
  );
}
export function explodeItem(p: Project, itemId: string): Project {
  const item = p.items.find((i) => i.id === itemId);
  if (!item) return p;
  const source = p.clips.find((c) => c.id === item.clipId)!;
  if (source.steps.length < 2) return p;
  const steps = placedSteps(source, item).map(({ step }) => step);
  const clips = steps.map((s, index) => ({
    id: uid(),
    name: source.name + " · " + (index + 1),
    durationMs: s.durationMs,
    steps: [{ ...s, offsetMs: 0 }],
  }));
  const instanceId = uid();
  const items = clips.map((c, i) => ({
    id: uid(),
    instanceId,
    clipId: c.id,
    track: item.track,
    startMs: steps[i].offsetMs,
    durationMs: c.durationMs,
  }));
  return {
    ...p,
    clips: [...p.clips, ...clips],
    items: p.items.flatMap((i) => (i === item ? items : [i])),
  };
}
export function bundleItemsAsClip(
  p: Project,
  itemIds: string[],
  name: string,
): Project {
  const selected = p.items.filter((i) => itemIds.includes(i.id));
  if (selected.length < 2) return p;
  const start = Math.min(...selected.map((i) => i.startMs));
  const durationMs =
    Math.max(...selected.map((i) => i.startMs + i.durationMs)) - start;
  const steps = selected
    .flatMap((i) =>
      placedSteps(p.clips.find((c) => c.id === i.clipId)!, {
        ...i,
        startMs: i.startMs - start,
      }).map(({ step }) => step),
    )
    .sort((a, b) => a.offsetMs - b.offsetMs);
  return storeClip(p, {
    id: uid(),
    name: name.trim() || "Combined Action",
    durationMs,
    steps,
  });
}
// Splitting a composite may put its simultaneous steps on the same lane.
export function splitSiblings(a: Item, b: Item) {
  return Boolean(
    a.instanceId && a.instanceId === b.instanceId && a.clipId !== b.clipId,
  );
}
export function overlaps(a: Item, b: Item) {
  return (
    a.id !== b.id &&
    !splitSiblings(a, b) &&
    a.track === b.track &&
    a.startMs < b.startMs + b.durationMs &&
    b.startMs < a.startMs + a.durationMs
  );
}
// Older files can lack instance IDs. Their parallel rows share a clip and start.
export function instanceKey(item: Item) {
  return item.instanceId
    ? "instance:" + item.instanceId
    : JSON.stringify([item.clipId, item.startMs]);
}

// Legacy cuts scale with the placement and may be much shorter than a
// clock tick at 24 hours. Check precision where each edge actually lands.
function representableStep(step: StepTiming, startMs = 0) {
  // A calibrated half-range can span 180°. Keep the speed and resize
  // ratios finite even when scaled over the longest allowed placement.
  const maxSlope = 2 * 180 * 1000;
  return step.durationMs > 0 && Number.isFinite(maxSlope * projectLimitMs / step.durationMs) &&
    startMs + stepEnd(step) > startMs + step.offsetMs;
}
function validStepTimings(timings: unknown, count: number, total: number): timings is StepTiming[] {
  if (!Array.isArray(timings) || timings.length !== count) return false;
  for (const s of timings) {
    if (!s || !Number.isFinite(s.offsetMs) || s.offsetMs < 0 ||
        !Number.isFinite(s.durationMs) || !representableStep(s) || stepEnd(s) > total + 1e-7)
      return false;
  }
  return true;
}

function validPlacementTiming(clip: Clip, item: Item) {
  if (!representableStep({ offsetMs: item.startMs, durationMs: item.durationMs })) return false;
  if (item.stepTimings !== undefined &&
      !validStepTimings(item.stepTimings, clip.steps.length, item.durationMs)) return false;
  return itemStepTimings(clip, item).every(t => representableStep(t, item.startMs));
}

export function moveOrResizeInstance(
  p: Project,
  itemId: string,
  patch: {
    startMs?: number;
    durationMs?: number;
    stepTimings?: StepTiming[];
    easingOverride?: Easing | undefined;
  },
): Project | null {
  const anchor = p.items.find((item) => item.id === itemId);
  if (!anchor) return null;
  const key = instanceKey(anchor);
  const start = patch.startMs ?? anchor.startMs;
  const duration = patch.durationMs ?? anchor.durationMs;
  if (patch.stepTimings !== undefined &&
    !validStepTimings(patch.stepTimings, p.clips.find(c => c.id === anchor.clipId)!.steps.length, duration))
    return null;
  const scale = duration / anchor.durationMs;
  const others = p.items.filter((item) => instanceKey(item) !== key);
  const items: Item[] = [];
  for (const item of p.items) {
    if (instanceKey(item) !== key) {
      items.push(item);
      continue;
    }
    const next = {
      ...item,
      ...patch,
      startMs: start + (item.startMs - anchor.startMs) * scale,
      durationMs:
        item.durationMs === anchor.durationMs
          ? duration
          : item.durationMs * scale,
    };
    delete next.easingOverride;
    if (
      !Number.isFinite(next.startMs + next.durationMs) ||
      next.startMs < 0 ||
      next.durationMs <= 0 ||
      next.startMs + next.durationMs > projectLimitMs ||
      others.some((other) => overlaps(next, other))
    )
      return null;
    if (patch.stepTimings && next.durationMs !== duration) {
      // Legacy linked rows can have different lengths. Keep the anchor's proportions.
      next.stepTimings = scaleTimings(patch.stepTimings, duration, next.durationMs);
    } else if (!patch.stepTimings && item.stepTimings && scale !== 1) {
      next.stepTimings = scaleTimings(item.stepTimings, item.durationMs, next.durationMs);
    }
    const clip = p.clips.find(c => c.id === item.clipId)!;
    if (!validPlacementTiming(clip, next)) return null;
    items.push(next);
  }
  return { ...p, items };
}

function instanceSequence(p: Project, itemId: string) {
  const item = p.items.find(i => i.id === itemId);
  const clip = item && p.clips.find(c => c.id === item.clipId);
  if (!item || !clip) return null;
  const timings = itemStepTimings(clip, item);
  return sequentialSteps(timings) ? { item, timings } : null;
}

function repackInstance(
  p: Project, sequence: NonNullable<ReturnType<typeof instanceSequence>>,
  timings: StepTiming[], gaps: number[],
) {
  const stepTimings = packTimings(timings, gaps);
  const durationMs = stepEnd(stepTimings.at(-1)!) + trailingHold(sequence.timings, sequence.item.durationMs);
  return moveOrResizeInstance(p, sequence.item.id, { durationMs, stepTimings });
}

export function editInstanceStepDuration(
  p: Project, itemId: string, stepIndex: number, durationMs: number, stepMinMs: number,
): Project | null {
  const sequence = instanceSequence(p, itemId);
  if (!sequence || !sequence.timings[stepIndex] || !Number.isFinite(durationMs + stepMinMs)) return null;
  const { timings } = sequence;
  const duration = Math.max(20, stepMinMs, Math.round(durationMs));
  const steps = timings.map((s, i) => i === stepIndex ? { ...s, durationMs: duration } : s);
  return repackInstance(p, sequence, steps, timings.map((_, i) => gapBefore(timings, i)));
}

export function editInstanceStepGap(p: Project, itemId: string, stepIndex: number, gapMs: number): Project | null {
  const sequence = instanceSequence(p, itemId);
  if (stepIndex < 1 || !sequence || !sequence.timings[stepIndex] || !Number.isFinite(gapMs)) return null;
  const { timings } = sequence;
  const gap = Math.max(0, Math.round(gapMs));
  const gaps = timings.map((_, i) => i === stepIndex ? gap : gapBefore(timings, i));
  return repackInstance(p, sequence, timings, gaps);
}

export type StepDivider = { kind: "joint" | "end" | "start"; stepIndex: number };
export function dragInstanceDivider(
  p: Project, itemId: string, divider: StepDivider, targetRelMs: number, stepMins: readonly number[],
): { project: Project | null; clampedMs: number | null; clampedStepIndex: number | null } {
  const unchanged = { project: null, clampedMs: null, clampedStepIndex: null };
  const timings = instanceSequence(p, itemId)?.timings;
  if (!timings || !Number.isFinite(targetRelMs)) return unchanged;
  const { kind, stepIndex } = divider;
  const leftIndex = kind === "end" ? stepIndex : stepIndex - 1;
  const rightIndex = leftIndex + 1;
  const left = timings[leftIndex], right = timings[rightIndex];
  if (!left || !right || (kind === "joint") !== (gapBefore(timings, rightIndex) <= 1e-7))
    return unchanged;
  const minLeft = stepMins[leftIndex], minRight = stepMins[rightIndex];
  if (!(minLeft > 0 && minRight > 0)) return unchanged;
  const rightEnd = stepEnd(right);
  const low = kind === "start" ? stepEnd(left) : left.offsetMs + minLeft;
  const high = kind === "end" ? right.offsetMs : rightEnd - minRight;
  const infeasible = low > high;
  const clampedStepIndex = kind !== "start" && (targetRelMs <= low || (infeasible && kind === "end")) ? leftIndex
    : kind !== "end" && (targetRelMs >= high || infeasible) ? rightIndex : null;
  const clampedMs = clampedStepIndex === null ? null : stepMins[clampedStepIndex];
  if (infeasible) return { project: null, clampedMs, clampedStepIndex };
  const pos = clamp(targetRelMs, low, high);
  const current = kind === "end" ? stepEnd(left) : right.offsetMs;
  if (pos === current) return { project: p, clampedMs, clampedStepIndex };
  const stepTimings = timings.slice();
  if (kind !== "start") stepTimings[leftIndex] = { ...left, durationMs: pos === low ? minLeft : pos - left.offsetMs };
  if (kind !== "end") stepTimings[rightIndex] = { offsetMs: pos, durationMs: pos === high ? minRight : rightEnd - pos };
  return { project: moveOrResizeInstance(p, itemId, { stepTimings }), clampedMs, clampedStepIndex };
}

function repairCandidate(
  p: Project, itemId: string, stepMins: readonly MinDurationInfo[], totalMinMs: number,
): Project | null {
  const sequence = instanceSequence(p, itemId);
  if (sequence && sequence.timings.length > 1 && stepMins.length === sequence.timings.length) {
    const { timings } = sequence;
    if (timings.some((s, i) => s.durationMs < stepMins[i].minMs)) {
      const steps = timings.map((s, i) => ({ ...s, durationMs: Math.max(s.durationMs, stepMins[i].minMs) }));
      const repaired = repackInstance(p, sequence, steps, timings.map((_, i) => gapBefore(timings, i)));
      if (repaired) return repaired;
    }
  }
  return moveOrResizeInstance(p, itemId, { durationMs: totalMinMs });
}

// Stretching a single instance changes its overlap with independent gaze
// and eyelid tracks. Verify the candidate once, only on an explicit repair.
export function checkDurationRepair(
  p: Project, itemId: string, stepMins: readonly MinDurationInfo[], totalMinMs: number, profile: Profile,
) {
  const project = repairCandidate(p, itemId, stepMins, totalMinMs);
  if (!project) return { project: null, reason: "collision" } as const;
  if (p.follow) {
    const row = project.items.find(i => i.id === itemId)!;
    const key = instanceKey(row);
    if (project.items.some(i => instanceKey(i) === key && (i.track === "gaze" || i.track === "lids"))) {
      const diagnostics = evaluateTimelineDiagnostics(project, profile);
      if (diagnostics.instanceMinDurations.get(key)?.tooFast)
        return { project: null, reason: "follow" } as const;
    }
  }
  return { project, reason: null } as const;
}

export function repairInstanceMinDurations(
  p: Project, itemId: string, stepMins: readonly MinDurationInfo[], totalMinMs: number, profile = defaults(),
): Project | null {
  return checkDurationRepair(p, itemId, stepMins, totalMinMs, profile).project;
}

export function resizeInstanceEdge(
  p: Project,
  item: Item,
  edge: "left" | "right",
  requestedMs: number,
  minMs: number,
): Project | null {
  const end = item.startMs + item.durationMs;
  const available = edge === "left" ? end : projectLimitMs - item.startMs;
  if (minMs > available) return null;
  const durationMs = clamp(requestedMs, minMs, available);
  return moveOrResizeInstance(p, item.id, {
    startMs: edge === "left" ? end - durationMs : item.startMs,
    durationMs,
  });
}

export function snapThresholdMs(zoom: number): number {
  return Math.round(clamp((8 * 1000) / Math.max(1, zoom), 20, 120));
}

function instanceRowsAndNeighbors(p: Project, anchor: Item) {
  const key = instanceKey(anchor);
  const rows: Item[] = [], neighbors: Item[] = [];
  for (const item of p.items) {
    if (instanceKey(item) === key) rows.push(item);
    else neighbors.push(item);
  }
  return { rows, neighbors };
}

type PlacementRow = Pick<Item, "startMs" | "durationMs" | "track">;
interface SnapCandidate {
  valueMs: number;
  snapTimeMs: number;
  sameTrack: boolean;
}
interface MoveSnapResult {
  project: Project | null;
  startMs: number | null;
  snapTimeMs: number | null;
}
interface ResizeSnapResult {
  project: Project | null;
  durationMs: number | null;
  snapTimeMs: number | null;
  clampedToMin: boolean;
}

function nearestSnapFirst(target: number) {
  return (a: SnapCandidate, b: SnapCandidate) =>
    Math.abs(a.valueMs - target) - Math.abs(b.valueMs - target) ||
    Number(b.sameTrack) - Number(a.sameTrack) ||
    a.valueMs - b.valueMs || a.snapTimeMs - b.snapTimeMs;
}

function placementCandidates(
  rows: readonly PlacementRow[],
  anchorStartMs: number,
  neighbors: readonly Item[],
  target: number,
  snapMs: number,
  targetOccupied: boolean,
  alignStart: (ms: number) => number,
): SnapCandidate[] {
  const maxDistance = targetOccupied ? Infinity : snapMs;
  const candidates: SnapCandidate[] = [];
  const blocked: { from: number; to: number }[] = [];
  function add(startMs: number, snapTimeMs: number, sameTrack: boolean) {
    if (Math.abs(startMs - target) <= maxDistance)
      candidates.push({ valueMs: startMs, snapTimeMs, sameTrack });
  }
  for (const row of rows) {
    const offset = row.startMs - anchorStartMs;
    for (const other of neighbors) {
      const sameTrack = other.track === row.track;
      if (targetOccupied && !sameTrack) continue;
      const end = other.startMs + other.durationMs;
      const before = alignStart(other.startMs - row.durationMs - offset);
      const after = alignStart(end - offset);
      if (after < target - maxDistance || before > target + maxDistance) continue;
      if (sameTrack) {
        blocked.push({ from: Math.ceil(before), to: Math.floor(after) });
      } else {
        add(alignStart(other.startMs - offset), other.startMs, false);
        add(alignStart(end - row.durationMs - offset), end, false);
      }
      add(before, other.startMs, sameTrack);
      add(after, end, sameTrack);
    }
  }
  // Prune overlapping interiors in one pass. Shared endpoints can fit exactly
  // between obstacles. The caller validates the remaining placements.
  blocked.sort((a, b) => a.from - b.from);
  candidates.sort((a, b) => a.valueMs - b.valueMs);
  let next = 0, blockedUntil = -Infinity;
  const available = candidates.filter(({ valueMs: startMs }) => {
    while (next < blocked.length && blocked[next].from < startMs) {
      blockedUntil = Math.max(blockedUntil, blocked[next].to);
      next++;
    }
    return startMs >= blockedUntil;
  });
  return available.sort(nearestSnapFirst(target));
}

export function snapMoveInstance(
  p: Project,
  itemId: string,
  requestedStartMs: number,
  snapMs: number,
): MoveSnapResult {
  const anchor = p.items.find((row) => row.id === itemId);
  if (!anchor) return { project: null, startMs: null, snapTimeMs: null };
  const { rows, neighbors } = instanceRowsAndNeighbors(p, anchor);
  let minStart = 0, maxStart = projectLimitMs;
  for (const row of rows) {
    const offset = row.startMs - anchor.startMs;
    minStart = Math.max(minStart, -offset);
    maxStart = Math.min(maxStart, projectLimitMs - row.durationMs - offset);
  }
  const target = clamp(Math.round(requestedStartMs), minStart, maxStart);
  const direct = moveOrResizeInstance(p, itemId, { startMs: target });
  const candidates = placementCandidates(
    rows, anchor.startMs, neighbors, target, snapMs, direct === null, Math.round,
  );
  for (const { valueMs: startMs, snapTimeMs } of candidates) {
    const project = startMs === target ? direct : moveOrResizeInstance(p, itemId, { startMs });
    if (project) return { project, startMs, snapTimeMs };
  }
  return { project: direct, startMs: direct ? target : null, snapTimeMs: null };
}

export function snapResizeInstanceEdge(
  p: Project,
  item: Item,
  edge: "left" | "right",
  requestedMs: number,
  minMs: number,
  snapMs: number,
): ResizeSnapResult {
  const { rows, neighbors } = instanceRowsAndNeighbors(p, item);
  const pivotOffset = edge === "left" ? item.durationMs : 0;
  const pivot = item.startMs + pivotOffset;
  const clampedToMin = requestedMs <= minMs;
  let hardMax = Infinity, neighborMaxDur = Infinity;
  let neighborSnapTimeMs: number | null = null;
  // Every row edge scales about the anchor's fixed edge. Invert that scale to
  // express each boundary in units of the requested anchor duration.
  function durationAt(edgeOffset: number, boundary: number) {
    const distance = Math.abs(boundary - pivot);
    const span = Math.abs(edgeOffset);
    return span === item.durationMs ? distance : (distance * item.durationMs) / span;
  }
  function limitAt(edgeOffset: number, boundary: number) {
    const duration = durationAt(edgeOffset, boundary);
    if (
      neighborSnapTimeMs === null || duration < neighborMaxDur ||
      (duration === neighborMaxDur && boundary < neighborSnapTimeMs)
    ) {
      neighborMaxDur = duration;
      neighborSnapTimeMs = boundary;
    }
  }
  const rowEdges = rows.map(row => {
    const startOffset = (row.startMs - item.startMs) - pivotOffset;
    return { row, startOffset, endOffset: startOffset + row.durationMs };
  });
  for (const { row, startOffset, endOffset } of rowEdges) {
    if (startOffset < 0) hardMax = Math.min(hardMax, durationAt(startOffset, 0));
    if (endOffset > 0) hardMax = Math.min(hardMax, durationAt(endOffset, projectLimitMs));
    for (const other of neighbors) {
      if (other.track !== row.track) continue;
      const otherEnd = other.startMs + other.durationMs;
      if (startOffset < 0 && otherEnd <= row.startMs) limitAt(startOffset, otherEnd);
      if (endOffset > 0 && other.startMs >= row.startMs + row.durationMs) limitAt(endOffset, other.startMs);
    }
  }
  const maxMs = Math.min(hardMax, neighborMaxDur);
  if (minMs > maxMs)
    return { project: null, durationMs: null, snapTimeMs: null, clampedToMin };

  function applyDuration(durationMs: number, snapTimeMs: number | null): ResizeSnapResult {
    const project = resizeInstanceEdge(p, item, edge, durationMs, minMs);
    return { project, durationMs: project ? durationMs : null, snapTimeMs: project ? snapTimeMs : null, clampedToMin };
  }
  const ceilingGuide = neighborMaxDur <= hardMax ? neighborSnapTimeMs : null;
  if (clampedToMin) return applyDuration(minMs, neighborMaxDur === minMs ? ceilingGuide : null);
  if (ceilingGuide !== null && requestedMs >= neighborMaxDur)
    return applyDuration(neighborMaxDur, ceilingGuide);

  const candidates: SnapCandidate[] = [];
  function add(durationMs: number, snapTimeMs: number, sameTrack: boolean) {
    if (durationMs >= minMs && durationMs <= maxMs && Math.abs(durationMs - requestedMs) <= snapMs)
      candidates.push({ valueMs: durationMs, snapTimeMs, sameTrack });
  }
  if (ceilingGuide !== null) add(neighborMaxDur, ceilingGuide, true);
  for (const { row, startOffset, endOffset } of rowEdges) {
    const offset = edge === "right" ? endOffset : startOffset;
    if (edge === "right" ? offset <= 0 : offset >= 0) continue;
    for (const other of neighbors) {
      if (other.track === row.track) continue;
      for (const boundary of [other.startMs, other.startMs + other.durationMs]) {
        if (edge === "right" ? boundary > pivot : boundary < pivot)
          add(durationAt(offset, boundary), boundary, false);
      }
    }
  }
  for (const { valueMs: durationMs, snapTimeMs } of candidates.sort(nearestSnapFirst(requestedMs))) {
    const result = applyDuration(durationMs, snapTimeMs);
    if (result.project) return result;
  }
  return applyDuration(clamp(Math.round(requestedMs), minMs, maxMs), null);
}

export function snapInsertStart(
  p: Project,
  clip: Clip,
  requestedStartMs: number,
  snapMs: number,
): number {
  const target = Math.max(0, Math.round(requestedStartMs));
  const destinations = clipTracks(clip);
  const neighbors = p.items.filter((row) => destinations.includes(row.track));
  const rows = destinations.map((track) => ({ track, startMs: 0, durationMs: clip.durationMs }));
  const occupied = (start: number) => neighbors.some((other) =>
    start < other.startMs + other.durationMs && other.startMs < start + clip.durationMs,
  );
  const candidates = placementCandidates(
    rows, 0, p.items, target, snapMs, occupied(target), ms => ms,
  );
  for (const { valueMs: startMs } of candidates) {
    if (startMs >= 0 && startMs + clip.durationMs <= projectLimitMs && !occupied(startMs))
      return startMs;
  }
  return target;
}

export function deleteInstance(p: Project, itemId: string): Project {
  const anchor = p.items.find((item) => item.id === itemId);
  if (!anchor) return p;
  const key = instanceKey(anchor);
  return { ...p, items: p.items.filter((item) => instanceKey(item) !== key) };
}

export function linkLegacyInstances(p: Project): Project {
  if (p.items.every((item) => item.instanceId)) return p;
  const ids = new Map<string, string>();
  const items = p.items.map((item) => {
    if (item.instanceId) return item;
    const key = JSON.stringify([item.clipId, item.startMs]);
    const instanceId = ids.get(key) ?? uid();
    ids.set(key, instanceId);
    return { ...item, instanceId };
  });
  return { ...p, items };
}
export function insertClip(
  p: Project,
  c: Clip,
  start: number | { snappedStartMs: number },
  durationMs = c.durationMs,
): Project {
  if (!Number.isFinite(durationMs) || durationMs <= 0)
    throw Error("Action duration must be positive.");
  // A scaled neighbor can end between whole milliseconds. Preserve that exact
  // edge for a magnetic drop while keeping ordinary insertion on whole milliseconds.
  const startMs = Math.max(0, typeof start === "number" ? Math.round(start) : start.snappedStartMs);
  const instanceId = uid();
  const add = clipTracks(c).map((track) => ({
    id: uid(),
    instanceId,
    clipId: c.id,
    track,
    startMs,
    durationMs,
  }));
  for (const other of [...p.items].sort((a, b) => a.startMs - b.startMs))
    if (add.some((i) => overlaps(i, other)))
      for (const i of add) i.startMs = other.startMs + other.durationMs;
  if (
    add.some(
      (i) =>
        !Number.isFinite(i.startMs) ||
        i.startMs + i.durationMs > projectLimitMs,
    )
  )
    throw Error("Action exceeds the 24-hour project limit.");
  if (add.length && !validPlacementTiming(c, add[0])) throw Error("Step too short. Extend the action.");
  return { ...p, items: [...p.items, ...add] };
}
export function storeClip(p: Project, clip: Clip): Project {
  if (!clip.steps.every(validGazePath)) throw Error("Invalid eye path. Draw it again.");
  const previous = p.clips.find((c) => c.id === clip.id);
  if (!previous) return { ...p, clips: [...p.clips, clip] };
  const before = clipTracks(previous),
    after = clipTracks(clip);
  const added = after.filter((t) => !before.includes(t));
  const instances = linkLegacyInstances(p).items.map(item => {
    if (item.clipId !== clip.id || !item.stepTimings || previous.steps.length === clip.steps.length)
      return item;
    const { stepTimings, ...placement } = item;
    return placement;
  });
  const items = instances.flatMap(i => {
    if (i.clipId !== clip.id) return [i];
    if (i.legacyPlaceholder && !after.includes("cheeks") && !after.includes("lips")) return [i];
    if (!after.includes(i.track)) return [];
    if (!i.legacyPlaceholder) return [i];
    const { legacyPlaceholder, ...row } = i;
    return [row];
  });
  if (instances.some(i => i.clipId === clip.id && !validPlacementTiming(clip, i)))
    throw Error("Step too short after editing. Extend the action.");
  const seen = new Set<string>();
  for (const anchor of instances) {
    if (anchor.clipId !== clip.id || !added.length) continue;
    const instance = anchor.instanceId!;
    if (seen.has(instance)) continue;
    seen.add(instance);
    const { legacyPlaceholder, ...placement } = anchor;
    for (const track of added) {
      if (items.some(i => i.instanceId === instance && i.clipId === clip.id && i.track === track)) continue;
      const item = { ...placement, id: uid(), track };
      if (items.some((other) => overlaps(item, other)))
        throw Error(
          `Cannot update action. Overlap on ${trackNames[track]} at ${item.startMs} ms.`,
        );
      items.push(item);
    }
  }
  return {
    ...p,
    clips: p.clips.map((c) => (c.id === clip.id ? clip : c)),
    items,
  };
}
const finite = (x: unknown, min: number, max: number) =>
  typeof x === "number" && Number.isFinite(x) && x >= min && x <= max;
function validGazePath(step: ActionStep) {
  const path = step.gazePath;
  if (path === undefined) return true;
  if (step.mode !== "target" || !Array.isArray(path) || path.length < 2 || path.length > MAX_GAZE_POINTS)
    return false;
  for (const point of path) {
    if (!point || Array.isArray(point) || !finite(point.x, 0, 1) || !finite(point.y, 0, 1)) return false;
  }
  const last = path.at(-1)!;
  return step.values.gaze_lr === last.x && step.values.gaze_ud === last.y &&
    path.some(point => point.x !== last.x || point.y !== last.y);
}
export function validateV2Project(raw: unknown): Project {
  const saved = raw as SavedProject;
  const fail = (): never => {
    throw Error("Invalid project. Check the version, steps and track ranges.");
  };
  if (
    !saved ||
    saved.version !== 2 ||
    (saved.lidHome !== undefined && saved.lidHome !== 0.5) ||
    typeof saved.name !== "string" ||
    typeof saved.follow !== "boolean" ||
    !(saved.audioPath === null || typeof saved.audioPath === "string") ||
    !Array.isArray(saved.clips) ||
    !Array.isArray(saved.items)
  )
    fail();
  const p = splitMouthTracks(saved);
  const ids = new Set<string>();
  for (const c of p.clips) {
    if (
      !c ||
      !c.id ||
      typeof c.id !== "string" ||
      ids.has(c.id) ||
      typeof c.name !== "string" ||
      !finite(c.durationMs, Number.MIN_VALUE, projectLimitMs) ||
      !Array.isArray(c.steps) ||
      !c.steps.length
    )
      fail();
    ids.add(c.id);
    for (const step of c.steps) {
      if (
        !step ||
        typeof step.mode !== "string" ||
        !Object.hasOwn(modeNames, step.mode) ||
        (step.legacyLidDelta !== undefined && (step.legacyLidDelta !== true || step.mode !== "delta")) ||
        !savedEasings.includes(step.easing) ||
        !finite(step.offsetMs, 0, c.durationMs) ||
        !finite(step.durationMs, Number.MIN_VALUE, c.durationMs) ||
        !representableStep(step) ||
        step.offsetMs + step.durationMs > c.durationMs + 1e-7 ||
        !step.values ||
        typeof step.values !== "object" ||
        Array.isArray(step.values) ||
        !Object.keys(step.values).length ||
        !validGazePath(step)
      )
        fail();
      for (const [d, v] of Object.entries(step.values))
        if (
          !dofs.includes(d as Dof) ||
          !(step.mode === "rest"
            ? Number.isFinite(v)
            : finite(v, step.mode === "delta" ? -1 : 0, 1))
        )
          fail();
    }
  }
  ids.clear();
  for (const i of p.items) {
    const c = p.clips.find((c) => c.id === i?.clipId);
    const used = c && clipTracks(c);
    if (
      !i ||
      !used ||
      // A legacy combined row with no matching channels remains a silent lips row.
      !(used.includes(i.track) || (i.legacyPlaceholder === true && i.track === "lips" && !used.includes("cheeks"))) ||
      typeof i.id !== "string" ||
      !i.id ||
      ids.has(i.id) ||
      !finite(i.startMs, 0, 86400000) ||
      !finite(i.durationMs, Number.MIN_VALUE, projectLimitMs) ||
      !validPlacementTiming(c!, i) ||
      i.startMs + i.durationMs > projectLimitMs ||
      (i.instanceId !== undefined && typeof i.instanceId !== "string") ||
      (i.easingOverride !== undefined &&
        !savedEasings.includes(i.easingOverride)) ||
      p.items.some((j) => j && overlaps(i, j))
    )
      fail();
    ids.add(i.id);
  }
  if (p.lidHome === 0.5 && p.clips.every(c => c.steps.every(s => s.mode !== "rest" && s.easing === "linear")) &&
      p.items.every(i => !Object.hasOwn(i, "easingOverride"))) return p;
  return {
    ...p,
    lidHome: 0.5,
    clips: p.clips.map((c) => ({
      ...c,
      steps: c.steps.map((s): ActionStep => {
        if (s.mode === "rest") return { ...s, easing: "linear", mode: "target", values: naturalValues(s.values) };
        if (p.lidHome === undefined && groups.lids.some(d => s.values[d] !== undefined)) {
          // Preserve old blinks and explicit Go Home targets without writing
          // back to the source project. New projects may open past Home.
          const values = { ...s.values };
          for (const d of groups.lids) if (values[d] !== undefined) values[d] *= 0.5;
          return { ...s, easing: "linear", values, ...(s.mode === "delta" && { legacyLidDelta: true }) };
        }
        return { ...s, easing: "linear" };
      }),
    })),
    items: p.items.map(({ easingOverride, ...item }) => item),
  };
}
function naturalValues(mask: Sparse): Sparse {
  return Object.fromEntries(
    (Object.keys(mask) as Dof[]).map((d) => [d, rest[d]]),
  );
}
export const values = (g: Group, v: number[]) =>
  Object.fromEntries(groups[g].map((d, i) => [d, v[i]])) as Sparse;
export const browMacros: Record<string, number[]> = {
  "Neutral": [0.5, 0.5, 0.5, 0.5],
  "Frown": [0.12, 0.12, 0.68, 0.68],
  "Surprise": [1, 1, 0.93, 0.93],
  "Sad": [0.88, 0.88, 0.18, 0.18],
  "Raise Left": [0.8, 0.5, 1, 0.5],
  "Raise Right": [0.5, 0.8, 0.5, 1],
};
export const mouthMacros: Record<string, number[]> = {
  "Neutral": Array(8).fill(0.5),
  "Smile": [0.6, 0.6, 0.55, 0.55, 1, 1, 0.8, 0.8],
  "Pout": [0.4, 0.4, 0.38, 0.38, 0.1, 0.1, 0.48, 0.48],
  "Wide": [0.7, 0.7, 0.3, 0.3, 1, 1, 1, 1],
  "Pucker": [0.8, 0.8, 0.62, 0.62, 0.18, 0.18, 0.44, 0.44],
  "Smirk": [0.8, 0.45, 0.65, 0.42, 1, 0.35, 0.85, 0.4],
};
export function mouth(v: number[]) {
  return { ...values("lips", v), ...values("cheeks", v.slice(4)) };
}
export function preset(
  name: string,
  target: Sparse,
  durationMs = 1000,
  beat = false,
): Clip {
  const first: ActionStep = {
    offsetMs: 0,
    durationMs: beat ? durationMs * 0.35 : durationMs,
    mode: "target",
    easing: "linear",
    values: target,
  };
  return {
    id: uid(),
    name,
    durationMs,
    steps: beat
      ? [
          first,
          {
            ...first,
            offsetMs: durationMs * 0.55,
            durationMs: durationMs * 0.45,
            values: naturalValues(target),
          },
        ]
      : [first],
  };
}
export function blinkClip(wink = false): Clip {
  const closed = wink ? { lid_tl: 0, lid_bl: 0 } : values("lids", [0, 0, 0, 0]);
  const close: ActionStep = {
    offsetMs: 0,
    durationMs: 80,
    mode: "target",
    easing: "linear",
    values: closed,
  };
  return {
    id: uid(),
    name: wink ? "Left Wink" : "Blink",
    durationMs: 220,
    steps: [close, { ...close, offsetMs: 140, values: naturalValues(closed) }],
  };
}
export function jawBeat(): Clip {
  const clip = preset("Jaw Beat", { jaw_open: 0.85 }, 650);
  clip.steps[0].durationMs = 220;
  clip.steps.push({
    ...clip.steps[0],
    offsetMs: 380,
    durationMs: 270,
    values: { jaw_open: rest.jaw_open },
  });
  return clip;
}
export function newProject(): Project {
  return {
    version: 2,
    lidHome: 0.5,
    name: "Untitled",
    follow: false,
    audioPath: null,
    items: [],
    clips: [],
  };
}
