import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { angle, defaultAngle, defaults, endpoint, naturalAnchor, normalized, type Servo } from "../core/hardware";
import { rest } from "../core/model";
import ServoInspector from "../src/hardware/ServoInspector";
import { calibrationAnchors, calibrationPoseLabel, calibrationStop, calibrationJogger, jogControl, positionStep } from "../src/hardware/servoCalibration";
import { sweepReference } from "../src/hardware/hardwareDraft";
import { patchServo } from "../src/hardware/servoLayout";

const profile = defaults();
const servo = profile.servos[0];
const state = {
  profile, port: "mock", confirmed: true, emergency: true, calibrationReady: true,
  boardStatus: { boards: [true, true] as [boolean, boolean], bench: false },
  angles: {} as Record<string, number>, pose: rest, wide: true, jawLinked: false, busy: false, wiringChanged: false,
};
const noop = () => {};
function directInspector(
  target: { board: number; ch: number },
  opts: {
    selected?: Servo;
    degrees?: number;
    connected?: boolean;
    canMove?: boolean;
    busy?: boolean;
    notice?: string;
    linked?: boolean;
  } = {},
) {
  const mappedServos = profile.servos.filter(s => s.board === target.board && s.ch === target.ch);
  const selectedServo = opts.selected ?? mappedServos[0] ?? servo;
  return renderToStaticMarkup(createElement(ServoInspector, {
    board: target.board,
    ch: target.ch,
    addresses: profile.addresses,
    mappedServos,
    selectedServo,
    onAssignToSelected: noop,
    degrees: opts.degrees,
    connected: opts.connected ?? true,
    canMove: opts.canMove ?? true,
    busy: opts.busy ?? false,
    notice: opts.notice,
    onTargetChange: noop,
    onMove: noop,
  }));
}

const disabledSteps = (html: string) => html.match(/data-step="-?1" disabled=""/g)?.length ?? 0;

test("direct control enables continuous slider and angle input without requiring prior ACK or Min/Home/Max cards", () => {
  const html = directInspector({ board: servo.board, ch: servo.ch }, { degrees: undefined, connected: true, canMove: true });
  assert.match(html, /aria-label="Target Board"/);
  assert.match(html, /aria-label="Target Channel"/);
  assert.match(html, /type="range"[^>]*min="0" max="180" step="1"/);
  assert.doesNotMatch(html, /type="range"[^>]*disabled=""/);
  assert.equal(disabledSteps(html), 0);
  assert.match(html, /aria-label="Target angle"[^>]*min="0" max="180"/);
  assert.doesNotMatch(html, /data-reference-target|data-set=|data-cad=/);
});

test("disconnected or locked direct control disables slider and step buttons and displays notice", () => {
  const html = directInspector({ board: 0, ch: 0 }, { connected: false, canMove: false, notice: "Connect Nano to test motors" });
  assert.match(html, /type="range"[^>]*disabled=""/);
  assert.equal(disabledSteps(html), 2);
  assert.match(html, /Connect Nano to test motors/);
});

test("probing a different physical channel shows Assign button for the selected logical motor", () => {
  const html = directInspector({ board: 1, ch: 14 }, { selected: servo, degrees: 120 });
  assert.match(html, /Unassigned/);
  assert.match(html, /Assign →/);
  assert.match(html, /aria-label="Target angle"[^>]*value="120"/);
});

test("the first route's confirmed command cannot enable full-head sender while locked", async () => {
  const jog = calibrationJogger(async () => assert.fail("J/F must stay locked"), () => assert.fail("unexpected preview"));
  const angles = { [endpoint(servo)]: servo.min };
  const control = jogControl(servo, { ...state, angles });
  assert.equal(control.degrees, servo.min);
  assert.equal(control.blocked, false);
  assert.equal(control.canPosition, false);
  assert.equal(control.calibrationOnly, true);
  await jog(profile, servo, servo.min + 1, control);
});

test("jaw motors have no linkage toggle in direct control", () => {
  const jaw = profile.servos.find(s => s.id === "JR")!;
  const html = directInspector({ board: jaw.board, ch: jaw.ch }, { selected: jaw });
  assert.doesNotMatch(html, /aria-label="Jaw mode"|Jaw: Single|Jaw: JL/);
  assert.doesNotMatch(html, /type="range"[^>]*disabled=""/);
  const angles = { "1:0": 90, "1:1": 90 };
  assert.equal(jogControl(jaw, { ...state, angles, jawLinked: true }).blocked, true);
  assert.equal(jogControl(jaw, { ...state, angles, jawLinked: false }).blocked, false);
});

test("all 21 motors compute model poses in numeric command order in both directions", () => {
  for (const applied of profile.servos) {
    for (const reverse of [false, true]) {
      const draft = { ...applied, reverse };
      const anchors = calibrationAnchors(draft);
      const closedJaw = draft.dof === "jaw_open";
      const openLid = draft.dof.startsWith("lid_");
      const count = closedJaw ? 2 : 3;
      assert.equal(anchors.length, count, draft.id);
      assert.equal(anchors[0].key, "min");
      assert.equal(anchors.at(-1)!.key, "max");
      const normal = anchors.map(a => a.pose);
      const key = naturalAnchor(draft);
      const value = key === "min" ? draft.min + 1 : key === "max" ? draft.max - 1 : draft.mid + 1;
      const edited = patchServo(draft, { home: value });
      assert.equal(defaultAngle(edited), value);
      assert.equal(angle(edited, rest[draft.dof]), value);
      assert.equal(normalized(edited, value), rest[draft.dof]);
      if (reverse) normal.reverse();
      if (closedJaw || openLid) {
        assert.deepEqual(normal, closedJaw ? ["Home · Closed", "Open"] : ["Closed", "Neutral", "Open"]);
      } else {
        assert.equal(anchors[1].key, "home");
        if (draft.dof === "gaze_lr") assert.deepEqual(normal, ["Left", "Center", "Right"]);
        else if (draft.dof === "gaze_ud") assert.deepEqual(normal, ["Down", "Center", "Up"]);
        else assert.deepEqual(normal, ["Down", "Neutral", "Up"]);
      }
    }
  }
});

