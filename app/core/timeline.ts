import { defaults, type Profile } from "./hardware";
import { evaluateTimelineDiagnostics, type MinDurationInfo } from "./motion";
import {
  clamp, clipTracks, gapBefore, instanceKey, itemStepTimings, linkLegacyInstances,
  overlaps, packTimings, placedSteps, projectLimitMs, scaleTimings, sequentialSteps, stepEnd, trackNames,
  trailingHold, uid, validGazePath, validPlacementTiming, validStepTimings,
  type Clip, type Easing, type Item, type Project, type StepTiming,
} from "./model";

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
  return sequentialSteps(timings) ? { item, clip, timings } : null;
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
  if (p.audioPath) {
    // Borrow from the hold before each move. The first move can also start
    // earlier, keeping every target and the trailing hold on the score.
    if (!sequence || stepMins.length !== sequence.timings.length) return null;
    const { item, timings } = sequence;
    const key = instanceKey(item);
    for (const row of p.items) {
      if (row === item || instanceKey(row) !== key) continue;
      if (row.clipId !== item.clipId || row.startMs !== item.startMs || row.durationMs !== item.durationMs)
        return null;
      const sibling = itemStepTimings(sequence.clip, row);
      if (timings.some((s, i) => s.offsetMs !== sibling[i].offsetMs || s.durationMs !== sibling[i].durationMs))
        return null;
    }
    const lead = Math.max(0, stepMins[0].minMs - timings[0].durationMs);
    const stepTimings = timings.map((s, i) => {
      const durationMs = Math.max(s.durationMs, stepMins[i].minMs);
      return { offsetMs: i === 0 ? 0 : stepEnd(s) + lead - durationMs, durationMs };
    });
    if (!sequentialSteps(stepTimings)) return null;
    return moveOrResizeInstance(p, itemId, {
      startMs: item.startMs - lead, durationMs: item.durationMs + lead, stepTimings,
    });
  }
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
  if (!project) return { project: null, reason: p.audioPath ? "beat" : "collision" } as const;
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
