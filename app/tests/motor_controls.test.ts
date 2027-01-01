import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaults } from "../core/hardware";
import MotorTable from "../src/hardware/MotorTable";
import ServoInspector from "../src/hardware/ServoInspector";

const noop = () => {};
const tableHandlers = { onSelect: noop, onChange: noop };
const inspectorHandlers = { onTargetChange: noop, onMove: noop };

test("mapping lists 21 editable rows with 63 numeric inputs and exposes conflicts", () => {
  const profile = defaults(), applied = defaults();
  const [first, second] = profile.servos;
  Object.assign(first, { ch: second.ch, board: second.board, min: 101, max: NaN });
  const html = renderToStaticMarkup(createElement(MotorTable, {
    profile, applied, selectedId: first.id, busy: false, ...tableHandlers,
    shaftInfo: { [first.id]: { modelType: "SG90", cadAxis: "+X" }, [second.id]: { modelType: "MG90S", cadAxis: "-Z" } },
  }));

  assert.equal((html.match(/data-servo-id=/g) ?? []).length, 21);
  assert.equal((html.match(/data-focused="true"/g) ?? []).length, 1);
  assert.equal((html.match(/data-conflict="true"/g) ?? []).length, 2);
  assert.equal((html.match(/data-route-dirty="true"/g) ?? []).length, 1);
  assert.match(html, /data-anchor="min"[^>]*data-changed="true"><input[^>]*value="101"/);
  assert.match(html, /data-anchor="max"[^>]*data-changed="true"><input[^>]*placeholder="—"[^>]*value=""/);
  assert.equal((html.match(/type="number"/g) ?? []).length, 63);
  assert.equal((html.match(/class="same-stop"/g) ?? []).length, 0);
  assert.doesNotMatch(html, /data-jaw-link|data-linked/);
  assert.equal((html.match(/class="rh-motors-error"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /type="range"|Set Min|<small[^>]*>Channel conflict/);
  assert.match(html, /class="rh-motors-note" title="SG90">SG90<\/small>/);
  assert.match(html, /class="rh-motors-note" title="MG90S">MG90S<\/small>/);
  assert.doesNotMatch(html, /[+-][XZ]|SG90 ·|MG90S ·/);
});

test("jaw rows have independent editable Home inputs and no linkage indicators", () => {
  const profile = defaults();
  const html = renderToStaticMarkup(createElement(MotorTable, {
    profile, applied: profile, selectedId: "JL", busy: false, ...tableHandlers,
  }));
  assert.doesNotMatch(html, /data-jaw-link|data-linked|same-stop|= Max|= Min/);
  assert.match(html, /aria-label="Left Jaw JL Home angle"[^>]*value="90"/);
  assert.match(html, /aria-label="Right Jaw JR Home angle"[^>]*value="90"/);
  assert.match(html, /<tr[^>]*data-servo-id="JL"[^>]*data-focused="true"/);
});

test("MotorTable highlights only the selected row's active preview cell", () => {
  const profile = defaults();
  const html = renderToStaticMarkup(createElement(MotorTable, {
    profile, applied: profile, selectedId: "gaze_ud", busy: false, previewTarget: "max", ...tableHandlers,
  }));
  assert.equal((html.match(/data-preview="true"/g) ?? []).length, 1);
  assert.match(html, /data-servo-id="gaze_ud"[\s\S]*?data-anchor="max"[^>]*data-preview="true"/);
});

test("direct motor control exposes Board/CH selectors, continuous slider and quick assign without Min/Home/Max cards or jaw mode toggle", () => {
  const profile = defaults(), selected = profile.servos[0];
  const html = renderToStaticMarkup(createElement(ServoInspector, {
    board: 1,
    ch: 15,
    addresses: profile.addresses,
    mappedServos: [],
    selectedServo: selected,
    onAssignToSelected: noop,
    degrees: 90,
    connected: true,
    canMove: true,
    busy: false,
    ...inspectorHandlers,
  }));
  assert.match(html, /aria-label="Target Board"/);
  assert.match(html, /aria-label="Target Channel"/);
  assert.match(html, /Unassigned/);
  assert.match(html, /Assign →/);
  assert.match(html, /type="range"[^>]*min="0" max="180" step="1"/);
  assert.match(html, /aria-label="Target angle"[^>]*value="90"/);
  assert.doesNotMatch(html, /data-reference-target|data-set=|data-cad=|Jaw mode|Jaw: Single|Jaw: JL/);
});

test("jaw channel direct control has no jaw linkage toggle", () => {
  const profile = defaults(), jaw = profile.servos.find(s => s.id === "JL")!;
  const html = renderToStaticMarkup(createElement(ServoInspector, {
    board: jaw.board,
    ch: jaw.ch,
    addresses: profile.addresses,
    mappedServos: [jaw],
    selectedServo: jaw,
    degrees: jaw.max,
    connected: true,
    canMove: true,
    busy: false,
    ...inspectorHandlers,
  }));
  assert.doesNotMatch(html, /aria-label="Jaw mode"|Jaw: Single|Jaw: JL/);
  assert.doesNotMatch(html, /type="range"[^>]*disabled=""/);
});
