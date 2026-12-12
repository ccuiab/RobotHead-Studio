import factoryProfile from "./hardware_profile.json";
import { dofs, labels, rest, clamp, type Pose, type Dof } from "./model";
export interface Servo {
  id: string;
  dof: Dof;
  board: number;
  ch: number;
  reverse: boolean;
  min: number;
  /** Legacy 50% knot. Once home is recorded this is only a derived v2 compatibility value. */
  mid: number;
  home?: number;
  max: number;
}
export const calibrationFields = [
  ["min", "最小"],
  ["home", "默认位"],
  ["max", "最大"],
] as const;
export function naturalAnchor(s: Servo): "min" | "home" | "max" {
  const value = rest[s.dof];
  const position = s.reverse ? 1 - value : value;
  return position === 0 ? "min" : position === 1 ? "max" : "home";
}
export function defaultAngle(s: Servo) {
  const key = naturalAnchor(s);
  return key === "home" ? (s.home === undefined ? s.mid : s.home) : s[key];
}
export function calibrationValue(s: Servo, key: typeof calibrationFields[number][0]) {
  return key === "home" ? defaultAngle(s) : s[key];
}
export function validCalibration(s: Servo) {
  const anchor = naturalAnchor(s);
  const home = s.home === undefined ? s.mid : s.home;
  if (![s.min, home, s.max].every(a => Number.isInteger(a) && a >= 0 && a <= 180) || s.min >= s.max)
    return false;
  if (s.home === undefined || anchor === "home") return s.min < home && home < s.max;
  return home === s[anchor];
}

// All interior natural poses are at 50%. For a natural stop there are
// only two anchors, so interpolate linearly even over odd-degree spans.
export function curveMid(s: Servo) {
  if (s.home === undefined) return s.mid;
  return naturalAnchor(s) === "home" ? s.home : (s.min + s.max) / 2;
}
export function withCurveKnot(s: Servo): Servo {
  if (s.home === undefined) return s;
  const mid = Math.round(curveMid(s));
  return mid === s.mid ? s : { ...s, mid };
}

export interface Profile {
  version: 2;
  pwmUs: [500, 2500];
  addresses: [number, number];
  servos: Servo[];
}
type ProfileInput = Pick<Profile, "addresses" | "servos"> & {
  version?: unknown;
  pwmUs?: unknown;
};
export function defaults(): Profile {
  return structuredClone(factoryProfile) as Profile;
}
export interface ProfileData {
  profile: Profile;
  migratedFromLegacy: boolean;
  needsReview: boolean;
  warnings: string[];
}
export type ProfileStatus = "loading" | "ready" | "error";
export const profileWarning = "请先在硬件配置中核对并点击「应用配置」，或选择「恢复出厂默认 v2 档案」。确认前已锁定实体运动和 Arduino 导出。";
export const profileConfirmed = (status: ProfileStatus, needsReview: boolean) =>
  status === "ready" && !needsReview;

export type Boards = [boolean, boolean];
export interface BoardStatus {
  boards: Boards;
  bench: boolean;
}
export const boardWarning = "驱动板未就绪。请先关闭舵机 V+ 电源，核对第二块 PCA9685 的 A0 地址跳线（出厂 B1 = 0x41），再用 PING 检查。";
export const onlineMask = (boards: Boards) => Number(boards[0]) | (Number(boards[1]) << 1);
export function motionMask({ boards, bench }: BoardStatus, required = 3) {
  const online = onlineMask(boards) & required;
  if (bench ? online === 1 || online === 2 : online === required) return online;
  throw Error(boardWarning);
}
export const endpoint = (s: Servo) => s.board + ":" + s.ch;
export const validAddress = (address: number) =>
  Number.isInteger(address) && address >= 0x08 && address <= 0x77;
export const validRoute = ({ board, ch }: Pick<Servo, "board" | "ch">) =>
  (board === 0 || board === 1) && Number.isInteger(ch) && ch >= 0 && ch <= 15;
