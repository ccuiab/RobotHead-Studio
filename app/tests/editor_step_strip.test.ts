import assert from "node:assert/strict";
import test from "node:test";
import { projectWithPresets } from "../core/demonstration";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaults } from "../core/hardware";
import { addClipStep, removeClipStep, type Clip } from "../core/model";
import { Editor } from "../src/editor/Editor";
import { openDraft } from "../src/editor/studioHistory";

const project = projectWithPresets();
const left = project.clips.find(c => c.name === "Look Left")!;
function render(draft: Clip, selectedStep = 0) {
  return renderToStaticMarkup(createElement(Editor, {
    state: { ...openDraft(draft), selectedStep }, project, profile: defaults(),
    active: "gaze", selectSignal: 0, follow: false,
    update() {}, setActive() {}, onSave() {}, onFollow() {},
  }));
}

test("a single step fills the rhythm bar and retains a disabled remove action after adding and removing", () => {
  const two = addClipStep(left);
  const second = render(two.clip, two.selectedStep);
  assert.match(second, /<button class="remove-step" title="Delete Step" aria-label="Delete Step"><svg/);
  assert.match(second, /aria-pressed="true" title="Step 2 · /);
  assert.match(second, /aria-label="Gap"/);
  const one = removeClipStep(two.clip, two.selectedStep);
  assert.equal(one.selectedStep, 0);
  for (const clip of [left, one.clip, { ...left, durationMs: left.durationMs + 100 }]) {
    const html = render(clip);
    assert.match(html, /<button class="remove-step" disabled=""[^>]*aria-label="Delete Step"><svg/);
    assert.match(html, /class="step-rhythm"[^>]*><button aria-pressed="true" title="Step 1 · 500ms" style="left:0%;width:100%"><\/button><\/div>/);
    assert.doesNotMatch(html, /Gap/);
    for (const label of ["Duration", "Add Step", "Update", "Save As"]) assert.ok(html.includes(label));
    assert.equal(removeClipStep(clip, 0).clip, clip);
  }
});
