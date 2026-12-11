import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Play,
  Pause,
  Square,
  Music2,
  AudioLines,
  ZoomIn,
  Trash2,
  Timer,
  Link2,
} from "lucide-react";
import {
  tracks,
  trackNames,
  easingNames,
  instanceKey,
  moveOrResizeInstance,
  snapInsertStart,
  snapMoveInstance,
  snapResizeInstanceEdge,
  snapThresholdMs,
  deleteInstance,
  evaluateTimelineDiagnostics,
  type Easing,
  clamp,
  type Track,
  type Project,
  type Clip,
  type Item,
} from "../shared/model";
import { servoName, type Profile } from "../shared/hardware";
import { trackColor, TrackBadges } from "./Editor";
export interface Wave {
  path: string;
  buffer: AudioBuffer;
  points: string;
}
export function wavePoints(b: AudioBuffer) {
  const channels = Array.from({ length: b.numberOfChannels }, (_, i) =>
    b.getChannelData(i),
  );
  const bins = Math.min(2200, b.length),
    top: string[] = [],
    bottom: string[] = [];
  for (let i = 0; i < bins; i++) {
    let low = 0,
      high = 0;
    const end = Math.floor(((i + 1) * b.length) / bins);
    for (let j = Math.floor((i * b.length) / bins); j < end; j++)
      for (const a of channels) {
        low = Math.min(low, a[j]);
        high = Math.max(high, a[j]);
      }
    const x = ((1000 * i) / Math.max(1, bins - 1)).toFixed(2);
    top.push(x + "," + (18 - 17 * high).toFixed(1));
    bottom.push(x + "," + (18 - 17 * low).toFixed(1));
  }
  return [...top, ...bottom.reverse()].join(" ");
}
export const timecode = (ms: number) => {
  const t = Math.floor(ms);
  return (
    [Math.floor(t / 60000), Math.floor(t / 1000) % 60]
      .map((x) => String(x).padStart(2, "0"))
      .join(":") +
    "." +
    String(t % 1000).padStart(3, "0")
  );
};
type Props = {
  p: Project;
  profile: Profile;
  diagnostics: ReturnType<typeof evaluateTimelineDiagnostics>;
  wave: Wave | null;
  time: number;
  showPlayhead: boolean;
  playing: boolean;
  switching?: boolean;
  shortcuts: boolean;
  preview: "playing" | "paused" | null;
  togglePreview: () => void;
  sync: boolean;
  onSync: () => void;
  play: () => void;
  pause: () => void;
  seek: (t: number) => void;
  zero: () => void;
  music: () => void;
  commit: (p: Project) => void;
  add: (c: Clip, t: number) => void;
  notify: (s: string) => void;
  selectedId: string | null;
  onSelectItem: (item: Item | null, intent: "press" | "activate") => void;
  ghost: Project | null;
  onDragProject: (project: Project | null) => void;
};
export function rulerWindow(
  viewWidth: number,
  scrollLeft: number,
  zoom: number,
  endMs: number,
) {
  const width = Math.max(viewWidth, Math.ceil((endMs * zoom) / 1000));
  const step = zoom < 52 ? 2 : 1;
  const tickWidth = step * zoom;
  return {
    width,
    total: (width * 1000) / zoom,
    step,
    first: Math.max(0, Math.floor(scrollLeft / tickWidth) - 1),
    last: Math.min(
      Math.floor(width / tickWidth),
      Math.ceil((scrollLeft + viewWidth) / tickWidth) + 1,
    ),
  };
}
export default function Timeline({
  p,
  profile,
  diagnostics,
  wave,
  time,
  showPlayhead,
  playing,
  switching,
  shortcuts,
  preview,
  togglePreview,
  sync,
  onSync,
  play,
  pause,
  seek,
  zero,
  music,
  commit,
  add,
  notify,
  selectedId,
  onSelectItem,
  ghost,
  onDragProject,
}: Props) {
  const [zoom, setZoom] = useState(110);
  const snapMs = snapThresholdMs(zoom);
  const [snapTimeMs, setSnapTimeMs] = useState<number | null>(null);
  const [clampedMs, setClampedMs] = useState<number | null>(null);
  const drag = useRef<{
    base: Project;
    item: Item;
    x: number;
    y: number;
    moved: boolean;
    pointerId: number;
    mode: "move" | "left" | "right";
    next?: Project | null;
  } | null>(null);
  const lane = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [viewWidth, setViewWidth] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [dropTracks, setDropTracks] = useState<Track[]>([]);
  const labelWidth = 112;
  useLayoutEffect(() => {
    const el = scroll.current!;
    const measure = () =>
      setViewWidth(Math.max(0, el.clientWidth - labelWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const itemsEnd = useMemo(
    () =>
      p.items.reduce(
        (end, i) => Math.max(end, i.startMs + i.durationMs + 2000),
        0,
      ),
    [p.items],
  );
  const {
    width,
    total,
    step: rulerStep,
    first: firstTick,
    last: lastTick,
  } = rulerWindow(
    viewWidth,
    scrollLeft,
    zoom,
    Math.max(itemsEnd, (wave?.buffer.duration ?? 0) * 1000),
  );
  const shown = ghost ?? p;
  const visible = shown.items.find((i) => i.id === selectedId);
  const selectedKey = visible && instanceKey(visible);
  const clips = useMemo(
    () => new Map(p.clips.map((c) => [c.id, c])),
    [p.clips],
  );
  const current = useMemo(
    () => (ghost ? evaluateTimelineDiagnostics(ghost, profile) : diagnostics),
    [ghost, profile, diagnostics],
  );
  const notices = useMemo(() => {
    const byItem = new Map<string, { limit: boolean; messages: string[] }>();
    function add(id: string, limit: boolean, message: string) {
      const entry = byItem.get(id) ?? { limit: false, messages: [] };
      entry.limit ||= limit;
      if (!entry.messages.includes(message)) entry.messages.push(message);
      byItem.set(id, entry);
    }
    for (const v of current.violations) {
      for (const id of v.servoIds) {
        const s = profile.servos.find((m) => m.id === id)!;
        add(
          v.itemId,
          true,
          id +
            " 达到 " +
            v.limitDeg[id] +
            "°（行程 " +
            s.min +
            "–" +
            s.max +
            "°）",
        );
      }
    }
    return byItem;
  }, [current, profile]);
  const instances = useMemo(() => {
    const summaries = new Map<
      string,
      { modules: Track[]; peak: number; limit: boolean; messages: Set<string> }
    >();
    for (const item of shown.items) {
      const key = instanceKey(item);
      const summary = summaries.get(key) ?? {
        modules: [] as Track[],
        peak: 0,
        limit: false,
        messages: new Set<string>(),
      };
      if (!summary.modules.includes(item.track))
        summary.modules.push(item.track);
      summary.peak = Math.max(
        summary.peak,
        current.speeds.get(item.id)?.peakDegPerSec ?? 0,
      );
      const notice = notices.get(item.id);
      if (notice) {
        summary.limit ||= notice.limit;
        notice.messages.forEach((message) => summary.messages.add(message));
      }
      summaries.set(key, summary);
    }
    for (const summary of summaries.values())
      summary.modules.sort((a, b) => tracks.indexOf(a) - tracks.indexOf(b));
    return summaries;
  }, [shown.items, notices, current]);
  const summary = visible && instances.get(instanceKey(visible));
  const minimum = visible && current.resizeMinDurations.get(visible.id);
  const hitSpeedLimit =
    visible && minimum && (
      clampedMs !== null ||
      minimum.tooFast ||
      (minimum.travelDeg > 0 && visible.durationMs <= minimum.minMs)
    );
  const motorNames = useMemo(
    () => new Map(profile.servos.map((s) => [s.id, servoName(s)])),
    [profile],
  );
  const bottleneck =
    minimum?.bottleneckServoId && motorNames.get(minimum.bottleneckServoId);
  const laneItems = useMemo(() => {
    const lanes = new Map(tracks.map((t) => [t, [] as Item[]]));
    for (const item of shown.items) lanes.get(item.track)!.push(item);
    return lanes;
  }, [shown.items]);
  function removeSelected() {
    if (visible) {
      commit(deleteInstance(p, visible.id));
      onSelectItem(null, "press");
    }
  }
  const shortcutRef = useRef<(e: KeyboardEvent) => void>(() => {});
  shortcutRef.current = (e) => {
    if (
      !shortcuts ||
      e.defaultPrevented ||
      e.isComposing ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      (e.target instanceof HTMLElement &&
        (e.target.isContentEditable ||
          e.target.closest("input, textarea, select, [role=textbox]")))
    )
      return;
    if (e.code === "Space" || e.key === " ") {
      e.preventDefault();
      if (!e.repeat) (preview ? togglePreview : playing ? pause : play)();
    } else if ((e.key === "Delete" || e.key === "Backspace") && visible) {
      e.preventDefault();
      if (!e.repeat) removeSelected();
    }
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => shortcutRef.current(e);
    window.addEventListener("keydown", handler);
    const clearHover = () => setDropTracks([]);
    window.addEventListener("dragend", clearHover);
    return () => {
      window.removeEventListener("keydown", handler);
      window.removeEventListener("dragend", clearHover);
    };
  }, []);
  const tAt = (x: number) =>
    clamp(
      Math.round(
        ((x - (lane.current?.getBoundingClientRect().left ?? 0)) * 1000) / zoom,
      ),
      0,
      total,
    );
  const collisionMessage = "请检查时间范围，动作的任一轨道都不能与其他动作重叠";
  function edit(item: Item, patch: Parameters<typeof moveOrResizeInstance>[2]) {
    const next = moveOrResizeInstance(p, item.id, patch);
    if (next) commit(next);
    else notify(collisionMessage);
  }
  function begin(e: React.PointerEvent<HTMLButtonElement>, item: Item) {
    e.stopPropagation();
    if (e.button !== 0 || drag.current?.base === p) return;
    // Commit any focused numeric editor before recording a displaced draft.
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    onSelectItem(item, "press");
    onDragProject(p);
    drag.current = {
      base: p,
      item,
      x: e.clientX,
      y: e.clientY,
      moved: false,
      pointerId: e.pointerId,
      mode:
        ((e.target as HTMLElement).dataset.edge as "left" | "right") || "move",
    };
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const threshold = e.pointerType === "touch" ? 3 : 1;
    d.moved ||= Math.hypot(e.clientX - d.x, e.clientY - d.y) >= threshold;
    if (!d.moved || d.base !== p) return;
    const i = d.item,
      delta = Math.round(((e.clientX - d.x) * 1000) / zoom);
    if (d.mode === "move") {
      const result = snapMoveInstance(p, i.id, i.startMs + delta, snapMs);
      d.next = result.startMs === i.startMs ? undefined : result.project;
      setSnapTimeMs(result.snapTimeMs);
    } else {
      const requested = i.durationMs + (d.mode === "left" ? -delta : delta);
      const { minMs } = diagnostics.resizeMinDurations.get(i.id)!;
      const result = snapResizeInstanceEdge(p, i, d.mode, requested, minMs, snapMs);
      d.next = result.durationMs === i.durationMs ? undefined : result.project;
      setSnapTimeMs(result.snapTimeMs);
      setClampedMs(result.clampedToMin && result.durationMs === minMs ? minMs : null);
    }
    onDragProject(d.next ?? p);
  }
  function scrubStart(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || drag.current?.base === p) return;
    drag.current = null;
    onSelectItem(null, "press");
    e.currentTarget.setPointerCapture(e.pointerId);
    seek(tAt(e.clientX));
  }
  function scrubMove(e: React.PointerEvent) {
    if (
      e.buttons === 1 &&
      e.currentTarget.hasPointerCapture(e.pointerId) &&
      !drag.current
    )
      seek(tAt(e.clientX));
  }
  function scrubEnd(e: React.PointerEvent) {
    if (e.currentTarget.hasPointerCapture(e.pointerId) && !drag.current) {
      const settled = tAt(e.clientX);
      if (settled !== time) seek(settled);
    }
  }
  function clearDrag() {
    drag.current = null;
    setClampedMs(null);
    setSnapTimeMs(null);
    onDragProject(null);
  }
  function cancelDrag(e: React.PointerEvent) {
    if (drag.current?.pointerId === e.pointerId) clearDrag();
  }
  return (
    <section className="timeline" inert={switching}>
      <header className="transport">
        <b>
          <AudioLines size={16} />
          编排时间轴
        </b>
        <i />
        <button
          className="play"
          onClick={playing ? pause : play}
          aria-label={playing ? "暂停" : "播放"}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}{" "}
          {playing ? "暂停" : "播放"}
        </button>
        {preview && (
          <button onClick={togglePreview}>
            {preview === "playing" ? <Pause size={13} /> : <Play size={13} />}
            {preview === "playing" ? "暂停试播" : "继续试播"}
          </button>
        )}
        <button onClick={zero} title="停止并归零">
          <Square size={12} />
          归零
        </button>
        <output className="timecode">{timecode(time)}</output>
        <i />
        <button onClick={music}>
          <Music2 size={14} />
          导入音乐
        </button>
        <label className="sync">
          <input type="checkbox" checked={sync} onChange={onSync} />
          <Link2 size={13} />
          同步到实体头
        </label>
        <label className="zoom">
          <ZoomIn size={14} />
          <input
            aria-label="时间轴缩放"
            type="range"
            min={28}
            max={200}
            value={zoom}
            onChange={(e) => setZoom(+e.target.value)}
          />
        </label>
      </header>
      <div
        className="timeline-scroll"
        ref={scroll}
        onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
      >
        <div className="timeline-grid" style={{ minWidth: width + labelWidth }}>
          <div className="lane-label ruler-label">
            <Timer size={13} />
            时间
          </div>
          <div
            ref={lane}
            className="ruler"
            style={{ width }}
            onPointerDown={scrubStart}
            onPointerMove={scrubMove}
            onPointerUp={scrubEnd}
          >
            {Array.from(
              { length: Math.max(0, lastTick - firstTick + 1) },
              (_, index) => {
                const i = firstTick + index;
                return (
                  <span key={i} style={{ left: i * zoom * rulerStep }}>
                    {Math.floor((i * rulerStep) / 60)}:
                    {String((i * rulerStep) % 60).padStart(2, "0")}
                  </span>
                );
              },
            )}
          </div>
          <div className="lane-label music-label">
            <Music2 size={13} />
            音乐
          </div>
          <div
            className="wave-lane"
            onPointerDown={scrubStart}
            onPointerMove={scrubMove}
            onPointerUp={scrubEnd}
          >
            {wave ? (
              <div
                className="wave-file"
                style={{ width: wave.buffer.duration * zoom }}
              >
                <svg viewBox="0 0 1000 36" preserveAspectRatio="none">
                  <polygon points={wave.points} />
                </svg>
                <small>{wave.path.split(/[\\/]/).pop()}</small>
              </div>
            ) : (
              <button
                onPointerDown={(e) => e.stopPropagation()}
                onClick={music}
              >
                <PlusMusic />{" "}
                {p.audioPath ? "音乐缺失，重新选择文件" : "添加音乐波形"}
              </button>
            )}
          </div>
          {tracks.map((t) => (
            <div className="track-row" key={t}>
              <div className="lane-label">
                <i style={{ background: trackColor[t] }} />
                {trackNames[t]}
              </div>
              <div
                data-track={t}
                className={
                  "track-lane" + (dropTracks.includes(t) ? " drop-allowed" : "")
                }
                style={{ backgroundSize: zoom + "px 100%" }}
                onPointerDown={scrubStart}
                onPointerMove={scrubMove}
                onPointerUp={scrubEnd}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes("application/robothead"))
                    return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  const destinations = tracks.filter((track) =>
                    e.dataTransfer.types.includes(
                      "application/robothead-" + track,
                    ),
                  );
                  if (destinations.join() !== dropTracks.join())
                    setDropTracks(destinations);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                    setDropTracks([]);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDropTracks([]);
                  const c = p.clips.find(
                    (c) =>
                      c.id === e.dataTransfer.getData("application/robothead"),
                  );
                  if (c) add(c, snapInsertStart(p, c, tAt(e.clientX), snapMs));
                }}
              >
                {laneItems.get(t)!.map((i) => {
                  const clip = clips.get(i.clipId)!;
                  const key = instanceKey(i);
                  const info = instances.get(key)!;
                  const floor = current.resizeMinDurations.get(i.id)!;
                  const name =
                    floor.bottleneckServoId &&
                    motorNames.get(floor.bottleneckServoId);
                  const tooFast =
                    current.instanceMinDurations.get(key)!.tooFast;
                  return (
                    <button
                      type="button"
                      key={i.id}
                      aria-label={clip.name + " · " + trackNames[t]}
                      aria-pressed={key === selectedKey}
                      title={[
                        clip.name,
                        info.modules.map((t) => trackNames[t]).join(" + "),
                        Math.round(i.durationMs) + " ms",
                        "峰值速度 " + speedText(info.peak),
                        ...(tooFast
                          ? [
                              `物理最短需 ${floor.minMs} ms，当前 ${Math.round(i.durationMs)} ms${name ? `（受限于 ${name} ${floor.travelDeg}°）` : ""}`,
                            ]
                          : []),
                        ...info.messages,
                      ].join("\n")}
                      className={
                        "timeline-item " +
                        (key === selectedKey ? "selected " : "") +
                        (ghost && key === selectedKey ? "ghost " : "") +
                        (tooFast ? "too-fast " : "") +
                        (info.limit ? "limit-hit" : "")
                      }
                      style={
                        {
                          left: (i.startMs * zoom) / 1000,
                          width: Math.max(3, (i.durationMs * zoom) / 1000),
                          "--track": trackColor[t],
                        } as React.CSSProperties
                      }
                      onPointerDown={(e) => begin(e, i)}
                      onClick={(e) => {
                        if (e.detail === 0) {
                          e.currentTarget.focus({ preventScroll: true });
                          onSelectItem(i, "activate");
                        }
                      }}
                      onPointerMove={(e) => {
                        e.stopPropagation();
                        move(e);
                      }}
                      onPointerCancel={cancelDrag}
                      onLostPointerCapture={cancelDrag}
                      onPointerUp={(e) => {
                        e.stopPropagation();
                        const d = drag.current;
                        if (!d || d.pointerId !== e.pointerId) return;
                        move(e);
                        if (!d.moved) onSelectItem(i, "activate");
                        else if (d.base === p) {
                          if (d.next) commit(d.next);
                          else if (d.next === null) notify(collisionMessage);
                        }
                        clearDrag();
                      }}
                    >
                      <i data-edge="left" />
                      <span>
                        {info.limit && <strong>⚠ </strong>}
                        {tooFast && <strong>⏱ </strong>}
                        {clip.name}
                      </span>
                      <i data-edge="right" />
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {showPlayhead && (
            <div className="playhead" style={{ left: labelWidth + (time * zoom) / 1000 }}>
              <i />
            </div>
          )}
          {snapTimeMs !== null && (
            <div className="snap-guide" aria-hidden="true" style={{ left: labelWidth + (snapTimeMs * zoom) / 1000 }} />
          )}
        </div>
      </div>
      <div className={visible ? "properties" : "properties empty"}>
        {visible && summary && minimum ? <>
          <b>{clips.get(visible.clipId)?.name}</b>
          <TrackBadges modules={summary.modules} />
          {(["startMs", "durationMs"] as const).map((k, i) => (
            <label key={k + visible.id + ":" + visible[k]}>
              {["开始 (ms)", "时长 / 速度 (ms)"][i]}{" "}
              <input
                type="number"
                defaultValue={visible[k]}
                min={k === "durationMs" ? minimum.minMs : 0}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                onBlur={(e) => {
                  if (e.target.value === e.target.defaultValue) return;
                  let n = Math.round(e.target.valueAsNumber);
                  if (k === "durationMs" && n < minimum.minMs) {
                    notify(
                      bottleneck
                        ? `受限于「${bottleneck}」最大转速，此动作最短需 ${minimum.minMs} ms`
                        : `此动作最短需 ${minimum.minMs} ms`,
                    );
                    n = minimum.minMs;
                  }
                  if (n !== visible[k]) edit(visible, { [k]: n });
                  e.target.value = String(visible[k]);
                }}
              />
            </label>
          ))}
          <label>
            速度曲线{" "}
            <select
              value={visible.easingOverride ?? ""}
              onChange={(e) =>
                edit(visible, {
                  easingOverride: (e.target.value || undefined) as
                    | Easing
                    | undefined,
                })
              }
            >
              <option value="">沿用动作</option>
              {Object.entries(easingNames).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <button onClick={removeSelected}>
            <Trash2 size={13} />
            删除
          </button>
          {hitSpeedLimit && (
            <output className="min-duration" role="status">
              {minimum.tooFast && clampedMs === null
                ? `⚠ 最短 ≥ ${minimum.minMs}ms`
                : `⚠ 已达物理最快耗时 ${clampedMs ?? minimum.minMs}ms`}
              {bottleneck && `（${bottleneck}）`}
            </output>
          )}
          {minimum.tooFast && (
            <button
              className="repair-duration"
              onClick={() => edit(visible, { durationMs: minimum.minMs })}
            >
              修正为最短 ({minimum.minMs}ms)
            </button>
          )}
          {summary.messages.size > 0 && (
            <span
              className="action-warning"
              title={[...summary.messages].join("\n")}
            >
              ⚠ 行程超限 · {[...summary.messages].join(" / ")}
            </span>
          )}
        </> : <span>点击时间轴中的动作块可定位到结束时刻并编辑对应模块，拖动块的边缘可调整时长</span>}
      </div>
    </section>
  );
}
function PlusMusic() {
  return <AudioLines size={13} />;
}

function speedText(speed: number) {
  return Math.round(speed) + "°/s";
}
