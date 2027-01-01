import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { addClipStep, preset } from "../core/model";
import { GazePad } from "../src/editor/GazePad";
import { drawGazePath, gazePoint, manualStep, simplifyStroke, type GazeStep } from "../src/editor/gazeStroke";

const origin = { x: 0.2, y: 0.3 };
const corner = { x: 0.8, y: 0.3 };
const end = { x: 0.8, y: 0.9 };

test("the joystick maps up to one, clips outside pointers and discards clicks and jitter", () => {
  const box = { left: 20, top: 10, width: 118, height: 70 } as DOMRect;
  assert.deepEqual(gazePoint(79, 45, box), { x: 0.5, y: 0.5 });
  assert.deepEqual(gazePoint(200, -2, box), { x: 1, y: 1 });
  assert.deepEqual(gazePoint(0, 100, box), { x: 0, y: 0 });
  for (const path of [[], [origin], [origin, origin], [origin, { x: 0.21, y: 0.31 }, origin]])
    assert.deepEqual(simplifyStroke(path, 118, 70), []);
});

test("spatial sampling preserves endpoints, corners, reversals and a closed circle within 64 points", () => {
  const dense = Array.from({ length: 501 }, (_, i) => ({ x: 0.2 + 0.6 * (i / 500) ** 3, y: 0.3 }));
  const path = simplifyStroke([...dense, corner, end], 118, 70);
  assert.deepEqual(path, simplifyStroke([origin, corner, end], 118, 70));
  assert.deepEqual(path[0], origin);
  assert.ok(path.some(point => point.x === corner.x && point.y === corner.y));
  assert.deepEqual(path.at(-1), end);
  assert.ok(simplifyStroke([origin, corner, origin], 118, 70).includes(corner));
  const ring = Array.from({ length: 999 }, (_, i) => {
    const theta = i / 1000 * 2 * Math.PI;
    return { x: 0.5 + 0.4 * Math.cos(theta), y: 0.5 + 0.4 * Math.sin(theta) };
  });
  const circle = simplifyStroke(ring, 118, 70);
  assert.deepEqual(circle.at(-1), circle[0]);
  assert.ok(circle.length > 8 && circle.length <= 64);
  for (const p of circle) assert.ok(Math.abs(Math.hypot(p.x - 0.5, p.y - 0.5) - 0.4) < 0.02);
  const zigzag = Array.from({ length: 1001 }, (_, i) => ({ x: i / 1000, y: i % 2 }));
  const reduced = simplifyStroke(zigzag, 118, 70);
  assert.equal(reduced.length, 64);
  assert.deepEqual(reduced.at(-1), zigzag.at(-1));
});

test("one stroke replaces only the selected segment's eyes, leaving duration, pauses and other tracks intact", () => {
  const { clip } = addClipStep(preset("并联", { jaw_open: 0.4, gaze_lr: 0.6 }, 500));
  const original = structuredClone(clip);
  const path = [origin, corner, end];
  const next = drawGazePath(clip, 1, path);
  const step: GazeStep = next.steps[1];
  assert.equal(next.steps[0], clip.steps[0]);
  assert.equal(next.durationMs, clip.durationMs);
  assert.deepEqual(step, { ...clip.steps[1], mode: "target", gazePath: path,
    values: { ...clip.steps[1].values, gaze_lr: end.x, gaze_ud: end.y } });
  assert.deepEqual(clip, original);
  assert.equal(manualStep(step, { ...step.values, jaw_open: 1 }, false).gazePath, path);
  for (const values of [{}, { gaze_lr: 0.1 }, { gaze_lr: 0.5, gaze_ud: 0.5 }])
    assert.ok(!("gazePath" in manualStep(step, values, true)));
  const render = (selected: GazeStep) => renderToStaticMarkup(createElement(GazePad, {
    step: selected, target: end, onPoint() {}, onStroke() {},
  }));
  assert.match(render(step), /gaze-trace.*polyline.*circle.*path.*Center.*Draw Path/);
  assert.doesNotMatch(render(next.steps[0]), /gaze-trace/);
});