test("Set respects ordering, aliases and electrical bounds without shifting the other stops", () => {
  for (const motor of profile.servos) for (const reverse of [true, false]) {
    const s = { ...motor, reverse };
    const at = (degrees: number) => jogControl(s, { ...state, jawLinked: false, angles: { [endpoint(s)]: degrees } });
    for (const target of ["min", "home", "max"] as const) {
      const stop = calibrationStop(s, target, at(90));
      assert.equal(calibrationStop(s, target, at(stop.value)).adopt, undefined);
      const candidates = [stop.lower, stop.value - 1, stop.value + 1, stop.upper]
        .filter(n => n >= stop.lower && n <= stop.upper && n !== stop.value);
      for (const n of candidates) {
        const { adopt, key } = calibrationStop(s, target, at(n));
        assert.equal(adopt, n);
        const edited = patchServo(s, { [key]: adopt });
        assert.equal(edited.min, key === "min" ? n : s.min);
        assert.equal(edited.max, key === "max" ? n : s.max);
        assert.equal(defaultAngle(edited), key === "home" ? n : defaultAngle(s));
        assert.equal(edited.reverse, reverse);
      }
      for (const n of [stop.lower - 1, stop.upper + 1])
        assert.equal(calibrationStop(s, target, at(n)).adopt, undefined);
    }
  }
});

test("Position steps exactly one degree from the last confirmed command independently of reference pose", () => {
  const eye = profile.servos.find(s => s.id === "gaze_ud")!;
  const angles = { [endpoint(eye)]: 74 };
  const control = jogControl(eye, { ...state, angles });
  assert.equal(positionStep(control, 1), 75);
  assert.equal(positionStep(control, -1), 73);
  assert.equal(positionStep(control, 2 as 1), undefined);
  assert.equal(positionStep({ ...control, degrees: 0 }, -1), undefined);
  assert.equal(positionStep({ ...control, degrees: 180 }, 1), undefined);
  assert.equal(positionStep({ ...control, degrees: undefined }, 1), undefined);
  assert.equal(positionStep({ ...control, blocked: true }, -1), undefined);
  assert.equal(positionStep({ ...control, connected: false }, -1), undefined);
  assert.equal(calibrationStop({ ...eye, home: NaN }, "min", control).adopt, undefined);
});

test("calibrationPoseLabel returns semantic labels matching direction for standard and jaw servos", () => {
  const byId = (id: string) => profile.servos.find(s => s.id === id)!;
  assert.deepEqual(["min", "home", "max"].map(k => calibrationPoseLabel({ ...byId("gaze_lr"), reverse: false }, k as "min" | "home" | "max")), ["Left", "Center", "Right"]);
  assert.deepEqual(["min", "home", "max"].map(k => calibrationPoseLabel({ ...byId("gaze_lr"), reverse: true }, k as "min" | "home" | "max")), ["Right", "Center", "Left"]);
  assert.deepEqual(["min", "home", "max"].map(k => calibrationPoseLabel({ ...byId("gaze_ud"), reverse: false }, k as "min" | "home" | "max")), ["Down", "Center", "Up"]);
  assert.deepEqual(["min", "home", "max"].map(k => calibrationPoseLabel({ ...byId("gaze_ud"), reverse: true }, k as "min" | "home" | "max")), ["Up", "Center", "Down"]);
  assert.deepEqual(["min", "home", "max"].map(k => calibrationPoseLabel({ ...byId("lid_tl"), reverse: false }, k as "min" | "home" | "max")), ["Closed", "Neutral", "Open"]);
  assert.deepEqual(["min", "home", "max"].map(k => calibrationPoseLabel({ ...byId("lid_tl"), reverse: true }, k as "min" | "home" | "max")), ["Open", "Neutral", "Closed"]);
  assert.deepEqual(["min", "home", "max"].map(k => calibrationPoseLabel({ ...byId("JL"), reverse: true }, k as "min" | "home" | "max")), ["Open", "Closed", "Closed"]);
  assert.deepEqual(["min", "home", "max"].map(k => calibrationPoseLabel({ ...byId("JR"), reverse: false }, k as "min" | "home" | "max")), ["Closed", "Closed", "Open"]);
});

test("sweepReference loops smoothly through all stops for standard and jaw motors", () => {
  const eye = profile.servos.find(s => s.id === "gaze_ud")!;
  assert.equal(sweepReference(eye, 0).value, 0.5);
  assert.equal(sweepReference(eye, 600).target, "min");
  assert.equal(sweepReference(eye, 600).value, 0);
  assert.equal(sweepReference(eye, 1300).target, "home");
  assert.equal(sweepReference(eye, 1300).value, 0.5);
  assert.equal(sweepReference(eye, 2000).target, "max");
  assert.equal(sweepReference(eye, 2000).value, 1);
  assert.equal(sweepReference(eye, 2700).target, "home");
  assert.equal(sweepReference(eye, 2700).value, 0.5);

  const jaw = profile.servos.find(s => s.id === "JL")!; // reverse: true
  assert.equal(sweepReference(jaw, 0).value, 0);
  assert.equal(sweepReference(jaw, 700).target, "min");
  assert.equal(sweepReference(jaw, 700).value, 1);
  assert.equal(sweepReference(jaw, 1600).target, "home");
  assert.equal(sweepReference(jaw, 1600).value, 0);
});
