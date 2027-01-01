import {
  clamp, clipTracks, dofs, finite, groups, linkLegacyInstances, modeNames, naturalValues,
  overlaps, projectLimitMs, representableStep, rest, savedEasings, tracks, uid,
  validGazePath, validPlacementTiming,
  type ActionStep, type Clip, type Dof, type Item, type Project, type Sparse,
} from "./model";

type SavedItem = Omit<Item, "track"> & { track: Item["track"] | "mouth" };
type SavedProject = Omit<Project, "items"> & { items: SavedItem[] };

// A zero relative change holds whichever lip position the preceding timeline established.
function holdLips(c: Pick<Clip, "id" | "name" | "durationMs">): Clip {
  const { id, name, durationMs } = c;
  return { id, name, durationMs, steps: [
    { offsetMs: 0, durationMs, mode: "delta", easing: "linear", values: { lip_ul: 0 } },
  ] };
}

function splitMouthTracks(project: SavedProject): Project {
  const combined = new Set(project.items.filter(i => i?.track === "mouth").map(i => i.clipId));
  if (!combined.size) return project as Project;
  const clips = project.clips.map(c => {
    if (!c) return invalid();
    if (!combined.has(c.id)) return c;
    if (!Array.isArray(c.steps) || c.steps.some(s => !s?.values || typeof s.values !== "object" || Array.isArray(s.values)))
      return invalid();
    return c.steps.every(s => s.gazePath === undefined && Object.keys(s.values).length === 0) ? holdLips(c) : c;
  });
  const byId = new Map(clips.map(c => [c.id, c]));
  const items = project.items.flatMap((item): Item[] => {
    if (!item) return invalid();
    if (item.track !== "mouth") return [{ ...item, track: item.track }];
    const clip = byId.get(item.clipId);
    if (!clip) return invalid();
    const tracks = clipTracks(clip).filter(t => t === "lips" || t === "cheeks");
    if (!tracks.length) return [{ ...item, track: "lips", legacyPlaceholder: true }];
    return tracks.map((track, index) => ({ ...item, track, id: index === 0 ? item.id : uid() }));
  });
  return linkLegacyInstances({ ...project, clips, items });
}

interface LegacyClip extends Omit<Clip, "steps"> {
  keys: { at: number; values: Sparse }[];
}
interface LegacyProject extends Omit<Project, "version" | "clips" | "items"> {
  version: 1;
  clips: LegacyClip[];
  items: (SavedItem & { fadeMs?: number })[];
}
function invalid(): never {
  throw Error("Invalid keyframes or fade range in legacy project.");
}

// V1 fades were authored in the old 0..1 closed-to-rest lid range.
// validateV2Project converts that range once, after interpolation.
const legacyRest = (d: Dof) => d.startsWith("lid_") ? 1 : rest[d];

