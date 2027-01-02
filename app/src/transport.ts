import { useCallback, useEffect, useRef, useState } from "react";
import { clamp, type Pose } from "../core/model";
import type { Motion } from "../core/motion";
import type { AudioFile } from "../electron/bridge";

// All full poses share one 25 Hz output, including the trailing scrub or playback pose.
export function frameThrottle<T>(send: (value: T) => void | Promise<void>) {
  let last = -Infinity;
  let latest: (() => T) | undefined;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    if (!latest || inFlight) return;
    const wait = 40 - (performance.now() - last);
    if (wait <= 0) {
      // A renderer tick can get here before a delayed timeout. Send only
      // the newest sample, and disarm that timeout before it can fire.
      clearTimeout(timer);
      flush();
    } else if (timer === undefined) {
      // Allow one short early wake-up for coalesced browser timers. Always
      // check the monotonic deadline again, including after an early wake.
      timer = setTimeout(() => {
        timer = undefined;
        schedule();
      }, Math.ceil(wait > 8 ? wait - 4 : wait));
    }
  }
  function settled() {
    inFlight = false;
    schedule();
  }
  function flush() {
    timer = undefined;
    if (!latest) return;
    const sample = latest;
    latest = undefined;
    last = performance.now();
    const write = send(sample());
    if (write) {
      inFlight = true;
      void write.then(settled, settled);
    }
  }
  // Scrubbing holds an explicit target. Playback follows the clock even
  // while the previous USB write is awaiting a board acknowledgement.
  function sampleAtSend(read: () => T) {
    latest = read;
    schedule();
  }
  return {
    push(value: T) { sampleAtSend(() => value); },
    sampleAtSend,
    checkPending: schedule,
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      latest = undefined;
    },
  };
}

export interface PlaybackTimers {
  ticker: number | null;
  serialTimer: ReturnType<typeof setInterval> | null;
}

export function clearPlaybackTimers(timers: PlaybackTimers) {
  if (timers.ticker !== null) cancelAnimationFrame(timers.ticker);
  if (timers.serialTimer !== null) clearInterval(timers.serialTimer);
  timers.ticker = timers.serialTimer = null;
}

export function startPlaybackTimers(
  timers: PlaybackTimers, isCurrent: () => boolean,
  sendTick: (ms?: number) => void, draw: (ms?: number) => void, from = 0,
) {
  sendTick(from);
  if (!isCurrent()) return;
  timers.serialTimer = setInterval(sendTick, 40);
  function paint(ms?: number) {
    if (!isCurrent()) return;
    draw(ms);
    if (isCurrent()) timers.ticker = requestAnimationFrame(nextFrame);
  }
  function nextFrame() { paint(); }
  paint(from);
}

// Supply frames only to the canvas. The caller owns the resting view after
// completion. No transport, serial timer or per-frame React state is involved.
export function startOfflinePreview(
  duration: number,
  at: (ms: number) => Pose,
  pose: { current: Pose | null },
  finish: () => void,
) {
  const started = performance.now();
  let frame: number | null;
  function draw(now: number) {
    if (frame === null) return;
    const elapsed = Math.max(0, now - started);
    if (elapsed >= duration) {
      frame = null;
      pose.current = null;
      finish();
      return;
    }
    pose.current = at(elapsed);
    frame = requestAnimationFrame(draw);
  }
  pose.current = at(0);
  frame = requestAnimationFrame(draw);
  return () => {
    if (frame === null) return;
    cancelAnimationFrame(frame);
    frame = null;
    pose.current = null;
  };
}

