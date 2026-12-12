import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Play,
  Pause,
  RotateCcw,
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
  instanceKey,
  compileTimeline,
  moveOrResizeInstance,
  itemStepTimings,
  sequentialSteps,
  dragInstanceDivider,
  editInstanceStepDuration,
  editInstanceStepGap,
  checkDurationRepair,
  type MinDurationInfo,
  type StepDivider,
  snapInsertStart,
  snapMoveInstance,
  snapResizeInstanceEdge,
  snapThresholdMs,
  deleteInstance,
  evaluateTimelineDiagnostics,
  clamp,
  type Track,
  type Project,
  type Clip,
  type Item,
} from "../shared/model";
import { servoName, type Profile } from "../shared/hardware";
import { inspectionTime, timelineInterferences, type Interference } from "../shared/interference";
import { trackColor, TrackBadges, TimeInput } from "./Editor";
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
  interferences?: Interference[];
  inspectInterference?: (ms: number) => void;
  wave: Wave | null;
  time: number;
  paintMarker?: { current: ((ms: number) => void) | null };
  showPlayhead: boolean;
  playing: boolean;
  switching?: boolean;
  shortcuts: boolean;
  sync: boolean;
  syncLocked?: boolean;
  syncLockReason?: string;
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
// Follow the existing playback clock. Once the head reaches 76% of the
// viewport it stays there until the final part of the project comes into view.
export function followScroll(left: number, head: number, view: number, width: number) {
  if (!view || width <= view) return 0;
  const target = head < left ? head - view * .2 : Math.max(left, head - view * .76);
  return clamp(Math.round(target), 0, width - view);
}

function RulerTicks({ scroller, view, zoom, end }: {
  scroller: React.RefObject<HTMLDivElement | null>; view: number; zoom: number; end: number;
}) {
  // Only the ruler re-renders when a whole tick enters the viewport.
  const [left, setLeft] = useState(0);
  const { first, last, step } = rulerWindow(view, left, zoom, end);
  useEffect(() => {
    const el = scroller.current!;
    const tick = zoom * step;
    let bucket = -1;
    function update() {
      const next = Math.floor(el.scrollLeft / tick);
      if (next === bucket) return;
      bucket = next;
      setLeft(next * tick);
    }
    update();
    el.addEventListener("scroll", update);
    return () => el.removeEventListener("scroll", update);
  }, [scroller, zoom, step]);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => {
    const i = first + index;
    return <span key={i} style={{ left: i * zoom * step }}>
      {Math.floor((i * step) / 60)}:{String((i * step) % 60).padStart(2, "0")}
    </span>;
  });
}

function multiTimings(clip: Clip, item: Item) {
  if (clip.steps.length <= 1) return null;
  const timings = itemStepTimings(clip, item);
  return sequentialSteps(timings) ? timings : null;
}
function StepDividers({ clip, item }: { clip: Clip; item: Item }) {
  const timings = multiTimings(clip, item);
  if (!timings) return null;
  const percent = (ms: number) => ms / item.durationMs * 100 + "%";
  const line = (kind: StepDivider["kind"], k: number, ms: number, title: string) =>
    <i className="step-divider" data-divider={kind} data-step={k} title={title} style={{ left: percent(ms) }} />;
  return timings.slice(1).map((right, i) => {
    const end = timings[i].offsetMs + timings[i].durationMs;
    const gap = right.offsetMs - end;
    return <Fragment key={i}>{gap <= 1e-7
      ? line("joint", i + 1, right.offsetMs, `Resize steps ${i + 1} and ${i + 2}`)
      : <>
          <i className="step-gap" style={{ left: percent(end), width: percent(gap) }} />
          {line("end", i, end, `Adjust end of Step ${i + 1}`)}
          {line("start", i + 1, right.offsetMs, `Adjust start of Step ${i + 2}`)}
        </>}</Fragment>;
  });
}

type ClampedState = { minMs: number; stepIndex: number | null; bottleneck?: string };
function atLimitMessage({ minMs, stepIndex, bottleneck }: ClampedState) {
  const label = stepIndex === null ? "Minimum" : `Step ${stepIndex + 1} minimum`;
  return `⚠ ${label} ${minMs}ms` + (bottleneck ? ` (${bottleneck})` : "");
}

