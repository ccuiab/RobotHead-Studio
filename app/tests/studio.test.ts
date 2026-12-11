import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { frames, defaults } from "../shared/hardware";
import {
  compileClip,
  evaluateTimeline,
  insertClip,
  evaluateTimelineDiagnostics,
  groupIds,
  groups,
  groupNames,
  labels,
  rest,
  newProject,
  preset,
  projectLimitMs,
  storeClip,
  tracks,
  trackNames,
  trackOf,
  moveOrResizeInstance,
  deleteInstance,
  validateProject,
  type Clip,
  type Group,
  type Project,
} from "../shared/model";
import { Editor, Library, compileStudioTimeline, firstClipItem, openDraft, standaloneDraftPose, timelineEditorSelection, trackColor } from "../src/Editor";
import { servoSpecList } from "../shared/servoSpecs";
import { applyPose } from "../src/Viewport";
import Timeline, { rulerWindow } from "../src/Timeline";
import { standalonePreview } from "../src/transport";

test("insertion can end at 24 hours but cannot shift past it", () => {
  const p = newProject(),
    c = p.clips[0];
  const end = insertClip(p, c, projectLimitMs - c.durationMs);
  assert.equal(validateProject(end), end);
  assert.throws(
    () => insertClip(end, c, projectLimitMs - c.durationMs - 10),
    /24 小时/,
  );
  assert.equal(end.items.length, 1);
  assert.throws(() =>
    validateProject({
      ...end,
      items: [{ ...end.items[0], startMs: end.items[0].startMs + 1 }],
    }),
  );
});

test("screen-left/right presets align joystick, both GLB eyes and default CH5", async () => {
  const bytes = await readFile("public/models/robot_head.glb");
  const { scene } = await new GLTFLoader().parseAsync(
    Uint8Array.from(bytes).buffer,
    "",
  );
  scene.traverse((o) => {
    o.userData.base = o.position.clone();
  });
  const project = newProject();
  for (const [name, x, degrees] of [
    ["向左看", 0, 60],
    ["向右看", 1, 120],
  ] as const) {
    const state = openDraft(project.clips.find((c) => c.name === name)!);
    const pose = compileClip(state.draft)(state.draft.durationMs);
    assert.equal(pose.gaze_lr, x);
    const html = renderToStaticMarkup(
      createElement(Editor, {
        state,
        project,
        profile: defaults(),
        active: "gaze",
        selectSignal: 0,
        follow: false,
        update() {},
        setActive() {},
        onSave() {},
        onPreview() {},
        onFollow() {},
      }),
    );
    assert.ok(html.includes("left:" + x * 100 + "%;top:50%"));
    assert.match(html, new RegExp(x * 100 + "% · " + degrees + "°"));
    assert.match(html, /aria-label="上下视线"/);
    assert.doesNotMatch(html, /独立通道精调|添加变化段|step-strip/);
    applyPose(scene, pose);
    for (const side of ["L", "R"])
      assert.equal(
        scene.getObjectByName("eye_" + side)!.rotation.y,
        (x - 0.5) * (Math.PI / 3),
      );
    assert.match(
      frames(defaults(), pose)[0],
      new RegExp("[,:]5=" + degrees + "(,|$)"),
    );
  }
});

