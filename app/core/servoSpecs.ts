import profile from "./hardware_profile.json";
import type { Dof } from "./model";
import { lidBindDeg, modelInput, modelLimits } from "./modelTravel";

export interface ServoSpec {
  id: string;
  modelType: "SG90" | "MG90S" | "MG996R";
  parentFrame: "skull_static" | "jaw_group" | "eye_pitch_yoke";
  cadAxis: "+X" | "-X" | "+Z";
  axis: readonly [number, number, number];
  safeMin: number;
  safeMid: number;
  safeMax: number;
  maxDegPerSec: number;
  cadZeroValue: number;
  mechSpanDeg: number;
  mechSign: 1 | -1;
  hornPart: string;
  mountNote: string;
}

type Mount = readonly [
  modelType: ServoSpec["modelType"],
  parentFrame: ServoSpec["parentFrame"],
  cadAxis: ServoSpec["cadAxis"],
  hornPart: string,
  mountNote: string,
];

const axes: Record<ServoSpec["cadAxis"], ServoSpec["axis"]> = {
  "+X": [1, 0, 0],
  "-X": [-1, 0, 0],
  "+Z": [0, 1, 0],
};

// Planning speeds for a loaded head. These are tuning estimates, not measured
// shaft speeds. At 25 Hz they budget 8°, 9° and 5° per nominal frame.
const planningDegPerSec: Record<ServoSpec["modelType"], number> = {
  SG90: 200,
  MG90S: 225,
  MG996R: 125,
};

const mounts: Record<string, Mount> = {
  lid_tl: ["SG90", "skull_static", "+X", "4xTopLidHorn", "Left upper lid shaft faces left. Keep clear of the eye when closing."],
  lid_bl: ["SG90", "skull_static", "+X", "4xTopLidHorn", "Left lower lid shaft faces left. Keep clear of the upper lid when lifting."],
  lid_tr: ["SG90", "skull_static", "-X", "4xTopLidHorn", "Right upper lid shaft faces right. Keep clear of the eye when closing."],
  lid_br: ["SG90", "skull_static", "-X", "4xTopLidHorn", "Right lower lid shaft faces right. Keep clear of the upper lid when lifting."],
  gaze_ud: ["SG90", "skull_static", "-X", "VerticalHorn", "Tilt shaft faces right. Avoid binding the eye linkage at either limit."],
  gaze_lr: ["SG90", "eye_pitch_yoke", "+Z", "CentralServoHorn", "Pan shaft faces up. Keep clear of the sockets at both limits."],
  brow_l_head: ["MG90S", "skull_static", "-X", "Part 3", "Left inner brow shaft faces in. Avoid binding the linkage when lifting."],
  brow_r_head: ["MG90S", "skull_static", "+X", "Part 3", "Right inner brow shaft faces in. Avoid binding the linkage when lifting."],
  brow_l_tail: ["MG90S", "skull_static", "+X", "Part 3", "Left outer brow shaft faces out. Keep clear of the lid when lowering."],
  brow_r_tail: ["MG90S", "skull_static", "-X", "Part 3", "Right outer brow shaft faces out. Keep clear of the lid when lowering."],
  JL: ["MG996R", "skull_static", "+X", "MG996R v6 + Component1", "Left jaw shaft faces out. Match travel limits with the right motor."],
  JR: ["MG996R", "skull_static", "-X", "MG996R v6 + Component1", "Right jaw shaft faces out. Match travel limits with the left motor."],
  lip_ul: ["MG90S", "skull_static", "+X", "ULLLinkA", "Left upper lip shaft faces out. Keep clear of upper teeth when lowering."],
  lip_ur: ["MG90S", "skull_static", "-X", "Part 35", "Right upper lip shaft faces out. Keep clear of upper teeth when lowering."],
  lip_ll: ["MG90S", "jaw_group", "+X", "Part 27", "Left lower lip shaft faces out on the jaw. Keep clear of lower teeth when lifting."],
  lip_lr: ["MG90S", "jaw_group", "-X", "Part 38", "Right lower lip shaft faces out on the jaw. Keep clear of lower teeth when lifting."],
  cheek_ul: ["MG90S", "skull_static", "+X", "Part 31", "Upper left cheek shaft faces out. Keep clear of the cheekbone when retracting."],
  cheek_ur: ["MG90S", "skull_static", "-X", "Part 42", "Upper right cheek shaft faces out. Keep clear of the cheekbone when retracting."],
  cheek_ll: ["MG90S", "skull_static", "+X", "Part 32", "Lower left cheek shaft is fixed facing out. Keep clear of the jaw throughout travel."],
  cheek_lr: ["MG90S", "skull_static", "-X", "Part 43", "Lower right cheek shaft is fixed facing out. Keep clear of the jaw throughout travel."],
  tongue_ud: ["MG90S", "jaw_group", "-X", "Part 20", "Tongue shaft faces right on the jaw. Keep clear of upper teeth when lifting."],
};

export const servoSpecList: ServoSpec[] = profile.servos.map(({ id, dof, min, mid, max }) => {
  const [modelType, parentFrame, cadAxis, hornPart, mountNote] = mounts[id];
  const [lo, hi] = modelLimits[dof as Dof];
  const positive = id.startsWith("lid_b") || ["JL","JR","tongue_ud","gaze_lr"].includes(id);
  const sign = (positive ? 1 : -1) * (cadAxis === "-X" ? -1 : 1);
  return {
    id, modelType, parentFrame, cadAxis, axis: axes[cadAxis],
    safeMin: min, safeMid: mid, safeMax: max,
    cadZeroValue: modelInput(dof as Dof, id.startsWith("lid_") ? lidBindDeg : 0),
    mechSpanDeg: hi - lo, mechSign: sign > 0 ? 1 : -1,
    maxDegPerSec: planningDegPerSec[modelType],
    hornPart, mountNote,
  };
});

export const servoSpecs: Record<string, ServoSpec> = Object.fromEntries(
  servoSpecList.map((spec) => [spec.id, spec]),
);
