import { clamp, type ActionStep, type Clip, type Sparse } from "../../core/model";

export interface GazePoint { x: number; y: number }
export type GazeStep = ActionStep & { gazePath?: GazePoint[] };

export function manualStep(step: GazeStep, values: Sparse, replaceGaze: boolean): GazeStep {
  const next = { ...step, values };
  if (replaceGaze) delete next.gazePath;
  return next;
}

export function drawGazePath(clip: Clip, index: number, gazePath: GazePoint[]): Clip {
  const end = gazePath.at(-1)!;
  const steps = clip.steps.map((step, i): GazeStep => i !== index ? step : {
    ...step, mode: "target", gazePath,
    values: { ...step.values, gaze_lr: end.x, gaze_ud: end.y },
  });
  return { ...clip, steps };
}

export function gazePoint(clientX: number, clientY: number, box: DOMRect): GazePoint {
  return { x: clamp((clientX - box.left) / box.width), y: clamp(1 - (clientY - box.top) / box.height) };
}

const distance = (a: GazePoint, b: GazePoint) => Math.hypot(a.x - b.x, a.y - b.y);
const interpolate = (a: GazePoint, b: GazePoint, t: number) =>
  ({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });

// Split where a shortcut deviates most from the stroke. This also handles
// coincident endpoints and turns that double back along a straight line.
function bend(points: GazePoint[], from: number, to: number) {
  const a = points[from], b = points[to];
  const dx = b.x - a.x, dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  let error = 0, at = from;
  for (let i = from + 1; i < to; i++) {
    const point = points[i];
    const t = lengthSquared ? clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared) : 0;
    const deviation = distance(point, interpolate(a, b, t));
    if (deviation > error) { error = deviation; at = i; }
  }
  return { from, to, at, error };
}

export function simplifyStroke(points: GazePoint[], width: number, height: number): GazePoint[] {
  if (points.length < 2) return [];
  const first = points[0];
  const pixelsFromStart = (p: GazePoint) => Math.hypot((p.x - first.x) * width, (p.y - first.y) * height);
  const reach = points.reduce((max, point) => Math.max(max, pixelsFromStart(point)), 0);
  if (reach < 3) return [];
  const samples = points.slice();
  if (reach >= 10 && pixelsFromStart(samples.at(-1)!) <= 4) samples[samples.length - 1] = first;

  const spans = [bend(samples, 0, samples.length - 1)];
  while (spans.length < 63) {
    const worst = spans.reduce((a, b) => a.error >= b.error ? a : b);
    if (worst.error < 0.012) break;
    const { from, to, at } = worst;
    spans.splice(spans.indexOf(worst), 1, bend(samples, from, at), bend(samples, at, to));
  }
  // Divide long straight runs by spatial length, independent of pointer event rate.
  const result = [first];
  const spare = 63 - spans.length;
  const lengths = spans.map(({ from, to }) => distance(samples[from], samples[to]));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (!total) return [];
  spans.forEach(({ from, to }, i) => {
    const parts = 1 + Math.floor(lengths[i] * Math.min(12, spare / total));
    for (let j = 1; j < parts; j++) result.push(interpolate(samples[from], samples[to], j / parts));
    result.push(samples[to]);
  });
  return result;
}
