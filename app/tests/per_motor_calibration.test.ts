import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { angle, defaultAngle, defaults, endpoint, naturalAnchor, normalized, type Servo } from "../shared/hardware";
import { rest } from "../shared/model";
import ServoInspector from "../src/ServoInspector";
import { calibrationAnchors, calibrationJogger, jogControl } from "../src/servoCalibration";
import { patchServo } from "../src/servoLayout";

const profile = defaults();
const servo = profile.servos[0];
const state = {
  profile, port: "mock", confirmed: true, emergency: true, calibrationReady: true,
  boardStatus: { boards: [true, true] as [boolean, boolean], bench: false },
  angles: {} as Record<string, number>, pose: rest, wide: false, jawLinked: true, busy: false, wiringChanged: false,
};
const noop = () => {};
function inspector(applied: Servo, patch: Partial<typeof state> = {}, draft = applied) {
  const current = { ...state, ...patch };
  return renderToStaticMarkup(createElement(ServoInspector, {
    servo: draft, applied, appliedAddress: profile.addresses[applied.board],
    control: jogControl(applied, current), busy: current.busy, wide: current.wide, linked: current.jawLinked,
    onWide: noop, onLinked: noop, onChange: noop,
    onJog: () => assert.fail("unexpected movement"), onPosition: () => assert.fail("unexpected positioning"),
  }));
}

test("first positioning is an explicit blank target while steps and capture wait for a per-route ACK", () => {
  const control = jogControl(servo, state);
  assert.equal(control.canPosition, true);
  assert.equal(control.degrees, undefined);
  assert.equal(control.blocked, true);
  const html = inspector(servo);
  assert.match(html, /aria-label="首次目标角度"[^>]*value=""/);
  assert.match(html, /disabled="">仅定位此路/);
  assert.match(html, /首次定位可能大幅转动/);
  assert.doesNotMatch(html, /请先归位|当前目标|−1°|\+1°/);
  for (const label of ["最小", "最大"])
    assert.match(html, new RegExp('<button type="button" disabled="">设为' + label));
  assert.match(inspector(servo, { wide: true }), /aria-label="首次目标角度"[^>]*min="0" max="180"/);
});

test("single-channel steps use only that endpoint's acknowledgement and never enter the full-motion sender", async () => {
  const jog = calibrationJogger(async () => assert.fail("J/F must stay locked"), () => assert.fail("unexpected preview"));
  const angles = { [endpoint(servo)]: servo.min };
  const control = jogControl(servo, { ...state, angles });
  assert.equal(control.degrees, servo.min);
  assert.equal(control.blocked, false);
  assert.equal(control.canPosition, false);
  assert.equal(control.calibrationOnly, true);
  await jog(profile, servo, servo.min + 1, control);
  const html = inspector(servo, { angles });
  assert.match(html, /disabled="">−1°/);
  assert.match(html, /title="点动至 91°">\+1°/);
  assert.doesNotMatch(html, /仅定位此路/);
  assert.match(html, /以当前目标 90° 设为最大/);
  assert.match(html, /默认·睁眼/);
  assert.match(inspector(profile.servos[1], { angles }), /仅定位此路/);
  assert.match(inspector(servo, { angles: {} }), /仅定位此路/);
});

test("STOP, unsupported firmware, missing boards, busy and unconfirmed mappings cannot start or resume calibration", () => {
  const locks: Partial<typeof state>[] = [
    { calibrationReady: false }, { confirmed: false }, { busy: true }, { wiringChanged: true },
    { boardStatus: { boards: [true, false], bench: false } },
    { boardStatus: { boards: [false, true], bench: false } },
    { boardStatus: { boards: [true, false], bench: true } },
  ];
  for (const lock of locks) {
    assert.doesNotMatch(inspector(servo, lock), /仅定位此路/);
    const control = jogControl(servo, { ...state, ...lock, angles: { [endpoint(servo)]: servo.mid } });
    assert.equal(control.blocked, true);
    assert.ok(!control.canPosition);
  }
  assert.doesNotMatch(inspector(servo, {}, { ...servo, ch: 15 }), /仅定位此路/);
  assert.doesNotMatch(inspector(servo, { port: "" }), /仅定位此路/);
  assert.doesNotMatch(inspector(servo, { emergency: false }), /仅定位此路/);
});

test("linked jaws cannot enter single-channel CAL even with aligned acknowledgements", () => {
  const jaw = profile.servos.find(s => s.id === "JR")!;
  const linked = inspector(jaw);
  assert.match(linked, /解除机械联接后选单独调试/);
  assert.doesNotMatch(linked, /仅定位此路/);
  assert.match(inspector(jaw, { jawLinked: false }), /仅定位此路/);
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
      const count = closedJaw || openLid ? 2 : 3;
      assert.equal(anchors.length, count, draft.id);
      assert.equal(html.match(/class="rh-calibration-field"/g)?.length, count);
      assert.equal(html.match(/>设为[^<]+<\/button>/g)?.length, count);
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
        assert.deepEqual(normal, closedJaw ? ["默认·闭嘴", "张嘴"] : ["闭眼", "默认·睁眼"]);
        assert.doesNotMatch(html, /默认位角度|设为默认位/);
      } else {
        assert.equal(anchors[1].key, "home");
        if (draft.dof === "gaze_lr") assert.deepEqual(normal, ["向左", "平视", "向右"]);
        else if (draft.dof === "gaze_ud") assert.deepEqual(normal, ["向下", "平视", "向上"]);
        else assert.deepEqual(normal, ["下压", "自然", "上抬"]);
      }
    }
  }
});

test("an off-center gaze maps its three visible fields to the edited commands", () => {
  const gaze = profile.servos.find(s => s.id === "gaze_ud")!;
  const draft = { ...gaze, min: 74, home: 93, max: 112 };
  const html = inspector(gaze, {}, draft);
  for (const [label, value] of [["最小", 74], ["默认位", 93], ["最大", 112]])
    assert.match(html, new RegExp('aria-label="' + label + '角度"[^>]*value="' + value + '"'));
});
