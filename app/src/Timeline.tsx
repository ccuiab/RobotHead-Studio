import { useRef, useState } from "react";
import {
  Play,
  Pause,
  Square,
  Music2,
  AudioLines,
  ZoomIn,
  Trash2,
  ChevronDown,
  Timer,
  Link2,
} from "lucide-react";
import {
  tracks,
  trackNames,
  clipTracks,
  clamp,
  overlaps,
  type Project,
  type Clip,
  type Item,
} from "../shared/model";
import { trackColor } from "./Editor";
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
  wave: Wave | null;
  time: number;
  playing: boolean;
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
};
export default function Timeline({
  p,
  wave,
  time,
  playing,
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
}: Props) {
  const [zoom, setZoom] = useState(110),
    [selected, setSelected] = useState(""),
    [fold, setFold] = useState(false);
  const [ghost, setGhost] = useState<Item | null>(null),
    drag = useRef<{
      item: Item;
      x: number;
      mode: "move" | "left" | "right";
      next: Item;
    } | null>(null);
  const lane = useRef<HTMLDivElement>(null);
  const total = Math.max(
    16000,
    (wave?.buffer.duration ?? 0) * 1000,
    ...p.items.map((i) => i.startMs + i.durationMs + 2000),
  );
  const visible = p.items.find((i) => i.id === selected),
    width = Math.ceil(total / 1000) * zoom;
  const tAt = (x: number) =>
    clamp(
      Math.round(
        ((x - (lane.current?.getBoundingClientRect().left ?? 0)) * 1000) / zoom,
      ),
      0,
      total,
    );
  function edit(it: Item) {
    if (
      !Number.isFinite(it.startMs + it.durationMs + it.fadeMs) ||
      it.startMs < 0 ||
      it.durationMs < 1 ||
      it.startMs > 86400000 ||
      it.durationMs > 86400000 ||
      it.fadeMs < 0 ||
      p.items.some((i) => overlaps(i, it))
    ) {
      notify("同轨片段不能重叠，请检查时间范围");
      return;
    }
    commit({
      ...p,
      items: p.items.map((i) =>
        i.id === it.id
          ? { ...it, fadeMs: clamp(it.fadeMs, 0, it.durationMs / 2) }
          : i,
      ),
    });
  }
  function begin(e: React.PointerEvent<HTMLDivElement>, item: Item) {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelected(item.id);
    pause();
    drag.current = {
      item,
      x: e.clientX,
      mode:
        ((e.target as HTMLElement).dataset.edge as "left" | "right") || "move",
      next: item,
    };
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const i = d.item,
      delta = Math.round(((e.clientX - d.x) * 1000) / zoom);
    const same = p.items.filter((s) => s.track === i.track && s.id !== i.id);
    const min = Math.max(
      0,
      ...same
        .filter((s) => s.startMs < i.startMs)
        .map((s) => s.startMs + s.durationMs),
    );
    const max = Math.min(
      86400000,
      ...same.filter((s) => s.startMs > i.startMs).map((s) => s.startMs),
    );
    const end = i.startMs + i.durationMs;
    let start = i.startMs,
      duration = i.durationMs;
    if (d.mode === "move") start = clamp(start + delta, min, max - duration);
    if (d.mode === "left") {
      start = clamp(start + delta, min, end - 1);
      duration = end - start;
    }
    if (d.mode === "right") duration = clamp(duration + delta, 1, max - start);
    d.next = {
      ...i,
      startMs: start,
      durationMs: duration,
      fadeMs: Math.min(i.fadeMs, duration / 2),
    };
    setGhost(d.next);
  }
  function scrubStart(e: React.PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pause();
    seek(tAt(e.clientX));
  }
  function scrubMove(e: React.PointerEvent) {
    if (e.buttons === 1 && !drag.current) seek(tAt(e.clientX));
  }
  const rulerStep = zoom < 52 ? 2 : 1;
  return (
    <section className="timeline">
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
      <div className="timeline-scroll">
        <div className="timeline-grid" style={{ minWidth: width + 112 }}>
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
          >
            {Array.from(
              { length: Math.ceil(width / (zoom * rulerStep)) },
              (_, i) => (
                <span key={i} style={{ left: i * zoom * rulerStep }}>
                  {Math.floor((i * rulerStep) / 60)}:
                  {String((i * rulerStep) % 60).padStart(2, "0")}
                </span>
              ),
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
                {t === "mouth" && <small>唇 + 角</small>}
                {t === "tongue" && (
                  <button
                    aria-label="折叠舌头轨"
                    onClick={() => setFold(!fold)}
                  >
                    <ChevronDown size={12} />
                  </button>
                )}
              </div>
              <div
                className={
                  "track-lane " + (t === "tongue" && fold ? "folded" : "")
                }
                style={{ backgroundSize: zoom + "px 100%" }}
                onPointerDown={scrubStart}
                onPointerMove={scrubMove}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const c = p.clips.find(
                    (c) =>
                      c.id === e.dataTransfer.getData("application/robothead"),
                  );
                  if (c) {
                    if (clipTracks(c).includes(t)) add(c, tAt(e.clientX));
                    else notify("请将片段放到对应的部位轨道");
                  }
                }}
              >
                {p.items
                  .filter((i) => i.track === t)
                  .map((item) => {
                    const i = ghost?.id === item.id ? ghost : item;
                    return (
                      <div
                        key={i.id}
                        title={p.clips.find((c) => c.id === i.clipId)?.name}
                        className={
                          "timeline-item " +
                          (selected === i.id ? "selected" : "")
                        }
                        style={
                          {
                            left: (i.startMs * zoom) / 1000,
                            width: Math.max(3, (i.durationMs * zoom) / 1000),
                            "--track": trackColor[t],
                          } as React.CSSProperties
                        }
                        onPointerDown={(e) => begin(e, item)}
                        onPointerMove={(e) => {
                          e.stopPropagation();
                          move(e);
                        }}
                        onPointerCancel={() => {
                          drag.current = null;
                          setGhost(null);
                        }}
                        onPointerUp={(e) => {
                          e.stopPropagation();
                          const d = drag.current;
                          if (d && d.next !== d.item) edit(d.next);
                          drag.current = null;
                          setGhost(null);
                        }}
                      >
                        <i data-edge="left" />
                        <span>
                          {p.clips.find((c) => c.id === i.clipId)?.name}
                        </span>
                        <i data-edge="right" />
                      </div>
                    );
                  })}
              </div>
            </div>
          ))}
          <div
            className="playhead"
            style={{ left: 112 + (time * zoom) / 1000 }}
          >
            <i />
          </div>
        </div>
      </div>
      {visible && (
        <div
          className="properties"
          key={[
            visible.id,
            visible.startMs,
            visible.durationMs,
            visible.fadeMs,
          ].join("-")}
        >
          <b>{p.clips.find((c) => c.id === visible.clipId)?.name}</b>
          {(["startMs", "durationMs", "fadeMs"] as const).map((k, i) => (
            <label key={k}>
              {["开始", "时长", "淡入淡出"][i]}{" "}
              <input
                type="number"
                defaultValue={visible[k]}
                min={k === "durationMs" ? 1 : 0}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                onBlur={(e) => {
                  const n = Math.round(+e.target.value);
                  if (n !== visible[k]) edit({ ...visible, [k]: n });
                  e.target.value = String(visible[k]);
                }}
              />{" "}
              ms
            </label>
          ))}
          <button
            onClick={() =>
              commit({
                ...p,
                items: p.items.filter((i) => i.id !== visible.id),
              })
            }
          >
            <Trash2 size={13} />
            删除
          </button>
        </div>
      )}
    </section>
  );
}
function PlusMusic() {
  return <AudioLines size={13} />;
}
