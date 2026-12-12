import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaults, endpoint } from "../shared/hardware";
import { rest } from "../shared/model";
import MotorTable from "../src/MotorTable";
import ServoInspector from "../src/ServoInspector";
import { jogControl } from "../src/servoCalibration";

const noop = () => {};
const tableHandlers = { onSelect: noop, onChange: noop };
const inspectorHandlers = { ...tableHandlers, onWide: noop, onLinked: noop, onJog: noop };
const state = {
  port: "mock", confirmed: true, emergency: false, boardStatus: { boards: [true, true] as [boolean, boolean], bench: false },
  angles: {}, pose: rest, wide: false, jawLinked: true, busy: false, wiringChanged: false,
};

test("mapping lists the 21 physical rows, with conflict and selection, and mirrors read-only draft angles", () => {
  const profile = defaults(), applied = defaults();
  const [first, second] = profile.servos;
  Object.assign(first, { ch: second.ch, board: second.board, min: 101, max: NaN });
  const html = renderToStaticMarkup(createElement(MotorTable, {
    profile, applied, selectedId: first.id, busy: false, ...tableHandlers,
  }));

  assert.equal((html.match(/data-servo-id=/g) ?? []).length, 21);
  assert.equal((html.match(/data-focused="true"/g) ?? []).length, 1);
  assert.equal((html.match(/data-conflict="true"/g) ?? []).length, 2);
  assert.equal((html.match(/data-route-dirty="true"/g) ?? []).length, 1);
  assert.match(html, /data-changed="true">101<\/td>/);
  assert.match(html, /data-changed="true">—<\/td>/);
  assert.doesNotMatch(html, /type="(?:number|range)"|设为最小/);
});

test("step targets use applied bounds, and changing a connected route locks movement and capture", () => {
  const profile = defaults(), applied = profile.servos[0];
  const render = (patch = {}, degrees = applied.min) => renderToStaticMarkup(createElement(ServoInspector, {
    servo: { ...applied, ...patch }, applied, appliedAddress: profile.addresses[applied.board],
    busy: false, wide: false, linked: true,
    control: jogControl(applied, { ...state, angles: { [endpoint(applied)]: degrees } }),
    ...inspectorHandlers,
  }));
  const atMin = render({ min: 0 });
  assert.match(atMin, /disabled="">−1°<\/button>/);
  assert.ok(atMin.includes('title="点动至 ' + (applied.min + 1) + '°">+1°</button>'));
  assert.match(atMin, /已确认指令/);
  for (const patch of [{ ch: 15 }, { reverse: !applied.reverse }]) {
    const locked = render(patch, applied.mid);
    assert.match(locked, /请先应用接线更改再点动/);
    assert.match(locked, /disabled="">\+1°<\/button>/);
    assert.match(locked, /disabled=""[^>]*>设为最小<\/button>/);
  }
});

test("jaw link state stays visible while linked expansion retains the applied bounds", () => {
  const profile = defaults(), servo = profile.servos.find(s => s.id === "JL")!;
  const render = (linked: boolean) => renderToStaticMarkup(createElement(ServoInspector, {
    servo, applied: servo, busy: false, wide: true, linked,
    control: jogControl(servo, { ...state, wide: true, jawLinked: linked, angles: { [endpoint(servo)]: servo.max } }),
    ...inspectorHandlers,
  }));
  const linked = render(true);
  assert.match(linked, /JL \+ JR 联动/);
  assert.match(linked, /下颌联动保持双侧安全行程/);
  assert.match(linked, /disabled="">\+1°<\/button>/);
  const single = render(false);
  assert.match(single, /单侧扩程前请解除机械联接/);
  assert.equal((single.match(/role="status"/g) ?? []).length, 1);
});
