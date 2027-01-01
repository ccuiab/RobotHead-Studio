import factoryProfile from "./hardware_profile.json";
import { mirroredJawAngles, validCadAngles, type CadAngles } from "./modelCalibration";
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
  /** Optional model-only angles from the fixed CAD assembly zero. */
  cadAngles?: CadAngles;
}
export const calibrationFields = [
  ["min", "Min"],
  ["home", "Home"],
  ["max", "Max"],
] as const;
export type CalibrationTarget = typeof calibrationFields[number][0];
export function naturalAnchor(s: Servo): CalibrationTarget {
  const value = rest[s.dof];
  const position = s.reverse ? 1 - value : value;
  return position === 0 ? "min" : position === 1 ? "max" : "home";
}
export function defaultAngle(s: Servo) {
  if (s.home !== undefined) return s.home;
  const key = naturalAnchor(s);
  return key === "home" ? s.mid : s[key];
}
export function calibrationValue(s: Servo, key: CalibrationTarget) {
  return key === "home" ? defaultAngle(s) : s[key];
}
export function validCalibration(s: Servo) {
  const anchor = naturalAnchor(s);
  const home = defaultAngle(s);
  if (![s.min, home, s.max].every(a => Number.isInteger(a) && a >= 0 && a <= 180) || s.min >= s.max)
    return false;
  if (s.home === undefined && anchor !== "home")
    return Number.isInteger(s.mid) && s.min < s.mid && s.mid < s.max;
  if (anchor === "home") return s.min < home && home < s.max;
  if (anchor === "max") return s.min < home && home <= s.max;
  return s.min <= home && home < s.max;
}

// All interior natural poses are at 50%. For a natural stop there are
// only two anchors, so interpolate linearly even over odd-degree spans.
export function curveMid(s: Servo) {
  if (s.home === undefined) return s.mid;
  if (naturalAnchor(s) === "home") return s.home;
  const open = s.reverse ? s.min : s.max;
  return (s.home + open) / 2;
}
export function withCurveKnot(s: Servo): Servo {
  if (s.home === undefined) return s;
  const mid = Math.round(curveMid(s));
  return mid === s.mid ? s : { ...s, mid };
}

export interface Profile {
  version: 2;
  /** Older v2 files used the fully open endpoint for lid Home. */
  lidHome: 0.5;
  pwmUs: [500, 2500];
  addresses: [number, number];
  servos: Servo[];
}
type ProfileInput = Pick<Profile, "addresses" | "servos"> & {
  version?: unknown;
  lidHome?: unknown;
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
export const profileWarning = "Motion and Arduino export locked. In Hardware, review and apply the profile or restore v2 defaults.";
export const profileConfirmed = (status: ProfileStatus, needsReview: boolean) =>
  status === "ready" && !needsReview;

export type Boards = [boolean, boolean];
export interface BoardStatus {
  boards: Boards;
  bench: boolean;
}
export const boardWarning = "Board offline. Turn off servo V+ before checking the second PCA9685 A0 jumper (B1 default 0x41). Then run PING.";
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
      ? "Left Jaw JL"
      : "Right Jaw JR"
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
    throw Error("Invalid profile. Check addresses, channels and whole-degree angles (0–180°).");
  for (const s of p.servos)
    if (!validCadAngles(s)) throw Error(s.id + " has invalid 3D angles. Use whole degrees (0–359°), with jaw Home at the closed stop.");
  if (!mirroredJawAngles(p.servos.find(s => s.id === "JL")!, p.servos.find(s => s.id === "JR")!))
    throw Error("JL and JR must have mirrored 3D angles.");
  return p;
}
const isPair = (v: unknown, a: number, b: number) =>
  Array.isArray(v) && v.length === 2 && v[0] === a && v[1] === b;
export function validProfile(raw: unknown): Profile {
  const p = checkStructure(raw);
  if (p.version !== 2 || !isPair(p.pwmUs, 500, 2500))
    throw Error("A v2 profile with 500–2500 µs PWM is required.");
  if (p.lidHome !== 0.5) throw Error("Review the eyelid Home positions in Hardware.");
  if (p.addresses[0] === p.addresses[1]) throw Error("Boards must have different I²C addresses.");
  for (const s of p.servos)
    if (!validCalibration(s))
      throw Error(s.id + " has invalid limits. Recalibrate (" +
        (s.home === undefined ? "Min < legacy midpoint < Max" : naturalAnchor(s) === "home"
          ? "Min < Home < Max" : naturalAnchor(s) === "min" ? "Min ≤ Home < Max" : "Min < Home ≤ Max") + ").");
  const left = p.servos.find(s => s.id === "JL")!, right = p.servos.find(s => s.id === "JR")!;
  if (left.board !== right.board)
    throw Error("JL and JR must use the same board.");
  if (left.reverse === right.reverse)
    throw Error("Set Reverse on exactly one jaw motor (JL or JR). The opposed motors can fight and burn out.");
  if (conflicts(p).length) throw Error("Duplicate channel on the same board.");
  const servos = p.servos.map(withCurveKnot);
  const profile = p as Profile;
  return servos.every((s, i) => s === p.servos[i]) ? profile : { ...profile, servos };
}