function convert(c: LegacyClip, fade: number, combined: boolean): Clip {
  const keys = c.keys;
  if (
    !Array.isArray(keys) ||
    (!keys.length && !combined) ||
    !Number.isFinite(c.durationMs) ||
    c.durationMs < 1 ||
    c.durationMs > projectLimitMs
  )
    invalid();
  keys.forEach((k, i) => {
    if (
      !k ||
      !Number.isFinite(k.at) ||
      k.at < 0 ||
      k.at > 1 ||
      (i && keys[i - 1].at >= k.at) ||
      !k.values ||
      typeof k.values !== "object" ||
      Array.isArray(k.values) ||
      (!Object.keys(k.values).length && !combined)
    )
      invalid();
    for (const [d, v] of Object.entries(k.values))
      if (!dofs.includes(d as Dof) || !Number.isFinite(v) || v < 0 || v > 1)
        invalid();
  });
  const channels = dofs.filter((d) => keys.some((k) => d in k.values));
  if (!channels.length) return holdLips(c);
  const curves = channels.map((d) => keys.filter((k) => d in k.values));
  function pose(t: number) {
    const out: Sparse = {};
    for (const [i, d] of channels.entries()) {
      const curve = curves[i];
      let lo = 0,
        hi = curve.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (curve[mid].at < t) lo = mid + 1;
        else hi = mid;
      }
      const a = curve[Math.max(0, lo - 1)],
        b = curve[Math.min(lo, curve.length - 1)];
      const v =
        a === b
          ? a.values[d]!
          : a.values[d]! +
            ((b.values[d]! - a.values[d]!) * (t - a.at)) / (b.at - a.at);
      const weight = fade ? clamp(Math.min(t, 1 - t) / fade) : 1;
      out[d] = legacyRest(d) + (v - legacyRest(d)) * weight;
    }
    return out;
  }
  const steps: ActionStep[] = [];
  function segment(a: number, b: number, from: Sparse, to: Sparse) {
    // A linear v1 key ramp times a linear fade is quadratic. Subdivide only
    // these intersections until interpolation error is below 0.001% of travel.
    const mid = (a + b) / 2,
      middle = pose(mid);
    if (
      channels.some(
        (d) => Math.abs(middle[d]! - (from[d]! + to[d]!) / 2) > 1e-5,
      )
    ) {
      segment(a, mid, from, middle);
      segment(mid, b, middle, to);
    } else {
      steps.push({
        offsetMs: a * c.durationMs,
        durationMs: (b - a) * c.durationMs,
        mode: "target",
        easing: "linear",
        values: to,
      });
    }
  }
  // v2 transitions have positive duration. Encode legacy hard cuts inside a
  // sub-microsecond interval at each edge, keeping the original block length.
  const edge = fade ? 0 : Math.min(1e-7 / c.durationMs, 1e-8);
  const ticks = [
    ...new Set([edge, 1 - edge, fade, 1 - fade, ...keys.map((k) => k.at)]),
  ]
    .filter((t) => t >= edge && t <= 1 - edge)
    .sort((a, b) => a - b);
  if (edge)
    steps.push({
      offsetMs: 0,
      durationMs: edge * c.durationMs,
      mode: "target",
      easing: "linear",
      values: pose(edge),
    });
  for (let i = 1; i < ticks.length; i++)
    segment(ticks[i - 1], ticks[i], pose(ticks[i - 1]), pose(ticks[i]));
  if (edge)
    steps.push({
      offsetMs: (1 - edge) * c.durationMs,
      durationMs: c.durationMs - (1 - edge) * c.durationMs,
      mode: "target",
      easing: "linear",
      values: Object.fromEntries(channels.map((d) => [d, legacyRest(d)])),
    });
  return { id: c.id, name: c.name, durationMs: c.durationMs, steps };
}
export function validateProject(raw: unknown): Project {
  const p = raw as LegacyProject;
  if (p?.version !== 1) return validateV2Project(raw);
  if (!Array.isArray(p.clips) || !Array.isArray(p.items)) invalid();
  const combined = new Set(p.items.filter(i => i?.track === "mouth").map(i => i.clipId));
  const clips = p.clips.map((c) => c ? convert(c, 0, combined.has(c.id)) : invalid());
  const variants = new Map<string, Clip>();
  const items = p.items.map((entry) => {
    if (!entry) return invalid();
    const { fadeMs = 0, ...item } = entry;
    if (!Number.isFinite(fadeMs) || fadeMs < 0 || fadeMs > item.durationMs / 2)
      invalid();
    if (!fadeMs) return item;
    const source = p.clips.find((c) => c.id === item.clipId);
    if (!source) return invalid();
    const ratio = fadeMs / item.durationMs;
    const key = JSON.stringify([source.id, ratio]);
    let clip = variants.get(key);
    if (!clip) {
      clip = {
        ...convert(source, ratio, combined.has(source.id)),
        id: uid(),
        name: source.name + " · Fade",
      };
      variants.set(key, clip);
      clips.push(clip);
    }
    return { ...item, clipId: clip.id };
  });
  return validateV2Project({ ...p, version: 2, lidHome: undefined, clips, items });
}

export function parseProjectJSON(text: string): Project {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw Error("Cannot read project JSON. Check the file.");
  }
  return linkLegacyInstances(validateProject(raw));
}
// In a valid prefix all rows still playing on one track are split siblings.
// The furthest end detects a different instance, even behind a shorter sibling.
// Rows of the same clip can never overlap, including within an instance.
function hasOverlap(items: readonly Item[]) {
  for (const track of tracks) {
    const lane = items.filter(i => i.track === track).sort((a, b) => a.startMs - b.startMs);
    let longest: Item | undefined;
    const lastByClip = new Map<string, Item>();
    for (const item of lane) {
      const previous = lastByClip.get(item.clipId);
      if ((longest && overlaps(longest, item)) || (previous && overlaps(previous, item))) return true;
      if (!longest || item.startMs + item.durationMs > longest.startMs + longest.durationMs)
        longest = item;
      lastByClip.set(item.clipId, item);
    }
  }
  return false;
}

function validateV2Project(raw: unknown): Project {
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
  const clips = new Map(p.clips.map(clip => [clip.id, { clip, used: clipTracks(clip) }]));
  ids.clear();
  for (const i of p.items) {
    const entry = clips.get(i?.clipId);
    const used = entry?.used;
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
      !validPlacementTiming(entry.clip, i) ||
      i.startMs + i.durationMs > projectLimitMs ||
      (i.instanceId !== undefined && typeof i.instanceId !== "string") ||
      (i.easingOverride !== undefined &&
        !savedEasings.includes(i.easingOverride))
    )
      fail();
    ids.add(i.id);
  }
  if (hasOverlap(p.items)) fail();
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
