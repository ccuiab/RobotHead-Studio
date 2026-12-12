import {
  angle, commandedAngles, endpoint, expansionAngle, jog, onlineMask, servoAngleClamped,
  type BoardStatus, type Profile, type Servo,
} from "../shared/hardware";
import type { Pose } from "../shared/model";
import { safeJog } from "./servoLayout";

interface CalibrationState {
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

export function jogControl(s: Servo, state: CalibrationState) {
  const connected = !!state.port;
  const last = state.angles[endpoint(s)];
  const hasAngle = Number.isInteger(last) && last >= 0 && last <= 180;
  const degrees = connected ? (hasAngle ? last : undefined)
    : (hasAngle ? last : angle(s, state.pose[s.dof]));
  const expanded = state.wide && !(s.dof === "jaw_open" && state.jawLinked);
  const { boards, bench } = state.boardStatus;
  const online = onlineMask(boards);
  const boardsReady = bench ? online === 1 || online === 2 : online === 3;
  const blocked = state.busy || (connected && (degrees === undefined || state.emergency ||
    !state.confirmed || state.wiringChanged || !boards[s.board] || !boardsReady));
  return {
    connected, degrees, expanded, blocked, jawLinked: state.jawLinked,
    min: expanded ? 0 : s.min, max: expanded ? 180 : s.max,
  };
}
export type JogControl = ReturnType<typeof jogControl>;

// Both panels use this same gate, including while switching between servos.
export function calibrationJogger(
  send: (lines: string[]) => Promise<void>,
  preview: (angles: Record<string, number>) => void,
  now = () => performance.now(),
) {
  let pending = false, lastExpansionAck = -Infinity;
  return async (profile: Profile, servo: Servo, target: number, control: JogControl) => {
    if (control.blocked || !Number.isFinite(target)) return;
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
