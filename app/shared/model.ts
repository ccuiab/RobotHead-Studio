import { angle, type Profile } from "./hardware";
import { servoSpecs } from "./servoSpecs";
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
  gaze: "眼球",
  lids: "眼皮",
  brows: "眉毛",
  jaw: "下颌",
  lips: "嘴唇",
  cheeks: "嘴角",
  tongue: "舌头",
};
export const labels = Object.fromEntries(
  dofs.map((d, i) => [
    d,
    [
      "左右视线",
      "上下视线",
      "左上眼皮",
      "左下眼皮",
      "右上眼皮",
      "右下眼皮",
      "左眉头",
      "右眉头",
      "左眉尾",
      "右眉尾",
      "下颌开合",
      "左上唇",
      "右上唇",
      "左下唇",
      "右下唇",
      "左上嘴角",
      "右上嘴角",
      "左下嘴角",
      "右下嘴角",
      "舌头升降",
    ][i],
  ]),
) as Record<Dof, string>;
export const rest = Object.fromEntries(
  dofs.map((d) => [d, d.startsWith("lid_") ? 1 : d === "jaw_open" ? 0 : 0.5]),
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
  target: "变动到姿态",
  delta: "相对增减 Δ",
  rest: "回自然位",
};
export interface StepTiming {
  offsetMs: number;
  durationMs: number;
}
export interface ActionStep extends StepTiming {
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
export const gazeYaw = (screenX: number) => (screenX - 0.5) * (Math.PI / 3);

export const MAX_CLIP_STEPS = 4;
const maxTimingMs = 600_000;
function cleanMs(ms: number) {
  const nearest = Math.round(ms);
  return Math.abs(ms - nearest) <= 4 * Number.EPSILON * Math.abs(ms) ? nearest : ms;
}
const stepEnd = (step: StepTiming) => step.offsetMs + step.durationMs;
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
  const durationMs = stepEnd(packed.at(-1)!);
  return durationMs <= projectLimitMs ? { ...clip, steps: packed, durationMs } : clip;
}

