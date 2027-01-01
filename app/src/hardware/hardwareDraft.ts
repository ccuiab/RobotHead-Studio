import { type CalibrationTarget, endpoint, mappingChanged, validAddress, validCalibration, validProfile, validRoute, type Profile, type Servo } from "../../core/hardware";
import { referenceInput } from "../../core/modelCalibration";
export type { CalibrationTarget } from "../../core/hardware";

export interface CalibrationReference {
  dof: Servo["dof"];
  target: CalibrationTarget;
  value: number;
}

export function calibrationReference(servo: Servo, target: CalibrationTarget): CalibrationReference {
  return { dof: servo.dof, target, value: referenceInput(servo, target) };
}

const ease = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, t)));

export function sweepReference(servo: Servo, elapsedMs: number): CalibrationReference {
  if (servo.dof === "jaw_open") {
    const openTarget: CalibrationTarget = servo.reverse ? "min" : "max";
    const t = ((elapsedMs % 1800) + 1800) % 1800;
    if (t < 550) return { dof: servo.dof, target: openTarget, value: ease(t / 550) };
    if (t < 900) return { dof: servo.dof, target: openTarget, value: 1 };
    if (t < 1450) return { dof: servo.dof, target: "home", value: 1 - ease((t - 900) / 550) };
    return { dof: servo.dof, target: "home", value: 0 };
  }
  const vMin = referenceInput(servo, "min");
  const vHome = referenceInput(servo, "home");
  const vMax = referenceInput(servo, "max");
  const lerp = (a: number, b: number, u: number) => a + (b - a) * ease(u);
  const t = ((elapsedMs % 2800) + 2800) % 2800;
  if (t < 450) return { dof: servo.dof, target: "min", value: lerp(vHome, vMin, t / 450) };
  if (t < 750) return { dof: servo.dof, target: "min", value: vMin };
  if (t < 1200) return { dof: servo.dof, target: "home", value: lerp(vMin, vHome, (t - 750) / 450) };
  if (t < 1400) return { dof: servo.dof, target: "home", value: vHome };
  if (t < 1850) return { dof: servo.dof, target: "max", value: lerp(vHome, vMax, (t - 1400) / 450) };
  if (t < 2150) return { dof: servo.dof, target: "max", value: vMax };
  if (t < 2600) return { dof: servo.dof, target: "home", value: lerp(vMax, vHome, (t - 2150) / 450) };
  return { dof: servo.dof, target: "home", value: vHome };
}

export function motorDraftErrors(draft: Profile, applied: Profile, conflictIds: ReadonlySet<string>) {
  const errors = new Map<string, string>();
  function add(id: string, error: string) {
    const previous = errors.get(id);
    errors.set(id, previous ? previous + ". " + error : error);
  }
  for (const servo of draft.servos) {
    if (conflictIds.has(servo.id)) add(servo.id, `B${servo.board} CH${servo.ch} in use`);
    if (!validRoute(servo)) add(servo.id, "Invalid board or CH");
    if (!validCalibration(servo)) add(servo.id, "Check Min, Home and Max");
  }
  const left = draft.servos.find(s => s.id === "JL");
  const right = draft.servos.find(s => s.id === "JR");
  if (left && right) {
    const pair = [left, right];
    const check = (field: "board" | "reverse", message: string) => {
      const changed = pair.filter(s => s[field] !== applied.servos.find(a => a.id === s.id)?.[field]);
      for (const s of changed.length ? changed : pair) add(s.id, message);
    };
    if (left.board !== right.board) check("board", "Use one board for both jaw motors");
    if (left.reverse === right.reverse) check("reverse", "Reverse one jaw motor");
  }
  return errors;
}

// A recorded stop can temporarily cross the previous default. Preview valid
// rows, but keep the complete applied calibration for each unfinished row.
// Neither this fallback nor the route projection may be persisted.
export function validateDraft(draft: Profile, profile: Profile, connected: boolean) {
  let invalid = "", valid: Profile;
  try {
    valid = validProfile(draft);
  } catch (error) {
    invalid = (error as Error).message;
    if (mappingChanged(profile, draft)) return { preview: profile, invalid, blocked: true };
    try {
      valid = validProfile({ ...draft, servos: draft.servos.map(row => validCalibration(row)
        ? row : profile.servos.find(s => s.id === row.id)!) });
    } catch {
      return { preview: profile, invalid, blocked: true };
    }
  }
  if (!mappingChanged(profile, valid)) return { preview: valid, invalid, blocked: false };
  if (connected) return { preview: profile, invalid, blocked: true };
  // Keep each offline command associated with its motor while swapping routes.
  const preview = { ...profile, servos: profile.servos.map(({ id, board, ch }) =>
    ({ ...valid.servos.find(s => s.id === id)!, board, ch })) };
  return { preview, invalid, blocked: false };
}

export function parseAddress(value: string): number {
  const hex = value.trim();
  if (!/^(?:0x)?[a-f\d]{1,2}$/i.test(hex)) return NaN;
  const address = parseInt(hex, 16);
  return validAddress(address) ? address : NaN;
}

// Move the one displaced motor into the selected motor's previous free slot.
// Keep other draft fields intact while the user completes and validates the profile.
export function swapRoute(before: Profile, draft: Profile, id: string): Profile | null {
  const previous = before.servos.find(servo => servo.id === id);
  const selected = draft.servos.find(servo => servo.id === id);
  if (!previous || !selected || !validRoute(previous) || !validRoute(selected) ||
      endpoint(previous) === endpoint(selected)) return null;
  const target = draft.servos.filter(servo => endpoint(servo) === endpoint(selected));
  if (target.length !== 2 || draft.servos.some(servo => endpoint(servo) === endpoint(previous))) return null;
  const displaced = target.find(servo => servo.id !== selected.id)!;
  const result = {
    ...draft,
    servos: draft.servos.map(servo =>
      servo === displaced ? { ...servo, board: previous.board, ch: previous.ch } : servo),
  };
  if (selected.dof === "jaw_open" || displaced.dof === "jaw_open") {
    const left = result.servos.find(s => s.id === "JL");
    const right = result.servos.find(s => s.id === "JR");
    if (!left || !right || left.board !== right.board) return null;
  }
  return result;
}
