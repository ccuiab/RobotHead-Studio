import { homeInput, modelDegrees } from "./modelTravel";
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
export const savedEasings = ["linear", "easeInOut", "easeIn", "easeOut", "step"] as const;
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
export function cleanMs(ms: number) {
  const nearest = Math.round(ms);
  return Math.abs(ms - nearest) <= 4 * Number.EPSILON * Math.abs(ms) ? nearest : ms;
}
export const stepEnd = (step: StepTiming) => step.offsetMs + step.durationMs;
const stepsEnd = (steps: readonly StepTiming[]) =>
  steps.reduce((end, step) => Math.max(end, stepEnd(step)), 0);
export const trailingHold = (steps: readonly StepTiming[], total: number) =>
  Math.max(0, total - stepsEnd(steps));
export const gapBefore = (steps: readonly StepTiming[], i: number) =>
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

export function packTimings<T extends StepTiming>(steps: readonly T[], gaps: readonly number[]): T[] {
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
export function scaleTimings(steps: readonly StepTiming[], from: number, to: number): StepTiming[] {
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
export function representableStep(step: StepTiming, startMs = 0) {
  // A calibrated half-range can span 180°. Keep the speed and resize
  // ratios finite even when scaled over the longest allowed placement.
  const maxSlope = 2 * 180 * 1000;
  return step.durationMs > 0 && Number.isFinite(maxSlope * projectLimitMs / step.durationMs) &&
    startMs + stepEnd(step) > startMs + step.offsetMs;
}
export function validStepTimings(timings: unknown, count: number, total: number): timings is StepTiming[] {
  if (!Array.isArray(timings) || timings.length !== count) return false;
  for (const s of timings) {
    if (!s || !Number.isFinite(s.offsetMs) || s.offsetMs < 0 ||
        !Number.isFinite(s.durationMs) || !representableStep(s) || stepEnd(s) > total + 1e-7)
      return false;
  }
  return true;
}

export function validPlacementTiming(clip: Clip, item: Item) {
  if (!representableStep({ offsetMs: item.startMs, durationMs: item.durationMs })) return false;
  if (item.stepTimings !== undefined &&
      !validStepTimings(item.stepTimings, clip.steps.length, item.durationMs)) return false;
  return itemStepTimings(clip, item).every(t => representableStep(t, item.startMs));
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
export const finite = (x: unknown, min: number, max: number) =>
  typeof x === "number" && Number.isFinite(x) && x >= min && x <= max;
export function validGazePath(step: ActionStep) {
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
export function naturalValues(mask: Sparse): Sparse {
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
    durationMs: 160,
    mode: "target",
    easing: "linear",
    values: closed,
  };
  return {
    id: uid(),
    name: wink ? "Left Wink" : "Blink",
    durationMs: 380,
    steps: [close, { ...close, offsetMs: 220, values: naturalValues(closed) }],
  };
}
export function jawBeat(): Clip {
  const clip = preset("Jaw Beat", { jaw_open: 0.85 }, 1040);
  clip.steps[0].durationMs = 440;
  clip.steps.push({
    ...clip.steps[0],
    offsetMs: 600,
    durationMs: 440,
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
