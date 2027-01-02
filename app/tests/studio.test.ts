import { timelineInterferences } from "../core/interference";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { hasCad, loadModel } from "./modelFixture";
import { frames, defaults } from "../core/hardware";
import { legacyDemonstration, projectWithPresets } from "../core/demonstration";
import { compileClip, compileTimeline, evaluateTimeline, evaluateTimelineDiagnostics } from "../core/motion";
import {
  insertClip,
  storeClip,
  moveOrResizeInstance,
  dragInstanceDivider,
  editInstanceStepGap,
  repairInstanceMinDurations,
  deleteInstance,
} from "../core/timeline";
import {
  groupIds,
  groups,
  groupNames,
  labels,
  rest,
  newProject,
  preset,
  projectLimitMs,
  tracks,
  trackNames,
  trackOf,
  addClipStep,
  setClipStepDuration,
  setClipStepGap,
  type Clip,
  type Group,
  type Project,
} from "../core/model";
import { validateProject } from "../core/project";
import { Editor, Library, trackColor } from "../src/editor/Editor";
import { draftChanged, openDraft, standaloneDraftPose, timelineEditorSelection } from "../src/editor/studioHistory";
import { servoSpecList } from "../core/servoSpecs";
import { applyPose } from "../src/viewport/Viewport";
import ServoInspector from "../src/hardware/ServoInspector";
import Timeline, { rulerWindow } from "../src/editor/Timeline";

test("insertion can end at 24 hours but cannot shift past it", () => {
  const p = projectWithPresets(),
    c = p.clips[0];
  const end = insertClip(p, c, projectLimitMs - c.durationMs);
  assert.equal(validateProject(end), end);
  assert.throws(
    () => insertClip(end, c, projectLimitMs - c.durationMs - 10),
    /24-hour/,
  );
  assert.equal(end.items.length, 1);
  assert.throws(() =>
    validateProject({
      ...end,
      items: [{ ...end.items[0], startMs: end.items[0].startMs + 1 }],
    }),
  );
});

