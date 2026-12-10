export const groups = {
  gaze: ["gaze_lr", "gaze_ud"],
  lids: ["lid_tl", "lid_bl", "lid_tr", "lid_br"],
  brows: ["brow_l_head", "brow_l_tail", "brow_r_head", "brow_r_tail"],
  jaw: ["jaw_open"],
  lips: ["lip_ul", "lip_ur", "lip_ll", "lip_lr"],
  cheeks: ["cheek_ul", "cheek_ur", "cheek_ll", "cheek_lr"],
  tongue: ["tongue_ud"],
} as const;
export type Group = keyof typeof groups;
export type Dof = (typeof groups)[Group][number];
export type Pose = Record<Dof, number>;
export type Sparse = Partial<Pose>;
export const groupIds = Object.keys(groups) as Group[];
export const dofs = groupIds.flatMap((g) => [...groups[g]]) as Dof[];
export const groupNames: Record<Group, string> = {
  gaze: "眼球",
  lids: "眼皮",
  brows: "眉毛",
  jaw: "下颌",
  lips: "嘴唇",
  cheeks: "嘴角 / 脸颊",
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
      "左眉尾",
      "右眉头",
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
export const tracks = [
  "gaze",
  "lids",
  "brows",
  "jaw",
  "mouth",
  "tongue",
] as const;
export type Track = (typeof tracks)[number];
export const trackNames: Record<Track, string> = {
  ...groupNames,
  mouth: "嘴型",
};
export function trackOf(d: Dof): Track {
  const g = groupIds.find((g) => (groups[g] as readonly string[]).includes(d))!;
  return g === "lips" || g === "cheeks" ? "mouth" : g;
}
export interface Key {
  at: number;
  values: Sparse;
} // relative time 0..1
export interface Clip {
  id: string;
  name: string;
  durationMs: number;
  keys: Key[];
}
export interface Item {
  id: string;
  clipId: string;
  track: Track;
  startMs: number;
  durationMs: number;
  fadeMs: number;
}
export interface Project {
  version: 1;
  name: string;
  follow: boolean;
  audioPath: string | null;
  clips: Clip[];
  items: Item[];
}
export const clamp = (n: number, min = 0, max = 1) =>
  Math.max(min, Math.min(max, n));
export const uid = () => crypto.randomUUID();
export function channels(c: Clip) {
  return dofs.filter((d) => c.keys.some((k) => k.values[d] !== undefined));
}
export function clipTracks(c: Clip) {
  return [...new Set(channels(c).map(trackOf))];
}
export function sample(c: Clip, phase: number): Sparse {
  const out: Sparse = {};
  for (const d of channels(c)) {
    const keys = c.keys.filter((k) => k.values[d] !== undefined);
    const right = keys.findIndex((k) => k.at >= phase);
    if (right <= 0) {
      out[d] = keys[right === 0 ? 0 : keys.length - 1].values[d];
      continue;
    }
    const a = keys[right - 1],
      b = keys[right];
    out[d] =
      a.values[d]! +
      ((b.values[d]! - a.values[d]!) * (phase - a.at)) / (b.at - a.at);
  }
  return out;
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
export function evaluateTimeline(p: Project, ms: number): Pose {
  const result = { ...rest };
  for (const it of p.items) {
    const t = ms - it.startMs;
    if (t < 0 || t >= it.durationMs) continue;
    const clip = p.clips.find((c) => c.id === it.clipId);
    if (!clip) continue;
    const weight = it.fadeMs
      ? clamp(Math.min(t, it.durationMs - t) / it.fadeMs)
      : 1;
    const values = sample(clip, t / it.durationMs);
    for (const d of channels(clip))
      if (trackOf(d) === it.track)
        result[d] = rest[d] + (values[d]! - rest[d]) * weight;
  }
  return followLids(result, p.follow);
}
export function overlaps(a: Item, b: Item) {
  return (
    a.id !== b.id &&
    a.track === b.track &&
    a.startMs < b.startMs + b.durationMs &&
    b.startMs < a.startMs + a.durationMs
  );
}
export function insertClip(p: Project, c: Clip, start: number): Project {
  const add = clipTracks(c).map((track) => ({
    id: uid(),
    clipId: c.id,
    track,
    startMs: Math.max(0, Math.round(start)),
    durationMs: c.durationMs,
    fadeMs: 0,
  }));
  for (const other of [...p.items].sort((a, b) => a.startMs - b.startMs))
    if (add.some((i) => overlaps(i, other)))
      for (const i of add) i.startMs = other.startMs + other.durationMs;
  return { ...p, items: [...p.items, ...add] };
}
const finite = (x: unknown, min: number, max: number) =>
  typeof x === "number" && Number.isFinite(x) && x >= min && x <= max;
export function validateProject(raw: unknown): Project {
  const p = raw as Project;
  const fail = (): never => {
    throw Error("工程格式无效，请检查版本、关键帧和轨道范围。");
  };
  if (
    !p ||
    p.version !== 1 ||
    typeof p.name !== "string" ||
    typeof p.follow !== "boolean" ||
    !(p.audioPath === null || typeof p.audioPath === "string") ||
    !Array.isArray(p.clips) ||
    !Array.isArray(p.items)
  )
    fail();
  const ids = new Set<string>();
  for (const c of p.clips) {
    if (
      !c ||
      !c.id ||
      typeof c.id !== "string" ||
      ids.has(c.id) ||
      typeof c.name !== "string" ||
      !finite(c.durationMs, 1, 86400000) ||
      !Array.isArray(c.keys) ||
      !c.keys.length
    )
      fail();
    ids.add(c.id);
    let last = -1;
    for (const k of c.keys) {
      if (
        !k ||
        !finite(k.at, 0, 1) ||
        k.at <= last ||
        !k.values ||
        typeof k.values !== "object" ||
        Array.isArray(k.values) ||
        !Object.keys(k.values).length
      )
        fail();
      for (const [d, v] of Object.entries(k.values))
        if (!dofs.includes(d as Dof) || !finite(v, 0, 1)) fail();
      last = k.at;
    }
  }
  ids.clear();
  for (const i of p.items) {
    const c = p.clips.find((c) => c.id === i?.clipId);
    if (
      !i ||
      !c ||
      !clipTracks(c).includes(i.track) ||
      typeof i.id !== "string" ||
      !i.id ||
      ids.has(i.id) ||
      !finite(i.startMs, 0, 86400000) ||
      !finite(i.durationMs, 1, 86400000) ||
      !finite(i.fadeMs, 0, i.durationMs / 2) ||
      p.items.some((j) => j && overlaps(i, j))
    )
      fail();
    ids.add(i.id);
  }
  return p;
}
export const values = (g: Group, v: number[]) =>
  Object.fromEntries(groups[g].map((d, i) => [d, v[i]])) as Sparse;
export const browMacros: Record<string, number[]> = {
  自然: [0.5, 0.5, 0.5, 0.5],
  皱眉: [0.12, 0.68, 0.12, 0.68],
  惊讶: [1, 0.93, 1, 0.93],
  难过: [0.88, 0.18, 0.88, 0.18],
  左挑: [0.8, 1, 0.5, 0.5],
  右挑: [0.5, 0.5, 0.8, 1],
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
  const base = Object.fromEntries(
    Object.keys(target).map((d) => [d, rest[d as Dof]]),
  );
  return {
    id: uid(),
    name,
    durationMs,
    keys: beat
      ? [
          { at: 0, values: base },
          { at: 0.35, values: target },
          { at: 0.55, values: target },
          { at: 1, values: base },
        ]
      : [{ at: 0, values: target }],
  };
}
export function newProject(): Project {
  return {
    version: 1,
    name: "未命名工程",
    follow: false,
    audioPath: null,
    items: [],
    clips: [
      preset("向左看", { gaze_lr: 0 }),
      preset("向右看", { gaze_lr: 1 }),
      preset("抬头", { gaze_ud: 1 }),
      preset("双眼眨眼", values("lids", [0, 0, 0, 0]), 320, true),
      preset("左眼 Wink", { lid_tl: 0, lid_bl: 0 }, 420, true),
      preset("惊讶", values("brows", browMacros["惊讶"])),
      preset("皱眉", values("brows", browMacros["皱眉"])),
      preset("张嘴一拍", { jaw_open: 0.85 }, 650, true),
      preset(
        "大笑",
        { jaw_open: 0.9, ...mouth(mouthMacros["微笑"]) },
        1200,
        true,
      ),
      preset("撇嘴", mouth(mouthMacros["撇嘴"])),
      preset("抬舌", { tongue_ud: 0.95 }, 800, true),
    ],
  };
}
