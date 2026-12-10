import { useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  Eye,
  ScanEye,
  ChevronsUp,
  AudioWaveform,
  Smile,
  MoveHorizontal,
  ChevronDown,
  Diamond,
  Plus,
  Trash2,
  Play,
  Copy,
  Pencil,
  BookOpen,
  SlidersHorizontal,
  GripVertical,
  Save,
} from "lucide-react";
import {
  groups,
  groupIds,
  groupNames,
  rest,
  labels,
  sample,
  preset,
  uid,
  values,
  browMacros,
  mouthMacros,
  mouth,
  channels,
  clipTracks,
  tracks,
  trackNames,
  clamp,
  type Dof,
  type Clip,
  type Project,
  type Group,
  type Key,
  type Pose,
  type Sparse,
  type Track,
} from "../shared/model";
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
  mouth: "#d78bab",
  tongue: "#89bb95",
};
export interface EditorCommands {
  undo: () => void;
  redo: () => void;
  neutral: () => void;
  clear: () => void;
}
export function Editor({
  historyRef,
  historyChanged,
  project,
  initial,
  active,
  setActive,
  selectSignal,
  onPose,
  onSave,
  onPreview,
  follow,
  onFollow,
}: {
  historyRef: React.RefObject<EditorCommands | null>;
  historyChanged: (undo: boolean, redo: boolean, edited: boolean) => void;
  project: Project;
  initial: Clip;
  active: Group;
  setActive: (g: Group) => void;
  selectSignal: number;
  onPose: (p: Pose) => void;
  onSave: (c: Clip) => void;
  onPreview: (c: Clip) => void;
  follow: boolean;
  onFollow: () => void;
}) {
  const [draft, setDraft] = useState(initial),
    [at, setAt] = useState(initial.keys[0].at);
  const [included, setIncluded] = useState<Dof[]>(() => channels(initial));
  const [expanded, setExpanded] = useState<Group | null>(active),
    [fine, setFine] = useState(false);
  const [time, setTime] = useState(0),
    ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setExpanded(active);
    ref.current
      ?.querySelector('[data-group="' + active + '"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active, selectSignal]);
  const pose = { ...rest, ...sample(draft, at) };
  type Snapshot = { draft: Clip; included: Dof[]; at: number; time: number };
  const backward = useRef<Snapshot[]>([]),
    forward = useRef<Snapshot[]>([]);
  const lastEdit = useRef({ kind: "", when: 0 });
  const snapshot = (): Snapshot => ({ draft, included, at, time });
  function remember(kind = "") {
    const now = performance.now();
    if (
      !kind ||
      kind !== lastEdit.current.kind ||
      now - lastEdit.current.when > 450
    ) {
      backward.current.push(snapshot());
      if (backward.current.length > 80) backward.current.shift();
    }
    lastEdit.current = { kind, when: now };
    forward.current = [];
    historyChanged(true, false, true);
  }
  function restore(from: Snapshot[], to: Snapshot[]) {
    const next = from.pop();
    if (!next) return;
    to.push(snapshot());
    setDraft(next.draft);
    setIncluded(next.included);
    setAt(next.at);
    setTime(next.time);
    onPose({ ...rest, ...sample(next.draft, next.at) });
    lastEdit.current = { kind: "", when: 0 };
    historyChanged(!!backward.current.length, !!forward.current.length, true);
  }
  function clear() {
    backward.current = [];
    forward.current = [];
    lastEdit.current = { kind: "", when: 0 };
    historyChanged(false, false, false);
  }
  useEffect(() => {
    historyChanged(false, false, false);
  }, []);
  useImperativeHandle(historyRef, () => ({
    undo: () => restore(backward.current, forward.current),
    redo: () => restore(forward.current, backward.current),
    clear,
    neutral: () => {
      remember();
      const neutral = Object.fromEntries(
        channels(draft).map((d) => [d, rest[d]]),
      );
      setDraft({
        ...draft,
        keys: draft.keys.map((k) =>
          k.at === at ? { ...k, values: neutral } : k,
        ),
      });
    },
  }));
  const change = (patch: Sparse) => {
    remember(Object.keys(patch).join());
    const keys = draft.keys.map((k) =>
      k.at === at ? { ...k, values: { ...k.values, ...patch } } : k,
    );
    setDraft({ ...draft, keys });
    setIncluded([...new Set([...included, ...(Object.keys(patch) as Dof[])])]);
    onPose({ ...pose, ...patch });
  };
  function masked(): Clip {
    return {
      ...draft,
      name: draft.name.trim() || "新动作",
      keys: draft.keys.map((k) => ({
        at: k.at,
        values: Object.fromEntries(
          included.map((d) => [d, sample(draft, k.at)[d] ?? rest[d]]),
        ),
      })),
    };
  }
  function toggle(g: Group) {
    remember();
    const ds = groups[g] as readonly Dof[],
      all = ds.every((d) => included.includes(d));
    setIncluded(
      all
        ? included.filter((d) => !ds.includes(d))
        : [...new Set([...included, ...ds])],
    );
  }
  function keySelect(k: Key) {
    setAt(k.at);
    setTime(Math.round(k.at * draft.durationMs));
    onPose({ ...rest, ...sample(draft, k.at) });
  }
  function addKey() {
    const phase = clamp(time / draft.durationMs);
    if (draft.keys.some((k) => k.at === phase)) {
      keySelect(draft.keys.find((k) => k.at === phase)!);
      return;
    }
    remember();
    const key = { at: phase, values: sample(draft, at) };
    setDraft({
      ...draft,
      keys: [...draft.keys, key].sort((a, b) => a.at - b.at),
    });
    setAt(phase);
  }
  function blink(name: string) {
    if (name === "眯眼") {
      change(values("lids", [0.38, 0.45, 0.38, 0.45]));
      return;
    }
    const target: Sparse =
      name === "左 Wink"
        ? { lid_tl: 0, lid_bl: 0 }
        : name === "右 Wink"
          ? { lid_tr: 0, lid_br: 0 }
          : values("lids", [0, 0, 0, 0]);
    remember();
    const c = preset(name, target, 360, true);
    setDraft(c);
    setIncluded(channels(c));
    setAt(0.35);
    setTime(126);
    onPreview(c);
  }
  const slider = (d: Dof) => (
    <label className="fine-row" key={d}>
      <span>{labels[d]}</span>
      <input
        type="range"
        aria-label={labels[d]}
        min="0"
        max="1"
        step=".01"
        value={pose[d]}
        onChange={(e) => change({ [d]: +e.target.value })}
      />
      <output>{Math.round(pose[d] * 100)}%</output>
    </label>
  );
  function joy(e: React.PointerEvent<HTMLDivElement>) {
    const b = e.currentTarget.getBoundingClientRect();
    change({
      gaze_lr: 1 - clamp((e.clientX - b.left) / b.width),
      gaze_ud: 1 - clamp((e.clientY - b.top) / b.height),
    });
  }
  return (
    <>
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
                  onClick={() => {
                    setActive(g);
                    setExpanded(open ? null : g);
                    setFine(false);
                  }}
                >
                  <Icon size={16} />
                  <strong>{groupNames[g]}</strong>
                  <small>{groups[g].length} 路</small>
                  <ChevronDown size={14} className={open ? "rotated" : ""} />
                </button>
                <input
                  type="checkbox"
                  title={"本片段包含" + groupNames[g]}
                  aria-label={"包含" + groupNames[g]}
                  ref={(el) => {
                    if (el)
                      el.indeterminate =
                        groups[g].some((d) => included.includes(d)) &&
                        !groups[g].every((d) => included.includes(d));
                  }}
                  checked={groups[g].every((d) => included.includes(d))}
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
                            left: (1 - pose.gaze_lr) * 100 + "%",
                            top: (1 - pose.gaze_ud) * 100 + "%",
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
                        {["眨眼", "左 Wink", "右 Wink", "眯眼"].map((n) => (
                          <button key={n} onClick={() => blink(n)}>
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
                        <button key={n} onClick={() => change(mouth(v))}>
                          {n}
                        </button>
                      ))}
                    </div>
                  )}
                  {groups[g].length === 1 ? (
                    slider(groups[g][0])
                  ) : (
                    <>
                      <button
                        className="subtle fine-toggle"
                        onClick={() => setFine(!fine)}
                      >
                        <SlidersHorizontal size={12} />
                        {fine ? "收起精调" : "独立通道精调"}
                      </button>
                      {fine && groups[g].map(slider)}
                    </>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <section className="key-editor">
        <div className="fieldline">
          <b>
            <Diamond size={13} />
            关键帧
          </b>
          <label>
            时长{" "}
            <input
              type="number"
              min={1}
              max={86400000}
              value={draft.durationMs}
              onChange={(e) => {
                remember("duration");
                setDraft({
                  ...draft,
                  durationMs: clamp(+e.target.value, 1, 86400000),
                });
              }}
            />{" "}
            ms
          </label>
        </div>
        <div
          className="keybar"
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            setTime(
              Math.round(
                clamp((e.clientX - b.left) / b.width) * draft.durationMs,
              ),
            );
          }}
        >
          <i
            className="keycursor"
            style={{ left: clamp(time / draft.durationMs) * 100 + "%" }}
          />
          {draft.keys.map((k) => (
            <button
              title={Math.round(k.at * draft.durationMs) + " ms"}
              aria-label="选择关键帧"
              key={k.at}
              className={k.at === at ? "chosen" : ""}
              style={{ left: k.at * 100 + "%" }}
              onClick={(e) => {
                e.stopPropagation();
                keySelect(k);
              }}
            >
              ◆
            </button>
          ))}
        </div>
        <div className="key-tools">
          <input
            aria-label="新关键帧时间"
            type="number"
            min="0"
            max={draft.durationMs}
            value={time}
            onChange={(e) =>
              setTime(clamp(+e.target.value, 0, draft.durationMs))
            }
          />
          <small>ms</small>
          <button onClick={addKey} title="在指定时间添加关键帧">
            <Plus size={13} />
            添加
          </button>
          <button
            aria-label="删除关键帧"
            disabled={draft.keys.length === 1}
            onClick={() => {
              remember();
              const keys = draft.keys.filter((k) => k.at !== at);
              setDraft({ ...draft, keys });
              keySelect(keys[0]);
            }}
          >
            <Trash2 size={13} />
          </button>
          <button
            disabled={!included.length}
            onClick={() => onPreview(masked())}
          >
            <Play size={12} />
            试播
          </button>
        </div>
        <div className="clip-save">
          <input
            aria-label="片段名称"
            value={draft.name}
            onChange={(e) => {
              remember("name");
              setDraft({ ...draft, name: e.target.value });
            }}
          />
          <button
            className="accent"
            disabled={!included.length}
            onClick={() => {
              clear();
              onSave(masked());
            }}
          >
            <Save size={13} />
            {project.clips.some((c) => c.id === draft.id)
              ? "更新片段"
              : "存入片段库"}
          </button>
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
  copy,
  remove,
  create,
}: {
  project: Project;
  add: (c: Clip) => void;
  edit: (c: Clip) => void;
  preview: (c: Clip) => void;
  copy: (c: Clip) => void;
  remove: (c: Clip) => void;
  create: () => void;
}) {
  const [filter, setFilter] = useState<Track | "all">("all");
  return (
    <div className="library scroll">
      <div className="lib-tools">
        <label>
          <BookOpen size={15} />
          {project.clips.length} 个片段
        </label>
        <button onClick={create}>
          <Plus size={13} />
          新片段
        </button>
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
            onDragStart={(e) =>
              e.dataTransfer.setData("application/robothead", c.id)
            }
            style={
              { "--track": trackColor[clipTracks(c)[0]] } as React.CSSProperties
            }
          >
            <GripVertical size={15} />
            <div>
              <b>{c.name}</b>
              <small>
                {clipTracks(c)
                  .map((t) => trackNames[t])
                  .join(" + ")}{" "}
                · {(c.durationMs / 1000).toFixed(2)} 秒
              </small>
            </div>
            <button title="试播" onClick={() => preview(c)}>
              <Play size={13} />
            </button>
            <button title="编辑" onClick={() => edit(c)}>
              <Pencil size={13} />
            </button>
            <button
              title="复制"
              onClick={() => copy({ ...c, id: uid(), name: c.name + " 副本" })}
            >
              <Copy size={13} />
            </button>
            <button title="删除" onClick={() => remove(c)}>
              <Trash2 size={13} />
            </button>
            <button title="加入时间轴" onClick={() => add(c)}>
              <Plus size={15} />
            </button>
          </article>
        ))}
    </div>
  );
}
