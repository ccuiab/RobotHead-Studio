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
const inspectorHandlers = { onStep: noop, onLinked: noop, onAdopt: noop, onPosition: noop, onCadAngle: noop };
const state = {
  port: "mock", confirmed: true, emergency: false, boardStatus: { boards: [true, true] as [boolean, boolean], bench: false },
  angles: {}, pose: rest, wide: false, jawLinked: true, busy: false, wiringChanged: false,
};

test("mapping lists 21 editable rows, exposes conflicts, and shares one default endpoint for each linked anchor", () => {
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
  assert.equal((html.match(/type="number"/g) ?? []).length, 61);
  assert.equal((html.match(/class="same-stop"/g) ?? []).length, 2);
  assert.equal((html.match(/class="rh-motors-error"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /type="range"|Set Min|<small[^>]*>Channel conflict/);
  assert.match(html, /class="rh-motors-note" title="SG90">SG90<\/small>/);
  assert.match(html, /class="rh-motors-note" title="MG90S">MG90S<\/small>/);
  assert.doesNotMatch(html, /[+-][XZ]|SG90 ·|MG90S ·/);
});

test("the jaw link marks its partner only when the selected jaw can be paired", () => {
  const profile = defaults();
  const render = (jawMode: "linked" | "single" | "calibration", selectedId = "JL") =>
    renderToStaticMarkup(createElement(MotorTable, {
      profile, applied: profile, selectedId, jawMode, busy: false, ...tableHandlers,
    }));
  assert.match(render("linked"), /data-jaw-link="linked" aria-label="Jaw motors linked"/);
  assert.match(render("linked"), /<tr[^>]*data-servo-id="JR"[^>]*data-focused="false"[^>]*data-linked="true"/);
  assert.doesNotMatch(render("linked", "gaze_lr"), /data-linked="true"/);
  for (const mode of ["single", "calibration"] as const) {
    const html = render(mode);
    assert.ok(html.includes('data-jaw-link="' + mode + '"'));
    assert.doesNotMatch(html, /data-linked="true"|21 motors/);
    assert.match(html, /<tr[^>]*data-servo-id="JL"[^>]*data-focused="true"/);
  }
});

test("Position is independent of the selected stop and changing a connected route prevents movement", () => {
  const profile = defaults(), applied = profile.servos[0];
  const render = (patch = {}, degrees = applied.min) => renderToStaticMarkup(createElement(ServoInspector, {
    referenceTarget: "min", referenceShown: true, onReferenceTarget: noop,
    servo: { ...applied, ...patch }, applied, appliedAddress: profile.addresses[applied.board],
    busy: false, linked: true,
    control: jogControl(applied, { ...state, wide: true, angles: { [endpoint(applied)]: degrees } }),
    ...inspectorHandlers,
  }));
  const atMin = render({ min: 0 });
  assert.match(atMin, /title="Increase position to 91°"/);
  assert.match(atMin, /title="Decrease position to 89°"/);
  assert.match(atMin, /Set Min to 90°/);
  for (const patch of [{ ch: 15 }, { reverse: !applied.reverse }]) {
    const locked = render(patch, applied.mid);
    assert.match(locked, /Apply wiring first/);
    assert.equal(locked.match(/data-step="-?1" disabled=""/g)?.length, 2);
    assert.equal(locked.match(/data-set="\w+"[^>]*disabled=""/g)?.length, 3);
  }
});

test("jaw link state stays visible and only the separate motor can extend an applied stop", () => {
  const profile = defaults(), servo = profile.servos.find(s => s.id === "JL")!;
  const render = (linked: boolean) => renderToStaticMarkup(createElement(ServoInspector, {
    servo, applied: servo, busy: false, linked, referenceTarget: "max", onReferenceTarget: noop,
    control: jogControl(servo, { ...state, wide: true, jawLinked: linked, angles: { [endpoint(servo)]: servo.max } }),
    ...inspectorHandlers,
  }));
  const linked = render(true);
  assert.ok(linked.includes("JL + JR"));
  assert.match(linked, /data-step="1" disabled=""[^>]*aria-label="Increase position"/);
  const single = render(false);
  assert.ok(single.includes("Increase position to " + (servo.max + 1) + "°"));
  assert.equal((single.match(/role="status"/g) ?? []).length, 1);
});
