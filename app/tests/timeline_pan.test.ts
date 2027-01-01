import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { demonstration } from "../core/demonstration";
import { defaults } from "../core/hardware";
import { evaluateTimelineDiagnostics } from "../core/motion";
import { newProject, projectLimitMs } from "../core/model";
import Timeline, { followScroll, rulerWindow } from "../src/editor/Timeline";

test("playback keeps room ahead, clamps to the last viewport and recovers from a later manual position", () => {
  assert.equal(followScroll(0, 760, 1000, 4000), 0);
  assert.equal(followScroll(0, 761, 1000, 4000), 1);
  assert.equal(followScroll(24, 780, 1000, 4000), 24);
  assert.equal(followScroll(3000, 4000, 1000, 4000), 3000);
  assert.equal(followScroll(3000, 700, 1000, 4000), 500);
  assert.equal(followScroll(3000, 0, 1000, 4000), 0);
  assert.equal(followScroll(150, 500, 1000, 1000), 0);
  assert.equal(followScroll(0, 500, 0, 1000), 0);
});

test("zoom and resize preserve a bounded ruler and continuous scrolling on long projects", () => {
  for (const view of [918, 1388]) for (const zoom of [28, 110, 200]) {
    const { width } = rulerWindow(view, 0, zoom, projectLimitMs);
    let left = 0;
    for (let frame = 0; frame < 300; frame++) {
      const x = view * .6 + frame * zoom / 60;
      const next = followScroll(left, x, view, width);
      assert.ok(next >= left && next - left <= Math.ceil(zoom / 60));
      assert.ok(x - next <= view * .76 + .5);
      left = next;
    }
    const end = followScroll(left, width, view, width);
    assert.equal(end, width - view);
    const ticks = rulerWindow(view, end, zoom, projectLimitMs);
    assert.ok(ticks.last - ticks.first < 32);
    assert.equal(ticks.last * zoom * ticks.step, width);
  }
});

test("horizontal pan is distinct from zoom and the selected four-step timing fields", () => {
  const profile = defaults();
  const noop = () => {};
  for (const p of [demonstration(), newProject()]) {
    const item = p.items.find(i => i.startMs === 4350);
    const html = renderToStaticMarkup(createElement(Timeline, {
      p, profile, diagnostics: evaluateTimelineDiagnostics(p, profile), selectedId: item?.id ?? null,
      wave: null, time: 0, showPlayhead: true, playing: false, shortcuts: true,
      play: noop, pause: noop, seek: noop, zero: noop, music: noop, commit: noop,
      add: noop, notify: noop, onSelectItem: noop, ghost: null, interferences: [], onDragProject: noop,
    }));
    assert.match(html, /aria-label="Timeline zoom"[^>]*value="110"/);
    assert.match(html, /class="timeline-pan" type="range" aria-label="Timeline pan"/);
    if (!item) assert.match(html, /class="timeline-pan"[^>]*max="0"[^>]*disabled=""/);
    else {
      assert.match(html, /class="prop-start">Start \(ms\).*?value="4350"/);
      assert.equal(html.match(/class="prop-step"/g)?.length, 4);
      assert.equal(html.match(/class="prop-gap"/g)?.length, 3);
      assert.match(html, /class="prop-total">Total .*?<\/span><button[^>]*aria-label="Delete"/);
    }
  }
});
