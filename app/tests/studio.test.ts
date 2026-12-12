import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { frames, defaults } from "../shared/hardware";
import { legacyDemonstration } from "../shared/demonstration";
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
  dragInstanceDivider,
  addClipStep,
  setClipStepDuration,
  setClipStepGap,
  editInstanceStepGap,
  repairInstanceMinDurations,
  deleteInstance,
  validateProject,
  type Clip,
  type Group,
  type Project,
} from "../shared/model";
import { Editor, Library, compileStudioTimeline, openDraft, standaloneDraftPose, timelineEditorSelection, trackColor } from "../src/Editor";
import { servoSpecList } from "../shared/servoSpecs";
import { applyPose } from "../src/Viewport";
import ServoInspector from "../src/ServoInspector";
import Timeline, { rulerWindow } from "../src/Timeline";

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
        onFollow() {},
      }),
    );
    assert.ok(html.includes("left:" + x * 100 + "%;top:50%"));
    assert.match(html, new RegExp(`aria-label="左右视线百分比"[^>]*value="${x * 100}"`));
    assert.match(html, /aria-label="上下视线"/);
    assert.doesNotMatch(html, /独立通道精调|添加变化段|step-rhythm|删除本段|默认总?时长|段前停顿/);
    assert.match(html, /class="step-strip".*第1段.*\+ 下一段/s);
    assert.match(html, /<input[^>]*aria-label="本段时长" min="20"[^>]*value="500"/);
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

test("the servo inspector opens directly on calibration with the named minimum, default and maximum angles", () => {
  const profile = defaults();
  const servo = profile.servos.find(s => s.id === "gaze_lr")!;
  servo.mid = 85;
  const html = renderToStaticMarkup(createElement(ServoInspector, {
    servo, applied: servo, linked: true, busy: false, wide: false,
    control: { connected: false, degrees: 85, min: servo.min, max: servo.max, expanded: false, jawLinked: true, blocked: false },
    onWide() {}, onJog() {}, onLinked() {}, onChange() {},
  }));
  assert.match(html, /<h3>眼球左右<\/h3><code>gaze_lr<\/code>/);
  assert.doesNotMatch(html, /shaft-spec|shaft-note|mid°/);
  for (const [label, value] of [["最小°", servo.min], ["默认位°", servo.mid], ["最大°", servo.max]]) {
    assert.match(html, new RegExp(`<label>${label}<input type="number"[^>]*value="${value}"`));
  }
});

