import { servoMechDeltaRad } from "../shared/kinematics";
import {
  angle,
  endpoint,
  jog,
  normalized,
  servoAngleClamped,
  servoName,
  validCalibration,
  defaultAngle,
  naturalAnchor,
  withCurveKnot,
  validProfile,
  type Profile,
  type Servo,
} from "../shared/hardware";

export interface ShaftInfo {
  modelType?: string;
  cadAxis?: string;
  parentFrame?: string;
  mountNote?: string;
}

export const shortName = (s: Servo) =>
  s.id === "JL" ? "Left Jaw" : s.id === "JR" ? "Right Jaw" : servoName(s);

export const servoShaftDeltaRad = servoMechDeltaRad;

export function safeJog(profile: Profile, s: Servo, target: number, jawLinked = true) {
  const degrees = servoAngleClamped(s, target, false);
  const value = normalized(s, degrees);
  if (s.dof !== "jaw_open" || !jawLinked) return { value, command: jog(s, degrees) };
  const pair = profile.servos.filter((other) => other.dof === "jaw_open");
  const channels = pair.map((other) => other.ch + "=" + angle(other, value));
  return { value, command: "F," + s.board + ":" + channels.join(",") };
}

export type ServoPatch = Partial<
  Pick<Servo, "board" | "ch" | "reverse" | "min" | "mid" | "home" | "max">
>;
const servoFields = ["board", "ch", "reverse", "min", "home", "max"] as const;
function fieldValue(s: Servo, key: typeof servoFields[number]) {
  // At a natural stop the visible home is an alias, not a separate edit.
  return key === "home" ? (naturalAnchor(s) === "home" ? defaultAngle(s) : undefined) : s[key];
}

// Preserve incomplete draft values until validProfile checks the final stops.
export function patchServo(s: Servo, patch: ServoPatch): Servo {
  const next = { ...s, ...patch };
  if (patch.min === undefined && patch.home === undefined && patch.max === undefined &&
      (patch.reverse === undefined || s.home === undefined)) return next;
  const anchor = naturalAnchor(next);
  if (anchor === "home") next.home = patch.home ?? defaultAngle(next);
  else {
    if (patch.home !== undefined && patch[anchor] === undefined) next[anchor] = patch.home;
    next.home = next[anchor];
  }
  return withCurveKnot(next);
}

// Keep the table's order and pending fields when the dock saves against the applied profile.
export function rebaseCalibrationDraft(applied: Profile, table: Profile, saved: Profile): Profile {
  const conflict = "Conflicting edits. Apply or discard the draft first.";
  const merged = table.servos.map(row => {
    const before = applied.servos.find(s => s.id === row.id)!;
    const after = saved.servos.find(s => s.id === row.id)!;
    const pending = servoFields.filter(k => fieldValue(row, k) !== fieldValue(before, k));
    if (pending.some(k => fieldValue(after, k) !== fieldValue(before, k) &&
        fieldValue(after, k) !== fieldValue(row, k))) throw Error(conflict);
    const next = patchServo(after, Object.fromEntries(pending.map(k => [k, fieldValue(row, k)])));
    const limitsChanged = after.min !== before.min || after.mid !== before.mid || after.max !== before.max ||
      defaultAngle(after) !== defaultAngle(before);
    if (limitsChanged && !validCalibration(next)) throw Error(conflict);
    return next;
  });
  for (const [i, row] of merged.entries()) {
    if (endpoint(row) !== endpoint(table.servos[i]) &&
        merged.some(other => other.id !== row.id && endpoint(other) === endpoint(row))) throw Error(conflict);
  }
  return { ...table, servos: merged };
}
type Edit =
  | { profile: Profile; error?: never; conflict?: never }
  | { error: string; conflict?: Servo; profile?: never };

export function applyServoIdEdit(
  profile: Profile,
  servoId: string,
  patch: ServoPatch,
  swapOnConflict = false,
): Edit {
  const previous = profile.servos.find((s) => s.id === servoId);
  if (!previous) return { error: "Motor not found" };
  const edited = patchServo(previous, patch);
  const conflict = profile.servos.find(
    (s) => s.id !== servoId && s.board === edited.board && s.ch === edited.ch,
  );
  if (previous.dof === "jaw_open" && previous.board !== edited.board)
    return { error: "Move JL and JR to the same board in Motor Map." };
  if (conflict && !swapOnConflict)
    return { conflict, error: "Used by " + shortName(conflict) };

  const servos = profile.servos.map((s) => {
    if (s === previous) return edited;
    if (s === conflict) return { ...s, board: previous.board, ch: previous.ch };
    return s;
  });
  try {
    return { profile: validProfile({ ...profile, servos }) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export interface Anchor {
  id: string;
  x: number;
  y: number;
}
export interface Callout extends Anchor {
  width: number;
  height: number;
}

// Partition by screen X, then order each margin by Y. Equal projections keep
// stable slots, even for legacy mechanisms that share the same pivot.
export function layoutCallouts(
  anchors: Anchor[],
  width: number,
  height: number,
  maxWidth = 120,
): Callout[] {
  if (!anchors.length || width <= 0 || height <= 0) return [];
  const columns = Math.min(2, anchors.length);
  const rows = Math.ceil(anchors.length / columns);
  const cellHeight = height / rows;
  const cellWidth = width / columns;
  const boxWidth = Math.min(maxWidth, cellWidth * 0.97);
  const boxHeight = Math.min(26, cellHeight * 0.94);
  const ordered = [...anchors].sort(
    (a, b) => a.x - b.x || a.id.localeCompare(b.id),
  );
  const result: Callout[] = [];
  for (let c = 0; c < columns; c++) {
    const members = ordered.slice(
      Math.floor((c * ordered.length) / columns),
      Math.floor(((c + 1) * ordered.length) / columns),
    );
    members.sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
    const x = columns === 1 ? 0 : ((width - boxWidth) * c) / (columns - 1);
    members.forEach((anchor, row) => {
      const y = ((row + 0.5) * height) / members.length - boxHeight / 2;
      result.push({ id: anchor.id, x, y, width: boxWidth, height: boxHeight });
    });
  }
  return result;
}
