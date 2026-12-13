import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { angle, defaultAngle, defaults, endpoint, naturalAnchor, normalized, type Servo } from "../shared/hardware";
import { rest } from "../shared/model";
import ServoInspector from "../src/ServoInspector";
import { calibrationAnchors, calibrationDial, calibrationJogger, jogControl } from "../src/servoCalibration";
import { patchServo } from "../src/servoLayout";

const profile = defaults();
const servo = profile.servos[0];
const state = {
  profile, port: "mock", confirmed: true, emergency: true, calibrationReady: true,
  boardStatus: { boards: [true, true] as [boolean, boolean], bench: false },
  angles: {} as Record<string, number>, pose: rest, wide: true, jawLinked: true, busy: false, wiringChanged: false,
};
const noop = () => {};
function inspector(applied: Servo, patch: Partial<typeof state> = {}, draft = applied,
  referenceTarget: "min" | "home" | "max" | null = null) {
  const current = { ...state, ...patch };
  return renderToStaticMarkup(createElement(ServoInspector, {
    referenceTarget, onReferenceTarget: noop,
    servo: draft, applied, appliedAddress: profile.addresses[applied.board],
    control: jogControl(applied, current), busy: current.busy, linked: current.jawLinked,
    onAdopt: noop, onLinked: noop,
    onCadAngle() {}, onStep: () => assert.fail("unexpected movement"), onPosition: () => assert.fail("unexpected positioning"),
  }));
}

const disabled = (html: string) => html.match(/data-step="-?1" disabled=""/g)?.length ?? 0;

test("3D calibration labels omit shaft directions on all three angle inputs", () => {
  const html = inspector(profile.servos.find(s => s.id === "gaze_ud")!);
  assert.equal(html.match(/<label>3D\s*<input[^>]*data-cad=/g)?.length, 3);
});

test("first positioning requires an explicit target and all three dials stay read-only until ACK", () => {
  const control = jogControl(servo, state);
  assert.equal(control.canPosition, true);
  assert.equal(control.degrees, undefined);
  assert.equal(control.blocked, true);
  const html = inspector(servo);
  assert.match(html, /aria-label="First target angle"[^>]*min="0" max="180"[^>]*value=""/);
  assert.match(html, /disabled=""[^>]*>Move</);
  assert.equal(disabled(html), 6);
  assert.doesNotMatch(html, /Go Home|Command angle|−1°|[+]1°|Record|Extend|type="range"/);
  const selected = inspector(servo, {}, servo, "min");
  assert.match(selected, /data-reference-target="min" data-active="true"/);
  assert.equal(disabled(selected), 6);
  assert.doesNotMatch(selected, /Use [0-9]/);
});

test("the first route's confirmed command cannot enable another motor or the full-head sender", async () => {
  const jog = calibrationJogger(async () => assert.fail("J/F must stay locked"), () => assert.fail("unexpected preview"));
  const angles = { [endpoint(servo)]: servo.min };
  const control = jogControl(servo, { ...state, angles });
  assert.equal(control.degrees, servo.min);
  assert.equal(control.blocked, false);
  assert.equal(control.canPosition, false);
  assert.equal(control.calibrationOnly, true);
  await jog(profile, servo, servo.min + 1, control);
  const html = inspector(servo, { angles });
  assert.match(html, /Increase Min to 91°/);
  assert.match(html, /Decrease Min to 89°/);
  assert.doesNotMatch(html, /rh-first-position/);
  assert.equal(disabled(inspector(servo, { angles, busy: true }, servo, "max")), 6);
  assert.match(inspector(profile.servos[1], { angles }), /rh-first-position/);
  assert.match(inspector(servo, { angles: {} }), /rh-first-position/);
});

test("STOP, unsupported firmware, missing boards, busy and unconfirmed mappings cannot start or resume calibration", () => {
  const locks: Partial<typeof state>[] = [
    { calibrationReady: false }, { confirmed: false }, { busy: true }, { wiringChanged: true },
    { boardStatus: { boards: [true, false], bench: false } },
    { boardStatus: { boards: [false, true], bench: false } },
    { boardStatus: { boards: [true, false], bench: true } },
  ];
  for (const lock of locks) {
    assert.doesNotMatch(inspector(servo, lock), /rh-first-position/);
    const control = jogControl(servo, { ...state, ...lock, angles: { [endpoint(servo)]: servo.mid } });
    assert.equal(control.blocked, true);
    assert.ok(!control.canPosition);
  }
  assert.doesNotMatch(inspector(servo, {}, { ...servo, ch: 15 }), /rh-first-position/);
  assert.doesNotMatch(inspector(servo, { port: "" }), /rh-first-position/);
  assert.doesNotMatch(inspector(servo, { emergency: false }), /rh-first-position/);
});

test("linked jaws cannot enter single-channel CAL even with aligned acknowledgements", () => {
  const jaw = profile.servos.find(s => s.id === "JR")!;
  const linked = inspector(jaw);
  assert.match(linked, /Disconnect linkage · select Single/);
  assert.doesNotMatch(linked, /rh-first-position/);
  assert.match(inspector(jaw, { jawLinked: false }), /rh-first-position/);
  const angles = { "1:0": 90, "1:1": 90 };
  assert.equal(jogControl(jaw, { ...state, angles }).blocked, true);
  assert.equal(jogControl(jaw, { ...state, angles, jawLinked: false }).blocked, false);
});