test("expanded modules show an editable percentage for every slider and keep the gaze and lid controls", () => {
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
        onFollow() {},
      }),
    );
  const values = { ...rest, gaze_lr: .126 };
  const action = preset("全模块", values, 500);
  for (const group of groupIds) {
    const html = render(action, group);
    const rows = html.match(/<div class="fine-row">.*?<\/div>/gs) ?? [];
    assert.equal(rows.length, groups[group].length);
    for (const [i, row] of rows.entries()) {
      const d = groups[group][i];
      assert.equal(row.match(/<input\b/g)?.length, 2);
      assert.ok(row.includes(`<input type="range" aria-label="${labels[d]}"`));
      assert.ok(row.includes(`<span class="fine-percent"><input type="number" aria-label="${labels[d]}百分比" ` +
        `min="0" max="100" step="1" value="${Math.round(values[d] * 100)}"/><span>%</span></span>`));
      assert.equal(row.replace(/<[^>]+>/g, ""), labels[d] + "%");
      assert.doesNotMatch(row, /°|<output\b/);
    }
    assert.doesNotMatch(html, /class="[^"]*\bchips\b[^"]*"/, group);
    if (group === "gaze") {
      assert.match(html, /class="gaze-box".*?aria-label="视线摇杆"/s);
      assert.match(html, />视线方向<.*?<button>居中<\/button>/s);
    }
    assert.match(html, /所选归自然位/);
    assert.doesNotMatch(html, /变化方式|相对增减|min="-1"/);
  }
  const blink = project.clips.find((c) => c.name === "双眼眨眼")!;
  const second = render(blink, "lids", 1);
  assert.match(second, /aria-pressed="true">第2段<\/button>/);
  assert.match(second, /class="step-rhythm"[^>]*>.*title="第2段 · 80ms"/);
  for (const [label, min, value] of [["本段时长", 20, 80], ["段前停顿", 0, 60]])
    assert.match(second, new RegExp(`aria-label="${label}" min="${min}"[^>]*value="${value}"`));
  assert.match(second, /删除本段/);
  assert.doesNotMatch(render(blink, "lids", 0), /段前停顿/);
  const four = addClipStep(addClipStep(blink).clip).clip;
  assert.match(render(four, "lids", 3), /第4段<\/button><button class="add-step" disabled=""[^>]*最多 4 段/);
  assert.match(second, /<label class="check"><input type="checkbox"[^>]*>眼皮随视线上下微动<\/label>/);
  assert.equal(second.match(/type="range"/g)?.length, 4);
  const fast = render(preset("过快", { gaze_lr: 0 }, 1), "gaze");
  for (const html of [second, fast]) {
    assert.doesNotMatch(html, /默认总?时长|执行时长|(?:最快|最短|实体行程)\s*≥|duration-field|min-duration|duration-warning|设为最快/);
    assert.doesNotMatch(html, /速度曲线|缓入缓出|沿用动作|<select\b/);
    assert.doesNotMatch(html, /播/);
    assert.match(html, /aria-label="动作名称"/);
  }
  assert.match(second, /更新动作/);
  assert.match(second, /另存为/);
  assert.match(fast, /存入动作库/);
  assert.match(render(preset("空", {}), "jaw"), /请至少勾选一个模块/);
  assert.match(render(preset("空", {}), "jaw"), /class="add-step" disabled=""/);
});

test("library titles carry a segment count and duration, with playback only on multi-step cards", () => {
  const project = newProject();
  const noop = () => {};
  const selected = project.clips.find(c => c.name === "双眼眨眼")!;
  const render = (filter: "lids" | "all", playingClipId: string | null, source = project) => renderToStaticMarkup(createElement(Library, {
    project: source, filter, selectedClipId: selected.id, playingClipId, play: noop, add: noop, select: noop, remove: noop,
  }));
  const html = render("all", null);
  const cards = html.match(/<article\b[^>]*>.*?<\/article>/gs)!;
  assert.equal(cards.length, project.clips.length);
  assert.equal(cards.filter(card => card.includes('class="library-clip active"')).length, 1);
  assert.doesNotMatch(render("lids", null), /<b>大笑<\/b>/);
  assert.match(render("lids", selected.id), /class="clip-play playing">停止<\/button>/);
  for (const [i, card] of cards.entries()) {
    const clip = project.clips[i];
    const multi = clip.steps.length > 1;
    assert.ok(card.includes(`<div class="clip-title"><b>${clip.name}</b><span class="clip-steps${multi ? " multi" : ""}">${clip.steps.length}段</span><small class="clip-dur">${Math.round(clip.durationMs)}ms</small>`));
    assert.equal(card.includes('class="clip-play">播放</button>'), multi);
    const active = card.includes(`<b>${selected.name}</b>`);
    assert.ok(card.includes(`class="library-clip${active ? " active" : ""}"`));
    assert.match(card, /draggable="true"/);
    assert.match(card, new RegExp(`role="button"[^>]*tabindex="0"[^>]*aria-pressed="${active}"`, "i"));
    assert.equal(card.match(/<button\b/g)?.length, multi ? 3 : 2);
    const actions = card.slice(card.indexOf('class="library-actions"'));
    assert.deepEqual([...actions.matchAll(/<button title="([^"]+)"/g)].map(m => m[1]), ["加入时间轴", "删除"]);
    assert.match(card, /class="module-badge"/);
  }
  const edited = setClipStepGap(setClipStepDuration(selected, 1, 120), 1, 35);
  const updated = render("lids", null, storeClip(project, edited));
  assert.match(updated, /<div class="clip-title"><b>双眼眨眼<\/b><span class="clip-steps multi">2段<\/span><small class="clip-dur">235ms<\/small>/);
});

test("each blink or wink placement starts at 220 ms", () => {
  const project = newProject();
  for (const name of ["双眼眨眼", "左眼 Wink"]) {
    const clip = project.clips.find(c => c.name === name)!;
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
        easing: "easeInOut",
        offsetMs: 0,
        durationMs: 100,
        values: { jaw_open: 0.6 },
      },
      {
        mode: "delta",
        easing: "easeOut",
        offsetMs: 200,
        durationMs: 150,
        values: { jaw_open: 0.3, gaze_lr: -0.3 },
      },
    ],
  };
  const state = openDraft(clip);
  assert.ok(state.draft.steps.every((s) => s.mode === "target" && s.easing === "linear"));
  assert.ok(clip.steps.every((s) => s.mode === "delta"));
  assert.equal(state.draft.steps[0].values.jaw_open, 0.6);
  assert.ok(Math.abs(state.draft.steps[1].values.jaw_open! - 0.9) < 1e-10);
  assert.equal(state.draft.steps[1].values.gaze_lr, 0.2);
});

