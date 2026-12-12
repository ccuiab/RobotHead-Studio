import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { calibrationFields, calibrationValue, endpoint, type Servo } from "../shared/hardware";
import { cadAngle } from "../shared/modelCalibration";
import { servoSpecs } from "../shared/servoSpecs";
import type { CalibrationTarget } from "./hardwareDraft";
import { shortName } from "./servoLayout";
import { calibrationAnchors, calibrationDial, type JogControl } from "./servoCalibration";

interface Props {
  referenceTarget: CalibrationTarget | null;
  turning?: CalibrationTarget | null;
  onReferenceTarget: (target: CalibrationTarget | null) => void;
  servo: Servo;
  applied: Servo;
  appliedAddress?: number;
  control: JogControl;
  busy: boolean;
  linked: boolean;
  onLinked: (enabled: boolean) => void;
  onStep: (target: CalibrationTarget, delta: -1 | 1) => void;
  onAdopt: (target: CalibrationTarget) => void;
  onPosition: (degrees: number) => void;
  onCadAngle: (target: CalibrationTarget, degrees: number) => void;
}

function CadField({ target, label, props }: { target: CalibrationTarget; label: string; props: Props }) {
  const { servo, busy, onReferenceTarget, onCadAngle } = props;
  const [empty, setEmpty] = useState(false);
  const value = cadAngle(servo, target);
  const standard = cadAngle(servo, target, true);
  const axis = servoSpecs[servo.id].cadAxis;
  const title = "Model only · 0° = CAD assembly · Positive about " + axis +
    (servo.dof === "jaw_open" ? " · JL and JR share one jaw" : "");
  return <div className="rh-cad" data-custom={value !== standard} title={title}>
    <label>3D <span>{axis}</span>
      <input type="number" data-cad={target} aria-label={"3D " + label + " angle"} step="1"
        aria-valuemin={0} aria-valuemax={359} disabled={busy} value={empty ? "" : value}
        onFocus={e => { onReferenceTarget(target); e.currentTarget.select(); }}
        onBlur={() => setEmpty(false)}
        onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onChange={e => {
          const n = e.currentTarget.valueAsNumber;
          setEmpty(e.currentTarget.value === "");
          // Let the native stepper cross the 359°/0° seam in both directions.
          if (Number.isInteger(n) && n >= -1 && n <= 360) onCadAngle(target, n);
        }} />°
    </label>
    <button type="button" title={"Restore 3D " + label + " to " + standard + "°"}
      aria-label={"Restore 3D " + label} disabled={busy || value === standard}
      onClick={() => onCadAngle(target, standard)}><RotateCcw size={13} aria-hidden="true" /></button>
  </div>;
}

function FirstPosition({ servo, onPosition, busy }: Pick<Props, "servo" | "onPosition" | "busy">) {
  const [text, setText] = useState("");
  const degrees = text === "" ? NaN : Number(text);
  const valid = Number.isInteger(degrees) && degrees >= 0 && degrees <= 180;
  function position() {
    if (busy || !valid) return;
    const jaw = servo.dof === "jaw_open" ? "Is the jaw linkage disconnected? " : "";
    const target = shortName(servo) + " · B" + servo.board + " CH" + servo.ch + " → " + degrees + "°";
    if (window.confirm(target + "\nThe first move may be large. " + jaw + "Is it safe to move this motor?"))
      onPosition(degrees);
  }
  return (
    <div className="rh-first-position">
      <label>Start
        <input type="number" aria-label="First target angle" value={text} step={1} min={0} max={180}
          disabled={busy} placeholder="°" onChange={e => setText(e.currentTarget.value)} />
      </label>
      <button type="button" disabled={busy || !valid} onClick={position} title="Move only this motor">Move</button>
    </div>
  );
}

type Drag = { pointer: number; y: number; moved: boolean; selected: boolean };
type DialProps = Pick<Props, "onReferenceTarget" | "onStep" | "onAdopt" | "servo" | "applied" | "control"> & {
  target: CalibrationTarget;
  label: string;
  selected: boolean;
  turning: boolean;
};

