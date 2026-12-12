import { useEffect, useMemo, useRef, useState } from "react";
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
  compileClip,
  compileTimeline,
  targetDraft,
  type evaluateTimelineDiagnostics,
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
} from "../shared/model";
import type { Profile } from "../shared/hardware";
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
    draft, displaced: draft !== editor && editor.modified,
  } as const;
}

export function compileStudioTimeline(project: Project, editor: DraftState | null, profile?: Profile) {
  if (!editor?.modified) return compileTimeline(project, profile);
  const { draft } = editor;
  return compileTimeline({ ...project, clips: project.clips.map(c => c.id === draft.id ? draft : c) }, profile);
}

export function standaloneDraftPose({ draft, selectedStep }: DraftState, follow: boolean, profile?: Profile) {
  const step = draft.steps[selectedStep];
  return compileClip(draft, rest, follow, profile)(step.offsetMs + step.durationMs);
}
export function ModuleBadge({ name, track }: { name: string; track: Track }) {
  return (
    <span
      className="module-badge"
      style={{ "--track": trackColor[track] } as React.CSSProperties}
    >
      {name}
    </span>
  );
}
export function TrackBadges({ modules }: { modules: Track[] }) {
  return (
    <span className="module-badges">
      {modules.map((t) => (
        <ModuleBadge key={t} name={trackNames[t]} track={t} />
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
  diagnostics,
  active,
  setActive,
  selectSignal,
  onExpandedGroupChange,
  onSave,
  follow,
  onFollow,
}: {
  state: DraftState;
  update: (next: DraftState, field?: string) => void;
  project: Project;
  profile: Profile;
  diagnostics?: ReturnType<typeof evaluateTimelineDiagnostics>;
  active: Group;
  setActive: (g: Group) => void;
  selectSignal: number;
  onExpandedGroupChange?: (group: Group | null) => void;
  onSave: (c: Clip) => void;
  follow: boolean;
  onFollow: () => void;
}) {
  const { draft, selectedStep } = state;
  const step = draft.steps[selectedStep];
  const timing = clipStepTiming(draft);
  const multi = draft.steps.length > 1;
  const limit =
    !state.modified &&
    diagnostics?.violations.find((v) => v.clipId === draft.id);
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
  function setValues(values: Sparse, field = "") {
    const steps = draft.steps.map((s, i) =>
      i === selectedStep ? { ...s, values } : s,
    );
    edit({ draft: { ...draft, steps } }, field + "@" + selectedStep);
  }
  function change(patch: Sparse) {
    setValues({ ...step.values, ...patch }, Object.keys(patch).join());
  }
  function toggle(g: Group) {
    const values = { ...step.values };
    const remove = selectedGroups.includes(g);
    for (const d of groups[g]) {
      if (remove) delete values[d];
      else values[d] ??= baseline[d];
    }
    setValues(values);
  }
  function resetSelected() {
    const values: Sparse = {};
    for (const g of selectedGroups)
      for (const d of groups[g]) values[d] = rest[d];
    setValues(values);
  }
  const masked = () => ({ ...draft, name: draft.name.trim() || "新动作" });
  const inputValue = (d: Dof) => step.values[d] ?? baseline[d];
  const slider = (d: Dof) => {
    const v = inputValue(d);
    const percent = Math.round(v * 100);
    return (
      <div className="fine-row" key={d}>
        <span>{labels[d]}</span>
        <span className="range-track">
          <input
            type="range"
            aria-label={labels[d]}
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
            aria-label={labels[d] + "百分比"}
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
  function joy(e: React.PointerEvent<HTMLDivElement>) {
    const b = e.currentTarget.getBoundingClientRect();
    change({
      gaze_lr: clamp((e.clientX - b.left) / b.width),
      gaze_ud: clamp(1 - (e.clientY - b.top) / b.height),
    });
  }
  return (
    <>
      <section className="action-summary">
        <div className="summary-heading">
          <b>动作包含的模块</b>
          <span className="module-badges">
            {selectedGroups.map((g) => (
              <ModuleBadge
                key={g}
                name={groupNames[g]}
                track={g}
              />
            ))}
          </span>
          <button
            className="rest-selected"
            disabled={!included.length}
            onClick={resetSelected}
          >
            所选归自然位
          </button>
        </div>
        <small className={included.length ? "" : "empty-warning"}>
          {included.length
            ? "勾选下方任意模块并联进同一个动作"
            : "请至少勾选一个模块"}
        </small>
        {limit && <small className="empty-warning">⚠ 时间轴行程限制</small>}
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
                  <small>{groups[g].length} 路</small>
                  <ChevronDown size={14} className={open ? "rotated" : ""} />
                </button>
                <input
                  type="checkbox"
                  title={"动作包含" + groupNames[g]}
                  aria-label={"包含" + groupNames[g]}
                  checked={selectedGroups.includes(g)}
                  onChange={() => toggle(g)}
                />
              </div>
              {open && (
                <div className="mechanism-body">
                  {g === "gaze" && (
                    <div className="gaze-box">
                      <div
                        className="joystick"
                        role="group"
                        aria-label="视线摇杆"
                        onPointerDown={(e) => {
                          e.currentTarget.setPointerCapture(e.pointerId);
                          joy(e);
                        }}
                        onPointerMove={(e) => {
                          if (e.buttons === 1) joy(e);
                        }}
                      >
                        <i
                          style={{
                            left: inputValue("gaze_lr") * 100 + "%",
                            top: (1 - inputValue("gaze_ud")) * 100 + "%",
                          }}
                        />
                      </div>
                      <div>
                        <b>视线方向</b>
                        <small>拖动控制点</small>
                        <button
                          onClick={() => change({ gaze_lr: 0.5, gaze_ud: 0.5 })}
                        >
                          居中
                        </button>
                      </div>
                    </div>
                  )}
                  {g === "lids" && (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={follow}
                        onChange={onFollow}
                      />
                      眼皮随视线上下微动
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
        <div className="step-strip" role="group" aria-label="选择动作段">
          {draft.steps.map((_, i) => (
            <button key={i} aria-pressed={i === selectedStep} onClick={() => selectStep(i)}>
              第{i + 1}段
            </button>
          ))}
          <button className="add-step" disabled={!valid || draft.steps.length >= MAX_CLIP_STEPS}
            title={`添加下一段，最多 ${MAX_CLIP_STEPS} 段`}
            onClick={() => {
              const { clip, selectedStep } = addClipStep(draft);
              edit({ draft: clip, selectedStep }, "");
            }}>+ 下一段</button>
          {multi && <button className="remove-step" onClick={() => {
            const result = removeClipStep(draft, selectedStep);
            edit({ draft: result.clip, selectedStep: result.selectedStep }, "");
          }}>删除本段</button>}
        </div>
        {multi && (
          <div className="step-rhythm" role="group" aria-label="分段节奏">
            {draft.steps.map((s, i) => (
              <button key={i} aria-pressed={i === selectedStep}
                title={`第${i + 1}段 · ${Math.round(s.durationMs)}ms`}
                style={{ left: s.offsetMs / timing.totalMs * 100 + "%", width: s.durationMs / timing.totalMs * 100 + "%" }}
                onClick={() => selectStep(i)} />
            ))}
          </div>
        )}
        <div className="step-timing">
          {timingField("本段时长", step.durationMs, 20, ms => setClipStepDuration(draft, selectedStep, ms))}
          {selectedStep > 0 && timing.sequential && timingField("段前停顿", timing.gaps[selectedStep], 0,
            ms => setClipStepGap(draft, selectedStep, ms))}
        </div>
        <div className="clip-save">
          <input
            aria-label="动作名称"
            placeholder="输入动作名称"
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
            {saved ? "更新动作" : "存入动作库"}
          </button>
          {saved && (
            <button
              disabled={!valid}
              onClick={() => onSave({ ...masked(), id: uid() })}
            >
              另存为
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
  playingClipId,
  play,
  select,
  add,
  remove,
}: {
  project: Project;
  filter?: Track | "all";
  selectedClipId?: string;
  playingClipId: string | null;
  play: (c: Clip) => void;
  select: (c: Clip) => void;
  add: (c: Clip) => void;
  remove: (c: Clip) => void;
}) {
  const selectedCard = useRef<HTMLElement>(null);
  useEffect(() => {
    selectedCard.current?.scrollIntoView({ block: "nearest" });
  }, [selectedClipId, filter]);
  return (
    <div className="library scroll">
      {project.clips.map(c => {
        const modules = clipTracks(c);
        if (filter !== "all" && !modules.includes(filter)) return null;
        const selected = c.id === selectedClipId;
        return (
          <article
            className={selected ? "library-clip active" : "library-clip"}
            key={c.id}
            ref={selected ? selectedCard : undefined}
            onClick={() => select(c)}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "copy";
              e.dataTransfer.setData("application/robothead", c.id);
              for (const track of modules)
                e.dataTransfer.setData("application/robothead-" + track, "");
            }}
            style={
              { "--track": trackColor[modules[0]] } as React.CSSProperties
            }
          >
            <div
              role="button"
              tabIndex={0}
              aria-label={c.name}
              aria-pressed={selected}
              onKeyDown={e => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (!e.repeat) select(c);
                }
              }}
            >
              <div className="clip-title">
                <b>{c.name}</b>
                <span className={c.steps.length > 1 ? "clip-steps multi" : "clip-steps"}>{c.steps.length}段</span>
                <small className="clip-dur">{Math.round(c.durationMs)}ms</small>
              </div>
              <TrackBadges modules={modules} />
            </div>
            <div className="library-actions">
              <button title="加入时间轴" onClick={e => { e.stopPropagation(); add(c); }}>
                <Plus size={13} />
                加入时间轴
              </button>
              {c.steps.length > 1 && <button className={playingClipId === c.id ? "clip-play playing" : "clip-play"}
                onClick={e => { e.stopPropagation(); play(c); }}>
                {playingClipId === c.id ? "停止" : "播放"}
              </button>}
              <button title="删除" onClick={e => { e.stopPropagation(); remove(c); }}>
                <Trash2 size={13} />
                删除
              </button>
            </div>
          </article>
        );
      })}
    </div>
  );
}