export interface Wave {
  path: string;
  buffer: AudioBuffer;
  points: string;
}
function wavePoints(b: AudioBuffer) {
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

type PreviewKind = "action" | "gaze";
type Output = ReturnType<typeof frameThrottle<Pose>> & { readonly enabled: boolean };

// Playback uses the audio clock when present. Only commit the editing position
// to React at run boundaries. Between them, update the canvas and markers directly.
export function usePlayback() {
  const [time, setTime] = useState(0),
    position = useRef(0);
  const [playing, setPlaying] = useState(false);
  const playback = useRef<(() => number) | null>(null);
  const playbackPose = useRef<Pose | null>(null);
  const previewRun = useRef<{ kind: PreviewKind; cancel: () => void } | null>(null);
  const [previewKind, setPreviewKind] = useState<PreviewKind | null>(null);
  const paintMarker = useRef<((ms: number) => void) | null>(null);
  const audio = useRef<AudioContext | null>(null),
    source = useRef<AudioBufferSourceNode | null>(null);
  const timers = useRef<PlaybackTimers>({ ticker: null, serialTimer: null }),
    token = useRef(0);

  async function decode(file: AudioFile): Promise<Wave> {
    const ctx = audio.current ?? (audio.current = new AudioContext());
    const buffer = await ctx.decodeAudioData(new Uint8Array(file.bytes).buffer);
    return { path: file.path, buffer, points: wavePoints(buffer) };
  }

  function setClock(t: number) {
    position.current = t;
    paintMarker.current?.(t);
    setTime(t);
  }
  const cancelPreview = useCallback(() => {
    previewRun.current?.cancel();
    previewRun.current = null;
    setPreviewKind(null);
  }, []);
  function previewOnce(kind: PreviewKind, duration: number, at: (ms: number) => Pose) {
    const cancel = startOfflinePreview(duration, at, playbackPose, cancelPreview);
    previewRun.current = { kind, cancel };
    setPreviewKind(kind);
  }

  function clearRun() {
    playback.current = null;
    token.current++;
    clearPlaybackTimers(timers.current);
    source.current?.stop();
    source.current?.disconnect();
    source.current = null;
  }
  function stop() {
    cancelPreview();
    if (playback.current) {
      playbackPose.current = null;
      setClock(playback.current());
    }
    clearRun();
    setPlaying(false);
  }
  useEffect(() => () => {
    previewRun.current?.cancel();
    clearRun();
  }, []);

  async function play(motion: Motion, wave: Promise<Wave | null> | Wave | null, output: Output, onEnd: () => void) {
    const generation = token.current;
    const soundtrack = wave instanceof Promise ? await wave : wave;
    if (generation !== token.current) return;
    const end = motion.project.items.reduce((ms, item) => Math.max(ms, item.startMs + item.durationMs),
      (soundtrack?.buffer.duration ?? 0) * 1000);
    if (!end) throw Error("Add an action or import audio first.");
    const from = position.current >= end ? 0 : position.current;
    let clock = () => performance.now();
    if (soundtrack) {
      const ctx = audio.current!;
      await ctx.resume();
      if (generation !== token.current) return;
      clock = () => ctx.currentTime * 1000;
      if (from < soundtrack.buffer.duration * 1000) {
        const s = ctx.createBufferSource();
        s.buffer = soundtrack.buffer;
        s.connect(ctx.destination);
        s.start(0, from / 1000);
        source.current = s;
      }
    }
    setClock(from);
    const startAt = clock() - from;
    const now = () => clamp(clock() - startAt, 0, end);
    playback.current = now;
    setPlaying(true);
    const current = () => playback.current === now;
    const sample = () => motion(now());
    startPlaybackTimers(timers.current, current, (t = now()) => {
      if (!current()) return;
      if (t >= end) return onEnd();
      if (output.enabled) output.sampleAtSend(sample);
    }, (t = now()) => {
      if (t >= end) return onEnd();
      output.checkPending();
      playbackPose.current = motion(t);
      position.current = t;
      paintMarker.current?.(t);
    }, from);
  }

  return { time, position, setClock, playing, isPlaying: () => playback.current !== null,
    playbackPose, paintMarker, previewRun, previewKind, previewOnce, cancelPreview, decode, play, stop };
}