test("expanded modules always expose calibrated target sliders and the reset selection button", () => {
  const project = newProject();
  const profile = defaults();
  const render = (clip: Clip, active: Group, selectedStep = 0) =>
    renderToStaticMarkup(
      createElement(Editor, {
        state: { ...openDraft(clip), selectedStep },
        project,
        profile,
        active,
        selectSignal: 0,
        follow: false,
        update() {},
        setActive() {},
        onSave() {},
        onPreview() {},
        onFollow() {},
      }),
    );
  const action = preset("全模块", { ...rest }, 500);
  for (const group of groupIds) {
    const html = render(action, group);
    for (const d of groups[group])
      assert.ok(html.includes('aria-label="' + labels[d] + '"'));
    assert.equal(html.match(/type="range"/g)?.length, groups[group].length);
    assert.equal(html.match(/ · [0-9]+°/g)?.length, groups[group].length);
    assert.match(html, /所选归自然位/);
    assert.doesNotMatch(html, /变化方式|相对增减|min="-1"/);
  }
  const blink = project.clips.find((c) => c.name === "双眼眨眼")!;
  const second = render(blink, "lids", 1);
  assert.match(second, /aria-pressed="true">第2段<\/button>/);
  assert.doesNotMatch(second, /\d+\s*ms/);
  assert.match(second, /闭眼/);
  assert.equal(second.match(/type="range"/g)?.length, 4);
  const fast = render(preset("过快", { gaze_lr: 0 }, 1), "gaze");
  for (const html of [second, fast]) {
    assert.doesNotMatch(html, /执行时长|(?:最快|最短|实体行程)\s*≥|duration-field|min-duration|duration-warning|设为最快/);
    assert.match(html, /速度曲线/);
    assert.match(html, /试播/);
    assert.match(html, /aria-label="动作名称"/);
  }
  assert.match(second, /更新动作/);
  assert.match(second, /另存为/);
  assert.match(fast, /存入动作库/);
  assert.match(render(preset("空", {}), "jaw"), /请至少勾选一个模块/);
});

test("library cards omit timing and each blink or wink placement starts at 220 ms", () => {
  const project = newProject();
  const noop = () => {};
  for (const name of ["双眼眨眼", "左眼 Wink"]) {
    const clip = project.clips.find(c => c.name === name)!;
    const html = renderToStaticMarkup(createElement(Library, {
      project: { ...project, clips: [clip] }, add: noop, edit: noop, preview: noop, remove: noop,
    }));
    assert.ok(html.includes(`<b>${name}</b>`));
    assert.match(html, /class="module-badge"[^>]*>眼皮<\/span>/);
    for (const title of ["试播", "编辑", "加入时间轴", "删除"])
      assert.ok(html.includes(`title="${title}"`));
    assert.doesNotMatch(html, /\d+\s*(?:秒|ms)/);

    const first = insertClip(project, clip, 0);
    assert.equal(first.items[0].durationMs, 220);
    const resized = moveOrResizeInstance(first, first.items[0].id, { durationMs: 440 })!;
    const next = insertClip(resized, clip, 500);
    assert.deepEqual(next.items.map(item => item.durationMs), [440, 220]);
  }
});

test("opening a relative clip converts each sparse step to its target for editing", () => {
  const clip: Clip = {
    ...preset("变化段", {}, 500),
    steps: [
      {
        mode: "delta",
        easing: "linear",
        offsetMs: 0,
        durationMs: 100,
        values: { jaw_open: 0.6 },
      },
      {
        mode: "delta",
        easing: "linear",
        offsetMs: 200,
        durationMs: 150,
        values: { jaw_open: 0.3, gaze_lr: -0.3 },
      },
    ],
  };
  const state = openDraft(clip);
  assert.ok(state.draft.steps.every((s) => s.mode === "target"));
  assert.ok(clip.steps.every((s) => s.mode === "delta"));
  assert.equal(state.draft.steps[0].values.jaw_open, 0.6);
  assert.ok(Math.abs(state.draft.steps[1].values.jaw_open! - 0.9) < 1e-10);
  assert.equal(state.draft.steps[1].values.gaze_lr, 0.2);
});

test("opening an interrupted step resolves a relative target from the calibrated position at takeover", () => {
  const custom = defaults();
  custom.servos.find(s => s.id === "gaze_lr")!.max = 150;
  const clip = preset("折返", { gaze_lr: 1 }, 400);
  clip.steps[0].easing = "step";
  clip.steps.push({
    offsetMs: 75, durationMs: 80, mode: "delta", easing: "linear", values: { gaze_lr: -.5 },
  });
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  assert.equal(evaluateTimeline(p, 75, custom).gaze_lr, .75);
  assert.equal(evaluateTimeline(p, 155, custom).gaze_lr, .25);
  const other = openDraft(preset("其他", { jaw_open: 0 }));
  for (const state of [openDraft(clip, custom), timelineEditorSelection(other, clip, p.items[0], custom).draft])
    assert.equal(state.draft.steps[1].values.gaze_lr, .25);
});

