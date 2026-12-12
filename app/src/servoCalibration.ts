import {
  angle, calibrationFields, commandedAngles, endpoint, expansionAngle, jog,
  naturalAnchor, normalized, onlineMask, servoAngleClamped,
  type BoardStatus, type Profile, type Servo,
} from "../shared/hardware";
import type { Pose } from "../shared/model";
import { safeJog } from "./servoLayout";

function modelStops({ dof }: Servo) {
  if (dof === "jaw_open") return ["闭嘴", "张嘴"];
  if (dof.startsWith("lid_")) return ["闭眼", "睁眼"];
  if (dof === "gaze_lr") return ["向左", "向右"];
  if (dof === "gaze_ud") return ["向下", "向上"];
  return ["下压", "上抬"];
}

export function calibrationAnchors(servo: Servo) {
  const natural = naturalAnchor(servo);
  const stops = modelStops(servo);
  if (servo.reverse) stops.reverse();
  return calibrationFields.filter(([key]) => key !== "home" || natural === "home").map(([key, label]) => {
    if (key === "home") return { key, label, pose: servo.dof.startsWith("gaze_") ? "平视" : "自然" };
    const stop = key === "min" ? stops[0] : stops[1];
    const pose = key === natural ? "默认·" + stop : stop;
    return { key, label, pose };
  });
}

interface CalibrationState {
  profile?: Profile;
  // Granted separately from full-head motion by the current serial session.
  calibrationReady?: boolean;
  port: string;
  confirmed: boolean;
  emergency: boolean;
  boardStatus: BoardStatus;
  angles: Record<string, number>;
  pose: Pose;
  wide: boolean;
  jawLinked: boolean;
  busy: boolean;
  wiringChanged: boolean;
}

const jawWarning = "下颌双侧指令未知或未对齐，请先检查机构，安全对齐并重新确认两侧位置。";

// Each integer command represents a half-degree interval on either side.
// Test a shared pose inside their intersection, including exact rounding ties.
function alignedJaw(profile: Profile, angles: Record<string, number>) {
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

export function jogControl(s: Servo, state: CalibrationState) {
  const connected = !!state.port;
  const last = state.angles[endpoint(s)];
  const hasAngle = Number.isInteger(last) && last >= 0 && last <= 180;
  const degrees = connected ? (hasAngle ? last : undefined)
    : (hasAngle ? last : angle(s, state.pose[s.dof]));
  const expanded = state.wide && !(s.dof === "jaw_open" && state.jawLinked);
  const { boards } = state.boardStatus;
  const bench = "bench" in state.boardStatus && state.boardStatus.bench;
  const online = onlineMask(boards);
  const boardsReady = bench ? online === 1 || online === 2 : online === 3;
  const linked = connected && s.dof === "jaw_open" && state.jawLinked;
  const calibrationOnly = connected && state.emergency && state.calibrationReady === true &&
    online === 3 && !bench && state.confirmed && !state.wiringChanged && !!state.profile;
  const warning = linked && calibrationOnly ? "请解除机械联接后选择单独调试" :
    linked && state.profile && !alignedJaw(state.profile, state.angles) ? jawWarning : "";
  const blocked = !!warning || state.busy || (connected && (degrees === undefined ||
    (state.emergency && !calibrationOnly) ||
    !state.confirmed || state.wiringChanged || !boards[s.board] || !boardsReady));
  return {
    connected, degrees, expanded, blocked, jawLinked: state.jawLinked,
    ...(state.calibrationReady !== undefined && {
      calibrationOnly,
      canPosition: calibrationOnly && !linked && !state.busy && degrees === undefined,
    }),
    ...(linked && {
      jawWarning: warning,
      jawState: { id: s.id, profile: state.profile, angles: state.angles },
    }),
    min: expanded ? 0 : s.min, max: expanded ? 180 : s.max,
  };
}
export type JogControl = ReturnType<typeof jogControl>;

function checkJawCommand(profile: Profile, servo: Servo, control: JogControl, command: string) {
  const previous = control.jawState;
  const route = endpoint(servo);
  const targets = commandedAngles([command]);
  if (!previous || previous.id !== servo.id || (previous.profile && previous.profile !== profile) ||
      previous.angles[route] !== control.degrees || !alignedJaw(profile, previous.angles) ||
      !alignedJaw(profile, targets)) throw Error(jawWarning);

  const delta = targets[route] - previous.angles[route];
  if (!delta) return false;
  // A narrow calibration on the selected side can amplify even an aligned step.
  // Allow one degree of rounding, but never silently catch up a distant partner.
  const partner = Object.keys(targets).find(key => key !== route)!;
  const otherDelta = targets[partner] - previous.angles[partner];
  if (delta * otherDelta > 0 || Math.abs(otherDelta) > Math.abs(delta) + 1)
    throw Error("下颌另一侧将跨步过大，请检查双侧标定并改选行程较大的一侧点动。");
  return true;
}

// Both panels use this same gate, including while switching between servos.
export function calibrationJogger(
  send: (lines: string[]) => Promise<void>,
  preview: (angles: Record<string, number>) => void,
  now = () => performance.now(),
) {
  let pending = false, lastExpansionAck = -Infinity;
  return async (profile: Profile, servo: Servo, target: number, control: JogControl) => {
    // The parent sends single-channel commands through the dedicated CAL IPC.
    if (control.calibrationOnly || control.blocked || !Number.isFinite(target)) return;
    const applied = profile.servos.find(s => s.id === servo.id);
    if (!applied || endpoint(applied) !== endpoint(servo) || applied.reverse !== servo.reverse) return;
    const last = control.degrees;
    if (control.connected && (pending || last === undefined)) return;
    let degrees = servoAngleClamped(applied, target, control.expanded);
    if (control.connected && last !== undefined) {
      if (control.expanded) {
        if (now() - lastExpansionAck < 80) return;
        degrees = expansionAngle(last, degrees);
        if (degrees === last) return;
      // After expansion, keep ordinary jogging from snapping back across the limit.
      } else if (last < applied.min || last > applied.max) return;
    }
    const command = control.expanded ? jog(applied, degrees)
      : safeJog(profile, applied, degrees, control.jawLinked).command;
    if (control.connected) {
      if (applied.dof === "jaw_open" && control.jawLinked &&
          !checkJawCommand(profile, applied, control, command)) return;
      pending = true;
      try {
        await send([command]);
        if (control.expanded) lastExpansionAck = now();
      } finally { pending = false; }
    } else {
      preview(commandedAngles([command]));
    }
  };
}
