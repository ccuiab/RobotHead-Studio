// All full poses share one 25 Hz output, including the trailing scrub or playback pose.
export function frameThrottle<T>(send: (value: T) => void | Promise<void>) {
  let last = -Infinity;
  let latest: { value: T } | undefined;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    if (!latest || inFlight || timer !== undefined) return;
    const wait = 40 - (performance.now() - last);
    if (wait <= 0) flush();
    else timer = setTimeout(flush, Math.ceil(wait));
  }
  function settled() {
    inFlight = false;
    schedule();
  }
  function flush() {
    timer = undefined;
    if (!latest) return;
    const { value } = latest;
    latest = undefined;
    last = performance.now();
    const write = send(value);
    if (write) {
      inFlight = true;
      void write.then(settled, settled);
    }
  }
  return {
    push(value: T) {
      latest = { value };
      schedule();
    },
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