test("updating a clip adds and removes lanes in each instance, including v1 rows without IDs", () => {
  const clip = preset("多轨", { gaze_lr: 0, jaw_open: 1 }, 300);
  let p = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  p = insertClip(p, clip, 800);
  const legacy = p.items.map(({ instanceId, ...row }) => row);
  for (const items of [p.items, legacy]) {
    const updated = {
      ...clip,
      steps: [{ ...clip.steps[0], values: { jaw_open: 0.8, lid_tl: 0 } }],
    };
    const next = storeClip({ ...p, items }, updated);
    assert.equal(validateProject(next), next);
    assert.deepEqual(
      next.items.map((i) => [i.startMs, i.track]),
      [
        [0, "jaw"],
        [800, "jaw"],
        [0, "lids"],
        [800, "lids"],
      ],
    );
    assert.deepEqual(
      next.items.filter((i) => i.track === "jaw").map((i) => i.id),
      p.items.filter((i) => i.track === "jaw").map((i) => i.id),
    );
  }
  const moved = {
    ...p,
    items: p.items.map((i) =>
      i.track === "jaw" ? { ...i, startMs: i.startMs + 80 } : i,
    ),
  };
  const expanded = storeClip(moved, {
    ...clip,
    steps: [
      { ...clip.steps[0], values: { ...clip.steps[0].values, lid_tl: 0 } },
    ],
  });
  assert.deepEqual(
    expanded.items.filter((i) => i.track === "lids").map((i) => i.startMs),
    [0, 800],
  );
});

test("a collision in a later instance rejects the whole clip update", () => {
  const clip = preset("扫视", { gaze_lr: 1 }, 200);
  const other = preset("占用", { lid_bl: 0 }, 200);
  let p = insertClip({ ...newProject(), clips: [clip, other] }, clip, 0);
  p = insertClip(insertClip(p, clip, 500), other, 550);
  const before = structuredClone(p);
  const updated = {
    ...clip,
    steps: [{ ...clip.steps[0], values: { gaze_lr: 1, lid_tl: 0 } }],
  };
  assert.throws(() => storeClip(p, updated), /眼皮.*500 ms.*重叠/);
  assert.deepEqual(p, before);
});

test("ruler reaches the right edge at minimum zoom and bounds the number of ticks on a day-long project", () => {
  const empty = rulerWindow(1400, 0, 28, 0);
  assert.equal(empty.width, 1400);
  assert.equal(empty.total, 50000);
  const far = rulerWindow(1400, 2000000, 28, projectLimitMs);
  assert.ok(far.first * far.step * 28 < 2000000);
  assert.ok(far.last * far.step * 28 >= 2001400);
  assert.ok(far.last - far.first < 30);
});

function renderTimeline(p: Project, selectedId: string | null = null, showPlayhead = true, time = 0) {
  const profile = defaults();
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(Timeline, {
      p,
      selectedId,
      onSelectItem: noop,
      ghost: null,
      onDragProject: noop,
      profile,
      diagnostics: evaluateTimelineDiagnostics(p, profile),
      time,
      showPlayhead,
      wave: null,
      playing: false,
      shortcuts: false,
      preview: null,
      sync: false,
      togglePreview: noop,
      onSync: noop,
      play: noop,
      pause: noop,
      seek: noop,
      zero: noop,
      music: noop,
      commit: noop,
      add: noop,
      notify: noop,
    }),
  );
}

test("the timeline cursor is mounted at the current time only when the viewport follows the playhead", () => {
  const p = newProject();
  const timeline = renderTimeline(p, null, true, 1200);
  const standalone = renderTimeline(p, null, false, 1200);
  assert.match(timeline, /class="playhead" style="left:244px"/);
  assert.doesNotMatch(standalone, /class="playhead"/);
  for (const html of [timeline, standalone]) assert.match(html, /00:01\.200/);
});

