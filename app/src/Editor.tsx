import { useEffect, useMemo, useRef, useState } from "react";
import { cadAngles } from "../core/modelCalibration";
import { timelineInterferences, type Interference } from "../core/interference";
import {
  Eye,
  ScanEye,
  ChevronsUp,
  AudioWaveform,
  Smile,
  MoveHorizontal,
  ChevronDown,
  Plus,
  Trash2,
  Save,
} from "lucide-react";
import {
  groups,
  groupIds,
  groupNames,
  rest,
  labels,
  instanceKey,
  uid,
  clipTracks,
  MAX_CLIP_STEPS,
  addClipStep,
  removeClipStep,
  clipStepTiming,
  setClipStepDuration,
  setClipStepGap,
  trackNames,
  clamp,
  type Dof,
  type Clip,
  type Project,
  type Group,
  type Item,
  type Sparse,
  type Track,
} from "../core/model";
import { compileClip, targetDraft } from "../core/motion";
import type { Profile } from "../core/hardware";
import { GazePad } from "./GazePad";
import { drawGazePath, manualStep } from "./gazeStroke";

export const icons = {
  gaze: Eye,
  lids: ScanEye,
  brows: ChevronsUp,
  jaw: AudioWaveform,
  lips: Smile,
  cheeks: MoveHorizontal,
  tongue: AudioWaveform,
};
export const trackColor: Record<Track, string> = {
  gaze: "#65bfc6",
  lids: "#a4a4e8",
  brows: "#e1b673",
  jaw: "#d88e77",
  lips: "#d78bab",
  cheeks: "#c58fd4",
  tongue: "#89bb95",
};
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
export function TrackBadges({ modules }: { modules: Track[] }) {
  return (
    <span className="module-badges">
      {modules.map(t => (
        <span key={t} className="module-badge" role="img"
          aria-label={trackNames[t]} title={trackNames[t]} style={{ backgroundColor: trackColor[t] }} />
      ))}
    </span>
  );
}

function commitNumber(input: HTMLInputElement, onCommit: (value: number) => void) {
  if (input.value === input.defaultValue) return;
  const value = input.valueAsNumber;
  input.value = input.defaultValue;
  if (Number.isFinite(value)) onCommit(value);
}

export function TimeInput({ label, value, min, max, onCommit }: {
  label: string; value: number; min: number; max?: number; onCommit: (ms: number) => void;
}) {
  return <input key={value} type="number" aria-label={label} min={min} max={max} defaultValue={value}
    onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
    onBlur={e => commitNumber(e.currentTarget, onCommit)}
  />;
}

