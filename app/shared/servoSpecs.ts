import profile from "./hardware_profile.json";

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

// Conservative 5 V loaded limits, about 75–80% of TowerPro's 4.8 V no-load speeds.
const loadedMaxDegPerSec: Record<ServoSpec["modelType"], number> = {
  SG90: 400,
  MG90S: 450,
  MG996R: 250,
};

const mounts: Record<string, Mount> = {
  lid_tl: ["SG90", "skull_static", "+X", "4xTopLidHorn", "左上眼睑轴朝左，闭合端避开眼球。"],
  lid_bl: ["SG90", "skull_static", "+X", "4xTopLidHorn", "左下眼睑轴朝左，抬升端避开上睑。"],
  lid_tr: ["SG90", "skull_static", "-X", "4xTopLidHorn", "右上眼睑轴朝右，闭合端避开眼球。"],
  lid_br: ["SG90", "skull_static", "-X", "4xTopLidHorn", "右下眼睑轴朝右，抬升端避开上睑。"],
  gaze_ud: ["SG90", "skull_static", "-X", "VerticalHorn", "俯仰轴朝右，行程两端避免眼球连杆顶死。"],
  gaze_lr: ["SG90", "eye_pitch_yoke", "+Z", "CentralServoHorn", "水平扫视轴朝上，左右端避开眼眶。"],
  brow_l_head: ["MG90S", "skull_static", "-X", "Part 3", "左眉头轴朝内，抬眉端避免连杆顶死。"],
  brow_r_head: ["MG90S", "skull_static", "+X", "Part 3", "右眉头轴朝内，抬眉端避免连杆顶死。"],
  brow_l_tail: ["MG90S", "skull_static", "+X", "Part 3", "左眉尾轴朝外，下降端避开眼睑。"],
  brow_r_tail: ["MG90S", "skull_static", "-X", "Part 3", "右眉尾轴朝外，下降端避开眼睑。"],
  JL: ["MG996R", "skull_static", "+X", "MG996R v6 + Component1", "左下颌轴朝外，开合端与右轴配合限位。"],
  JR: ["MG996R", "skull_static", "-X", "MG996R v6 + Component1", "右下颌轴朝外，开合端与左轴配合限位。"],
  lip_ul: ["MG90S", "skull_static", "+X", "ULLLinkA", "左上唇轴朝外，下降端避开上齿。"],
  lip_ur: ["MG90S", "skull_static", "-X", "Part 35", "右上唇轴朝外，下降端避开上齿。"],
  lip_ll: ["MG90S", "jaw_group", "+X", "Part 27", "左下唇轴随下颌朝外，抬升端避开下齿。"],
  lip_lr: ["MG90S", "jaw_group", "-X", "Part 38", "右下唇轴随下颌朝外，抬升端避开下齿。"],
  cheek_ul: ["MG90S", "skull_static", "+X", "Part 31", "左上嘴角轴朝外，回收端避开颊骨。"],
  cheek_ur: ["MG90S", "skull_static", "-X", "Part 42", "右上嘴角轴朝外，回收端避开颊骨。"],
  cheek_ll: ["MG90S", "skull_static", "+X", "Part 32", "左下嘴角轴固定朝外，摆动端避开下颌。"],
  cheek_lr: ["MG90S", "skull_static", "-X", "Part 43", "右下嘴角轴固定朝外，摆动端避开下颌。"],
  tongue_ud: ["MG90S", "jaw_group", "-X", "Part 20", "舌轴随下颌朝右，抬舌端避开上齿。"],
};

export const servoSpecList: ServoSpec[] = profile.servos.map(({ id, min, mid, max, reverse }) => {
  const [modelType, parentFrame, cadAxis, hornPart, mountNote] = mounts[id];
  const family = id.split("_")[0];
  const positive = id.startsWith("lid_b") || ["JL","JR","tongue_ud","gaze_lr"].includes(id);
  const sign = (positive ? 1 : -1) * (cadAxis === "-X" ? -1 : 1) * (reverse ? -1 : 1);
  return {
    id, modelType, parentFrame, cadAxis, axis: axes[cadAxis],
    safeMin: min, safeMid: mid, safeMax: max,
    cadZeroValue: family === "lid" ? 0.8 : modelType === "MG996R" ? 0 : 0.5,
    mechSpanDeg: max - min, mechSign: sign > 0 ? 1 : -1,
    maxDegPerSec: loadedMaxDegPerSec[modelType],
    hornPart, mountNote,
  };
});

export const servoSpecs: Record<string, ServoSpec> = Object.fromEntries(
  servoSpecList.map((spec) => [spec.id, spec]),
);