export function addClipStep(clip: Clip): { clip: Clip; selectedStep: number } {
  const steps = clip.steps;
  const prev = steps.at(-1)!;
  if (steps.length >= MAX_CLIP_STEPS) return { clip, selectedStep: steps.length - 1 };
  const awayFromRest = (Object.keys(prev.values) as Dof[]).some(d =>
    Math.abs(prev.values[d]! - rest[d]) > 1e-6);
  const step: ActionStep = {
    offsetMs: Math.max(...steps.map(stepEnd)) + Math.round(prev.durationMs * 0.5),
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
  if (steps.length === 1 || sequentialSteps(clip.steps))
    return packSteps(clip, steps, steps.map((_, i) => gapBefore(clip.steps, i)));
  const end = steps.reduce((max, step) => Math.max(max, stepEnd(step)), d);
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
  if (steps.length === 1) return setClipStepDuration(clip, 0, total);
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
export function followLids(p: Pose, enabled: boolean): Pose {
  if (!enabled) return p;
  const delta = p.gaze_ud - 0.5,
    result = { ...p };
  for (const d of groups.lids)
    result[d] = clamp(
      p[d] *
        (1 +
          (d.startsWith("lid_t")
            ? Math.min(delta, 0) * 0.8
            : -Math.max(delta, 0) * 0.4)),
    );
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
    return Object.keys(values).length
      ? [
          {
            source: s,
            stepIndex,
            end: item.startMs + stepEnd(timing),
            step: {
              ...s,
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
function transitions(p: Project, startPose = rest) {
  const lanes = new Map<Dof, Transition[]>();
  const clips = new Map(p.clips.map((c) => [c.id, c]));
  const ordered = p.items
    .flatMap((item) =>
      placedSteps(clips.get(item.clipId)!, item).map(placed => ({ ...placed, item })),
    )
    .sort((a, b) => a.step.offsetMs - b.step.offsetMs);
  for (const { item, step, source, stepIndex, end } of ordered) {
    for (const [key, v] of Object.entries(step.values)) {
      const d = key as Dof;
      const lane = lanes.get(d) ?? [];
      const previous = lane.at(-1);
      // A later change takes over this channel at its instantaneous position.
      const from = previous ? valueAt(previous, step.offsetMs) : startPose[d];
      const raw =
        step.mode === "rest" ? rest[d] : step.mode === "target" ? v : from + v;
      const to = clamp(raw);
      lane.push({
        source,
        stepIndex,
        item,
        start: step.offsetMs,
        end,
        duration: step.durationMs,
        from,
        raw,
        to,
      });
      lanes.set(d, lane);
    }
  }
  return lanes;
}
// An explicit base pose can still precede the optional hardware profile.
export function compileTimeline(
  p: Project,
  baseOrProfile: Pose | Profile = rest,
  _profile?: Profile,
) {
  const basePose = "servos" in baseOrProfile ? rest : baseOrProfile;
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
  return Object.assign(poseAt, { lanes: lanes as ReadonlyMap<Dof, readonly Transition[]> });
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
  const factors = followLids({ ...rest, gaze_ud: basePose.gaze_ud }, true);
  const base = { ...basePose };
  for (const d of groups.lids) base[d] /= factors[d];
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
    steps: c.steps.map((s) => ({
      ...s,
      mode: "target",
      easing: "linear",
      values: targets.get(s) ?? s.values,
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
  for (const [dof, lane] of transitions(p, startPose)) {
    const servos = profile.servos.filter((s) => s.dof === dof);
    for (const s of lane) {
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
              (s.to === 1) !== m.reverse ? m.max : m.min,
            ]),
          ),
        });
      }
      const info = speeds.get(itemId) ?? {
        peakDegPerSec: 0,
        maxLimitDegPerSec: 0,
        overSpeed: false,
      };
      for (const m of servos) {
        const limitDegPerSec = servoSpecs[m.id].maxDegPerSec;
        const travelDeg = Math.abs(angle(m, s.to) - angle(m, s.from));
        const degPerSec = travelDeg * 1000 / s.duration;
        const minMs = Math.max(20, Math.ceil(travelDeg * 1000 / limitDegPerSec));
        const { minima } = rows.get(itemId)!;
        if (travelDeg && minMs > minima[s.stepIndex].minMs) {
          minima[s.stepIndex] = {
            minMs,
            bottleneckServoId: m.id,
            bottleneckDof: dof,
            travelDeg,
            maxDegPerSec: limitDegPerSec,
            tooFast: cleanMs(s.duration) < minMs,
          };
        }
        info.peakDegPerSec = Math.max(info.peakDegPerSec, degPerSec);
        info.maxLimitDegPerSec = Math.max(
          info.maxLimitDegPerSec,
          limitDegPerSec,
        );
        if (degPerSec > limitDegPerSec) {
          info.overSpeed = true;
          speedWarnings.push({
            itemId,
            dof,
            servoId: m.id,
            degPerSec,
            limitDegPerSec,
          });
        }
      }
      speeds.set(itemId, info);
    }
  }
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
    name: name.trim() || "组合片段",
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

function validStepTimings(timings: unknown, count: number, total: number): timings is StepTiming[] {
  if (!Array.isArray(timings) || timings.length !== count) return false;
  for (const s of timings) {
    if (!s || !Number.isFinite(s.offsetMs) || s.offsetMs < 0 ||
        !Number.isFinite(s.durationMs) || s.durationMs <= 0 || stepEnd(s) > total + 1e-7)
      return false;
  }
  return true;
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
    if (next.stepTimings !== undefined && !validStepTimings(next.stepTimings,
      p.clips.find(c => c.id === item.clipId)!.steps.length, next.durationMs)) return null;
    items.push(next);
  }
  return { ...p, items };
}

function instanceSequence(p: Project, itemId: string): StepTiming[] | null {
  const item = p.items.find(i => i.id === itemId);
  const clip = item && p.clips.find(c => c.id === item.clipId);
  if (!item || !clip) return null;
  const timings = itemStepTimings(clip, item);
  return sequentialSteps(timings) ? timings : null;
}

function repackInstance(p: Project, itemId: string, timings: StepTiming[], gaps: number[]) {
  const stepTimings = packTimings(timings, gaps);
  return moveOrResizeInstance(p, itemId, { durationMs: stepEnd(stepTimings.at(-1)!), stepTimings });
}

export function editInstanceStepDuration(
  p: Project, itemId: string, stepIndex: number, durationMs: number, stepMinMs: number,
): Project | null {
  const timings = instanceSequence(p, itemId);
  if (!timings?.[stepIndex] || !Number.isFinite(durationMs + stepMinMs)) return null;
  const duration = Math.max(20, stepMinMs, Math.round(durationMs));
  const steps = timings.map((s, i) => i === stepIndex ? { ...s, durationMs: duration } : s);
  return repackInstance(p, itemId, steps, timings.map((_, i) => gapBefore(timings, i)));
}

export function editInstanceStepGap(p: Project, itemId: string, stepIndex: number, gapMs: number): Project | null {
  const timings = instanceSequence(p, itemId);
  if (stepIndex < 1 || !timings?.[stepIndex] || !Number.isFinite(gapMs)) return null;
  const gap = Math.max(0, Math.round(gapMs));
  const gaps = timings.map((_, i) => i === stepIndex ? gap : gapBefore(timings, i));
  return repackInstance(p, itemId, timings, gaps);
}

export type StepDivider = { kind: "joint" | "end" | "start"; stepIndex: number };
export function dragInstanceDivider(
  p: Project, itemId: string, divider: StepDivider, targetRelMs: number, stepMins: readonly number[],
): { project: Project | null; clampedMs: number | null; clampedStepIndex: number | null } {
  const unchanged = { project: null, clampedMs: null, clampedStepIndex: null };
  const timings = instanceSequence(p, itemId);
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

export function repairInstanceMinDurations(
  p: Project, itemId: string, stepMins: readonly MinDurationInfo[], totalMinMs: number,
): Project | null {
  const timings = instanceSequence(p, itemId);
  if (timings && timings.length > 1 && stepMins.length === timings.length) {
    if (timings.some((s, i) => s.durationMs < stepMins[i].minMs)) {
      const steps = timings.map((s, i) => ({ ...s, durationMs: Math.max(s.durationMs, stepMins[i].minMs) }));
      const repaired = repackInstance(p, itemId, steps, timings.map((_, i) => gapBefore(timings, i)));
      if (repaired) return repaired;
    }
  }
  return moveOrResizeInstance(p, itemId, { durationMs: totalMinMs });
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
    throw Error("动作时长必须为正数。");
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
    throw Error("插入后动作结束时间超过工程的 24 小时上限。");
  return { ...p, items: [...p.items, ...add] };
}
export function storeClip(p: Project, clip: Clip): Project {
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
          `无法更新动作：「${trackNames[track]}」轨在 ${item.startMs} ms 处与其他动作重叠。`,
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
export function validateV2Project(raw: unknown): Project {
  const saved = raw as SavedProject;
  const fail = (): never => {
    throw Error("工程格式无效，请检查版本、变化段和轨道范围。");
  };
  if (
    !saved ||
    saved.version !== 2 ||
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
        !Object.hasOwn(modeNames, step.mode) ||
        !savedEasings.includes(step.easing) ||
        !finite(step.offsetMs, 0, c.durationMs) ||
        !finite(step.durationMs, Number.MIN_VALUE, c.durationMs) ||
        step.offsetMs + step.durationMs > c.durationMs + 1e-7 ||
        !step.values ||
        typeof step.values !== "object" ||
        Array.isArray(step.values) ||
        !Object.keys(step.values).length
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
      (i.stepTimings !== undefined && !validStepTimings(i.stepTimings, c!.steps.length, i.durationMs)) ||
      i.startMs + i.durationMs > projectLimitMs ||
      (i.instanceId !== undefined && typeof i.instanceId !== "string") ||
      (i.easingOverride !== undefined &&
        !savedEasings.includes(i.easingOverride)) ||
      p.items.some((j) => j && overlaps(i, j))
    )
      fail();
    ids.add(i.id);
  }
  if (p.clips.every(c => c.steps.every(s => s.mode !== "rest" && s.easing === "linear")) &&
      p.items.every(i => !Object.hasOwn(i, "easingOverride"))) return p;
  return {
    ...p,
    clips: p.clips.map((c) => ({
      ...c,
      steps: c.steps.map((s) =>
        s.mode === "rest"
          ? { ...s, easing: "linear", mode: "target", values: naturalValues(s.values) }
          : { ...s, easing: "linear" },
      ),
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
  自然: [0.5, 0.5, 0.5, 0.5],
  皱眉: [0.12, 0.12, 0.68, 0.68],
  惊讶: [1, 1, 0.93, 0.93],
  难过: [0.88, 0.88, 0.18, 0.18],
  左挑: [0.8, 0.5, 1, 0.5],
  右挑: [0.5, 0.8, 0.5, 1],
};
export const mouthMacros: Record<string, number[]> = {
  自然: Array(8).fill(0.5),
  微笑: [0.6, 0.6, 0.55, 0.55, 1, 1, 0.8, 0.8],
  撇嘴: [0.4, 0.4, 0.38, 0.38, 0, 0, 0.25, 0.25],
  张宽: [0.7, 0.7, 0.3, 0.3, 1, 1, 1, 1],
  嘟嘴: [0.8, 0.8, 0.62, 0.62, 0.05, 0.05, 0.05, 0.05],
  歪嘴笑: [0.8, 0.45, 0.65, 0.42, 1, 0.35, 0.85, 0.4],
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
    name: wink ? "左眼 Wink" : "双眼眨眼",
    durationMs: 220,
    steps: [close, { ...close, offsetMs: 140, values: naturalValues(closed) }],
  };
}
export function jawBeat(): Clip {
  const clip = preset("张嘴一拍", { jaw_open: 0.85 }, 650);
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
  const neutral = preset("全部归自然位", { ...rest }, 800);
  return {
    version: 2,
    name: "未命名工程",
    follow: false,
    audioPath: null,
    items: [],
    clips: [
      preset("向左看", { gaze_lr: 0 }, 500),
      preset("向右看", { gaze_lr: 1 }, 500),
      preset("抬头", { gaze_ud: 1 }, 500),
      preset("闭眼", values("lids", [0, 0, 0, 0]), 500),
      preset("睁眼", values("lids", [1, 1, 1, 1]), 500),
      blinkClip(),
      blinkClip(true),
      preset("张嘴", { jaw_open: 0.85 }, 500),
      preset("闭嘴", { jaw_open: 0 }, 500),
      preset("皱眉", values("brows", browMacros["皱眉"]), 500),
      preset("微笑", mouth(mouthMacros["微笑"]), 650),
      preset("抬舌", { tongue_ud: 0.95 }, 500),
      preset(
        "惊讶抬头",
        { gaze_ud: 1, ...values("brows", browMacros["惊讶"]) },
        750,
      ),
      preset("大笑", { jaw_open: 0.9, ...mouth(mouthMacros["微笑"]) }, 1200),
      neutral,
    ],
  };
}