test("screen-left/right presets align joystick, both model eyes and default CH5", { skip: !hasCad }, async () => {
  const scene = await loadModel();
  scene.traverse((o) => {
    o.userData.base = o.position.clone();
  });
  const project = projectWithPresets();
  for (const [name, x, degrees] of [
    ["Look Left", 0, 44],
    ["Look Right", 1, 130],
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
    assert.match(html, new RegExp(`aria-label="Eye Pan percent"[^>]*value="${x * 100}"`));
    assert.match(html, /aria-label="Eye Tilt"/);
    assert.doesNotMatch(html, /Fine tune|Add transition|Default duration|aria-label="Gap"/);
    assert.match(html, /class="step-strip".*Step 1.*aria-label="Add Step"/s);
    assert.match(html, /class="remove-step" disabled=""[^>]*aria-label="Delete Step"/);
    assert.match(html, /class="step-rhythm"[^>]*><button[^>]*aria-pressed="true"[^>]*width:100%/);
    assert.match(html, /<input[^>]*aria-label="Duration" min="20"[^>]*value="500"/);
    applyPose(scene, pose);
    for (const side of ["L", "R"])
      assert.equal(
        scene.getObjectByName("eye_" + side)!.rotation.y,
        (degrees - 90) * Math.PI / 180,
      );
    assert.match(
      frames(defaults(), pose)[0],
      new RegExp("[,:]5=" + degrees + "(,|$)"),
    );
  }
});

test("the servo inspector opens directly on motor ID selection and continuous angle control", () => {
  const profile = defaults();
  const servo = profile.servos.find(s => s.id === "gaze_lr")!;
  const html = renderToStaticMarkup(createElement(ServoInspector, {
    board: servo.board,
    ch: servo.ch,
    addresses: profile.addresses,
    mappedServos: [servo],
    selectedServo: servo,
    degrees: 85,
    connected: false,
    canMove: false,
    busy: false,
    onTargetChange() {},
    onMove() {},
  }));
  assert.match(html, /<h3>Motor Test<\/h3>/);
  assert.match(html, /Eye Pan \(gaze_lr\)/);
  assert.doesNotMatch(html, /shaft-spec|shaft-note|data-reference-target|data-set=/);
  assert.match(html, /type="range"[^>]*min="0" max="180"/);
});

test("expanded modules show an editable percentage for every slider and keep the gaze and lid controls", () => {
  const project = projectWithPresets();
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
      assert.ok(row.includes(`<span class="fine-percent"><input type="number" aria-label="${labels[d]} percent" ` +
        `min="0" max="100" step="1" value="${Math.round(values[d] * 100)}"/><span>%</span></span>`));
      assert.equal(row.replace(/<[^>]+>/g, ""), labels[d] + "%");
      assert.match(row, /title="3D · .*CAD assembly = 0°"/);
      assert.doesNotMatch(row, /<output\b/);
    }
    assert.doesNotMatch(html, /class="[^"]*\bchips\b[^"]*"/, group);
    if (group === "gaze") {
      assert.match(html, /class="gaze-box".*?aria-label="Gaze pad"/s);
      assert.match(html, />Gaze<.*?<button>Center<\/button>/s);
    }
    assert.match(html, /Reset selected parts/);
    assert.doesNotMatch(html, /Transition|Delta|min="-1"/);
  }
  const blink = project.clips.find((c) => c.name === "Blink")!;
  const second = render(blink, "lids", 1);
  assert.match(second, /aria-pressed="true">Step 2<\/button>/);
  assert.match(second, /class="step-rhythm"[^>]*>.*title="Step 2 · 160ms"/);
  for (const [label, min, value] of [["Duration", 20, 160], ["Gap", 0, 60]])
    assert.match(second, new RegExp(`aria-label="${label}" min="${min}"[^>]*value="${value}"`));
  assert.match(second, /Delete Step/);
  assert.doesNotMatch(render(blink, "lids", 0), /Gap/);
  const four = addClipStep(addClipStep(blink).clip).clip;
  assert.match(render(four, "lids", 3), /Step 4<\/button><button class="add-step" disabled=""[^>]*max 4/);
  assert.match(second, /<label class="check"><input type="checkbox"[^>]*>Follow gaze<\/label>/);
  assert.equal(second.match(/type="range"/g)?.length, 4);
  const fast = render(preset("过快", { gaze_lr: 0 }, 1), "gaze");
  for (const html of [second, fast]) {
    assert.doesNotMatch(html, /Default duration|Run time|(?:Fastest|Minimum|Travel)\s*≥|duration-field|min-duration|duration-warning|Set fastest/);
    assert.doesNotMatch(html, /Speed curve|Ease in|Use action|<select\b/);
    assert.doesNotMatch(html, /Play/);
    assert.match(html, /aria-label="Action name"/);
  }
  assert.match(second, /Update/);
  assert.match(second, /Save As/);
  assert.match(fast, /Save/);
  const empty = render(preset("Empty", {}), "jaw");
  assert.doesNotMatch(empty, /Select at least one part|empty-warning|Timeline limit reached/);
  for (const control of ["rest-selected", "add-step", "accent"])
    assert.match(empty, new RegExp('class="' + control + '"[^>]*disabled=""'));
});

test("all cards preview on activation and keep only Add and Delete controls", () => {
  const project = projectWithPresets();
  const noop = () => {};
  const selected = project.clips.find(c => c.name === "Blink")!;
  const render = (filter: "lids" | "all", source = project) => renderToStaticMarkup(createElement(Library, {
    project: source, filter, selectedClipId: selected.id, add: noop, select: noop, remove: noop,
  }));
  const html = render("all");
  const cards = html.match(/<article\b[^>]*>.*?<\/article>/gs)!;
  assert.equal(cards.length, project.clips.length);
  assert.doesNotMatch(html, /\p{Script=Han}/u);
  assert.equal(cards.filter(card => card.includes('class="library-clip active"')).length, 1);
  assert.doesNotMatch(render("lids"), /<b>Laugh<\/b>/);
  assert.doesNotMatch(html, /clip-play|aria-label="(?:Play|Stop)"/);
  for (const [i, card] of cards.entries()) {
    const clip = project.clips[i];
    const count = clip.steps.length > 1 ? clip.steps.length + " steps" : "1 step";
    assert.ok(card.includes(`<div class="clip-title"><b>${clip.name}</b><span class="clip-steps" title="${count}">${clip.steps.length}</span><small class="clip-dur">${Math.round(clip.durationMs)}ms</small>`));
    assert.match(card, /role="button"[^>]*title="Preview offline"/);
    const active = card.includes(`<b>${selected.name}</b>`);
    assert.ok(card.includes(`class="library-clip${active ? " active" : ""}"`));
    assert.match(card, /draggable="true"/);
    assert.match(card, new RegExp(`role="button"[^>]*tabindex="0"[^>]*aria-pressed="${active}"`, "i"));
    assert.equal(card.match(/<button\b/g)?.length, 2);
    const actions = card.slice(card.indexOf('class="library-actions"'));
    const buttons = [...actions.matchAll(/<button\b[^>]*aria-label="([^"]+)"[^>]*>(.*?)<\/button>/gs)];
    assert.deepEqual(buttons.map(m => m[1]), ["Add to Timeline", "Delete"]);
    for (const [button, label, content] of buttons) {
      assert.ok(button.includes(`title="${label}"`));
      if (label !== "Add to Timeline") assert.match(content, /^<svg\b.*<\/svg>$/s);
    }
    assert.match(card, /class="module-badge"/);
  }
  const edited = setClipStepGap(setClipStepDuration(selected, 1, 120), 1, 35);
  const updated = render("lids", storeClip(project, edited));
  assert.match(updated, /<div class="clip-title"><b>Blink<\/b><span class="clip-steps" title="2 steps">2<\/span><small class="clip-dur">315ms<\/small>/);
});

