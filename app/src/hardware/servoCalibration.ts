import {
  angle, calibrationFields, calibrationValue, commandedAngles, defaultAngle, endpoint, expansionAngle, jog,
  naturalAnchor, alignedJaw, onlineMask, servoAngleClamped, validCalibration,
  type BoardStatus, type Profile, type Servo,
} from "../../core/hardware";
import type { Pose } from "../../core/model";
import { safeJog } from "./servoLayout";
import type { CalibrationTarget } from "./hardwareDraft";

function modelStops({ dof }: Servo) {
  if (dof === "jaw_open" || dof.startsWith("lid_")) return ["Closed", "Open"];
  if (dof === "gaze_lr") return ["Left", "Right"];
  return ["Down", "Up"];
}

export function calibrationAnchors(servo: Servo) {
  const natural = naturalAnchor(servo);
  const stops = modelStops(servo);
  if (servo.reverse) stops.reverse();
  return calibrationFields.filter(([key]) => key !== "home" || natural === "home").map(([key, label]) => {
    if (key === "home") return { key, label, pose: servo.dof.startsWith("gaze_") ? "Center" : "Neutral" };
    const stop = key === "min" ? stops[0] : stops[1];
    const pose = key === natural ? "Home · " + stop : stop;
    return { key, label, pose };
  });
}

export function calibrationPoseLabel(servo: Servo, target: CalibrationTarget): string {
  if (servo.dof === "jaw_open") {
    if (target === "home") return "Closed";
    return (target === "min") === servo.reverse ? "Open" : "Closed";
  }
  if (target === "home") return servo.dof.startsWith("gaze_") ? "Center" : "Neutral";
  const stops = modelStops(servo);
  if (servo.reverse) stops.reverse();
  return target === "min" ? stops[0] : stops[1];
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

const jawWarning = "Jaw positions unknown or misaligned. Check the linkage, align both sides safely and confirm each position.";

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
  const warning = linked && calibrationOnly ? "Disconnect the jaw linkage before selecting Single." :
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

// The only relative move available from Position is one degree from an ACK.
// The selected 3D reference and any unsaved stops never steer this command.
export function positionStep(control: JogControl, delta: -1 | 1) {
  const current = control.degrees;
  if (!control.connected || control.blocked || current === undefined || !Number.isInteger(current) ||
      (delta !== -1 && delta !== 1)) return;
  const next = current + delta;
  if (Math.min(current, next) < control.min || Math.max(current, next) > control.max) return;
  return next;
}

// Home is independently editable for every motor, including jaw motors.
export function calibrationStop(servo: Servo, target: CalibrationTarget, control: JogControl) {
  const natural = naturalAnchor(servo);
  const key = target;
  const value = calibrationValue(servo, key);
  const home = defaultAngle(servo);
  const lower = key === "min" ? 0
    : key === "home" ? (natural === "min" ? servo.min : servo.min + 1)
    : (natural === "max" ? home : home + 1);
  const upper = key === "max" ? 180
    : key === "home" ? (natural === "max" ? servo.max : servo.max - 1)
    : (natural === "min" ? home : home - 1);
  const current = control.degrees;
  const adopt = control.connected && !control.blocked && validCalibration(servo) &&
    current !== undefined && Number.isInteger(current) && current !== value &&
    current >= Math.max(lower, control.min) && current <= Math.min(upper, control.max) ? current : undefined;
  return { key, value, lower, upper, adopt };
}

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
    throw Error("The other jaw motor would jump. Check both calibrations, then jog the side with more travel.");
  return true;
}

// Cross-motor guard for ordinary homed motion. The locked CAL session has
// separate message IDs and pacing in SerialManager.
export function calibrationJogger(
  send: (lines: string[]) => Promise<void>,
  preview?: (angles: Record<string, number>) => void,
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
      preview?.(commandedAngles([command]));
    }
    return degrees;
  };
}
