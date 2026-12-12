import type { CalibrationTarget, Profile, Servo } from "./hardware";
import { homeInput, modelDegrees } from "./modelTravel";
import { servoSpecs } from "./servoSpecs";

// Stored in slider order (0, Home, 1). The physical Min/Max captions swap
// with Reverse, while CAD zero and positive rotation never move.
export type CadAngles = [number, number, number];
export const wrapDegrees = (degrees: number) => ((degrees % 360) + 360) % 360;
// Break a half-turn tie in the direction of increasing slider travel.
function nearest(delta: number, direction: number) {
  const turn = wrapDegrees(delta + 180) - 180;
  return turn === -180 ? 180 * direction : turn;
}
function index(s: Servo, key: CalibrationTarget) {
  return key === "home" ? 1 : (key === "max") !== s.reverse ? 2 : 0;
}
export function referenceInput(s: Servo, key: CalibrationTarget) {
  return key === "home" ? homeInput(s.dof) : index(s, key) / 2;
}

function standard(s: Servo, x: number, spec = servoSpecs[s.id]) {
  return (modelDegrees(s.dof, x) - modelDegrees(s.dof, spec.cadZeroValue)) * spec.mechSign;
}
function standardCadAngles(s: Servo): CadAngles {
  const at = (x: number) => wrapDegrees(Math.round(standard(s, x)));
  return [at(0), at(homeInput(s.dof)), at(1)];
}
export const cadAngles = (s: Servo) => s.cadAngles ?? standardCadAngles(s);
export function cadAngle(s: Servo, key: CalibrationTarget, factory = false) {
  return (factory ? standardCadAngles(s) : cadAngles(s))[index(s, key)];
}
export function validCadAngles(s: Servo) {
  const a = s.cadAngles;
  return a === undefined || (Array.isArray(a) && a.length === 3 &&
    [a[0], a[1], a[2]].every(v => Number.isInteger(v) && v >= 0 && v < 360) &&
    (s.dof !== "jaw_open" || a[0] === a[1]));
}
export function mirroredJawAngles(left: Servo, right: Servo) {
  const b = cadAngles(right);
  return cadAngles(left).every((v, i) => wrapDegrees(v + b[i]) === 0);
}
export function editCadAngle(profile: Profile, id: string, key: CalibrationTarget, degrees: number): Profile {
  const servo = profile.servos.find(s => s.id === id);
  if (!servo || !Number.isInteger(degrees)) throw Error("Invalid 3D angle.");
  const i = index(servo, key);
  return { ...profile, servos: profile.servos.map(s => {
    if (s.dof !== servo.dof) return s;
    const factory = standardCadAngles(s);
    const values: CadAngles = [...(s.cadAngles ?? factory)];
    values[i] = wrapDegrees(s.id === id ? degrees : -degrees);
    // Both jaw discs drive the same body. Home is its closed endpoint.
    if (s.dof === "jaw_open" && i !== 2) values[0] = values[1] = values[i];
    if (values.every((v, n) => v === factory[n])) {
      const { cadAngles, ...original } = s;
      return original;
    }
    return { ...s, cadAngles: values };
  }) };
}

// Lift each endpoint to the nearest turn around Home before interpolating.
// The bind frame stays fixed even if the calibrated Home moves through zero.
export function shaftDegrees(s: Servo, value: number, spec = servoSpecs[s.id]) {
  if (!s.cadAngles) return standard(s, value, spec);
  const [low, home, high] = s.cadAngles;
  const center = standard(s, homeInput(s.dof), spec);
  const origin = center + nearest(home - center, spec.mechSign);
  const x = Math.max(0, Math.min(1, value));
  const rise = nearest(high - home, spec.mechSign);
  if (s.dof === "jaw_open") return origin + x * rise;
  return origin + (x < 0.5 ? (1 - x * 2) * nearest(low - home, -spec.mechSign) : (x * 2 - 1) * rise);
}

// Convert the actual shaft rotation back into the coordinates of the CAD
// contact table (closed seam for eyelids, neutral for all other axes).
export function crankDegrees(s: Servo, value: number) {
  if (!s.cadAngles) return modelDegrees(s.dof, value);
  const spec = servoSpecs[s.id];
  return modelDegrees(s.dof, spec.cadZeroValue) + shaftDegrees(s, value, spec) * spec.mechSign;
}