function propertiesAfterDelete(html: string) {
  const match = html.match(/<div class="properties">.*?删除<\/button>(.*)<\/div><\/section>$/s);
  assert.ok(match, "expected the selected properties row to contain the delete button");
  return match[1];
}

test("jaw step diagnostics retain peak speeds and the properties row warns only at or below 144 ms", () => {
  const clip = preset("张嘴", { jaw_open: 1 }, 90);
  clip.steps[0].easing = "step";
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const item = p.items[0];
  function renderAt(durationMs: number, expectedPeak: number) {
    const resized = moveOrResizeInstance(p, item.id, { durationMs })!;
    const { speeds } = evaluateTimelineDiagnostics(resized, defaults());
    assert.equal(speeds.get(item.id)?.peakDegPerSec, expectedPeak);
    const html = renderTimeline(resized, item.id);
    assert.doesNotMatch(html, /class="peak-speed"/);
    return html;
  }
  const short = renderAt(90, 400);
  assert.equal(propertiesAfterDelete(short),
    '<output class="min-duration" role="status">⚠ 最短 ≥ 144ms（左下颌 JL）</output>' +
    '<button class="repair-duration">修正为最短 (144ms)</button>');

  const atLimit = renderAt(144, 250);
  assert.equal(propertiesAfterDelete(atLimit),
    '<output class="min-duration" role="status">⚠ 已达物理最快耗时 144ms（左下颌 JL）</output>');
  assert.doesNotMatch(atLimit, /too-fast|repair-duration/);

  const aboveLimit = renderAt(400, 250);
  assert.doesNotMatch(aboveLimit, /too-fast|min-duration|repair-duration/);
  assert.equal(propertiesAfterDelete(aboveLimit), "");
});

test("Studio seeking, live drafts and preview send the same jaw pose for the slower calibrated servo", () => {
  const custom = defaults();
  Object.assign(custom.servos.find(s => s.id === "JR")!, { mid: 125, max: 160 });
  const clip = preset("张嘴", { jaw_open: 1 }, 400);
  clip.steps[0].easing = "step";
  const halfwayMs = 140;
  clip.steps.push({ ...clip.steps[0], durationMs: halfwayMs, values: { gaze_lr: .5 } });
  const state = { ...openDraft(clip), selectedStep: 1 };
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const item = p.items.find(i => i.track === "jaw")!;
  const floor = evaluateTimelineDiagnostics(p, custom).minDurations.get(item.id)!;
  assert.deepEqual([floor.minMs, floor.bottleneckServoId], [280, "JR"]);
  for (const pose of [
    compileStudioTimeline(p, null, custom)(halfwayMs),
    compileStudioTimeline(p, { ...state, modified: true }, custom)(halfwayMs),
    standaloneDraftPose(state, false, custom),
    standalonePreview(clip, false, custom).poseAt(halfwayMs),
    compileClip(clip, rest, true, custom)(halfwayMs),
  ]) {
    assert.equal(pose.jaw_open, .5);
    assert.match(frames(custom, pose)[1], /^F,1:0=72,1=125,/);
  }
});

