import {
  clamp,
  clipTracks,
  dofs,
  linkLegacyInstances,
  rest,
  projectLimitMs,
  uid,
  validateV2Project,
  type ActionStep,
  type Clip,
  type Dof,
  type Item,
  type Project,
  type Sparse,
} from "./model";

type SavedItem = Omit<Item, "track"> & { track: Item["track"] | "mouth" };
export type SavedProject = Omit<Project, "items"> & { items: SavedItem[] };

// A zero relative change holds whichever lip position the preceding timeline established.
function holdLips(c: Pick<Clip, "id" | "name" | "durationMs">): Clip {
  const { id, name, durationMs } = c;
  return { id, name, durationMs, steps: [
    { offsetMs: 0, durationMs, mode: "delta", easing: "linear", values: { lip_ul: 0 } },
  ] };
}

export function splitMouthTracks(project: SavedProject): Project {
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
export function migrateProject(raw: unknown): Project {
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
  return linkLegacyInstances(migrateProject(raw));
}
