import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Group } from "three";
import { defaults, loadProfileData } from "../shared/hardware";
import { newProject, rest } from "../shared/model";
import Hardware from "../src/Hardware";
import ExportDialog from "../src/ExportDialog";
import { castsPartShadow, watchContextRestore } from "../src/Viewport";
import { dropPosition } from "../electron/smoke";

const noop = () => {};
const props = {
  profile: defaults(), pose: rest, profileStatus: "ready" as const, review:null, onReview:noop,
  boardStatus: { boards: [true, false] as [boolean, boolean], bench: false },
  calibration: { mode: "locked" as const, revision: 0, angles: {} },
  open:true, focusServoId:"gaze_lr", onSelectServo:noop, onEditState:noop,
  angles:{}, emergency:true, port:"test", logs:[],
  save:async () => {}, notify:noop, onPreview:noop,
};
test("one workspace exposes the connection, wiring, calibration and file actions with missing-board interlocks", () => {
  const html = renderToStaticMarkup(createElement(Hardware, props));
  assert.doesNotMatch(html, /class="scrim"|aria-modal="true"|drawer-tabs|role="tab"/);
  assert.match(html, /关闭舵机 V\+ 电源.*0x41/);
  assert.match(html, /<button disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*回默认位/);
  for (const label of ["USB 串口", "驱动板地址", "板 0 地址", "板 1 地址", "实体控制",
    "串口日志", "导入接线档案", "导出当前草稿", "应用配置", "实体点动锁定"])
    assert.ok(html.includes(label), label);
  assert.equal((html.match(/data-servo-id=/g) ?? []).length, 21);
  assert.equal((html.match(/>设为默认位</g) ?? []).length, 1);
  assert.match(html, /<output[^>]*>未知<\/output>/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>设为最小/);
});

test("hardware distinguishes simulated targets and connected acknowledgements, and never displays a measured angle", () => {
  const offline = renderToStaticMarkup(createElement(Hardware, { ...props, port: "" }));
  assert.match(offline, /离线预览/);
  assert.doesNotMatch(offline, /无位置反馈|单板调试|hw-close|上一路|下一路/);
  assert.doesNotMatch(offline, /已确认指令|实测/);
  const ready = renderToStaticMarkup(createElement(Hardware, {
    ...props, emergency: false, angles: { "0:5": 114 },
    boardStatus: { boards: [true, true], bench: false },
  }));
  assert.match(ready, /实体点动已就绪/);
  assert.match(ready, /已确认指令/);
  assert.match(ready, />114°<\/output>/);
  assert.match(ready, /B0 0x40 CH5/);
  assert.doesNotMatch(ready, /实测/);
});

test("review persists visibly in calibration and recovery controls are reachable", () => {
  const review = loadProfileData({...defaults(), version:1, pwmUs:[1000,2000]});
  const html = renderToStaticMarkup(createElement(Hardware, {...props, review}));
  assert.match(html, /已按等脉宽将 v1/);
  assert.match(html, /应用配置/);
  assert.match(html, /恢复出厂默认 v2 档案/);
});

test("a locked export dialog disables both copy and save while retaining the connected STOP", () => {
  const render = (allowed: boolean) => renderToStaticMarkup(createElement(ExportDialog, {
    project:newProject(), profile:defaults(), firmwareSource:"", soundtrackMs:0, allowed,
    close:noop, notify:noop, onStop:noop,
  }));
  const actions = render(false).split('<footer class="export-actions">')[1];
  assert.equal(actions.match(/disabled=""/g)?.length, 2);
  assert.match(render(false), /确认前已锁定实体运动和 Arduino 导出/);
  assert.match(render(false), /急停 \(STOP\)/);
  assert.doesNotMatch(render(true).split('<footer class="export-actions">')[1], /disabled=""/);
});

test("context restoration invalidates a static canvas until its listener is disposed", () => {
  const canvas = new EventTarget();
  let dirty = 0;
  const dispose = watchContextRestore(canvas, () => dirty = 2);
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  assert.equal(dirty, 2);
  dirty = 0;
  dispose();
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  assert.equal(dirty, 0);
});

test("shadow policy excludes descendants of internal carriers, links, horns and servos", () => {
  const parent = new Group(), child = new Group();
  parent.add(child);
  for (const name of ["carrier_brow_l", "servo_JR", "link_gaze_lr", "horn_lid_tl", "FrontPlate"]) {
    parent.name = name;
    assert.equal(castsPartShadow(child), name === "FrontPlate");
  }
});

test("smoke drop tracks the measured ruler, placed clip tail and zoom including narrow tracks", () => {
  assert.equal(dropPosition(112, 1000, 420, 100), 582);
  assert.equal(dropPosition(-68, 1500, 840, 200), 872);
  assert.equal(dropPosition(22, 200, 190, 220), 221);
});
