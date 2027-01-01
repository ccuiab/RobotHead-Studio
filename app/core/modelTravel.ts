import type { Dof } from "./model";

// Signed input-crank angles in the assembly, in order of increasing slider
// value. Zero means closed for lids/jaw and neutral for all centered controls.
// Changing the wiring profile must not change the CAD linkage or collision table.
export const modelLimits = {
  gaze_lr: [-46, 40],
  gaze_ud: [-30, 34],
  lid_tl: [0, 72],
  lid_bl: [0, 64],
  lid_tr: [0, 72],
  lid_br: [0, 64],
  brow_l_head: [-28, 32],
  brow_r_head: [-28, 32],
  brow_l_tail: [-34, 23],
  brow_r_tail: [-34, 23],
  jaw_open: [0, 60],
  lip_ul: [-20, 39],
  lip_ur: [-20, 39],
  lip_ll: [-33, 18],
  lip_lr: [-33, 18],
  cheek_ul: [-21, 12],
  cheek_ur: [-21, 12],
  cheek_ll: [-32, 40],
  cheek_lr: [-32, 40],
  tongue_ud: [-8, 31],
} as const satisfies Record<Dof, readonly [number, number]>;

// The GLB was assembled with all four lid cranks 24° from the closed seam.
export const lidBindDeg = 24;

// Keep the original open-at-rest expression while allowing further opening.
export const lidHomeDeg = 30;
export const homeInput = (dof: Dof) => dof === "jaw_open" ? 0 : 0.5;

export function modelDegrees(dof: Dof, value: number) {
  const [lo, hi] = modelLimits[dof];
  const x = Math.max(0, Math.min(1, value));
  if (dof === "jaw_open") return hi * x;
  const home = dof.startsWith("lid_") ? lidHomeDeg : 0;
  return x <= 0.5 ? lo + (home - lo) * 2 * x : home + (hi - home) * (2 * x - 1);
}

// Inverse of the CAD curve, for offline sampling and table-cell crossings.
export function modelInput(dof: Dof, degrees: number) {
  const [lo, hi] = modelLimits[dof], mid = modelDegrees(dof, 0.5);
  return degrees <= mid ? 0.5 * (degrees - lo) / (mid - lo) : 0.5 + 0.5 * (degrees - mid) / (hi - mid);
}