export function Editor({
  state,
  update,
  project,
  profile,
  interferences,
  selectedItemId,
  active,
  setActive,
  selectSignal,
  onExpandedGroupChange,
  onBeginGazeDraw,
  onPreviewGazePath,
  onSave,
  onDiscard,
  follow,
  onFollow,
}: {
  state: DraftState;
  update: (next: DraftState, field?: string) => void;
  project: Project;
  profile: Profile;
  interferences?: Interference[];
  selectedItemId?: string | null;
  active: Group;
  setActive: (g: Group) => void;
  selectSignal: number;
  onBeginGazeDraw?: () => void;
  onPreviewGazePath?: (clip: Clip, stepIndex: number) => void;
  onExpandedGroupChange?: (group: Group | null) => void;
  onSave: (c: Clip) => void;
  onDiscard?: () => void;
  follow: boolean;
  onFollow: () => void;
}) {
  const { draft, selectedStep } = state;
  const step = draft.steps[selectedStep];
  const timing = clipStepTiming(draft);
  const multi = draft.steps.length > 1;
  const stepContacts = useMemo(() => {
    const selected = !state.modified && project.items.find(i => i.id === selectedItemId && i.clipId === draft.id);
    const contacts = selected && interferences ? interferences : timelineInterferences(compileClip(draft, rest, follow, profile));
    const messages = draft.steps.map(() => new Set<string>());
    for (const issue of contacts) for (const { item, stepIndex } of issue.sources) {
      if (selected && (instanceKey(item) !== instanceKey(selected) || item.clipId !== draft.id)) continue;
      messages[stepIndex]?.add(issue.label);
    }
    return messages.map(parts => parts.size ? "Interference · " + [...parts].join(", ") : undefined);
  }, [draft, state.modified, follow, project.items, selectedItemId, interferences, profile]);
  const included = Object.keys(step.values) as Dof[];
  const valid = draft.steps.every((s) => Object.keys(s.values).length > 0);
  const [collapsed, setCollapsed] = useState<{ group: Group; signal: number } | null>(null);
  const expanded = collapsed?.group === active && collapsed.signal === selectSignal ? null : active;
  const saved = project.clips.some((c) => c.id === draft.id);
  const selectedGroups = groupIds.filter((g) =>
    groups[g].some((d) => included.includes(d)),
  );
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    onExpandedGroupChange?.(expanded);
  }, [expanded, onExpandedGroupChange]);
  useEffect(() => {
    if (!expanded) return;
    ref.current
      ?.querySelector('[data-group="' + expanded + '"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [expanded, selectSignal]);
  const baseline = useMemo(
    () => compileClip(draft, rest, false, profile)(step.offsetMs),
    [draft, step.offsetMs, profile],
  );
  function edit(patch: Partial<DraftState>, field: string) {
    update({ ...state, ...patch, modified: true }, field);
  }
  const selectStep = (i: number) => update({ ...state, selectedStep: i });
  const timingField = (label: string, value: number, min: number, change: (ms: number) => Clip) => (
    <label>{label}
      <TimeInput key={draft.id + selectedStep} label={label} value={value} min={min} max={600_000}
        onCommit={ms => edit({ draft: change(ms) }, "")} />
      <small>ms</small>
    </label>
  );
  function setValues(values: Sparse, field = "", replaceGaze = false) {
    const steps = draft.steps.map((s, i) =>
      i === selectedStep ? manualStep(s, values, replaceGaze) : s,
    );
    edit({ draft: { ...draft, steps } }, field + "@" + selectedStep);
  }
  function change(patch: Sparse) {
    setValues({ ...step.values, ...patch }, Object.keys(patch).join(),
      patch.gaze_lr !== undefined || patch.gaze_ud !== undefined);
  }
  function toggle(g: Group) {
    const values = { ...step.values };
    const remove = selectedGroups.includes(g);
    for (const d of groups[g]) {
      if (remove) delete values[d];
      else values[d] ??= baseline[d];
    }
    setValues(values, "", g === "gaze");
  }
  function resetSelected() {
    const values: Sparse = {};
    for (const g of selectedGroups)
      for (const d of groups[g]) values[d] = rest[d];
    setValues(values, "", true);
  }
  const masked = () => ({ ...draft, name: draft.name.trim() ? draft.name : "New Action" });
  const inputValue = (d: Dof) => step.values[d] ?? baseline[d];
  const slider = (d: Dof) => {
    const v = inputValue(d);
    const percent = Math.round(v * 100);
    const servo = profile.servos.find(s => s.dof === d)!;
    const [low, , high] = cadAngles(servo);
    return (
      <div className="fine-row" key={d}>
        <span>{labels[d]}</span>
        <span className="range-track">
          <input
            type="range"
            aria-label={labels[d]}
            title={`3D · ${servo.id} · ${low}° → ${high}° · CAD assembly = 0°`}
            min="0"
            max="1"
            step=".01"
            value={v}
            onPointerDown={() => {
              if (!included.includes(d)) change({ [d]: v });
            }}
            onChange={(e) => change({ [d]: +e.target.value })}
          />
        </span>
        <span className="fine-percent">
          <input
            key={`${draft.id}:${selectedStep}:${percent}`}
            type="number"
            aria-label={labels[d] + " percent"}
            min={0}
            max={100}
            step={1}
            defaultValue={percent}
            onKeyDown={e => {
              if (e.key !== "Enter" && e.key !== "Escape") return;
              if (e.key === "Escape") e.currentTarget.value = e.currentTarget.defaultValue;
              e.preventDefault();
              e.currentTarget.blur();
            }}
            onBlur={e => commitNumber(e.currentTarget, n =>
              change({ [d]: Math.round(clamp(n, 0, 100)) / 100 }))}
          />
          <span>%</span>
        </span>
      </div>
    );
  };
  return (
    <>
      <section className="summary-heading">
        <b>Parts</b>
        <TrackBadges modules={selectedGroups} />
        <button
          className="rest-selected"
          title="Reset selected parts to their natural pose"
          disabled={!included.length}
          onClick={resetSelected}
        >
          Reset
        </button>
        {state.modified && (
          <button className="discard-draft" onClick={onDiscard}
            title={saved ? "Discard draft and restore saved action" : "Discard new action draft"}>
            Discard
          </button>
        )}
      </section>
      <div className="groups scroll" ref={ref}>
        {groupIds.map((g) => {
          const Icon = icons[g],
            open = expanded === g;
          return (
            <section
              key={g}
              data-group={g}
              className={"mechanism " + (open ? "open" : "")}
            >
              <div className="mechanism-head">
                <button
                  className="mechanism-toggle"
                  aria-expanded={open}
                  onClick={() => {
                    setActive(g);
                    setCollapsed(open ? { group: g, signal: selectSignal } : null);
                  }}
                >
                  <Icon size={16} />
                  <strong>{groupNames[g]}</strong>
                  <small title="Channels">{groups[g].length}</small>
                  <ChevronDown size={14} className={open ? "rotated" : ""} />
                </button>
                <input
                  type="checkbox"
                  title={"Include " + groupNames[g]}
                  aria-label={"Include " + groupNames[g]}
                  checked={selectedGroups.includes(g)}
                  onChange={() => toggle(g)}
                />
              </div>
              {open && (
                <div className="mechanism-body">
                  {g === "gaze" && (
                    <GazePad key={draft.id + ":" + selectedStep}
                      step={step} target={{ x: inputValue("gaze_lr"), y: inputValue("gaze_ud") }}
                      onPoint={({ x, y }) => change({ gaze_lr: x, gaze_ud: y })}
                      onBegin={onBeginGazeDraw}
                      onStroke={path => {
                        const next = drawGazePath(draft, selectedStep, path);
                        edit({ draft: next }, "");
                        onPreviewGazePath?.(next, selectedStep);
                      }} />
                  )}
                  {g === "lids" && (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={follow}
                        onChange={onFollow}
                      />
                      Follow gaze
                    </label>
                  )}
                  {groups[g].map(slider)}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <section className="key-editor step-editor">
        <div className="step-strip" role="group" aria-label="Steps">
          {draft.steps.map((_, i) => (
            <button key={i} aria-pressed={i === selectedStep} onClick={() => selectStep(i)}
              className={stepContacts[i] ? "interference-hit" : undefined} title={stepContacts[i]}>
              Step {i + 1}
            </button>
          ))}
          <button className="add-step" disabled={!valid || draft.steps.length >= MAX_CLIP_STEPS}
            aria-label="Add Step" title={`Add Step (max ${MAX_CLIP_STEPS})`}
            onClick={() => {
              const { clip, selectedStep } = addClipStep(draft);
              edit({ draft: clip, selectedStep }, "");
            }}><Plus size={14} /></button>
          <button className="remove-step" disabled={!multi} title="Delete Step" aria-label="Delete Step" onClick={() => {
            const result = removeClipStep(draft, selectedStep);
            edit({ draft: result.clip, selectedStep: result.selectedStep }, "");
          }}><Trash2 size={13} /></button>
        </div>
        <div className="step-rhythm" role="group" aria-label="Step timing">
          {draft.steps.map((s, i) => (
            <button key={i} aria-pressed={i === selectedStep}
              className={stepContacts[i] ? "interference-hit" : undefined}
              title={[`Step ${i + 1} · ${Math.round(s.durationMs)}ms`, stepContacts[i]].filter(Boolean).join("\n")}
              style={multi
                ? { left: s.offsetMs / timing.totalMs * 100 + "%", width: s.durationMs / timing.totalMs * 100 + "%" }
                : { left: "0%", width: "100%" }}
              onClick={() => selectStep(i)} />
          ))}
        </div>
        <div className="step-timing">
          {timingField("Duration", step.durationMs, 20, ms => setClipStepDuration(draft, selectedStep, ms))}
          {selectedStep > 0 && timing.sequential && timingField("Gap", timing.gaps[selectedStep], 0,
            ms => setClipStepGap(draft, selectedStep, ms))}
        </div>
        <div className="clip-save">
          <input
            aria-label="Action name"
            placeholder="Action name"
            value={draft.name}
            onChange={(e) => {
              edit(
                { draft: { ...draft, name: e.target.value } },
                "name",
              );
            }}
          />
          <button
            className="accent"
            disabled={!valid}
            onClick={() => {
              onSave(masked());
            }}
          >
            <Save size={13} />
            {saved ? "Update" : "Save"}
          </button>
          {saved && (
            <button
              disabled={!valid}
              onClick={() => onSave({ ...masked(), id: uid() })}
            >
              Save As
            </button>
          )}
        </div>
      </section>
    </>
  );
}
export function Library({
  project,
  filter = "all",
  selectedClipId,
  drafts,
  select,
  add,
  remove,
}: {
  project: Project;
  filter?: Track | "all";
  selectedClipId?: string;
  drafts?: ReadonlyMap<string, DraftState>;
  select: (c: Clip) => void;
  add: (c: Clip) => void;
  remove: (c: Clip) => void;
}) {
  const selectedCard = useRef<HTMLElement>(null);
  useEffect(() => {
    selectedCard.current?.scrollIntoView({ block: "nearest" });
  }, [selectedClipId, filter]);
  const ids = new Set(project.clips.map(c => c.id));
  const unsaved = Array.from(drafts?.values() ?? [], state => state.draft).filter(c => !ids.has(c.id));
  return (
    <div className="library scroll">
      {[...unsaved, ...project.clips].map(c => {
        const saved = ids.has(c.id);
        const modified = drafts?.has(c.id);
        const name = c.name || "New Action";
        const modules = clipTracks(c);
        if (filter !== "all" && !modules.includes(filter)) return null;
        const selected = c.id === selectedClipId;
        const count = c.steps.length === 1 ? "1 step" : c.steps.length + " steps";
        return (
          <article
            className={selected ? "library-clip active" : "library-clip"}
            data-draft={modified || undefined}
            key={c.id}
            ref={selected ? selectedCard : undefined}
            onClick={() => select(c)}
            draggable={saved}
            onDragStart={(e) => {
              if (!saved) return e.preventDefault();
              e.dataTransfer.effectAllowed = "copy";
              e.dataTransfer.setData("application/robothead", c.id);
              for (const track of modules)
                e.dataTransfer.setData("application/robothead-" + track, "");
            }}
            style={
              { "--track": trackColor[modules[0]] } as React.CSSProperties
            }
          >
            <span className="clip-rail" aria-hidden="true">
              {modules.map(t => <span key={t} title={trackNames[t]} style={{ backgroundColor: trackColor[t] }} />)}
            </span>
            <div
              role="button"
              tabIndex={0}
              aria-label={name}
              title={modified ? "Unsaved draft · Preview offline" : "Preview offline"}
              aria-description={[...modules.map(t => trackNames[t]), count, Math.round(c.durationMs) + " ms"].join(", ")}
              aria-pressed={selected}
              onKeyDown={e => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (!e.repeat) select(c);
                }
              }}
            >
              <div className="clip-title">
                <b>{name}</b>
                <span className="clip-steps"
                  title={count}>{c.steps.length}</span>
                <small className="clip-dur">{Math.round(c.durationMs)}ms</small>
              </div>
              <TrackBadges modules={modules} />
            </div>
            {saved && <div className="library-actions">
              <button title="Add to Timeline" aria-label="Add to Timeline" onClick={e => { e.stopPropagation(); add(c); }}>
                <Plus size={13} />
                Add
              </button>
              <button title="Delete" aria-label="Delete" onClick={e => { e.stopPropagation(); remove(c); }}>
                <Trash2 size={15} />
              </button>
            </div>}
          </article>
        );
      })}
    </div>
  );
}