test("library rails and swatches cover every distinct part in timeline order after filtering and editing", () => {
  const p = projectWithPresets(), noop = () => {};
  const clip = addClipStep(preset("联合", { cheek_lr: .2, lip_ul: .3 })).clip;
  clip.steps[1].values = { cheek_ul: .4, lip_ll: .7 };
  const render = (source: typeof clip, filter: "all" | "cheeks" = "all") =>
    renderToStaticMarkup(createElement(Library, {
      project: { ...p, clips: [source] }, selectedClipId: source.id, filter,
      select: noop, add: noop, remove: noop,
    }));
  const single = preset("向左看", { gaze_lr: 0 });
  const all = p.clips.find(c => c.name === "Go Home")!;
  assert.doesNotMatch(render(single, "cheeks"), /<article/);
  assert.match(render(single), /aria-label="向左看"/);
  assert.match(render(single), /<b>向左看<\/b>/);
  for (const [html, modules] of [
    [render(single), ["gaze"]],
    [render(clip, "cheeks"), ["lips", "cheeks"]],
    [render(all), tracks],
    [render({ ...clip, steps: [clip.steps[0], { ...clip.steps[1], values: { gaze_ud: 1 } }] }),
      ["gaze", "lips", "cheeks"]],
  ] as const) {
    const rail = html.split('class="clip-rail"')[1].split('<div role="button"')[0];
    const badges = html.split('class="module-badges"')[1];
    for (const section of [rail, badges])
      assert.deepEqual([...section.matchAll(/title="([^"]+)" style="background-color:([^"]+)"><\/span>/g)]
        .map(m => m.slice(1)), modules.map(t => [trackNames[t], trackColor[t]]));
    assert.ok(html.includes('aria-description="' + modules.map(t => trackNames[t]).join(", ") + ', '));
    assert.match(html, /class="library-clip active"/);
  }
});