function CalibrationDial({ target, label, selected, turning, onReferenceTarget, onStep, onAdopt, servo, applied, control }: DialProps) {
  const dial = calibrationDial(servo, target, control);
  const { key, value, lower, upper } = dial;
  const aligning = dial.aligning && !turning;
  const pose = calibrationAnchors(servo).find(anchor => anchor.key === key)!.pose.replace(/^Home · /, "");
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const wheel = useRef({ time: -Infinity, total: 0, used: false });
  const step = (delta: -1 | 1) => {
    if (!dial.step(delta)) return;
    if (!selected) onReferenceTarget(target);
    onStep(target, delta);
  };
  const clearGesture = () => {
    drag.current = null;
    wheel.current.total = 0;
    wheel.current.used = true;
  };
  // Consume at most one degree per wheel gesture, including inertial scroll.
  // Retain the latch through rerenders, busy transitions and changes of target.
  useLayoutEffect(() => {
    const element = surface.current!;
    function scroll(event: WheelEvent) {
      const state = wheel.current;
      const fresh = event.timeStamp - state.time > 180;
      state.time = event.timeStamp;
      if (!selected || document.activeElement !== element || event.ctrlKey || event.metaKey ||
          event.altKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || drag.current) {
        state.used = true;
        return;
      }
      event.preventDefault();
      if (fresh) { state.total = 0; state.used = false; }
      if (state.used || control.blocked) { state.used = true; return; }
      const dy = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1);
      if (state.total * dy < 0) state.total = 0;
      state.total += dy;
      if (Math.abs(state.total) >= 32) {
        state.used = true;
        step(state.total < 0 ? 1 : -1);
      }
    }
    element.addEventListener("wheel", scroll, { passive: false });
    const blur = () => { clearGesture(); element.blur(); };
    window.addEventListener("blur", blur);
    return () => {
      element.removeEventListener("wheel", scroll);
      window.removeEventListener("blur", blur);
    };
  });
  useLayoutEffect(() => { if (!selected) clearGesture(); }, [selected]);
  // Reaching the existing anchor ends an alignment gesture. Fine adjustment
  // needs another deliberate gesture rather than leftover travel.
  useLayoutEffect(clearGesture, [aligning]);

  const displayed = Number.isFinite(value) ? value + "°" : "—";
  const activeAlignment = selected && aligning;
  const description = activeAlignment ? "Align " + control.degrees + "° → " + displayed : pose;
  const buttons = ([1, -1] as const).map(delta => {
    const action = dial.step(delta);
    const Icon = delta > 0 ? ChevronUp : ChevronDown;
    const name = (delta > 0 ? "Increase " : "Decrease ") + label;
    return <button type="button" key={delta} data-step={delta} disabled={!action} tabIndex={-1}
      aria-label={name} title={action ? (aligning ? "Align to " : name + " to ") + action.degrees + "°" : name}
      onClick={() => { surface.current?.focus({ preventScroll: true }); step(delta); }}>
      <Icon size={17} strokeWidth={2.25} aria-hidden="true" />
    </button>;
  });
  return <div className="rh-dial" data-active={selected} data-aligning={activeAlignment}>
    <div className="rh-dial-face" ref={surface} role="spinbutton" tabIndex={0}
      aria-label={label + " · " + pose} aria-valuenow={Number.isFinite(value) ? value : undefined}
      aria-valuetext={displayed + " · " + description} aria-valuemin={Number.isFinite(lower) ? lower : 0}
      aria-valuemax={Number.isFinite(upper) ? upper : 180} aria-invalid={!Number.isFinite(value) || value < lower || value > upper}
      aria-disabled={control.blocked || undefined}
      data-reference-target={target} data-active={selected}
      title={description + " · Drag up or down, or use ↑ ↓"}
      onBlur={clearGesture}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointer: e.pointerId, y: e.clientY, moved: false, selected };
        if (!selected) onReferenceTarget(target);
      }}
      onPointerMove={e => {
        const held = drag.current;
        if (!held || held.pointer !== e.pointerId) return;
        if (!(e.buttons & 1)) return clearGesture();
        const dy = held.y - e.clientY;
        if (control.blocked) {
          if (Math.abs(dy) > 3) held.moved = true;
          held.y = e.clientY;
          return;
        }
        if (Math.abs(dy) < 9) return;
        held.y = e.clientY;
        held.moved = true;
        step(dy > 0 ? 1 : -1);
      }}
      onPointerUp={e => {
        const held = drag.current;
        if (!held || held.pointer !== e.pointerId) return;
        drag.current = null;
        if (!held.moved && held.selected) onReferenceTarget(null);
      }}
      onPointerCancel={clearGesture} onLostPointerCapture={clearGesture}
      onClick={e => {
        if (e.detail !== 0) return;
        e.currentTarget.focus({ preventScroll: true });
        onReferenceTarget(selected ? null : target);
      }}
      onKeyDown={e => {
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        if (!["ArrowUp", "ArrowDown", "Enter", " ", "Escape"].includes(e.key)) return;
        e.preventDefault();
        if (e.repeat && (control.connected || !e.key.startsWith("Arrow"))) return;
        if (e.key === "ArrowUp" || e.key === "ArrowDown") step(e.key === "ArrowUp" ? 1 : -1);
        else {
          clearGesture();
          onReferenceTarget(selected || e.key === "Escape" ? null : target);
        }
      }}>
      <span>{label}</span>
      <strong data-changed={value !== calibrationValue(applied, key)}>{displayed}</strong>
      <small>{pose}</small>
    </div>
    <div className="rh-dial-actions">{buttons}</div>
    {activeAlignment && <div className="rh-align">
      {dial.adopt !== undefined ? <button type="button" title={"Use the confirmed angle for " + label}
        onClick={() => onAdopt(target)}>Use {dial.adopt}°</button> :
        <span>{control.degrees}° →</span>}
    </div>}
  </div>;
}

