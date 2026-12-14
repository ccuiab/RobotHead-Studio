import assert from "node:assert/strict";
import test from "node:test";
import { newProject, preset } from "../shared/model";
import { StudioHistory } from "../src/studioHistory";
import { openDraft, type DraftState } from "../src/Editor";

const original = openDraft(preset("Original", { gaze_lr: .4 }, 250));
const other = openDraft(preset("Other", { jaw_open: .3 }, 200));
const rename = (state: DraftState, name: string): DraftState =>
  ({ ...state, draft: { ...state.draft, name }, modified: true });
const edit = (history: StudioHistory, before: DraftState, after: DraftState) =>
  history.record({ kind: "draft", before, after, field: "", when: 0 });

test("only the latest edit per card survives beyond the bounded history", () => {
  const history = new StudioHistory();
  const first = rename(original, "First");
  edit(history, original, first);
  let previous = other;
  for (let i = 0; i < 100; i++) {
    const current = rename(other, String(i));
    edit(history, previous, current);
    previous = current;
  }
  assert.equal(history.drafts.size, 2);
  assert.equal(history.drafts.get(other.draft.id), previous);
  for (let i = 0; i < 80; i++) history.travel("before");
  assert.equal(history.canUndo, false);
  assert.equal(history.drafts.get(original.draft.id), first);
  assert.equal(history.drafts.get(other.draft.id)?.draft.name, "19");
  edit(history, first, rename(first, "First again"));
  assert.equal(history.canRedo, false);
  assert.equal(history.drafts.size, 2);
});

test("discard, undo and redo affect only one card", () => {
  const history = new StudioHistory();
  const first = rename(original, "First"), second = rename(other, "Second");
  edit(history, original, first);
  edit(history, other, second);
  edit(history, first, original);
  assert.deepEqual([...history.drafts.values()], [second]);
  history.travel("before");
  assert.equal(history.drafts.get(original.draft.id), first);
  history.travel("after");
  assert.deepEqual([...history.drafts.values()], [second]);
});

test("save, save as and deleting retire only the relevant draft in both directions", () => {
  for (const destination of [original, openDraft(preset("Copy", { gaze_lr: .4 })), openDraft(preset("", {}))]) {
    const history = new StudioHistory();
    const first = rename(original, "First"), second = rename(other, "Second");
    edit(history, original, first);
    edit(history, other, second);
    history.record({ kind: "project", before: newProject(), after: newProject(), editor: { before: first, after: destination } });
    assert.deepEqual([...history.drafts.values()], [second]);
    history.travel("before");
    assert.equal(history.drafts.get(original.draft.id), first);
    history.travel("after");
    assert.deepEqual([...history.drafts.values()], [second]);
  }
});
