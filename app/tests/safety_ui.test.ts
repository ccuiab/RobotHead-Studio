import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Group } from "three";
import { commandedAngles, defaults, frames, loadProfileData } from "../core/hardware";
import { compileTimeline } from "../core/motion";
import { newProject, rest } from "../core/model";
import Hardware from "../src/hardware/Hardware";
import EmergencyStop from "../src/EmergencyStop";
import ExportDialog from "../src/ExportDialog";
import { castsPartShadow, watchContextRestore } from "../src/viewport/Viewport";
import { dropPosition } from "../electron/smoke";

const noop = () => {};
const props = {
  profile: defaults(), profileStatus: "ready" as const, review:null, onReview:noop,
  boardStatus: { boards: [true, false] as [boolean, boolean], bench: false },
  calibration: { mode: "locked" as const, revision: 0, angles: {} },
  open:true, focusServoId:"gaze_lr", onSelectServo:noop, onEditState:noop,
  angles:{}, emergency:true, port:"test", logs:[],
  save:async () => {}, notify:noop,
};
test("one workspace exposes the connection, wiring, calibration and file actions with missing-board interlocks", () => {
  const html = renderToStaticMarkup(createElement(Hardware, props));
  assert.doesNotMatch(html, /\p{Script=Han}/u);
  assert.doesNotMatch(html, /class="scrim"|aria-modal="true"|drawer-tabs|role="tab"/);
  assert.match(html, /Turn off servo V\+.*0x41/);
  assert.match(html, /<button disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Go Home/);
  for (const label of ['aria-label="Port"', "Board Addresses", "Board 0 address", "Board 1 address", "Nano connected", "B1 · 0x41 · Offline",
    "Serial log", "Import profile", "Export draft", "Apply and save profile", 'data-state="locked"'])
    assert.ok(html.includes(label), label);
  assert.equal((html.match(/data-servo-id=/g) ?? []).length, 21);
  assert.match(html, /aria-label="Target Board"/);
  assert.match(html, /aria-label="Target Channel"/);
  assert.match(html, /type="range"[^>]*disabled=""/);
  assert.equal(html.match(/data-step="-?1" disabled=""/g)?.length, 2);
  // No jaw linkage indicators or aliases; all 21 × 3 calibration inputs are editable.
  assert.doesNotMatch(html, /data-jaw-link|Jaw mode|same-stop/);
  assert.equal((html.match(/class="rh-motors-angle"[^>]*><input type="number"/g) ?? []).length, 63);
  // 3D pose preview pill renders Min / Home / Max buttons and sweep play toggle.
  assert.match(html, /aria-label="3D pose preview"/);
  assert.equal((html.match(/data-reference-target=/g) ?? []).length, 3);
  assert.match(html, /data-reference-sweep=/);
});

test("hardware distinguishes offline and connected direct angle control", () => {
  const offline = renderToStaticMarkup(createElement(Hardware, { ...props, port: "" }));
  assert.match(offline, /Offline/);
  assert.doesNotMatch(offline, /No feedback|Single board|hw-close|Previous motor|Next motor/);
  assert.doesNotMatch(offline, /Measured/);
  const online = (angles: Record<string, number>) => renderToStaticMarkup(createElement(Hardware, {
    ...props, emergency: false, angles,
    boardStatus: { boards: [true, true], bench: false },
  }));
  const home = commandedAngles(frames(props.profile, rest));
  assert.match(online({ "0:5": 114 }), /disabled="" aria-description="Position unknown/);
  assert.match(online({ ...home, "0:0": 163 }), /disabled="" aria-description="[^"]*outside limits/);
  const ready = online({ ...home, "0:5": 114 });
  assert.match(ready, /data-state="unlocked"/);
  assert.match(ready, /aria-label="Target angle"[^>]*value="114"/);
  assert.match(ready, /B0 \(0x40\)/);
  assert.doesNotMatch(ready, /Measured/);
});

test("review persists visibly in calibration and recovery controls are reachable", () => {
  const review = loadProfileData({...defaults(), version:1, pwmUs:[1000,2000]});
  const html = renderToStaticMarkup(createElement(Hardware, {...props, review}));
  assert.match(html, /Converted v1.*equal pulse widths/);
  assert.match(html, /apply the profile/);
  assert.match(html, /Load factory profile/);
});

test("a locked export dialog disables both copy and save while retaining the connected STOP", () => {
  const render = (allowed: boolean) => renderToStaticMarkup(createElement(ExportDialog, {
    motion:compileTimeline(newProject()), profile:defaults(), firmware:{ live:"", standalone:"" }, soundtrackMs:0, allowed,
    close:noop, notify:noop, onStop:noop,
  }));
  assert.match(render(true), />Standalone Firmware<\/button>.*>Live Firmware<\/button>/s);
  const actions = render(false).split('<footer class="export-actions">')[1];
  assert.equal(actions.match(/disabled=""/g)?.length, 2);
  assert.match(render(false), /Motion and Arduino export locked/);
  assert.match(render(false), /aria-label="Emergency stop".*STOP/);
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

test("both workspaces show board and lock states, with sync unavailable in Hardware", () => {
  for (const open of [false, true]) {
    const html = renderToStaticMarkup(createElement(Hardware, { ...props, open, emergency: false, angles: commandedAngles(frames(props.profile, rest)),
      boardStatus: { boards: [true, true], bench: false }, onSync: noop }));
    assert.match(html, /<span class="lock-state" data-state="unlocked"/);
    assert.match(html, /B0 · 0x40 · Online/);
    assert.match(html, /B1 · 0x41 · Online/);
    assert.match(html, /Go Home/);
    assert.equal(/type="checkbox" disabled=""/.test(html.split('class="sync"')[1].split('<\/label>')[0]), open);
    assert.doesNotMatch(html, /Control.*Single motor/);
  }
});

test("STOP stays visible offline and becomes actionable with a connected handler", () => {
  const offline = renderToStaticMarkup(createElement(EmergencyStop, {}));
  const connected = renderToStaticMarkup(createElement(EmergencyStop, { onStop: noop }));
  for (const markup of [offline, connected]) assert.match(markup, /aria-label="Emergency stop".*STOP/);
  assert.match(offline, /disabled="".*Connect Nano/);
  assert.doesNotMatch(connected, /disabled=""/);
});