export default function Timeline({
  p,
  profile,
  diagnostics,
  interferences,
  inspectInterference,
  wave,
  time,
  paintMarker,
  showPlayhead,
  playing,
  switching,
  shortcuts,
  sync,
  syncLocked,
  syncLockReason,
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
  const [clampedState, setClampedState] = useState<ClampedState | null>(null);
  const drag = useRef<{
    base: Project;
    item: Item;
    x: number;
    y: number;
    moved: boolean;
    pointerId: number;
    mode: "move" | "left" | "right" | StepDivider;
    next?: Project | null;
  } | null>(null);
  const lane = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [viewWidth, setViewWidth] = useState(0);
  const pan = useRef<HTMLInputElement>(null);
  const manual = useRef(false);
  useLayoutEffect(() => { manual.current = false; }, [playing]);
  const [dropTracks, setDropTracks] = useState<Track[]>([]);
  const labelWidth = 112;
  const clock = useRef<HTMLOutputElement>(null);
  const marker = useRef<HTMLDivElement>(null);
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
  const endMs = Math.max(itemsEnd, (wave?.buffer.duration ?? 0) * 1000);
  const { width, total } = rulerWindow(viewWidth, 0, zoom, endMs);
  const range = width - viewWidth;
  // Keep the one-pixel marker visible at the exact end of an audio-only project.
  const lastPixel = viewWidth ? width - 1 : Infinity;
  useLayoutEffect(() => {
    if (!paintMarker) return;
    const el = scroll.current!;
    paintMarker.current = ms => {
      const x = ms * zoom / 1000;
      if (playing && marker.current && !manual.current && range > 0) {
        const left = el.scrollLeft;
        const next = followScroll(left, x, viewWidth, width);
        if (next !== left) el.scrollLeft = next;
      }
      if (clock.current) clock.current.textContent = timecode(ms);
      if (marker.current) marker.current.style.left = labelWidth + Math.min(x, lastPixel) + "px";
    };
    return () => { paintMarker.current = null; };
  }, [paintMarker, zoom, playing, viewWidth, width, range, lastPixel]);
  useLayoutEffect(() => {
    const el = scroll.current!, slider = pan.current!;
    function syncPan() {
      const left = el.scrollLeft;
      slider.valueAsNumber = left;
      slider.setAttribute("aria-valuetext",
        timecode(left * 1000 / zoom) + " to " + timecode((left + viewWidth) * 1000 / zoom));
    }
    function wheel(e: WheelEvent) {
      if (!range || e.ctrlKey || e.metaKey) return;
      manual.current = true;
      // Preserve native horizontal trackpad inertia on the scroll container.
      if (e.currentTarget === el && Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewWidth : 1;
      el.scrollLeft += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
    }
    syncPan();
    el.addEventListener("scroll", syncPan);
    el.addEventListener("wheel", wheel, { passive: false });
    slider.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("scroll", syncPan);
      el.removeEventListener("wheel", wheel);
      slider.removeEventListener("wheel", wheel);
    };
  }, [range, viewWidth, zoom]);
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
  const clashes = useMemo(() => {
    const issues = interferences ?? timelineInterferences(compileTimeline(shown, profile));
    const byItem = new Map<string, string[]>();
    const events = issues.map(issue => {
      const actions = new Set(issue.sources.map(({ item, stepIndex }) => {
        const clip = clips.get(item.clipId)!;
        return clip.name + (clip.steps.length > 1 ? " #" + (stepIndex + 1) : "");
      }));
      const message = `Interference · ${timecode(issue.startMs)}–${timecode(issue.endMs)} · ${issue.label} · ${[...actions].join(" ↔ ")}`;
      for (const { item } of issue.sources) {
        const messages = byItem.get(item.id) ?? [];
        if (!messages.includes(message)) messages.push(message);
        byItem.set(item.id, messages);
      }
      return { message, time: inspectionTime(issue) };
    });
    return { byItem, events: events.sort((a, b) => a.time - b.time) };
  }, [shown, clips, interferences, profile]);
  const nextClash = clashes.events.find(e => e.time > time + 1e-6) ?? clashes.events[0];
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
          `${id} at ${v.limitDeg[id]}° (${s.min}–${s.max}°)`,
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
  const selectedClip = visible && clips.get(visible.clipId);
  const singleStep = selectedClip?.steps.length === 1;
  const timings = visible && selectedClip && multiTimings(selectedClip, visible);
  const stepMins = visible ? current.stepMinDurations.get(visible.id)! : [];
  const shortStep = timings?.findIndex((_, k) => stepMins[k].tooFast) ?? -1;
  const needsRepair = shortStep >= 0 || minimum?.tooFast;
  const motorNames = useMemo(
    () => new Map(profile.servos.map((s) => [s.id, servoName(s)])),
    [profile],
  );
  const motorName = (info: MinDurationInfo) => info.bottleneckServoId ? motorNames.get(info.bottleneckServoId) : undefined;
  let speedMessage: string | undefined;
  if (visible && minimum) {
    if (clampedState) speedMessage = atLimitMessage(clampedState);
    else if (needsRepair) {
      const info = shortStep >= 0 ? stepMins[shortStep] : minimum;
      const motor = motorName(info);
      speedMessage = `⚠ ${shortStep >= 0 ? `Step ${shortStep + 1}` : "Duration"} ≥ ${info.minMs} ms` + (motor ? ` (${motor})` : "");
    } else {
      let k = timings?.findIndex((s, i) => stepMins[i].travelDeg > 0 && s.durationMs <= stepMins[i].minMs) ?? -1;
      const atFloor = minimum.travelDeg > 0 && visible.durationMs <= minimum.minMs;
      if (atFloor && timings && k < 0) {
        // Rounding the whole-block floor can leave the limiting segment a fraction above its floor.
        k = timings.findIndex((s, i) => stepMins[i].bottleneckServoId === minimum.bottleneckServoId &&
          Math.ceil(stepMins[i].minMs * visible.durationMs / s.durationMs) >= minimum.minMs);
      }
      if (k >= 0 || atFloor) {
        const info = k >= 0 ? stepMins[k] : minimum;
        speedMessage = atLimitMessage({ minMs: info.minMs, stepIndex: k >= 0 ? k : null, bottleneck: motorName(info) });
      }
    }
  }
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
          e.target.closest("input, textarea, select, [role=textbox], .library-clip")))
    )
      return;
    if (e.code === "Space" || e.key === " ") {
      if (e.target instanceof HTMLElement &&
          e.target.closest("button, a[href], summary, [role=button]")) return;
      e.preventDefault();
      if (!e.repeat) (playing ? pause : play)();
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
  const collisionMessage = "Check the time range and avoid overlapping actions on the same track.";
  function applyEdit(next: Project | null, warning?: string) {
    if (next && next !== p) commit(next);
    if (!next || warning) notify([warning, !next && collisionMessage].filter(Boolean).join(". "));
  }
  function durationWarning(ms: number, info: MinDurationInfo, label: string) {
    if (ms >= info.minMs) return;
    const motor = motorName(info);
    return `${label} needs at least ${info.minMs} ms` + (motor ? ` (${motor})` : "");
  }
  function begin(e: React.PointerEvent<HTMLButtonElement>, item: Item) {
    e.stopPropagation();
    if (e.button !== 0 || drag.current?.base === p) return;
    // Commit any focused numeric editor before recording a displaced draft.
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    onSelectItem(item, "press");
    onDragProject(p);
    const hit = (e.target as HTMLElement).dataset;
    setClampedState(null);
    drag.current = {
      base: p,
      item,
      x: e.clientX,
      y: e.clientY,
      moved: false,
      pointerId: e.pointerId,
      mode: hit.divider ? { kind: hit.divider as StepDivider["kind"], stepIndex: Number(hit.step) }
        : (hit.edge as "left" | "right") || "move",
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
    } else if (typeof d.mode === "object") {
      const step = itemStepTimings(clips.get(i.clipId)!, i)[d.mode.stepIndex];
      const seam = step.offsetMs + (d.mode.kind === "end" ? step.durationMs : 0);
      const minima = diagnostics.stepMinDurations.get(i.id)!;
      const result = dragInstanceDivider(p, i.id, d.mode, seam + delta, minima.map(s => s.minMs));
      d.next = result.project === p ? undefined : result.project;
      const k = result.clampedStepIndex;
      setClampedState(k !== null && result.clampedMs !== null
        ? { stepIndex: k, minMs: result.clampedMs, bottleneck: motorName(minima[k]) } : null);
    } else {
      const requested = i.durationMs + (d.mode === "left" ? -delta : delta);
      const floor = diagnostics.resizeMinDurations.get(i.id)!;
      const { minMs } = floor;
      const result = snapResizeInstanceEdge(p, i, d.mode, requested, minMs, snapMs);
      d.next = result.durationMs === i.durationMs ? undefined : result.project;
      setSnapTimeMs(result.snapTimeMs);
      setClampedState(result.clampedToMin && result.durationMs === minMs
        ? { stepIndex: null, minMs, bottleneck: motorName(floor) } : null);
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
      !switching && e.buttons === 1 &&
      e.currentTarget.hasPointerCapture(e.pointerId) &&
      !drag.current
    )
      seek(tAt(e.clientX));
  }
  function scrubEnd(e: React.PointerEvent) {
    if (!switching && e.currentTarget.hasPointerCapture(e.pointerId) && !drag.current) {
      const settled = tAt(e.clientX);
      if (settled !== time) seek(settled);
    }
  }
  function clearDrag() {
    drag.current = null;
    setClampedState(null);
    setSnapTimeMs(null);
    onDragProject(null);
  }
  function cancelDrag(e: React.PointerEvent) {
    if (drag.current?.pointerId === e.pointerId) clearDrag();
  }
  useLayoutEffect(() => {
    if (switching && drag.current) clearDrag();
  }, [switching]);
  return (
    <section className="timeline" inert={switching}>
      <header className="transport">
        <b>
          <AudioLines size={16} />
          Timeline
        </b>
        <i />
        <button
          className="play"
          onClick={playing ? pause : play}
          aria-label={playing ? "Pause" : "Play"}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}{" "}
          {playing ? "Pause" : "Play"}
        </button>
        <button onClick={zero} title="Stop and rewind" aria-label="Stop and rewind">
          <RotateCcw size={12} strokeWidth={2.5} aria-hidden="true" />
        </button>
        <output ref={clock} className="timecode">{timecode(time)}</output>
        <i />
        <button onClick={music}>
          <Music2 size={14} />
          Import Audio
        </button>
        <label className="sync" title={syncLockReason || undefined}>
          <input type="checkbox" checked={sync} disabled={syncLocked} aria-description={syncLockReason || undefined} onChange={onSync} />
          <Link2 size={13} />
          Sync to Robot
        </label>
        {nextClash && (
          <button className="interference-warning" disabled={!!ghost}
            title={"Inspect next interference offline\nRough CAD check only. Verify on the real mechanism.\n" + nextClash.message}
            aria-label={"Inspect next interference (" + clashes.events.length + ")"}
            onClick={() => (inspectInterference ?? seek)(nextClash.time)}>
            ⚠ {clashes.events.length}
          </button>
        )}
        <label className="zoom">
          <ZoomIn size={14} />
          <input
            aria-label="Timeline zoom"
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
        onKeyDown={e => {
          if (e.target === e.currentTarget && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
            manual.current = true;
        }}
      >
        <div className="timeline-grid" style={{ minWidth: width + labelWidth }}>
          <div className="lane-label ruler-label">
            <Timer size={13} />
            Time
          </div>
          <div
            ref={lane}
            className="ruler"
            style={{ width }}
            onPointerDown={scrubStart}
            onPointerMove={scrubMove}
            onPointerUp={scrubEnd}
          >
            <RulerTicks scroller={scroll} view={viewWidth} zoom={zoom} end={endMs} />
          </div>
          <div className="lane-label music-label">
            <Music2 size={13} />
            Audio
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
                {p.audioPath ? "Missing audio. Relink file" : "Add audio"}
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
                  const conflicts = clashes.byItem.get(i.id);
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
                      aria-description={conflicts?.join("\n")}
                      aria-pressed={key === selectedKey}
                      title={[
                        clip.name,
                        info.modules.map((t) => trackNames[t]).join(" + "),
                        Math.round(i.durationMs) + " ms",
                        "Peak " + speedText(info.peak),
                        ...(conflicts ?? []),
                        ...(tooFast
                          ? [
                              `Minimum ${floor.minMs} ms${name ? ` (${name}, ${floor.travelDeg}°)` : ""}`,
                            ]
                          : []),
                        ...info.messages,
                      ].join("\n")}
                      className={
                        "timeline-item " +
                        (key === selectedKey ? "selected " : "") +
                        (ghost && key === selectedKey ? "ghost " : "") +
                        (tooFast ? "too-fast " : "") +
                        (conflicts ? "interference-hit " : "") +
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
                          else if (d.next === null) notify(typeof d.mode === "object"
                            ? "Fix short steps or extend the action." : collisionMessage);
                        }
                        clearDrag();
                      }}
                    >
                      <i data-edge="left" />
                      <StepDividers clip={clip} item={i} />
                      <span className="item-name">
                        {(info.limit || conflicts) && <strong>⚠ </strong>}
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
            <div ref={marker} className="playhead" style={{ left: labelWidth + Math.min(time * zoom / 1000, lastPixel) }}>
              <i />
            </div>
          )}
          {snapTimeMs !== null && (
            <div className="snap-guide" aria-hidden="true" style={{ left: labelWidth + (snapTimeMs * zoom) / 1000 }} />
          )}
        </div>
      </div>
      <input className="timeline-pan" ref={pan} type="range" aria-label="Timeline pan"
        title="Pan timeline. Play again to resume following." min={0} max={range} defaultValue={0}
        disabled={!range || !viewWidth}
        style={{ "--thumb": (width ? viewWidth / width * 100 : 100) + "%" } as React.CSSProperties}
        onPointerDown={() => { manual.current = true; }}
        onInput={e => {
          manual.current = true;
          scroll.current!.scrollLeft = e.currentTarget.valueAsNumber;
        }} />
      <div className={visible ? "properties" : "properties empty"}>
        {visible && selectedClip && summary && minimum ? <>
          <b title={selectedClip.name}>{selectedClip.name}</b>
          <TrackBadges modules={summary.modules} />
          <label className="prop-start">Start (ms){" "}
            <TimeInput label="Start (ms)" value={visible.startMs} min={0}
              onCommit={ms => applyEdit(moveOrResizeInstance(p, visible.id, { startMs: Math.round(ms) }))} />
          </label>
          {timings ? timings.map((s, k) => {
            const info = stepMins[k];
            const label = `Step ${k + 1}`;
            return <Fragment key={visible.id + k}>
              {k > 0 && <label className="prop-gap">Gap
                <TimeInput label={"Gap before " + label} min={0}
                  value={Math.max(0, s.offsetMs - (timings[k - 1].offsetMs + timings[k - 1].durationMs))}
                  onCommit={ms => applyEdit(editInstanceStepGap(p, visible.id, k, ms))} />
              </label>}
              <label className="prop-step">{label}
                <TimeInput label={label + " duration"} min={info.minMs} value={s.durationMs} onCommit={ms =>
                  applyEdit(editInstanceStepDuration(p, visible.id, k, ms, info.minMs), durationWarning(ms, info, label))} />
              </label>
            </Fragment>;
          }) : (
            <label className="prop-step">{singleStep ? "Step 1" : "Duration"}
              <TimeInput label={singleStep ? "Step 1 duration" : "Duration (ms)"}
                value={visible.durationMs} min={minimum.minMs} onCommit={ms => {
                  const durationMs = Math.max(Math.round(ms), minimum.minMs);
                  const next = durationMs === visible.durationMs ? p : moveOrResizeInstance(p, visible.id, { durationMs });
                  applyEdit(next, durationWarning(ms, minimum, "This action"));
                }} />
            </label>
          )}
          <span className="prop-total">Total <output aria-label="Total (ms)">{Math.round(visible.durationMs)} ms</output></span>
          <button onClick={removeSelected} title="Delete" aria-label="Delete">
            <Trash2 size={14} />
          </button>
          {speedMessage && <output className="min-duration" role="status">{speedMessage}</output>}
          {!clampedState && needsRepair && (
            <button
              className="repair-duration" title="Extend short steps to the speed limit"
              onClick={() => {
                const result = checkDurationRepair(p, visible.id, stepMins, minimum.minMs, profile);
                if (result.reason === "follow") {
                  notify("Still too fast. Adjust Eyes and Lids together or stagger the actions.");
                  return;
                }
                applyEdit(result.project);
              }}
            >
              Fix Timing
            </button>
          )}
          {summary.messages.size > 0 && (
            <span
              className="action-warning"
              title={[...summary.messages].join("\n")}
            >
              ⚠ Travel limit · {[...summary.messages].join(" / ")}
            </span>
          )}
        </> : null}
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