test("timeline renders linked warnings with physical travel and clears them when the upstream pose changes", () => {
  const left = preset("左看挑眉", { gaze_lr: 0, brow_l_head: 0.5 }, 150);
  const right = preset("向右", { gaze_lr: 1 }, 500);
  const clear = insertClip(
    { ...newProject(), clips: [left, right] },
    left,
    600,
  );
  const selected = clear.items[0].id;
  const initial = renderTimeline(clear, selected);
  assert.match(initial, /时长 \/ 速度 \(ms\) <input[^>]*min="113"/);
  assert.doesNotMatch(initial, /too-fast|⏱|min-duration|repair-duration/);

  const flagged = renderTimeline(insertClip(clear, right, 0), selected);
  assert.match(flagged, /⚠ 最短 ≥ 225ms（左右视线）/);
  assert.match(flagged, /时长 \/ 速度 \(ms\) <input[^>]*min="225"/);
  assert.match(flagged, /修正为最短 \(225ms\)/);
  assert.equal(flagged.match(/class="timeline-item selected too-fast /g)?.length, 2);
  assert.equal(
    flagged.match(/物理最短需 225 ms，当前 150 ms（受限于 左右视线 60°）/g)
      ?.length,
    2,
  );
  assert.match(flagged, /⏱/);
});

test("activating a timeline row seeks to its placed end, opens the clicked module and renders the whole timeline there", () => {
  let project = newProject();
  for (const [name,start] of [["惊讶抬头",0],["大笑",1500]] as const)
    project = insertClip(project, project.clips.find(c => c.name === name)!, start, 925);
  const original = openDraft(preset("草稿", { gaze_lr: .27 }, 500));
  for (const [name, track, group, label, value] of [
    ["惊讶抬头", "brows", "brows", "左眉头", 1],
    ["惊讶抬头", "gaze", "gaze", "上下视线", 1],
    ["大笑", "jaw", "jaw", "下颌开合", .9],
    ["大笑", "lips", "lips", "左上唇", .6],
    ["大笑", "cheeks", "cheeks", "左上嘴角", 1],
  ] as const) {
    const clip = project.clips.find(c => c.name === name)!;
    const item = project.items.find(i => i.track === track && i.clipId === clip.id)!;
    const selection = timelineEditorSelection(original, clip, item);
    assert.equal(selection.tab, "edit");
    assert.equal(selection.group, group);
    assert.equal(selection.draft.draft.id, item.clipId);
    assert.equal(selection.displaced, false);
    const html = renderToStaticMarkup(createElement(Editor, {
      state: selection.draft, project, profile: defaults(), active: selection.group, selectSignal: 1, follow: false,
      update() {}, setActive() {}, onSave() {}, onPreview() {}, onFollow() {},
    }));
    assert.match(html, new RegExp('data-group="' + group + '" class="mechanism open"'));
    assert.match(html, new RegExp('aria-label="动作名称"[^>]*value="' + name + '"'));
    assert.match(html, new RegExp('aria-label="' + label + '"[^>]*value="' + value + '"'));
    assert.equal(selection.time, item.startMs + 925);
    const pose = compileStudioTimeline(project, selection.draft)(selection.time);
    assert.deepEqual(pose, evaluateTimeline(project, item.startMs + item.durationMs));
    assert.equal(pose.brow_l_head, 1);
    assert.equal(pose.jaw_open, name === "大笑" ? .9 : 0);
  }
});

test("timeline selection preserves a modified draft and its selected step, and marks a displaced draft for undo", () => {
  const source = newProject().clips.find(c => c.name === "双眼眨眼")!;
  const edited = { ...openDraft(source), modified:true, selectedStep:1, draft:{ ...source, name:"尚未入库的眨眼" } };
  const p = insertClip({ ...newProject(), clips:[source] }, source, 0);
  const same = timelineEditorSelection(edited, source, p.items[0]);
  assert.equal(same.draft, edited);
  assert.equal(same.draft.selectedStep, 1);
  assert.equal(same.displaced, false);
  const cheeks = preset("嘴角", { cheek_ul:0 }, 420);
  const row = insertClip({ ...p, clips:[...p.clips, cheeks] }, cheeks, 150).items.at(-1)!;
  const switched = timelineEditorSelection(edited, cheeks, row);
  assert.equal(switched.group, "cheeks");
  assert.equal(switched.displaced, true);
  assert.equal(switched.draft.modified, false);
  assert.equal(edited.draft.name, "尚未入库的眨眼");
});

test("the seven timeline rows and editor modules share exact labels, channel order and badge colors", async () => {
  const keys = ["gaze", "lids", "brows", "jaw", "lips", "cheeks", "tongue"];
  const names = ["眼球", "眼皮", "眉毛", "下颌", "嘴唇", "嘴角", "舌头"];
  assert.deepEqual(groupIds, keys);
  assert.deepEqual(tracks, keys);
  assert.deepEqual(tracks.map(t => trackNames[t]), names);
  assert.equal(trackNames, groupNames);
  assert.deepEqual(groups.brows, ["brow_l_head", "brow_r_head", "brow_l_tail", "brow_r_tail"]);
  for (const track of tracks) for (const channel of groups[track]) assert.equal(trackOf(channel), track);
  assert.equal(new Set(tracks.map(t => trackColor[t])).size, 7);

  const project = newProject();
  const all = project.clips.find(c => c.name === "全部归自然位")!;
  const placed = insertClip(project, all, 0);
  const timeline = renderTimeline({ ...placed, items: [...placed.items].reverse() }, placed.items[0].id);
  const editor = renderToStaticMarkup(createElement(Editor, {
    state: openDraft(all), project, profile: defaults(), active: "cheeks", selectSignal: 0, follow: false,
    update() {}, setActive() {}, onSave() {}, onPreview() {}, onFollow() {},
  }));
  assert.deepEqual([...timeline.matchAll(/data-track="([^"]+)"/g)].map(m => m[1]), keys);
  assert.deepEqual([...editor.matchAll(/data-group="([^"]+)"/g)].map(m => m[1]), keys);
  assert.deepEqual([...editor.matchAll(/aria-label="包含([^"]+)"/g)].map(m => m[1]), names);
  assert.deepEqual([...timeline.matchAll(/class="module-badge"[^>]*>([^<]+)<\/span>/g)].map(m => m[1]), names);
  for (const t of tracks) {
    assert.ok(timeline.includes(`background:${trackColor[t]}"></i>${trackNames[t]}`));
    assert.ok(editor.includes(`--track:${trackColor[t]}">${groupNames[t]}</span>`));
  }
  const readme = await readFile("../README.md", "utf8");
  for (const copy of [timeline, editor, readme, ...servoSpecList.map(s => s.mountNote)])
    assert.doesNotMatch(copy, /[脸上下]颊|[嘴]型/u);
});

test("placed live edits use instance timing, concurrent tracks and follow at the playhead", () => {
  const project = newProject();
  const gaze = project.clips.find(c => c.name === "抬头")!;
  const smile = project.clips.find(c => c.name === "微笑")!;
  let p = insertClip({ ...project, follow: true }, gaze, 1900, 200);
  p = insertClip(insertClip(p, gaze, 250, 800), smile, 100, 700);
  const first = firstClipItem(p, gaze.id)!;
  assert.equal(first.startMs + first.durationMs, 1050);
  const draft = { ...gaze, steps: [{ ...gaze.steps[0], values: { gaze_ud: .08 } }] };
  const edited = { ...openDraft(draft), modified: true };
  const live = compileStudioTimeline(p, edited);
  const withDraft = { ...p, clips: p.clips.map(c => c.id === gaze.id ? draft : c) };
  for (const t of [0, 250, 650, 1050, 2000, 2200]) {
    assert.deepEqual(live(t), evaluateTimeline(withDraft, t));
    assert.equal(live(t).cheek_ul, evaluateTimeline(p, t).cheek_ul);
    assert.deepEqual(compileStudioTimeline(p, null)(t), evaluateTimeline(p, t));
  }
  assert.notEqual(live(650).gaze_ud, evaluateTimeline(p, 650).gaze_ud);
  assert.equal(live(1050).lid_tl, evaluateTimeline(withDraft, 1050).lid_tl);
});

test("an unplaced draft shows the selected step from rest, independently of the timeline", () => {
  const project = newProject();
  const laugh = project.clips.find(c => c.name === "大笑")!;
  const p = insertClip(project, laugh, 120);
  const blink = openDraft(p.clips.find(c => c.name === "双眼眨眼")!);
  assert.equal(firstClipItem(p, blink.draft.id), undefined);
  assert.equal(evaluateTimeline(p, 1320).jaw_open, .9);
  assert.deepEqual(standaloneDraftPose(blink, false), { ...rest, lid_tl: 0, lid_tr: 0, lid_bl: 0, lid_br: 0 });
  assert.deepEqual(standaloneDraftPose({ ...blink, selectedStep: 1 }, false), rest);

  const draft = preset("草稿", { gaze_ud: .5 }, 400);
  assert.deepEqual(standaloneDraftPose(openDraft(draft), true), rest);
  const edited = { ...draft, steps: [{ ...draft.steps[0], values: { gaze_ud: 0, lip_ul: .2 } }] };
  assert.deepEqual(standaloneDraftPose({ ...openDraft(edited), modified: true }, true),
    { ...rest, gaze_ud: 0, lip_ul: .2, lid_tl: .6, lid_tr: .6 });
  const stored = storeClip(p, edited);
  assert.deepEqual(compileStudioTimeline(stored, null)(1320), evaluateTimeline(p, 1320));
});

test("drag previews, committed edits, deletion and history all sample the shown project at the same time", () => {
  const project = newProject();
  const clip = project.clips.find(c => c.name === "大笑")!;
  const original = insertClip(project, clip, 200, 800);
  const row = original.items[0].id;
  const moved = moveOrResizeInstance(original, row, {startMs: 800})!;
  const resized = moveOrResizeInstance(moved, row, {durationMs: 200})!;
  const deleted = deleteInstance(resized, row);
  const t = 925;
  assert.notEqual(evaluateTimeline(original, t).lip_ul, evaluateTimeline(moved, t).lip_ul);
  assert.notEqual(evaluateTimeline(resized, t).cheek_ul, evaluateTimeline(moved, t).cheek_ul);
  for (const shown of [original, moved, original, resized, deleted, resized, deleted])
    assert.deepEqual(compileStudioTimeline(shown, null)(t), evaluateTimeline(shown, t));
});

test("the timeline always reserves one fixed 40px properties row, including while a repair is offered", async () => {
  const fast = preset("快速张嘴", {jaw_open:1}, 1);
  const project = insertClip({...newProject(), clips:[fast]}, fast, 0);
  const selected = project.items[0].id;
  const repaired = {...project, items:project.items.map(i => ({...i, durationMs:900}))};
  const rows = [renderTimeline(project), renderTimeline(project, selected), renderTimeline(repaired, selected), renderTimeline(repaired)];
  for (const html of rows) {
    assert.equal(html.match(/class="properties(?: empty)?"/g)?.length, 1);
    assert.match(html, /<div class="properties(?: empty)?">[\s\S]*<\/div><\/section>$/);
  }
  assert.match(rows[0], /class="properties empty"><span>点击时间轴/);
  assert.match(propertiesAfterDelete(rows[1]),
    /^<output class="min-duration" role="status">⚠ 最短 ≥ [^<]+<\/output><button class="repair-duration">修正为最短 \(\d+ms\)<\/button>$/);
  assert.match(rows[2], /速度曲线\s*<select/);
  assert.equal(propertiesAfterDelete(rows[2]), "");
  assert.doesNotMatch(rows[2], /class="(?:peak-speed|min-duration|repair-duration)"/);
  assert.match(rows[3], /class="properties empty"/);
  const css = await readFile("src/studio.css", "utf8");
  const fixed = css.match(/^\.properties\s*\{([^}]+)\}/m)![1];
  for (const property of ["height", "min-height", "max-height"])
    assert.match(fixed, new RegExp("(?:^|\\s)" + property + ": 40px;"));
  assert.match(fixed, /flex-wrap: nowrap;/);
  assert.match(fixed, /overflow-x: auto;/);
  assert.match(fixed, /overflow-y: hidden;/);
  assert.doesNotMatch(css.match(/^\.properties\.empty\s*\{([^}]+)\}/m)![1], /height|padding|border/);
});