test("each blink or wink placement starts at 380 ms", () => {
  const project = projectWithPresets();
  for (const name of ["Blink", "Left Wink"]) {
    const clip = project.clips.find(c => c.name === name)!;
    const first = insertClip(project, clip, 0);
    assert.equal(first.items[0].durationMs, 380);
    const resized = moveOrResizeInstance(first, first.items[0].id, { durationMs: 440 })!;
    const next = insertClip(resized, clip, 500);
    assert.deepEqual(next.items.map(item => item.durationMs), [440, 380]);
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
  assert.throws(() => storeClip(p, updated), /Overlap on Lids at 500 ms/);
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
      ghost: ghost && compileTimeline(ghost, profile),
      interferences: timelineInterferences(compileTimeline(ghost ?? p, profile)),
      onDragProject: noop,
      profile,
      diagnostics: evaluateTimelineDiagnostics(p, profile),
      time,
      showPlayhead,
      wave: null,
      playing: false,
      shortcuts: false,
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
  const match = html.match(/<div class="properties">.*?<button[^>]*aria-label="Delete"[^>]*>.*?<\/button>(.*)<\/div><\/section>$/s);
  assert.ok(match, "expected the selected properties row to contain the delete button");
  return match[1];
}

function assertReadOnlyTotal(html: string, ms: number) {
  const bar = html.slice(html.indexOf('<div class="properties">'));
  assert.ok(bar.includes(`<span class="prop-total">Total <output aria-label="Total (ms)">${ms} ms</output></span>`));
  assert.ok(bar.lastIndexOf("<input") < bar.indexOf('class="prop-total"'));
  assert.match(bar, /ms<\/output><\/span><button[^>]*aria-label="Delete"/);
  assert.doesNotMatch(bar, /<input\b[^>]*aria-label="Total \(ms\)"/);
}

function segmentFields(html: string) {
  return Array.from(html.matchAll(/<label class="prop-(?:step|gap)">(Step \d+|Gap)<input type="number" aria-label="([^"]+)" min="([^"]+)" value="([^"]+)"/g),
    ([, label, name, min, value]) => ({ label, name, min: Number(min), value: Number(value) }));
}

test("placed blink dividers and properties use the instance rhythm and calibrated segment floors", () => {
  const project = projectWithPresets();
  const blink = project.clips.find(c => c.name === "Blink")!;
  const p = insertClip(project, blink, 310);
  const id = p.items[0].id;
  assert.equal(propertiesAfterDelete(renderTimeline(p, id)), "");
  const profile = defaults();
  for (const s of profile.servos.filter(s => s.dof.startsWith("lid_"))) {
    s.mid = s.min + 24;
    s.max = s.min + 48;
  }
  const render = (next: Project) => renderTimeline(next, id, true, 0, profile);
  const standard = render(p);
  assert.match(standard, /class="step-gap" style="left:42\.10[^;]*%;width:15\.78/);
  assert.match(standard, /class="step-divider" data-divider="end" data-step="0"/);
  assert.match(standard, /class="step-divider" data-divider="start" data-step="1"/);
  assert.doesNotMatch(standard, /data-divider="joint"/);
  const bar = standard.slice(standard.indexOf('<div class="properties">'));
  assertReadOnlyTotal(standard, 380);
  assert.deepEqual(segmentFields(bar), [
    { label: "Step 1", name: "Step 1 duration", min: 120, value: 160 },
    { label: "Gap", name: "Gap before Step 2", min: 0, value: 60 },
    { label: "Step 2", name: "Step 2 duration", min: 120, value: 160 },
  ]);
  assert.doesNotMatch(bar, /Speed curve|Ease in|Use action|<select\b/);
  assert.equal(propertiesAfterDelete(standard), "");
  const joint = render(editInstanceStepGap(p, id, 1, 0)!);
  assertReadOnlyTotal(joint, 320);
  assert.match(joint, /data-divider="joint" data-step="1" title="Resize steps 1 and 2" style="left:50%"/);
  assert.doesNotMatch(joint, /class="step-gap"|data-divider="(?:end|start)"/);
  for (const ms of [110, 120, 121]) {
    const adjusted = moveOrResizeInstance(p, id, { durationMs: 220 + ms, stepTimings: [
      { offsetMs: 0, durationMs: 160 }, { offsetMs: 220, durationMs: ms },
    ] })!;
    const tail = propertiesAfterDelete(render(adjusted));
    if (ms < 120) assert.match(tail, /^<output[^>]*>⚠ Step 2 ≥ 120 ms \([^)]+\)<\/output><button class="repair-duration"[^>]*>Fix Timing<\/button>$/);
    else if (ms === 120) assert.match(tail, /^<output[^>]*>⚠ Step 2 minimum 120ms \([^)]+\)<\/output>$/);
    else assert.equal(tail, "");
  }
  // Imported steps can run concurrently. A sequential divider would change their meaning.
  const parallel = { ...p, items: p.items.map(i => ({ ...i, durationMs: 220, stepTimings: [
    { offsetMs: 0, durationMs: 150 }, { offsetMs: 50, durationMs: 170 },
  ] })) };
  const legacy = render(parallel);
  assertReadOnlyTotal(legacy, 220);
  assert.match(legacy, /<label class="prop-step">Duration<input type="number" aria-label="Duration \(ms\)"[^>]*value="220"/);
  assert.doesNotMatch(legacy, /class="step-divider"|aria-label="(?:Gap before Step \d+|Step \d+ duration)"/);
});