export function mappingChanged(a: Profile, b: Profile) {
  return addressCommand(a) !== addressCommand(b) || a.servos.some(s => {
    const next = b.servos.find(t => t.id === s.id)!;
    return endpoint(s) !== endpoint(next) || s.reverse !== next.reverse;
  });
}
export const servoName = (s: Servo) =>
  s.dof === "jaw_open"
    ? s.id === "JL"
      ? "左下颌 JL"
      : "右下颌 JR"
    : labels[s.dof];
export function conflicts(p: Pick<Profile, "servos">) {
  return p.servos
    .filter((s) =>
      p.servos.some(
        (t) => t.id !== s.id && t.ch === s.ch && t.board === s.board,
      ),
    )
    .map((s) => s.id);
}
function checkStructure(raw: unknown) {
  const p = raw as ProfileInput;
  const num = (n: number, l: number, h: number) =>
    Number.isInteger(n) && n >= l && n <= h;
  if (
    !p ||
    !Array.isArray(p.addresses) ||
    p.addresses.length !== 2 ||
    !validAddress(p.addresses[0]) ||
    !validAddress(p.addresses[1]) ||
    !Array.isArray(p.servos) ||
    p.servos.length !== 21 ||
    !factoryProfile.servos.every((t) =>
      p.servos.some(
        (s) =>
          s &&
          s.id === t.id &&
          s.dof === t.dof &&
          dofs.includes(s.dof) &&
          validRoute(s) &&
          typeof s.reverse === "boolean" &&
          num(s.min, 0, 180) &&
          num(s.mid, 0, 180) &&
          (s.home === undefined || num(s.home, 0, 180)) &&
          num(s.max, 0, 180),
      ),
    )
  )
    throw Error("接线档案无效，请检查地址、通道和角度（0–180° 整数）。");
  return p;
}
const isPair = (v: unknown, a: number, b: number) =>
  Array.isArray(v) && v.length === 2 && v[0] === a && v[1] === b;
export function validProfile(raw: unknown): Profile {
  const p = checkStructure(raw);
  if (p.version !== 2 || !isPair(p.pwmUs, 500, 2500))
    throw Error("需要 v2 接线档案，PWM 脉宽必须为 500–2500 µs。");
  if (p.addresses[0] === p.addresses[1]) throw Error("两块驱动板的 I²C 地址必须不同。");
  for (const s of p.servos)
    if (!validCalibration(s))
      throw Error(s.id + " 行程无效，请重新标定（" +
        (s.home === undefined ? "最小 < 旧中点 < 最大" : naturalAnchor(s) === "home"
          ? "最小 < 默认位 < 最大" : naturalAnchor(s) === "min" ? "默认位 = 最小 < 最大" : "最小 < 最大 = 默认位") + "）。");
  const left = p.servos.find(s => s.id === "JL")!, right = p.servos.find(s => s.id === "JR")!;
  if (left.board !== right.board)
    throw Error("左右下颌 JL 和 JR 必须连接到同一块驱动板。");
  if (left.reverse === right.reverse)
    throw Error("双下颌舵机刚性对置安装，JL 与 JR 的方向反转设置必须相反，防止互顶烧毁");
  if (conflicts(p).length) throw Error("接线档案中存在重复占用的通道。");
  const servos = p.servos.map(withCurveKnot);
  const profile = p as Profile;
  return servos.every((s, i) => s === p.servos[i]) ? profile : { ...profile, servos };
}
export function loadProfileData(raw: unknown): ProfileData {
  if ((raw as { version?: unknown } | null)?.version !== 1)
    return { profile: validProfile(raw), migratedFromLegacy: false, needsReview: false, warnings: [] };
  let old: ProfileInput;
  try {
    old = checkStructure(raw);
    if (old.pwmUs !== undefined && !isPair(old.pwmUs, 1000, 2000))
      throw Error("v1 档案的 PWM 范围不明确。");
  } catch (error) {
    return {
      profile: defaults(), migratedFromLegacy: false, needsReview: true,
      warnings: ["v1 档案无法安全换算。" + (error as Error).message +
        " 当前显示出厂 v2 参考值，请按实体接线重新标定。"],
    };
  }
  const convert = (deg: number) => Math.round(45 + deg / 2);
  let profile: Profile = {
    version: 2, pwmUs: [500, 2500], addresses: [...old.addresses],
    servos: old.servos.map(s => ({
      ...s, min: convert(s.min), mid: convert(s.mid), max: convert(s.max),
      ...(s.home === undefined ? {} : { home: convert(s.home) }),
    })),
  };
  const warnings = ["已按等脉宽将 v1（1000–2000 µs）换算为 v2（500–2500 µs），请核对各通道行程。原档案尚未写入。"];
  try { profile = validProfile(profile); }
  catch (error) { warnings.push("请重新标定后应用。" + (error as Error).message); }
  return { profile, migratedFromLegacy: true, needsReview: true, warnings };
}
export function angle(s: Servo, value: number) {
  const x = clamp(s.reverse ? 1 - value : value);
  const mid = curveMid(s);
  return Math.round(
    x <= 0.5
      ? s.min + (mid - s.min) * x * 2
      : mid + (s.max - mid) * (x - 0.5) * 2,
  );
}
export function normalized(s: Servo, a: number) {
  const mid = curveMid(s);
  // A partially edited draft has no unique inverse. Keep its preview at rest.
  if (!(s.min < mid && mid < s.max)) return rest[s.dof];
  const x = a <= mid
    ? (0.5 * (a - s.min)) / (mid - s.min)
    : 0.5 + (0.5 * (a - mid)) / (s.max - mid);
  return clamp(s.reverse ? 1 - x : x);
}
export const servoAngleClamped = (s: Servo, a: number, allowWide: boolean) =>
  Math.round(allowWide ? clamp(a, 0, 180) : clamp(a, s.min, s.max));
