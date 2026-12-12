import assert from "node:assert/strict";
import test from "node:test";
import { preset } from "../shared/model";
import { StudioHistory } from "../src/studioHistory";
import type { DraftState } from "../src/Editor";

const draft = (name: string, modified = true): DraftState => ({
  draft: preset(name, { gaze_lr: .4 }, 250), modified, selectedStep: 0,
});

function fixture() {
  const history = new StudioHistory();
  const first = draft("第一份"), second = draft("第二份"), other = draft("另一个动作", false);
  const edit = (before: DraftState, after: DraftState, displaced?: true) =>
    history.record({ kind: "draft", before, after, displaced, field: "", when: 0 });
  edit(first, other, true);
  edit(second, other, true);
  for (let i = 0; i < 100; i++) edit(other, draft(String(i)));
  let editor = other;
  function travel(direction: "before" | "after") {
    const step = history.travel(direction, editor);
    assert.equal(step?.kind, "draft");
    editor = step[direction];
    return editor;
  }
  const undo = () => travel("before"), redo = () => travel("after");
  for (let i = 0; i < 80; i++) assert.equal(undo(), other);
  assert.equal(history.last, undefined);
  return { history, first, second, other, undo, redo, edit };
}

test("branching after restoring two displaced drafts preserves both outside the 80-step undo history", () => {
  const { history, first, second, edit, undo } = fixture();
  assert.equal(undo(), second);
  assert.equal(undo(), first);
  assert.equal(history.canUndo, false);
  edit(first, draft("第一份修改"));
  assert.equal(history.canRedo, false);
  assert.ok(history.hasDrafts);
  assert.equal(undo(), first);
  assert.equal(undo(), second);
  assert.equal(history.canUndo, false);
});

test("redo restores recovered drafts before resuming ordinary edits", () => {
  const { history, first, second, other, undo, redo } = fixture();
  assert.equal(undo(), second);
  assert.equal(undo(), first);
  assert.equal(redo(), second);
  assert.equal(redo(), other);
  assert.ok(history.hasDrafts);
  assert.equal(redo().draft.name, "20");
  assert.equal(undo(), other);
  assert.equal(undo(), second);
  assert.equal(undo(), first);
});

test("ordinary undo removes the displaced marker and does not re-park deliberately undone changes", () => {
  const history = new StudioHistory();
  const clean = draft("原动作", false), edited = draft("修改"), other = draft("切换", false);
  history.record({ kind: "draft", before: clean, after: edited, field: "name", when: 0 });
  history.record({ kind: "draft", displaced: true, before: edited, after: other, field: "", when: 0 });
  assert.equal(history.hasDrafts, true);
  history.travel("before", other);
  history.travel("before", edited);
  assert.equal(history.hasDrafts, false);
  history.record({ kind: "draft", before: clean, after: other, field: "", when: 0 });
  assert.equal(history.hasDrafts, false);
});