test("four-step properties show live edge and divider previews in chronological order", () => {
  const project = projectWithPresets(), profile = defaults();
  const blink = project.clips.find(c => c.name === "Blink")!;
  const clip = addClipStep(addClipStep(blink).clip).clip;
  const placed = insertClip(storeClip(project, clip), clip, 0);
  const id = placed.items[0].id;
  const resized = moveOrResizeInstance(placed, id, { durationMs: 1720 })!;
  const minima = evaluateTimelineDiagnostics(resized, profile).stepMinDurations.get(id)!;
  const divided = dragInstanceDivider(resized, id, { kind: "end", stepIndex: 0 }, 200, minima.map(s => s.minMs)).project!;
  for (const [base, ghost, values] of [
    [placed, resized, [320, 120, 320, 160, 320, 160, 320]],
    [resized, divided, [200, 240, 320, 160, 320, 160, 320]],
  ] as const) {
    const html = renderTimeline(base, id, true, 0, profile, ghost);
    assertReadOnlyTotal(html, 1720);
    assert.deepEqual(Array.from(html.matchAll(/<label class="prop-(step|gap)">/g), m => m[1]),
      ["step", "gap", "step", "gap", "step", "gap", "step"]);
    const fields = segmentFields(html);
    assert.deepEqual(fields.map(f => f.name), [
      "Step 1 duration", "Gap before Step 2", "Step 2 duration", "Gap before Step 3", "Step 3 duration", "Gap before Step 4", "Step 4 duration",
    ]);
    assert.deepEqual(fields.map(f => f.value), values);
  }
});

test("jaw speed follows the placed duration and the properties row warns only at or below 480 ms", () => {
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
  const short = renderAt(90, 60 * 1000 / 90);
  assertReadOnlyTotal(short, 90);
  assert.match(short, /<label class="prop-step">Step 1/);
  assert.doesNotMatch(short, /class="prop-gap"/);
  assert.equal(propertiesAfterDelete(short),
    '<output class="min-duration" role="status">⚠ Duration ≥ 480 ms (Left Jaw JL)</output>' +
    '<button class="repair-duration" title="Extend short steps to the speed limit">Fix Timing</button>');

  const atLimit = renderAt(480, 125);
  assert.equal(propertiesAfterDelete(atLimit),
    '<output class="min-duration" role="status">⚠ Minimum 480ms (Left Jaw JL)</output>');
  assert.doesNotMatch(atLimit, /too-fast|repair-duration/);

  const aboveLimit = renderAt(600, 100);
  assert.doesNotMatch(aboveLimit, /too-fast|min-duration|repair-duration/);
  assert.equal(propertiesAfterDelete(aboveLimit), "");
});

test("Studio seeking and standalone drafts agree on the slower calibrated jaw servo", () => {
  const custom = defaults();
  Object.assign(custom.servos.find(s => s.id === "JR")!, { mid: 125, max: 160 });
  const clip = preset("张嘴", { jaw_open: 1 }, 400);
  const halfwayMs = 200;
  clip.steps.push({ ...clip.steps[0], durationMs: halfwayMs, values: { gaze_lr: .5 } });
  const state = { ...openDraft(clip), selectedStep: 1 };
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const item = p.items.find(i => i.track === "jaw")!;
  const floor = evaluateTimelineDiagnostics(p, custom).minDurations.get(item.id)!;
  assert.deepEqual([floor.minMs, floor.bottleneckServoId], [560, "JR"]);
  for (const pose of [
    compileTimeline(p, custom)(halfwayMs),
    standaloneDraftPose(state, false, custom),
    compileClip(clip, rest, true, custom)(halfwayMs),
  ]) {
    assert.equal(pose.jaw_open, .5);
    assert.match(frames(custom, pose)[1], /^F,1:0=60,1=125,/);
  }
});

