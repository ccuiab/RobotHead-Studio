import { angle, defaults, type Profile, type Servo } from "./hardware";
import { servoSpecs } from "./servoSpecs";
import { migrateProject, splitMouthTracks, type SavedProject } from "./migration";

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
export type Easing = "linear" | "easeInOut" | "easeIn" | "easeOut" | "step";
export type ActionMode = "delta" | "target" | "rest";
export const easingNames: Record<Easing, string> = {
  easeInOut: "缓入缓出",
  linear: "匀速",
  easeIn: "缓入",
  easeOut: "缓出",
  step: "瞬间跳变",
};
export const modeNames: Record<ActionMode, string> = {
  target: "变动到姿态",
  delta: "相对增减 Δ",
  rest: "回自然位",
};
export interface ActionStep {
  offsetMs: number;
  durationMs: number;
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

export function channels(c: Clip) {
  return dofs.filter((d) => c.steps.some((s) => s.values[d] !== undefined));
}
export const samePose = (a: Pose, b?: Pose | null) =>
  a === b || (!!b && dofs.every(d => a[d] === b[d]));
export function clipTracks(c: Clip) {
  return [...new Set(channels(c).map(trackOf))];
}
export function ease(curve: Easing, phase: number) {
  const u = clamp(phase);
  switch (curve) {
    case "step": // Phase covers only the calibrated slew, before the target hold.
    case "linear":
      return u;
    case "easeInOut":
      return u * u * (3 - 2 * u);
    case "easeIn":
      return u * u;
    case "easeOut":
      return u * (2 - u);
  }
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
// Project each library step onto just the channels owned by this timeline row.
export function placedSteps(clip: Clip, item: Item) {
  const scale = item.durationMs / clip.durationMs;
  const placedTime = (ms: number) => item.startMs +
    (ms === clip.durationMs ? item.durationMs : ms * scale);
  return clip.steps.flatMap((s) => {
    const values = Object.fromEntries(
      Object.entries(s.values).filter(
        ([d]) => trackOf(d as Dof) === item.track,
      ),
    );
    const start = placedTime(s.offsetMs);
    const end = placedTime(s.offsetMs + s.durationMs);
    return Object.keys(values).length
      ? [
          {
            source: s,
            end,
            step: {
              ...s,
              values,
              offsetMs: start,
              durationMs: end - start,
              easing: item.easingOverride ?? s.easing,
            },
          },
        ]
      : [];
  });
}

interface Transition {
  source: ActionStep;
  clipDurationMs: number;
  start: number;
  end: number;
  /** Absolute time at which this channel reaches its target. */
  arrival: number;
  duration: number;
  easing: Easing;
  from: number;
  raw: number;
  to: number;
  item: Item;
}
function valueAt(s: Transition, ms: number) {
  if (ms >= s.arrival) return s.to;
  const phase = (ms - s.start) / (s.arrival - s.start);
  return s.from + (s.to - s.from) * ease(s.easing, phase);
}
function angularTravel(m: Servo, from: number, to: number) {
  return Math.abs(angle(m, to) - angle(m, from));
}
function stepSettleMs(travelDeg: number, limitDegPerSec: number) {
  return travelDeg === 0 ? 0 : Math.max(20, Math.ceil(travelDeg * 1000 / limitDegPerSec));
}
function transitions(p: Project, startPose = rest, profile = defaults()) {
  const lanes = new Map<Dof, Transition[]>();
  const clips = new Map(p.clips.map((c) => [c.id, c]));
  const ordered = p.items
    .flatMap((item) =>
      placedSteps(clips.get(item.clipId)!, item).map(({ source, step, end }) => ({
        source, end,
        item,
        step,
      })),
    )
    .sort((a, b) => a.step.offsetMs - b.step.offsetMs);
  for (const { item, step, source, end } of ordered) {
    for (const [key, v] of Object.entries(step.values)) {
      const d = key as Dof;
      const lane = lanes.get(d) ?? [];
      const previous = lane.at(-1);
      // A later change takes over this channel at its instantaneous position.
      const from = previous ? valueAt(previous, step.offsetMs) : startPose[d];
      const raw =
        step.mode === "rest" ? rest[d] : step.mode === "target" ? v : from + v;
      const to = clamp(raw);
      let arrival = end;
      if (step.easing === "step") {
        let settleMs = 0;
        for (const m of profile.servos) {
          if (m.dof !== d) continue;
          const travelDeg = angularTravel(m, from, to);
          settleMs = Math.max(settleMs, stepSettleMs(travelDeg, servoSpecs[m.id].maxDegPerSec));
        }
        arrival = Math.min(end, step.offsetMs + settleMs);
      }
      lane.push({
        source,
        clipDurationMs: clips.get(item.clipId)!.durationMs,
        item,
        start: step.offsetMs,
        end,
        arrival,
        duration: step.durationMs,
        easing: step.easing,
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
  profile?: Profile,
) {
  const hasProfile = "servos" in baseOrProfile;
  const basePose = hasProfile ? rest : baseOrProfile;
  const lanes = transitions(p, basePose, hasProfile ? baseOrProfile : profile);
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
export function targetDraft(c: Clip, profile?: Profile): Clip {
  if (c.steps.every((step) => step.mode === "target")) return c;
  const targets = new Map<ActionStep, Sparse>();
  for (const [d, lane] of transitions(clipProject(c), rest, profile)) {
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
      values: targets.get(s)!,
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
// Peak derivative of the easing curve over a range of *eased* progress.
function peakRate(curve: Easing, lo: number, hi: number) {
  if (curve === "easeIn") return 2 * Math.sqrt(hi);
  if (curve === "easeOut") return 2 * Math.sqrt(1 - lo);
  if (curve !== "easeInOut") return 1;
  const progress = clamp(0.5, lo, hi);
  const phase = 0.5 - Math.sin(Math.asin(1 - 2 * progress) / 3);
  return 6 * phase * (1 - phase);
}
function peakAngularTravel(m: Servo, s: Transition) {
  const from = m.reverse ? 1 - s.from : s.from;
  const to = m.reverse ? 1 - s.to : s.to;
  if (from === to) return 0;
  const crossing = clamp((0.5 - from) / (to - from));
  const low = 2 * (m.mid - m.min), high = 2 * (m.max - m.mid);
  const before = to > from ? low : high, after = to > from ? high : low;
  return Math.abs(to - from) * Math.max(
    crossing > 0 ? before * peakRate(s.easing, 0, crossing) : 0,
    crossing < 1 ? after * peakRate(s.easing, crossing, 1) : 0,
  );
}
export function evaluateTimelineDiagnostics(
  p: Project,
  profile: Profile,
  startPose = rest,
) {
  const violations: LimitViolation[] = [],
    speedWarnings: SpeedWarning[] = [];
  const speeds = new Map<string, SpeedInfo>();
  const minDurations = new Map(
    p.items.map((i) => [i.id, stationaryMinimum(i.durationMs)]),
  );
  for (const [dof, lane] of transitions(p, startPose, profile)) {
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
        const travelDeg = angularTravel(m, s.from, s.to);
        const isStep = s.easing === "step";
        const travel = isStep ? travelDeg : peakAngularTravel(m, s);
        const travelMs = travel * 1000 / limitDegPerSec;
        const requiredDegPerSec = travel === 0 ? 0 : travel * 1000 / s.duration;
        const degPerSec = isStep && travelDeg > 0 && s.duration >= travelMs
          ? limitDegPerSec : requiredDegPerSec;
        const stepMinMs = isStep ? stepSettleMs(travelDeg, limitDegPerSec) : Math.ceil(travelMs);
        const minMs = Math.max(
          20,
          Math.ceil((stepMinMs * s.clipDurationMs) / s.source.durationMs),
        );
        if (travelDeg && minMs > minDurations.get(itemId)!.minMs) {
          minDurations.set(itemId, {
            minMs,
            bottleneckServoId: m.id,
            bottleneckDof: dof,
            travelDeg,
            maxDegPerSec: limitDegPerSec,
            tooFast: s.item.durationMs < minMs,
          });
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
  const instanceMinDurations = new Map<string, MinDurationInfo>();
  const limitingRows = new Map<string, Item>();
  for (const item of p.items) {
    const key = instanceKey(item);
    const limiting = limitingRows.get(key);
    if (
      !limiting ||
      minDurations.get(item.id)!.minMs * limiting.durationMs >
        minDurations.get(limiting.id)!.minMs * item.durationMs
    )
      limitingRows.set(key, item);
    const info = minDurations.get(item.id)!;
    const previous = instanceMinDurations.get(key);
    const worst = !previous || info.minMs > previous.minMs ? info : previous;
    instanceMinDurations.set(key, {
      ...worst,
      tooFast: !!previous?.tooFast || info.tooFast,
    });
  }
  // Legacy parallel rows and exploded clips can have unequal durations. Resizing
  // scales every sibling, so express the limiting row's floor in the anchor's units.
  const resizeMinDurations = new Map(
    p.items.map((item) => {
      const limiting = limitingRows.get(instanceKey(item))!;
      const info = minDurations.get(limiting.id)!;
      const minMs =
        limiting.durationMs === item.durationMs
          ? info.minMs
          : Math.ceil((info.minMs * item.durationMs) / limiting.durationMs);
      return [
        item.id,
        { ...info, minMs, tooFast: item.durationMs < minMs },
      ] as const;
    }),
  );
  return {
    violations,
    speedWarnings,
    speeds,
    minDurations,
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

export function moveOrResizeInstance(
  p: Project,
  itemId: string,
  patch: {
    startMs?: number;
    durationMs?: number;
    easingOverride?: Easing | undefined;
  },
): Project | null {
  const anchor = p.items.find((item) => item.id === itemId);
  if (!anchor) return null;
  const key = instanceKey(anchor);
  const start = patch.startMs ?? anchor.startMs;
  const duration = patch.durationMs ?? anchor.durationMs;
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
    if (
      !Number.isFinite(next.startMs + next.durationMs) ||
      next.startMs < 0 ||
      next.durationMs <= 0 ||
      next.startMs + next.durationMs > projectLimitMs ||
      others.some((other) => overlaps(next, other))
    )
      return null;
    items.push(next);
  }
  return { ...p, items };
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
  const instances = linkLegacyInstances(p).items;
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
export function validateProject(raw: unknown): Project {
  if ((raw as { version?: unknown } | null)?.version === 1)
    return validateProject(migrateProject(raw));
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
        !Object.hasOwn(easingNames, step.easing) ||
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
      i.startMs + i.durationMs > projectLimitMs ||
      (i.instanceId !== undefined && typeof i.instanceId !== "string") ||
      (i.easingOverride !== undefined &&
        !Object.hasOwn(easingNames, i.easingOverride)) ||
      p.items.some((j) => j && overlaps(i, j))
    )
      fail();
    ids.add(i.id);
  }
  if (!p.clips.some((c) => c.steps.some((s) => s.mode === "rest"))) return p;
  return {
    ...p,
    clips: p.clips.map((c) => ({
      ...c,
      steps: c.steps.map((s) =>
        s.mode === "rest"
          ? { ...s, mode: "target", values: naturalValues(s.values) }
          : s,
      ),
    })),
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
    easing: "easeInOut",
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