test("all 21 motors show the model poses in numeric command order in both directions", () => {
  for (const applied of profile.servos) {
    for (const reverse of [false, true]) {
      const draft = { ...applied, reverse };
      const anchors = calibrationAnchors(draft);
      const html = inspector(applied, {}, draft);
      const closedJaw = draft.dof === "jaw_open";
      const openLid = draft.dof.startsWith("lid_");
      const count = closedJaw ? 2 : 3;
      assert.equal(anchors.length, count, draft.id);
      assert.equal(html.match(/data-reference-target=/g)?.length, 3);
      assert.equal(html.match(/role="spinbutton"/g)?.length, 3);
      assert.equal(html.match(/data-step=/g)?.length, 6);
      assert.doesNotMatch(html, /rh-calibration-field|Calibration draft/);
      const controls = Array.from(html.matchAll(/data-reference-target="(min|home|max)"[^>]*><span>([^<]+)<\/span><strong[^>]*>([^<]+)<\/strong><small>([^<]+)<\/small>/g));
      assert.deepEqual(controls.map(m => m[2]), ["Min", "Home", "Max"]);
      assert.deepEqual(controls.map(m => m[3]), [draft.min, defaultAngle(draft), draft.max].map(n => n + "°"));
      if (count === 2) {
        const shared = naturalAnchor(draft) === "min" ? 0 : 2;
        assert.equal(controls[1][4], controls[shared][4]);
      }
      assert.equal(anchors[0].key, "min");
      assert.equal(anchors.at(-1)!.key, "max");
      const normal = anchors.map(a => a.pose);
      const key = naturalAnchor(draft);
      const value = key === "min" ? draft.min + 1 : key === "max" ? draft.max - 1 : draft.mid + 1;
      const edited = patchServo(draft, { [key]: value });
      assert.equal(defaultAngle(edited), value);
      assert.equal(angle(edited, rest[draft.dof]), value);
      assert.equal(normalized(edited, value), rest[draft.dof]);
      if (reverse) normal.reverse();
      if (closedJaw || openLid) {
        assert.deepEqual(normal, closedJaw ? ["Home · Closed", "Open"] : ["Closed", "Neutral", "Open"]);
        assert.doesNotMatch(html, /Set Home/);
      } else {
        assert.equal(anchors[1].key, "home");
        if (draft.dof === "gaze_lr") assert.deepEqual(normal, ["Left", "Center", "Right"]);
        else if (draft.dof === "gaze_ud") assert.deepEqual(normal, ["Down", "Center", "Up"]);
        else assert.deepEqual(normal, ["Down", "Neutral", "Up"]);
      }
    }
  }
});

test("an off-center gaze maps its three visible fields to the edited commands", () => {
  const gaze = profile.servos.find(s => s.id === "gaze_ud")!;
  const draft = { ...gaze, min: 74, home: 93, max: 112 };
  const html = inspector(gaze, {}, draft);
  assert.match(html, /Min.*74°.*Down.*Home.*93°.*Center.*Max.*112°.*Up/);
  const invalid = inspector(gaze, { busy: false, wiringChanged: true }, { ...draft, home: NaN }, "home");
  assert.match(invalid, /data-reference-target="home" data-active="true"/);
  assert.match(invalid, /Home.*—.*Center/);
  assert.equal(disabled(invalid), 6);
});

test("all dials preserve ordering, aliases and absolute bounds without changing the other stops", () => {
  for (const motor of profile.servos) for (const reverse of [true, false]) {
    const s = { ...motor, reverse };
    const control = jogControl(s, { ...state, port: "" });
    for (const target of ["min", "home", "max"] as const) {
      const dial = calibrationDial(s, target, control);
      for (const delta of [-1, 1] as const) {
        const move = dial.step(delta)!;
        assert.deepEqual(move, { degrees: dial.value + delta, edit: true });
        const edited = patchServo(s, { [dial.key]: move.degrees });
        assert.equal(edited.min, dial.key === "min" ? move.degrees : s.min);
        assert.equal(edited.max, dial.key === "max" ? move.degrees : s.max);
        assert.equal(defaultAngle(edited), dial.key === naturalAnchor(s) ? move.degrees : defaultAngle(s));
        assert.equal(edited.reverse, reverse);
        const limit = delta === 1 ? dial.upper : dial.lower;
        const last = patchServo(s, { [dial.key]: limit });
        const atLimit = calibrationDial(last, target, control);
        assert.equal(atLimit.step(delta), undefined);
        assert.ok(atLimit.step(delta === 1 ? -1 : 1));
        assert.ok(last.min >= 0 && last.max <= 180 && last.min < last.max);
      }
    }
  }
});

test("a different acknowledged angle can approach only one degree, then deliberate edits resume", () => {
  const eye = profile.servos.find(s => s.id === "gaze_ud")!;
  const dial = (n: number, target: "min" | "home" | "max" = "min") =>
    calibrationDial(eye, target, jogControl(eye, { ...state, angles: { [endpoint(eye)]: n } }));
  for (const value of [69, 75, 90, 180]) {
    assert.equal(dial(value).step(1), undefined);
    assert.deepEqual(dial(value).step(-1), { degrees: value - 1, edit: false });
    assert.equal(dial(value).adopt, value < 90 ? value : undefined);
  }
  assert.deepEqual(dial(60).step(-1), { degrees: 59, edit: true });
  assert.deepEqual(dial(59).step(1), { degrees: 60, edit: false });
  assert.equal(dial(59).step(-1), undefined);
  assert.equal(dial(60, "max").adopt, undefined);
  assert.equal(dial(60, "home").adopt, undefined);
  assert.deepEqual(dial(124, "max").step(1), { degrees: 125, edit: true });
  assert.deepEqual(dial(90, "home").step(1), { degrees: 91, edit: true });
  const corrupt = { ...eye, home: NaN };
  assert.equal(calibrationDial(corrupt, "min", jogControl(eye, state)).step(-1), undefined);
});