test("opening a legacy step resolves a relative target from the linear position at takeover", () => {
  const custom = defaults();
  custom.servos.find(s => s.id === "gaze_lr")!.max = 150;
  const clip = preset("折返", { gaze_lr: 1 }, 400);
  clip.steps[0].easing = "step";
  clip.steps.push({
    offsetMs: 75, durationMs: 80, mode: "delta", easing: "linear", values: { gaze_lr: -.5 },
  });
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  assert.equal(evaluateTimeline(p, 75, custom).gaze_lr, .59375);
  assert.equal(evaluateTimeline(p, 155, custom).gaze_lr, .09375);
  const other = openDraft(preset("其他", { jaw_open: 0 }));
  for (const state of [openDraft(clip, custom), timelineEditorSelection(other, clip, p.items[0], custom).draft]) {
    assert.equal(state.draft.steps[1].values.gaze_lr, .09375);
    assert.ok(state.draft.steps.every(s => s.easing === "linear"));
  }
  const targetOnly = { ...clip, steps: [clip.steps[0]] };
  assert.equal(openDraft(targetOnly).draft.steps[0].easing, "linear");
  assert.equal(targetOnly.steps[0].easing, "step");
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

function renderTimeline(p: Project, selectedId: string | null = null, showPlayhead = true, time = 0, profile = defaults(), ghost: Project | null = null) {
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(Timeline, {
      p,
      selectedId,
      onSelectItem: noop,
      ghost,
      onDragProject: noop,
      profile,
      diagnostics: evaluateTimelineDiagnostics(p, profile),
      time,
      showPlayhead,
      wave: null,
      playing: false,
      shortcuts: false,
      sync: false,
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

function assertReadOnlyTotal(html: string, ms: number) {
  const bar = html.slice(html.indexOf('<div class="properties">'));
  assert.ok(bar.includes(`<span class="prop-total">总时长 <output aria-label="总时长 (ms)">${ms} ms</output></span>`));
  assert.ok(bar.lastIndexOf("<input") < bar.indexOf('class="prop-total"'));
  assert.match(bar, /ms<\/output><\/span><button[^>]*>.*?删除<\/button>/s);
  assert.doesNotMatch(bar, /<input\b[^>]*aria-label="总时长 \(ms\)"/);
}

function segmentFields(html: string) {
  return Array.from(html.matchAll(/<label class="prop-(?:step|gap)">(第\d+段|段间)<input type="number" aria-label="([^"]+)" min="([^"]+)" value="([^"]+)"/g),
    ([, label, name, min, value]) => ({ label, name, min: Number(min), value: Number(value) }));
}

test("placed blink dividers and properties use the instance rhythm and calibrated segment floors", () => {
  const project = newProject();
  const blink = project.clips.find(c => c.name === "双眼眨眼")!;
  const p = insertClip(project, blink, 310);
  const id = p.items[0].id;
  assert.equal(propertiesAfterDelete(renderTimeline(p, id)), "");
  const profile = defaults();
  for (const s of profile.servos.filter(s => s.dof.startsWith("lid_"))) {
    s.mid = s.min + 12;
    s.max = s.min + 24;
  }
  const render = (next: Project) => renderTimeline(next, id, true, 0, profile);
  const standard = render(p);
  assert.match(standard, /class="step-gap" style="left:36\.36[^;]*%;width:27\.27/);
  assert.match(standard, /class="step-divider" data-divider="end" data-step="0"/);
  assert.match(standard, /class="step-divider" data-divider="start" data-step="1"/);
  assert.doesNotMatch(standard, /data-divider="joint"/);
  const bar = standard.slice(standard.indexOf('<div class="properties">'));
  assertReadOnlyTotal(standard, 220);
  assert.deepEqual(segmentFields(bar), [
    { label: "第1段", name: "第1段时长", min: 60, value: 80 },
    { label: "段间", name: "第2段前停顿", min: 0, value: 60 },
    { label: "第2段", name: "第2段时长", min: 60, value: 80 },
  ]);
  assert.doesNotMatch(bar, /速度曲线|缓入缓出|沿用动作|<select\b/);
  assert.equal(propertiesAfterDelete(standard), "");
  const joint = render(editInstanceStepGap(p, id, 1, 0)!);
  assertReadOnlyTotal(joint, 160);
  assert.match(joint, /data-divider="joint" data-step="1" title="拖动调整第1段与第2段分界" style="left:50%"/);
  assert.doesNotMatch(joint, /class="step-gap"|data-divider="(?:end|start)"/);
  for (const ms of [42, 60, 61]) {
    const adjusted = moveOrResizeInstance(p, id, { durationMs: 140 + ms, stepTimings: [
      { offsetMs: 0, durationMs: 80 }, { offsetMs: 140, durationMs: ms },
    ] })!;
    const tail = propertiesAfterDelete(render(adjusted));
    if (ms < 60) assert.match(tail, /^<output[^>]*>⚠ 第2段最短 ≥ 60ms（[^）]+）<\/output><button class="repair-duration">修正为最短<\/button>$/);
    else if (ms === 60) assert.match(tail, /^<output[^>]*>⚠ 第2段已达最快 60ms（[^）]+）<\/output>$/);
    else assert.equal(tail, "");
  }
  // Imported steps can run concurrently. A sequential divider would change their meaning.
  const parallel = { ...p, items: p.items.map(i => ({ ...i, stepTimings: [
    { offsetMs: 0, durationMs: 150 }, { offsetMs: 50, durationMs: 170 },
  ] })) };
  const legacy = render(parallel);
  assertReadOnlyTotal(legacy, 220);
  assert.match(legacy, /<label class="prop-step">时长<input type="number" aria-label="时长 \(ms\)"[^>]*value="220"/);
  assert.doesNotMatch(legacy, /class="step-divider"|aria-label="第\d+段(?:前停顿|时长)"/);
});

test("four-step properties show live edge and divider previews in chronological order", () => {
  const project = newProject(), profile = defaults();
  const blink = project.clips.find(c => c.name === "双眼眨眼")!;
  const clip = addClipStep(addClipStep(blink).clip).clip;
  const placed = insertClip(storeClip(project, clip), clip, 0);
  const id = placed.items[0].id;
  const resized = moveOrResizeInstance(placed, id, { durationMs: 920 })!;
  const minima = evaluateTimelineDiagnostics(resized, profile).stepMinDurations.get(id)!;
  const divided = dragInstanceDivider(resized, id, { kind: "end", stepIndex: 0 }, 100, minima.map(s => s.minMs)).project!;
  for (const [base, ghost, values] of [
    [placed, resized, [160, 120, 160, 80, 160, 80, 160]],
    [resized, divided, [100, 180, 160, 80, 160, 80, 160]],
  ] as const) {
    const html = renderTimeline(base, id, true, 0, profile, ghost);
    assertReadOnlyTotal(html, 920);
    assert.deepEqual(Array.from(html.matchAll(/<label class="prop-(step|gap)">/g), m => m[1]),
      ["step", "gap", "step", "gap", "step", "gap", "step"]);
    const fields = segmentFields(html);
    assert.deepEqual(fields.map(f => f.name), [
      "第1段时长", "第2段前停顿", "第2段时长", "第3段前停顿", "第3段时长", "第4段前停顿", "第4段时长",
    ]);
    assert.deepEqual(fields.map(f => f.value), values);
  }
});

test("jaw speed follows the placed duration and the properties row warns only at or below 144 ms", () => {
  const clip = preset("张嘴", { jaw_open: 1 }, 90);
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
  assertReadOnlyTotal(short, 90);
  assert.match(short, /<label class="prop-step">第1段/);
  assert.doesNotMatch(short, /class="prop-gap"/);
  assert.equal(propertiesAfterDelete(short),
    '<output class="min-duration" role="status">⚠ 最短 ≥ 144ms（左下颌 JL）</output>' +
    '<button class="repair-duration">修正为最短 (144ms)</button>');

  const atLimit = renderAt(144, 250);
  assert.equal(propertiesAfterDelete(atLimit),
    '<output class="min-duration" role="status">⚠ 已达物理最快耗时 144ms（左下颌 JL）</output>');
  assert.doesNotMatch(atLimit, /too-fast|repair-duration/);

  const aboveLimit = renderAt(400, 90);
  assert.doesNotMatch(aboveLimit, /too-fast|min-duration|repair-duration/);
  assert.equal(propertiesAfterDelete(aboveLimit), "");
});

test("Studio seeking, live timeline edits and static drafts agree on the slower calibrated jaw servo", () => {
  const custom = defaults();
  Object.assign(custom.servos.find(s => s.id === "JR")!, { mid: 125, max: 160 });
  const clip = preset("张嘴", { jaw_open: 1 }, 400);
  const halfwayMs = 200;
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
    compileClip(clip, rest, true, custom)(halfwayMs),
  ]) {
    assert.equal(pose.jaw_open, .5);
    assert.match(frames(custom, pose)[1], /^F,1:0=72,1=125,/);
  }
});

test("doubling the travel via the upstream pose flags both linked rows until the duration is repaired", () => {
  const left = preset("左看挑眉", { gaze_lr: 0, brow_l_head: 0.5 }, 100);
  const right = preset("向右", { gaze_lr: 1 }, 500);
  const clear = insertClip(
    { ...newProject(), clips: [left, right] },
    left,
    600,
  );
  const selected = clear.items[0].id;
  const initial = renderTimeline(clear, selected);
  assertReadOnlyTotal(initial, 100);
  assert.match(initial, /<label class="prop-step">第1段<input type="number" aria-label="第1段时长" min="75" value="100"/);
  assert.doesNotMatch(initial, /aria-label="第\d+段前停顿"/);
  assert.doesNotMatch(initial, /too-fast|⏱|min-duration|repair-duration/);

  const preceded = insertClip(clear, right, 0);
  const flagged = renderTimeline(preceded, selected);
  assert.match(flagged, /⚠ 最短 ≥ 150ms（左右视线）/);
  assert.match(flagged, /aria-label="第1段时长" min="150" value="100"/);
  assert.match(flagged, /修正为最短 \(150ms\)/);
  assert.equal(flagged.match(/class="timeline-item selected too-fast /g)?.length, 2);
  assert.equal(
    flagged.match(/物理最短需 150 ms，当前 100 ms（受限于 左右视线 60°）/g)
      ?.length,
    2,
  );
  assert.match(flagged, /⏱/);
  const diag = evaluateTimelineDiagnostics(preceded, defaults());
  const repaired = repairInstanceMinDurations(preceded, selected, diag.stepMinDurations.get(selected)!,
    diag.resizeMinDurations.get(selected)!.minMs)!;
  const after = renderTimeline(repaired, selected);
  assertReadOnlyTotal(after, 150);
  assert.match(propertiesAfterDelete(after), /⚠ 已达物理最快耗时 150ms/);
  assert.doesNotMatch(after, /too-fast|repair-duration/);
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
    assert.equal(selection.group, group);
    assert.equal(selection.draft.draft.id, item.clipId);
    assert.equal(selection.displaced, false);
    const html = renderToStaticMarkup(createElement(Editor, {
      state: selection.draft, project, profile: defaults(), active: selection.group, selectSignal: 1, follow: false,
      update() {}, setActive() {}, onSave() {}, onFollow() {},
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
    update() {}, setActive() {}, onSave() {}, onFollow() {},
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

test("a library action on the demo timeline shows only its own target from rest", () => {
  const project = legacyDemonstration();
  const laugh = project.clips.find(c => c.name === "大笑")!;
  const closed = project.clips.find(c => c.name === "闭眼")!;
  const jaw = project.items.find(i => i.clipId === laugh.id && i.track === "jaw")!;
  const selection = timelineEditorSelection(openDraft(closed), laugh, jaw);
  assert.equal(selection.time, 4250);
  const timeline = compileStudioTimeline(project, null)(selection.time);
  assert.deepEqual([timeline.jaw_open, timeline.brow_l_head], [.9, 1]);
  const staticLaugh = standaloneDraftPose(openDraft(laugh), project.follow);
  assert.deepEqual([staticLaugh.jaw_open, staticLaugh.brow_l_head], [.9, .5]);
  assert.deepEqual(standaloneDraftPose(openDraft(closed), project.follow),
    { ...rest, lid_tl: 0, lid_bl: 0, lid_tr: 0, lid_br: 0 });
});

test("the persistent two-row workspace reserves the full timeline band and equal 43px studio headers", async () => {
  const css = await readFile("src/studio.css", "utf8");
  const workspace = css.match(/^\.workspace\s*\{([^}]+)\}/m)![1];
  assert.match(workspace, /grid-template-rows: minmax\(0, 1fr\) auto;/);
  assert.match(workspace, /minmax\(360px, 1fr\) clamp\(495px, 40vw, 645px\)/);
  const hardware = css.match(/^\.workspace\[data-mode="hardware"\]\s*\{([^}]+)\}/m)![1];
  assert.match(hardware, /grid-template-rows: auto minmax\(0, 1fr\) auto auto;/);
  assert.match(css, /\.hardware-panel\s*\{\s*grid-area: 2 \/ 2 \/ 4 \/ 3;/);
  assert.match(css, /\.workspace > \.timeline\s*\{ grid-area: 2 \/ 1 \/ 3 \/ 3;/);
  assert.match(css.match(/^\.pane-head\s*\{([^}]+)\}/m)![1], /height: 43px;/);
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
    assert.doesNotMatch(html.slice(html.indexOf('<div class="properties')), /速度曲线|缓入缓出|沿用动作|<select\b/);
  }
  for (const row of [rows[0], rows[3]]) assert.match(row, /<div class="properties empty"><\/div>/);
  assert.ok(rows.every(row => !row.includes("点击时间轴中的动作块")));
  assert.match(propertiesAfterDelete(rows[1]),
    /^<output class="min-duration" role="status">⚠ 最短 ≥ [^<]+<\/output><button class="repair-duration">修正为最短 \(\d+ms\)<\/button>$/);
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