// Preserve both measured stops and the old curve. An old Home alias can
// coincide with an endpoint, so the interior knot needs explicit review.
function reviewLids(old: ProfileInput): Servo[] {
  return old.servos.map(s => {
    if (!s.dof.startsWith("lid_") || s.home === undefined ||
        s.home !== (s.reverse ? s.min : s.max)) return s;
    const { home, ...curve } = s;
    return curve;
  });
}
const lidReview = "Eyelid Home is now independent of full opening. Check all four lid midpoints before applying. Original file unchanged.";
export function loadProfileData(raw: unknown): ProfileData {
  if ((raw as ProfileInput | null)?.version === 2 && (raw as ProfileInput).lidHome === undefined) {
    const old = checkStructure(raw);
    if (!isPair(old.pwmUs, 500, 2500)) throw Error("A v2 profile with 500–2500 µs PWM is required.");
    const profile = { ...old, lidHome: 0.5, servos: reviewLids(old) } as Profile;
    const warnings = [lidReview];
    try { return { profile: validProfile(profile), migratedFromLegacy: false, needsReview: true, warnings }; }
    catch (error) { warnings.push((error as Error).message); }
    return { profile, migratedFromLegacy: false, needsReview: true, warnings };
  }
  if ((raw as { version?: unknown } | null)?.version !== 1)
    return { profile: validProfile(raw), migratedFromLegacy: false, needsReview: false, warnings: [] };
  let old: ProfileInput;
  try {
    old = checkStructure(raw);
    if (old.pwmUs !== undefined && !isPair(old.pwmUs, 1000, 2000))
      throw Error("Unknown v1 PWM range.");
  } catch (error) {
    return {
      profile: defaults(), migratedFromLegacy: false, needsReview: true,
      warnings: ["Cannot safely convert v1 profile. " + (error as Error).message +
        " Showing v2 defaults for reference. Recalibrate for your wiring."],
    };
  }
  const convert = (deg: number) => Math.round(45 + deg / 2);
  let profile: Profile = {
    version: 2, lidHome: 0.5, pwmUs: [500, 2500], addresses: [...old.addresses],
    servos: reviewLids(old).map(s => ({
      ...s, min: convert(s.min), mid: convert(s.mid), max: convert(s.max),
      ...(s.home === undefined ? {} : { home: convert(s.home) }),
    })),
  };
  const warnings = ["Converted v1 (1000–2000 µs) to v2 (500–2500 µs) at equal pulse widths. Check each channel’s limits. Original profile unchanged."];
  warnings.push(lidReview);
  try { profile = validProfile(profile); }
  catch (error) { warnings.push("Recalibrate before applying. " + (error as Error).message); }
  return { profile, migratedFromLegacy: true, needsReview: true, warnings };
}
export function angle(s: Servo, value: number) {
  const v = clamp(value);
  if (naturalAnchor(s) !== "home" && s.home !== undefined) {
    const open = s.reverse ? s.min : s.max;
    return Math.round(s.home + (open - s.home) * v);
  }
  const x = clamp(s.reverse ? 1 - v : v);
  const mid = curveMid(s);
  return Math.round(
    x <= 0.5
      ? s.min + (mid - s.min) * x * 2
      : mid + (s.max - mid) * (x - 0.5) * 2,
  );
}
export function normalized(s: Servo, a: number) {
  if (naturalAnchor(s) !== "home" && s.home !== undefined) {
    const closed = s.home;
    const open = s.reverse ? s.min : s.max;
    if (!Number.isFinite(closed) || !Number.isFinite(open) ||
        (s.reverse ? !(open < closed) : !(closed < open))) return rest[s.dof];
    return clamp((a - closed) / (open - closed));
  }
  const mid = curveMid(s);
  // A partially edited draft has no unique inverse. Keep its preview at rest.
  if (!(s.min < mid && mid < s.max)) return rest[s.dof];
  const x = a <= mid
    ? (0.5 * (a - s.min)) / (mid - s.min)
    : 0.5 + (0.5 * (a - mid)) / (s.max - mid);
  return clamp(s.reverse ? 1 - x : x);
}
// Each integer command represents a half-degree interval on either side.
// Test a shared pose inside their intersection, including exact rounding ties.
export function alignedJaw(profile: Profile, angles: Record<string, number>) {
  const pair = profile.servos.filter(s => s.dof === "jaw_open");
  if (pair.length !== 2) return false;
  const [left, right] = pair;
  if (left.board !== right.board || left.ch === right.ch || left.reverse === right.reverse) return false;
  let lower = 0, upper = 1;
  for (const servo of pair) {
    const degrees = angles[endpoint(servo)];
    if (!Number.isInteger(degrees) || degrees < servo.min || degrees > servo.max) return false;
    const a = normalized(servo, degrees - 0.5);
    const b = normalized(servo, degrees + 0.5);
    lower = Math.max(lower, Math.min(a, b));
    upper = Math.min(upper, Math.max(a, b));
  }
  const pose = (lower + upper) / 2;
  return pair.every(s => angle(s, pose) === angles[endpoint(s)]);
}

// Full poses must never pull a motor back across a limit or catch up a
// disconnected jaw. Only compare acknowledged commands to the applied map.
export function frameInterlock(profile: Profile, angles: Record<string, number>) {
  for (const servo of profile.servos) {
    const value = angles[endpoint(servo)];
    if (!Number.isInteger(value)) return "Position unknown. Use Go Home.";
    if (value < servo.min || value > servo.max)
      return servoName(servo) + " outside limits. Jog back or use Go Home.";
  }
  return alignedJaw(profile, angles) ? "" : "Jaw not aligned. Check the linkage and align both sides in Hardware.";
}

export const servoAngleClamped = (s: Servo, a: number, allowWide: boolean) =>
  Math.round(allowWide ? clamp(a, 0, 180) : clamp(a, s.min, s.max));
export const expansionWarning = "Go Home and verify position before extending limits 1° at a time.";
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
