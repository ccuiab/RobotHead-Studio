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
  lastAngles:{}, emergency:true, port:"test", logs:[], tab:0,
  close:noop, save:async () => {}, notify:noop, onPose:noop, onStop:noop,
};
test("Hardware renders an available STOP on every connected tab, plus the actual board interlocks and wiring guide", () => {
  for (const tab of [0, 1, 2]) {
    const html = renderToStaticMarkup(createElement(Hardware, {...props, tab}));
    assert.match(html, /class="danger emergency-stop"/);
    assert.match(html, /急停 \(STOP\)/);
    assert.match(html, /关闭舵机 V\+ 电源.*0x41/);
    if (tab === 0) {
      assert.match(html, /<button disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*回自然姿态/);
      for (const part of ["逻辑 VCC 接 5V", "独立 5–6V 大电流电源", "共 GND", "断电核对 A0", "先取下舵臂", "50% 中位", "机械限位"])
        assert.ok(html.includes(part), part);
      assert.match(html, /单板调试模式（确认仅接入 1 块驱动板，另一块已断电\/断开）/);
    } else if (tab === 1) {
      assert.match(html, /请先归位确认当前位置后再逐度扩程/);
      assert.match(html, /<output[^>]*>未知<\/output>/);
    }
  }
});

test("review persists visibly in calibration and recovery controls are reachable", () => {
  const review = loadProfileData({...defaults(), version:1, pwmUs:[1000,2000]});
  const html = renderToStaticMarkup(createElement(Hardware, {...props, review, tab:2}));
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
