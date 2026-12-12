import type { Pose } from "../shared/model";

// Supply frames only to the canvas. The caller owns the resting view after
// completion. No transport, serial timer or per-frame React state is involved.
export function startOfflinePreview(
  duration: number,
  at: (ms: number) => Pose,
  pose: { current: Pose | null },
  finish: () => void,
) {
  const started = performance.now();
  let frame: number | null;
  function draw(now: number) {
    if (frame === null) return;
    const elapsed = Math.max(0, now - started);
    if (elapsed >= duration) {
      frame = null;
      pose.current = null;
      finish();
      return;
    }
    pose.current = at(elapsed);
    frame = requestAnimationFrame(draw);
  }
  pose.current = at(0);
  frame = requestAnimationFrame(draw);
  return () => {
    if (frame === null) return;
    cancelAnimationFrame(frame);
    frame = null;
    pose.current = null;
  };
}
