import factoryProfile from "./hardware_profile.json";
import { dofs, labels, clamp, type Pose, type Dof } from "./model";
export interface Servo {
  id: string;
  dof: Dof;
  board: number;
  ch: number;
  reverse: boolean;
  min: number;
  mid: number;
  max: number;
}
export interface Profile {
  version: 1;
  addresses: [number, number];
  servos: Servo[];
}
export function defaults(): Profile {
  return structuredClone(factoryProfile) as Profile;
}
export const servoName = (s: Servo) =>
  s.dof === "jaw_open"
    ? s.id === "JL"
      ? "左下颌 JL"
      : "右下颌 JR"
    : labels[s.dof];
export function conflicts(p: Profile) {
  return p.servos
    .filter((s) =>
      p.servos.some(
        (t) => t.id !== s.id && t.ch === s.ch && t.board === s.board,
      ),
    )
    .map((s) => s.id);
}
export function validProfile(raw: unknown): Profile {
  const p = raw as Profile;
  const num = (n: number, l: number, h: number) =>
    Number.isInteger(n) && n >= l && n <= h;
  if (
    !p ||
    p.version !== 1 ||
    !Array.isArray(p.addresses) ||
    p.addresses.length !== 2 ||
    new Set(p.addresses).size !== 2 ||
    !p.addresses.every((a) => num(a, 8, 119)) ||
    !Array.isArray(p.servos) ||
    p.servos.length !== 21 ||
    !defaults().servos.every((t) =>
      p.servos.some(
        (s) =>
          s &&
          s.id === t.id &&
          s.dof === t.dof &&
          dofs.includes(s.dof) &&
          num(s.board, 0, 1) &&
          num(s.ch, 0, 15) &&
          typeof s.reverse === "boolean" &&
          num(s.min, 0, 180) &&
          num(s.mid, s.min, 180) &&
          num(s.max, s.mid, 180),
      ),
    ) ||
    conflicts(p).length
  )
    throw Error("接线档案无效，请检查地址、通道占用和最小 ≤ 中位 ≤ 最大角度。");
  return p;
}
export function angle(s: Servo, value: number) {
  const x = clamp(s.reverse ? 1 - value : value);
  return Math.round(
    x <= 0.5
      ? s.min + (s.mid - s.min) * x * 2
      : s.mid + (s.max - s.mid) * (x - 0.5) * 2,
  );
}
export function normalized(s: Servo, a: number) {
  const x =
    a <= s.mid
      ? (0.5 * (a - s.min)) / (s.mid - s.min || 1)
      : 0.5 + (0.5 * (a - s.mid)) / (s.max - s.mid || 1);
  return clamp(s.reverse ? 1 - x : x);
}
export const jog = (s: Servo, a: number) =>
  "J," + [s.board, s.ch, Math.round(clamp(a, 0, 180))].join(",");
export function frames(p: Profile, pose: Pose) {
  return [0, 1].flatMap((b) => {
    const pairs = p.servos
      .filter((s) => s.board === b)
      .map((s) => s.ch + "=" + angle(s, pose[s.dof]));
    return pairs.length ? ["F," + b + ":" + pairs.join(",")] : [];
  });
}
export const addressCommand = (p: Profile) =>
  "ADDR," + p.addresses.map((a) => a.toString(16)).join(",");
