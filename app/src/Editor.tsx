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
  Play,
  Pencil,
  BookOpen,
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
  easingNames,
  type ActionStep,
  type evaluateTimelineDiagnostics,
  type Easing,
  uid,
  values,
  browMacros,
  mouthMacros,
  clipTracks,
  tracks,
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
import { angle, type Profile } from "../shared/hardware";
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
    tab: "edit", group: item.track, time: item.startMs + item.durationMs,
    draft, displaced: draft !== editor && editor.modified,
  } as const;
}

export function firstClipItem(project: Project, clipId: string) {
  let first: Item | undefined;
  for (const item of project.items) {
    if (item.clipId === clipId && (!first || item.startMs < first.startMs)) first = item;
  }
  return first;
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

export function Editor({
  state,
  update,
  project,
  profile,
  diagnostics,
  active,
  setActive,
  selectSignal,
  onSave,
  onPreview,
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
  onSave: (c: Clip) => void;
  onPreview: (c: Clip) => void;
  follow: boolean;
  onFollow: () => void;
}) {
  const { draft, selectedStep } = state;
  const step = draft.steps[selectedStep];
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
  function setStep(
    patch: Partial<Pick<ActionStep, "values" | "easing">>,
    field = "",
  ) {
    const steps = draft.steps.map((s, i) =>
      i === selectedStep ? { ...s, ...patch } : s,
    );
    edit({ draft: { ...draft, steps } }, field + "@" + selectedStep);
  }
  function change(patch: Sparse) {
    setStep(
      { values: { ...step.values, ...patch } },
      Object.keys(patch).join(),
    );
  }
  function toggle(g: Group) {
    const values = { ...step.values };
    const remove = selectedGroups.includes(g);
    for (const d of groups[g]) {
      if (remove) delete values[d];
      else values[d] ??= baseline[d];
    }
    setStep({ values });
  }
  function resetSelected() {
    const values: Sparse = {};
    for (const g of selectedGroups)
      for (const d of groups[g]) values[d] = rest[d];
    setStep({ values });
  }
  const masked = () => ({ ...draft, name: draft.name.trim() || "新动作" });
  const lidPoses: Record<string, Sparse> = {
    睁眼: values("lids", [1, 1, 1, 1]),
    闭眼: values("lids", [0, 0, 0, 0]),
    左闭: { lid_tl: 0, lid_bl: 0 },
    右闭: { lid_tr: 0, lid_br: 0 },
    眯眼: values("lids", [0.38, 0.45, 0.38, 0.45]),
  };
  const inputValue = (d: Dof) => step.values[d] ?? baseline[d];
  const slider = (d: Dof) => {
    const v = inputValue(d);
    const angles = profile.servos
      .filter((s) => s.dof === d)
      .map((s) => angle(s, v) + "°");
    return (
      <label className="fine-row" key={d}>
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
        <output title="校准角度">
          {Math.round(v * 100)}%
          {angles.length > 0 && " · " + angles.join(" / ")}
        </output>
      </label>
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
                    <>
                      <div className="chips">
                        {Object.entries(lidPoses).map(([n, patch]) => (
                          <button key={n} onClick={() => change(patch)}>
                            {n}
                          </button>
                        ))}
                      </div>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={follow}
                          onChange={onFollow}
                        />
                        眼皮随视线上下微动
                      </label>
                    </>
                  )}
                  {g === "brows" && (
                    <div className="chips">
                      {Object.entries(browMacros).map(([n, v]) => (
                        <button key={n} onClick={() => change(values(g, v))}>
                          {n}
                        </button>
                      ))}
                    </div>
                  )}
                  {(g === "lips" || g === "cheeks") && (
                    <div className="chips">
                      {Object.entries(mouthMacros).map(([n, v]) => (
                        <button
                          key={n}
                          onClick={() =>
                            change(values(g, g === "lips" ? v : v.slice(4)))
                          }
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  )}
                  {g === "jaw" && (
                    <div className="chips">
                      <button onClick={() => change({ jaw_open: 0.85 })}>
                        张嘴
                      </button>
                      <button onClick={() => change({ jaw_open: 0 })}>
                        闭嘴
                      </button>
                    </div>
                  )}
                  {groups[g].map(slider)}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <section className="key-editor step-editor">
        {draft.steps.length > 1 && (
          <div className="step-strip" role="group" aria-label="选择动作段">
            {draft.steps.map((_, i) => (
              <button
                key={i}
                aria-pressed={i === selectedStep}
                onClick={() => update({ ...state, selectedStep: i })}
              >
                第{i + 1}段
              </button>
            ))}
          </div>
        )}
        <div className="easing-row">
          <label>
            速度曲线
            <select
              value={step.easing}
              onChange={(e) => setStep({ easing: e.target.value as Easing })}
            >
              {Object.entries(easingNames).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <button disabled={!valid} onClick={() => onPreview(masked())}>
            <Play size={13} />
            试播
          </button>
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
  add,
  edit,
  preview,
  remove,
}: {
  project: Project;
  add: (c: Clip) => void;
  edit: (c: Clip) => void;
  preview: (c: Clip) => void;
  remove: (c: Clip) => void;
}) {
  const [filter, setFilter] = useState<Track | "all">("all");
  return (
    <div className="library scroll">
      <div className="lib-tools">
        <label>
          <BookOpen size={15} />
          {project.clips.length} 个动作
        </label>
        <select
          aria-label="轨道分类"
          value={filter}
          onChange={(e) => setFilter(e.target.value as Track | "all")}
        >
          <option value="all">全部轨道</option>
          {tracks.map((t) => (
            <option key={t} value={t}>
              {trackNames[t]}
            </option>
          ))}
        </select>
      </div>
      {project.clips
        .filter((c) => filter === "all" || clipTracks(c).includes(filter))
        .map((c) => (
          <article
            className="library-clip"
            key={c.id}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "copy";
              e.dataTransfer.setData("application/robothead", c.id);
              for (const track of clipTracks(c))
                e.dataTransfer.setData("application/robothead-" + track, "");
            }}
            style={
              { "--track": trackColor[clipTracks(c)[0]] } as React.CSSProperties
            }
          >
            <div>
              <b>{c.name}</b>
              <TrackBadges modules={clipTracks(c)} />
            </div>
            <div className="library-actions">
              <button title="试播" onClick={() => preview(c)}>
                <Play size={13} />
                试播
              </button>
              <button title="编辑" onClick={() => edit(c)}>
                <Pencil size={13} />
                编辑
              </button>
              <button title="加入时间轴" onClick={() => add(c)}>
                <Plus size={13} />
                加入时间轴
              </button>
              <button title="删除" onClick={() => remove(c)}>
                <Trash2 size={13} />
                删除
              </button>
            </div>
          </article>
        ))}
    </div>
  );
}