test("extending the travel via the upstream pose flags both linked rows until the duration is repaired", () => {
  const left = preset("左看挑眉", { gaze_lr: 0, brow_l_head: 0.5 }, 280);
  const right = preset("向右", { gaze_lr: 1 }, 500);
  const clear = insertClip(
    { ...newProject(), clips: [left, right] },
    left,
    600,
  );
  const selected = clear.items[0].id;
  const initial = renderTimeline(clear, selected);
  assertReadOnlyTotal(initial, 280);
  assert.match(initial, /<label class="prop-step">Step 1<input type="number" aria-label="Step 1 duration" min="230" value="280"/);
  assert.doesNotMatch(initial, /aria-label="Gap before Step \d+"/);
  assert.doesNotMatch(initial, /too-fast|⏱|min-duration|repair-duration/);

  const preceded = insertClip(clear, right, 0);
  const flagged = renderTimeline(preceded, selected);
  assert.match(flagged, /⚠ Duration ≥ 460 ms \(Eye Pan\)/);
  assert.match(flagged, /aria-label="Step 1 duration" min="460" value="280"/);
  assert.match(flagged, /class="repair-duration"[^>]*>Fix Timing/);
  assert.equal(flagged.match(/class="timeline-item selected too-fast /g)?.length, 2);
  assert.equal(
    flagged.match(/280 ms[^"]*Minimum 460 ms \(Eye Pan, 86°\)/g)
      ?.length,
    2,
  );
  assert.match(flagged, /⏱/);
  const diag = evaluateTimelineDiagnostics(preceded, defaults());
  const repaired = repairInstanceMinDurations(preceded, selected, diag.stepMinDurations.get(selected)!,
    diag.resizeMinDurations.get(selected)!.minMs)!;
  const after = renderTimeline(repaired, selected);
  assertReadOnlyTotal(after, 460);
  assert.match(propertiesAfterDelete(after), /⚠ Minimum 460ms/);
  assert.doesNotMatch(after, /too-fast|repair-duration/);
});

test("activating a timeline row seeks to its placed end, opens the clicked module and renders the whole timeline there", () => {
  let project = projectWithPresets();
  for (const [name,start] of [["Startled",0],["Laugh",1500]] as const)
    project = insertClip(project, project.clips.find(c => c.name === name)!, start, 925);
  const original = openDraft(preset("草稿", { gaze_lr: .27 }, 500));
  for (const [name, track, group, label, value] of [
    ["Startled", "brows", "brows", "L Inner Brow", 1],
    ["Startled", "gaze", "gaze", "Eye Tilt", 1],
    ["Laugh", "jaw", "jaw", "Jaw Open", .9],
    ["Laugh", "lips", "lips", "L Upper Lip", .6],
    ["Laugh", "cheeks", "cheeks", "L Upper Cheek", 1],
  ] as const) {
    const clip = project.clips.find(c => c.name === name)!;
    const item = project.items.find(i => i.track === track && i.clipId === clip.id)!;
    const selection = timelineEditorSelection(original, clip, item);
    assert.equal(selection.group, group);
    assert.equal(selection.draft.draft.id, item.clipId);
    const html = renderToStaticMarkup(createElement(Editor, {
      state: selection.draft, project, profile: defaults(), active: selection.group, selectSignal: 1, follow: false,
      update() {}, setActive() {}, onSave() {}, onFollow() {},
    }));
    assert.match(html, new RegExp('data-group="' + group + '" class="mechanism open"'));
    assert.match(html, new RegExp('aria-label="Action name"[^>]*value="' + name + '"'));
    assert.match(html, new RegExp('aria-label="' + label + '"[^>]*value="' + value + '"'));
    assert.equal(selection.time, item.startMs + 925);
    const pose = compileTimeline(project)(selection.time);
    assert.deepEqual(pose, evaluateTimeline(project, item.startMs + item.durationMs));
    assert.equal(pose.brow_l_head, 1);
    assert.equal(pose.jaw_open, name === "Laugh" ? .9 : 0);
  }
});

test("timeline selection preserves a modified draft and its selected step, without displacing another card", () => {
  const source = projectWithPresets().clips.find(c => c.name === "Blink")!;
  const edited = { ...openDraft(source), modified:true, selectedStep:1, draft:{ ...source, name:"尚未入库的眨眼" } };
  const p = insertClip({ ...newProject(), clips:[source] }, source, 0);
  const same = timelineEditorSelection(edited, source, p.items[0]);
  assert.equal(same.draft, edited);
  assert.equal(same.draft.selectedStep, 1);
  const cheeks = preset("嘴角", { cheek_ul:0 }, 420);
  const row = insertClip({ ...p, clips:[...p.clips, cheeks] }, cheeks, 150).items.at(-1)!;
  const switched = timelineEditorSelection(edited, cheeks, row);
  assert.equal(switched.group, "cheeks");
  assert.equal(switched.draft.modified, false);
  assert.equal(edited.draft.name, "尚未入库的眨眼");
});

test("the seven timeline rows and editor modules share exact labels, channel order and badge colors", async () => {
  const keys = ["gaze", "lids", "brows", "jaw", "lips", "cheeks", "tongue"];
  const names = ["Eyes", "Lids", "Brows", "Jaw", "Lips", "Cheeks", "Tongue"];
  assert.deepEqual(groupIds, keys);
  assert.deepEqual(tracks, keys);
  assert.deepEqual(tracks.map(t => trackNames[t]), names);
  assert.equal(trackNames, groupNames);
  assert.deepEqual(groups.brows, ["brow_l_head", "brow_r_head", "brow_l_tail", "brow_r_tail"]);
  for (const track of tracks) for (const channel of groups[track]) assert.equal(trackOf(channel), track);
  assert.equal(new Set(tracks.map(t => trackColor[t])).size, 7);

  const project = projectWithPresets();
  const all = project.clips.find(c => c.name === "Go Home")!;
  const placed = insertClip(project, all, 0);
  const timeline = renderTimeline({ ...placed, items: [...placed.items].reverse() }, placed.items[0].id);
  const editor = renderToStaticMarkup(createElement(Editor, {
    state: openDraft(all), project, profile: defaults(), active: "cheeks", selectSignal: 0, follow: false,
    update() {}, setActive() {}, onSave() {}, onFollow() {},
  }));
  assert.deepEqual([...timeline.matchAll(/data-track="([^"]+)"/g)].map(m => m[1]), keys);
  assert.deepEqual([...editor.matchAll(/data-group="([^"]+)"/g)].map(m => m[1]), keys);
  assert.deepEqual([...editor.matchAll(/aria-label="Include ([^"]+)"/g)].map(m => m[1]), names);
  for (const html of [timeline, editor]) {
    assert.doesNotMatch(html, /\p{Script=Han}/u);
    const badges = [...html.matchAll(/class="module-badge" role="img" aria-label="([^"]+)" title="([^"]+)" style="background-color:([^"]+)"><\/span>/g)];
    assert.deepEqual(badges.map(m => m.slice(1)), tracks.map(t => [trackNames[t], trackNames[t], trackColor[t]]));
  }
  for (const t of tracks)
    assert.ok(timeline.includes(`background:${trackColor[t]}"></i>${trackNames[t]}`));
  const readme = await readFile("../README.md", "utf8");
  for (const copy of [timeline, editor, readme, ...servoSpecList.map(s => s.mountNote)])
    assert.doesNotMatch(copy, /[脸上下]颊|[嘴]型/u);
});

test("only saved actions affect instance timing, concurrent tracks and follow at the playhead", () => {
  const project = projectWithPresets();
  const gaze = project.clips.find(c => c.name === "Look Up")!;
  const smile = project.clips.find(c => c.name === "Smile")!;
  let p = insertClip({ ...project, follow: true }, gaze, 1900, 200);
  p = insertClip(insertClip(p, gaze, 250, 800), smile, 100, 700);
  const draft = { ...gaze, steps: [{ ...gaze.steps[0], values: { gaze_ud: .08 } }] };
  const edited = { ...openDraft(draft), modified: true };
  assert.equal(draftChanged(edited.draft, gaze), true);
  const saved = compileTimeline(p);
  const updated = compileTimeline(storeClip(p, edited.draft));
  for (const t of [0, 250, 650, 1050, 2000, 2200]) {
    assert.deepEqual(saved(t), evaluateTimeline(p, t));
    assert.equal(saved(t).cheek_ul, updated(t).cheek_ul);
  }
  assert.notEqual(saved(650).gaze_ud, updated(650).gaze_ud);
  assert.equal(updated(1050).gaze_ud, standaloneDraftPose(edited, true).gaze_ud);
});

test("only modified cards indicate a draft and new drafts cannot be placed", () => {
  const saved = preset("Saved", { gaze_lr: .75, gaze_ud: .5 });
  const other = preset("Other", { jaw_open: .2 });
  const first = { ...openDraft({ ...saved, name: "Edited" }), modified: true };
  const second = { ...openDraft(preset("Unsaved", { jaw_open: .1 })), modified: true };
  const drafts = new Map([[saved.id, first], [second.draft.id, second]]);
  const project = { ...newProject(), clips: [saved, other] };
  const html = renderToStaticMarkup(createElement(Library, {
    project, drafts, selectedClipId: saved.id, select() {}, add() {}, remove() {},
  }));
  const [unsaved, edited, clean] = html.match(/<article[^]*?<\/article>/g)!;
  assert.match(unsaved, /data-draft="true"/);
  assert.match(unsaved, /draggable="false"/);
  assert.doesNotMatch(unsaved, /Add to Timeline/);
  assert.match(edited, /data-draft="true"/);
  assert.match(edited, /<b>Saved<\/b>/);
  assert.match(edited, /Add to Timeline/);
  assert.doesNotMatch(clean, /data-draft/);
  const editor = (modified: boolean) => renderToStaticMarkup(createElement(Editor, {
    project, state: { ...first, modified }, profile: defaults(), active: "gaze", selectSignal: 0, follow: false,
    onFollow() {}, update() {}, setActive() {}, onSave() {}, onDiscard() {},
  }));
  assert.match(editor(true), /Reset<\/button><button class="discard-draft"/);
  assert.doesNotMatch(editor(false), /discard-draft/);
  assert.equal(draftChanged({ ...saved, steps: [{ ...saved.steps[0], values: { gaze_ud: .5, gaze_lr: .75 } }] }, saved), false);
});

test("an unplaced draft shows the selected step from rest, independently of the timeline", () => {
  const project = projectWithPresets();
  const laugh = project.clips.find(c => c.name === "Laugh")!;
  const p = insertClip(project, laugh, 120);
  const blink = openDraft(p.clips.find(c => c.name === "Blink")!);
  assert.equal(evaluateTimeline(p, 1320).jaw_open, .9);
  assert.deepEqual(standaloneDraftPose(blink, false), { ...rest, lid_tl: 0, lid_tr: 0, lid_bl: 0, lid_br: 0 });
  assert.deepEqual(standaloneDraftPose({ ...blink, selectedStep: 1 }, false), rest);

  const draft = preset("草稿", { gaze_ud: .5 }, 400);
  assert.deepEqual(standaloneDraftPose(openDraft(draft), true), rest);
  const edited = { ...draft, steps: [{ ...draft.steps[0], values: { gaze_ud: 0, lip_ul: .2 } }] };
  assert.deepEqual(standaloneDraftPose({ ...openDraft(edited), modified: true }, true),
    { ...rest, gaze_ud: 0, lip_ul: .2, lid_tl: .3, lid_tr: .3 });
  const stored = storeClip(p, edited);
  assert.deepEqual(compileTimeline(stored)(1320), evaluateTimeline(p, 1320));
});

test("a library action on the demo timeline shows only its own target from rest", () => {
  const project = legacyDemonstration();
  const laugh = project.clips.find(c => c.name === "Laugh")!;
  const closed = project.clips.find(c => c.name === "Close Eyes")!;
  const jaw = project.items.find(i => i.clipId === laugh.id && i.track === "jaw")!;
  const selection = timelineEditorSelection(openDraft(closed), laugh, jaw);
  assert.equal(selection.time, 4410);
  const timeline = compileTimeline(project)(selection.time);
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
  const project = projectWithPresets();
  const clip = project.clips.find(c => c.name === "Laugh")!;
  const original = insertClip(project, clip, 200, 800);
  const row = original.items[0].id;
  const moved = moveOrResizeInstance(original, row, {startMs: 800})!;
  const resized = moveOrResizeInstance(moved, row, {durationMs: 200})!;
  const deleted = deleteInstance(resized, row);
  const t = 925;
  assert.notEqual(evaluateTimeline(original, t).lip_ul, evaluateTimeline(moved, t).lip_ul);
  assert.notEqual(evaluateTimeline(resized, t).cheek_ul, evaluateTimeline(moved, t).cheek_ul);
  for (const shown of [original, moved, original, resized, deleted, resized, deleted])
    assert.deepEqual(compileTimeline(shown)(t), evaluateTimeline(shown, t));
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
    assert.doesNotMatch(html.slice(html.indexOf('<div class="properties')), /Speed curve|Ease in|Use action|<select\b/);
  }
  for (const row of [rows[0], rows[3]]) assert.match(row, /<div class="properties empty"><\/div>/);
  assert.ok(rows.every(row => !row.includes("Click an action on the timeline")));
  assert.match(propertiesAfterDelete(rows[1]),
    /^<output class="min-duration" role="status">⚠ Duration ≥ [^<]+<\/output><button class="repair-duration"[^>]*>Fix Timing<\/button>$/);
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
