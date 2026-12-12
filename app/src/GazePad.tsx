import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { gazePoint, simplifyStroke, type GazePoint, type GazeStep } from "./gazeStroke";

interface Props {
  step: GazeStep;
  target: GazePoint;
  onPoint: (point: GazePoint) => void;
  onBegin?: () => void;
  onStroke: (path: GazePoint[]) => void;
}

function Trace({ points }: { points: GazePoint[] }) {
  const coords = points.map(p => ({ x: p.x * 118, y: (1 - p.y) * 70 }));
  const index = Math.floor((coords.length - 1) / 2);
  const a = coords[index], b = coords[index + 1];
  const direction = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  return (
    <svg className="gaze-trace" viewBox="0 0 118 70" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={coords.map(p => p.x + "," + p.y).join(" ")} />
      <circle cx={coords[0].x} cy={coords[0].y} r="4" />
      <path transform={`translate(${(a.x + b.x) / 2} ${(a.y + b.y) / 2}) rotate(${direction})`}
        d="M-3,-3 L2,0 L-3,3" />
    </svg>
  );
}

export function GazePad({ step, target, onPoint, onBegin, onStroke }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const stroke = useRef<GazePoint[]>([]);
  const [drawing, setDrawing] = useState(false);
  const [ink, setInk] = useState<GazePoint[]>([]);
  const points = ink.length ? ink : step.gazePath;
  const dot = ink.at(-1) ?? target;

  function cancel() {
    pointer.current = null;
    stroke.current = [];
    setInk([]);
    setDrawing(false);
  }
  useLayoutEffect(() => {
    if (drawing) cancel();
  }, [step]);
  useEffect(() => {
    if (!drawing) return;
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) cancel();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [drawing]);

  function sample(e: PointerEvent<HTMLDivElement>, final = false) {
    const box = e.currentTarget.getBoundingClientRect();
    const point = gazePoint(e.clientX, e.clientY, box);
    if (!drawing) {
      onPoint(point);
      return;
    }
    const last = stroke.current.at(-1);
    if (!final && last && Math.hypot((point.x - last.x) * box.width, (point.y - last.y) * box.height) < 1.5) return;
    stroke.current.push(point);
    if (!final) {
      setInk(stroke.current.slice());
      return;
    }
    const path = simplifyStroke(stroke.current, box.width, box.height);
    cancel();
    if (path.length) onStroke(path);
  }

  return (
    <div className="gaze-box" ref={root}>
      <div className="joystick" role="group" aria-label="Gaze pad" data-drawing={drawing}
        onPointerDown={e => {
          if (e.button !== 0 || pointer.current !== null) return;
          pointer.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          if (drawing) onBegin?.();
          sample(e);
        }}
        onPointerMove={e => {
          if (pointer.current === e.pointerId && e.buttons === 1) sample(e);
        }}
        onPointerUp={e => {
          if (pointer.current !== e.pointerId) return;
          pointer.current = null;
          if (drawing) sample(e, true);
        }}
        onPointerCancel={e => { if (pointer.current === e.pointerId) cancel(); }}
        onLostPointerCapture={e => { if (pointer.current === e.pointerId) cancel(); }}
      >
        {points && points.length > 1 && <Trace points={points} />}
        <i style={{ left: dot.x * 100 + "%", top: (1 - dot.y) * 100 + "%" }} />
      </div>
      <div>
        <b>Gaze</b>
        {drawing && <small>Release to preview</small>}
        <div className="gaze-actions">
          <button onClick={() => { cancel(); onPoint({ x: 0.5, y: 0.5 }); }}>Center</button>
          <button aria-pressed={drawing} title={drawing ? "Cancel (Esc)" : "Draw a path and release to preview"}
            onClick={() => {
              if (drawing) cancel();
              else { onBegin?.(); setDrawing(true); }
            }}>{drawing ? "Cancel" : "Draw Path"}</button>
        </div>
      </div>
    </div>
  );
}
