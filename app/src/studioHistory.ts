import type { Project } from "../shared/model";
import type { DraftState } from "./Editor";

export type HistoryStep =
  | {
      kind: "draft";
      displaced?: true;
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

// Project undo has a fixed limit. Only unsaved drafts that were put aside by
// switching actions need a longer lifetime, until saved or explicitly undone.
export class StudioHistory {
  private past: HistoryStep[] = [];
  private future: HistoryStep[] = [];
  private parked = new Set<DraftState>();
  private recovered: DraftState[] = [];

  get last() { return this.past.at(-1); }
  get hasDrafts() { return this.parked.size > 0 || this.recovered.some(d => d.modified); }
  get canUndo() { return this.past.length > 0 || this.parked.size > 0; }
  get canRedo() { return this.future.length > 0 || this.recovered.length > 0; }

  record(step: HistoryStep) {
    // Branching from an older recovered draft invalidates redo, but must not
    // discard a newer draft that was waiting there for the return trip.
    for (const state of this.recovered) if (state.modified) this.parked.add(state);
    this.recovered = [];
    if (step.kind === "draft" && step.displaced) this.parked.add(step.before);
    this.past.push(step);
    if (this.past.length > 80) this.past.shift();
    this.future = [];
  }

  travel(direction: "before" | "after", editor: DraftState): HistoryStep | undefined {
    const undo = direction === "before";
    if (undo && !this.past.length && this.parked.size) {
      const before = [...this.parked].at(-1)!;
      this.parked.delete(before);
      this.recovered.push(editor);
      return { kind: "draft", before, after: editor, field: "", when: 0 };
    }
    if (!undo && this.recovered.length) {
      if (editor.modified) this.parked.add(editor);
      return { kind: "draft", before: editor, after: this.recovered.pop()!, field: "", when: 0 };
    }
    const step = (undo ? this.past : this.future).pop();
    if (!step) return;
    (undo ? this.future : this.past).push(step);
    if (step.kind === "draft" && step.displaced) {
      if (undo) this.parked.delete(step.before);
      else this.parked.add(step.before);
    }
    return step;
  }
}