export default function ServoInspector(props: Props) {
  const { referenceTarget, servo, applied, appliedAddress, control, busy, linked, onLinked, onPosition } = props;
  const { degrees, connected } = control;
  const routeChanged = endpoint(servo) !== endpoint(applied) || servo.reverse !== applied.reverse;
  const isJaw = servo.dof === "jaw_open";
  const first = connected && control.canPosition && degrees === undefined && !busy && !routeChanged && !(isJaw && linked);
  const address = appliedAddress === undefined ? "" : "0x" + appliedAddress.toString(16).toUpperCase();
  const notice = connected && routeChanged ? "Apply wiring first" :
    control.calibrationOnly && isJaw && linked ? "Disconnect linkage · select Single" :
    control.jawWarning ? "Jaw not aligned" : "";
  const gated = { ...control, blocked: control.blocked || busy || (connected && routeChanged) };
  const aligning = referenceTarget && referenceTarget !== props.turning && calibrationDial(servo, referenceTarget, gated).aligning;
  return (
    <aside className="servo-inspector rh-calibration" aria-label="Motor calibration" aria-busy={busy}>
      <header className="rh-calibration-heading">
        <div className="rh-calibration-name">
          <h3>{shortName(servo)}</h3>
          <code>{servo.id}</code>
        </div>
        <span className="rh-calibration-endpoint" title="Applied wiring">B{applied.board} {address} CH{applied.ch}</span>
        <div className="rh-calibration-modes">
          {notice ? <span className="rh-calibration-notice" role="status">{notice}</span> :
            first ? <FirstPosition servo={applied} busy={busy} onPosition={onPosition} /> :
            connected && <span className="rh-confirmation" role="status">
              {aligning ? "Align" : degrees === undefined ? "" : "Confirmed"}
              <output aria-label="Confirmed command">{degrees === undefined ? "Unknown" : degrees + "°"}</output>
              {aligning && "→ " + calibrationValue(servo, referenceTarget) + "°"}
            </span>}
          {isJaw && (
            <select aria-label="Jaw mode" value={linked ? "linked" : "single"} disabled={busy}
              onChange={e => {
                const next = e.currentTarget.value === "linked";
                if (next || !connected || window.confirm("Single-motor jogging requires the jaw linkage to be disconnected. Is it disconnected?")) onLinked(next);
              }}>
              <option value="linked">JL + JR</option>
              <option value="single">Single</option>
            </select>
          )}
        </div>
      </header>
      <div className="rh-reference-targets" role="group" aria-label="Calibration">
        {calibrationFields.map(([target, label]) =>
          <CalibrationDial key={target} target={target} label={label} servo={servo} applied={applied}
            control={gated} selected={target === referenceTarget} turning={props.turning === target} onReferenceTarget={props.onReferenceTarget}
            onStep={props.onStep} onAdopt={props.onAdopt} />)}
        {calibrationFields.map(([target, label]) =>
          <CadField key={"cad-" + target} target={target} label={label} props={props} />)}
      </div>
    </aside>
  );
}
