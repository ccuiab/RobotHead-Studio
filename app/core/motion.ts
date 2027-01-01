import { angle, curveMid, defaults, type Profile, type Servo } from "./hardware";
import { servoSpecs } from "./servoSpecs";
import {
  clamp, cleanMs, clipTracks, groups, instanceKey, itemStepTimings, placedSteps, rest, trackOf,
  type ActionStep, type Clip, type Dof, type GazePoint, type Item, type Pose, type Project,
  type Sparse, type Track, type Easing,
} from "./model";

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
// Last transition at or before this instant, shared by sampling and contact attribution.
export function transitionIndex(lane: readonly Transition[], ms: number) {
  let low = 0, high = lane.length;
  while (low < high) {
    const index = (low + high) >>> 1;
    if (lane[index].start <= ms) low = index + 1;
    else high = index;
  }
  return low - 1;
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
      const index = transitionIndex(lane, ms);
      if (index >= 0) pose[d] = valueAt(lane[index], ms);
    }
    return followLids(pose, p.follow);
  }
  return Object.assign(poseAt, {
    project: p, basePose, follow: p.follow, profile,
    lanes: lanes as ReadonlyMap<Dof, readonly Transition[]>,
  });
}
export type Motion = ReturnType<typeof compileTimeline>;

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
  lanes: Motion["lanes"], base: Pose, servo: Servo, follow: boolean,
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
  return diagnoseMotion(compileTimeline(p, startPose, profile));
}

// Use the exact project, calibration and baseline that produced the visible motion.
export function diagnoseMotion(motion: Motion) {
  const { project: p, profile = defaults(), basePose: startPose, lanes } = motion;
  const violations: LimitViolation[] = [],
    speedWarnings: SpeedWarning[] = [];
  const speeds = new Map<string, SpeedInfo>();
  const clips = new Map(p.clips.map(c => [c.id, c]));
  const rows = new Map(p.items.map(item => {
    const timings = itemStepTimings(clips.get(item.clipId)!, item);
    return [item.id, { timings, minima: timings.map(t => stationaryMinimum(t.durationMs)) }];
  }));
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
