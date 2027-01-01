import { rest, type Clip, type Item, type Project } from "../../core/model";
import { compileClip, targetDraft } from "../../core/motion";
import type { Profile } from "../../core/hardware";

export interface DraftState {
  draft: Clip;
  selectedStep: number;
  modified: boolean;
}
export function openDraft(draft: Clip, profile?: Profile): DraftState {
  return { draft: targetDraft(draft, profile), selectedStep: 0, modified: false };
}
export function timelineEditorSelection(editor: DraftState, clip: Clip, item: Item, profile?: Profile) {
  const draft = editor.draft.id === clip.id ? editor : openDraft(clip, profile);
  return {
    group: item.track, time: item.startMs + item.durationMs,
    draft,
  } as const;
}

// Ignore insertion order in sparse channel maps when an edit is reversed by hand.
export function draftChanged(draft: Clip, saved: Clip) {
  const contents = (clip: Clip) => JSON.stringify(clip, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]))
      : value);
  return contents(draft) !== contents(targetDraft(saved));
}

export function standaloneDraftPose({ draft, selectedStep }: DraftState, follow: boolean, profile?: Profile) {
  const step = draft.steps[selectedStep];
  return compileClip(draft, rest, follow, profile)(step.offsetMs + step.durationMs);
}

export type HistoryStep =
  | {
      kind: "draft";
      before: DraftState;
      after: DraftState;
      field: string;
      when: number;
    }
  | {
      kind: "project";
      before: Project;
      after: Project;
      timeline?: true;
      audio?: { before: string | null; after: string | null };
      editor?: { before: DraftState; after: DraftState };
    };
export type ProjectStep = Extract<HistoryStep, { kind: "project" }>;

// Session drafts outlive the undo stack. Never put these into the Project
// object used by playback, export or saving.
export class StudioHistory {
  private past: HistoryStep[] = [];
  private future: HistoryStep[] = [];
  private latest = new Map<string, DraftState>();

  get drafts(): ReadonlyMap<string, DraftState> { return this.latest; }
  get last() { return this.past.at(-1); }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  remember(state: DraftState) {
    if (state.modified) this.latest.set(state.draft.id, state);
    else this.latest.delete(state.draft.id);
  }

  // Save As and deleting an action can move the editor to a different ID.
  // Retire only the outgoing draft, even when the user is editing another card.
  private apply(step: HistoryStep, side: "before" | "after") {
    const edit = step.kind === "draft" ? step : step.editor;
    if (!edit) return;
    this.latest.delete(edit[side === "before" ? "after" : "before"].draft.id);
    this.remember(edit[side]);
  }

  record(step: HistoryStep) {
    this.apply(step, "after");
    this.past.push(step);
    if (this.past.length > 80) this.past.shift();
    this.future = [];
  }

  travel(direction: "before" | "after"): HistoryStep | undefined {
    const undo = direction === "before";
    const step = (undo ? this.past : this.future).pop();
    if (!step) return;
    (undo ? this.future : this.past).push(step);
    this.apply(step, direction);
    return step;
  }
}