export const expansionWarning = "请先归位确认当前位置后再逐度扩程";
export function expansionAngle(last: number | undefined, target: number) {
  if (last === undefined) throw Error(expansionWarning);
  return last + Math.sign(clamp(Math.round(target), 0, 180) - last);
}
export const jog = (s: Servo, a: number) =>
  "J," + [s.board, s.ch, Math.round(clamp(a, 0, 180))].join(",");
function boardFrames(p: Profile, degrees: (s: Servo) => number, command: "F" | "H", mask: number) {
  return [0, 1].flatMap((b) => {
    if (!(mask & (1 << b))) return [];
    const pairs = p.servos
      .filter((s) => s.board === b)
      .map((s) => s.ch + "=" + degrees(s));
    return pairs.length ? [command + "," + b + ":" + pairs.join(",")] : [];
  });
}
const requiredMask = (p: Profile) => p.servos.reduce((mask, s) => mask | (1 << s.board), 0);
const fullHead: BoardStatus = { boards: [true, true], bench: false };
export const frames = (p: Profile, pose: Pose, status = fullHead) =>
  boardFrames(p, s => angle(s, pose[s.dof]), "F", motionMask(status, requiredMask(p)));
export const homeFrames = (p: Profile, pose: Pose, mask = requiredMask(p)) => boardFrames(p, s => angle(s, pose[s.dof]), "H", mask);
export function homeSequence(p: Profile, pose: Pose, status: BoardStatus) {
  const mask = motionMask(status, requiredMask(p));
  return ["HOME," + mask, ...homeFrames(p, pose, mask), "RESUME"];
}
export function defaultHomeSequence(p: Profile, status: BoardStatus) {
  return homeSequence(validProfile(p), rest, status);
}
// Decode only completed writes, including sparse jaw frames from the viewport.
export function commandedAngles(lines: string[]): Record<string, number> {
  const values: Record<string, number> = {};
  for (const line of lines) {
    if (line.startsWith("J,")) {
      const [, b, ch, a] = line.split(",");
      values[b + ":" + Number(ch)] = Number(a);
    } else if (/^[HF],/.test(line)) {
      const [board, pairs] = line.slice(2).split(":");
      for (const pair of pairs.split(",")) {
        const [ch, a] = pair.split("=");
        values[board + ":" + Number(ch)] = Number(a);
      }
    }
  }
  return values;
}
export const addressCommand = (p: Profile) =>
  "ADDR," + p.addresses.map((a) => a.toString(16)).join(",");
