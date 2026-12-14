import { useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { calibrationFields, calibrationValue, endpoint, type Servo } from "../shared/hardware";
import { cadAngle } from "../shared/modelCalibration";
import { servoSpecs } from "../shared/servoSpecs";
import type { CalibrationTarget } from "./hardwareDraft";
import { shortName } from "./servoLayout";
import { calibrationAnchors, calibrationStop, positionStep, type JogControl } from "./servoCalibration";

interface Props {
  referenceTarget: CalibrationTarget | null;
  referenceShown?: boolean;
  onReferenceTarget: (target: CalibrationTarget | null) => void;
  servo: Servo;
  applied: Servo;
  appliedAddress?: number;
  control: JogControl;
  busy: boolean;
  linked: boolean;
  onLinked: (enabled: boolean) => void;
  onStep: (delta: -1 | 1) => void;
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
    <label>3D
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
      <label>
        <input type="number" aria-label="First target angle" value={text} step={1} min={0} max={180}
          disabled={busy} placeholder="0–180" onChange={e => setText(e.currentTarget.value)} />°
      </label>
      <button type="button" disabled={busy || !valid} onClick={position} title="Move only this motor">Move</button>
    </div>
  );
}

function Position({ control, onStep, first, applied, onPosition, busy }: Props & { first: boolean }) {
  const { connected, degrees, min, max } = control;
  const current = connected ? degrees : undefined;
  const gesture = useRef<number | null>(null);
  const clear = () => { gesture.current = null; };
  function stepButton(delta: -1 | 1) {
    const target = positionStep(control, delta);
    const Icon = delta > 0 ? Plus : Minus;
    const name = (delta > 0 ? "Increase" : "Decrease") + " position";
    return <button type="button" data-step={delta} disabled={target === undefined}
      aria-label={name} title={target === undefined ? name : name + " to " + target + "°"}
      onKeyDown={e => { if (e.repeat) e.preventDefault(); }}
      onClick={() => onStep(delta)}>
      <Icon size={15} aria-hidden="true" />
    </button>;
  }
  return <div className="rh-position" role="group" aria-label="Motor position">
    <strong>Position</strong>
    {stepButton(-1)}
    <input type="range" aria-label="Adjust position by one degree" min={min} max={max} step={1}
      title="One degree per gesture" disabled={current === undefined || control.blocked}
      value={current ?? min} data-known={current !== undefined} aria-valuetext={current === undefined ? "Unknown" : current + "°"}
      onPointerDown={e => { if (e.isPrimary && e.button === 0) gesture.current = e.pointerId; }}
      onPointerUp={clear} onPointerCancel={clear} onLostPointerCapture={clear} onBlur={clear}
      onChange={e => {
        // One degree per gesture, even if a long drag outlasts the ACK guard.
        if (gesture.current === null || current === undefined) return;
        const aim = e.currentTarget.valueAsNumber;
        if (aim === current) return;
        clear();
        onStep(aim > current ? 1 : -1);
      }}
      onKeyDown={e => {
        if (!["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "PageUp", "PageDown", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        if (!e.key.startsWith("Arrow") || e.repeat || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        onStep(e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : -1);
      }} />
    {stepButton(1)}
    {first ? <FirstPosition servo={applied} busy={busy} onPosition={onPosition} /> :
      <span className="rh-confirmation" role="status" title="Last acknowledged command">
        <output aria-label={connected ? "Confirmed command" : "Position unavailable"}>
          {!connected ? "—" : current === undefined ? "Unknown" : current + "°"}
        </output>
      </span>}
  </div>;
}

function ReferenceCard({ target, label, props }: { target: CalibrationTarget; label: string; props: Props }) {
  const { servo, applied, control, referenceTarget, referenceShown, onReferenceTarget, onAdopt } = props;
  const selected = referenceTarget === target;
  const { key, value, adopt, lower, upper } = calibrationStop(servo, target, control);
  const pose = calibrationAnchors(servo).find(anchor => anchor.key === key)!.pose.replace(/^Home · /, "");
  const allowed = selected && referenceShown && adopt !== undefined;
  const reason = !selected || !referenceShown ? "Preview " + label + " in 3D first" :
    !control.connected || control.degrees === undefined ? "Confirm a motor position first" :
    control.blocked ? "Position unavailable" : control.degrees === value ? "Already set" :
    !allowed ? "Allowed range " + lower + "–" + upper + "°" : "Set " + label + " to " + adopt + "°";
  return <div className="rh-reference" data-active={selected}>
    <button type="button" className="rh-reference-face" aria-pressed={selected}
      aria-label={"Preview " + label + " · " + pose} title={"Preview " + pose + " in 3D"}
      data-reference-target={target} data-active={selected}
      onClick={() => onReferenceTarget(selected ? null : target)}
      onKeyDown={e => { if (e.key === "Escape") onReferenceTarget(null); }}>
      <span>{label}</span>
      <strong data-changed={value !== calibrationValue(applied, key)}>{Number.isFinite(value) ? value + "°" : "—"}</strong>
      <small>{pose}</small>
    </button>
    <button type="button" data-set={target} aria-label={"Set " + label} title={reason}
      disabled={!allowed} onClick={() => onAdopt(target)}>Set</button>
  </div>;
}

export default function ServoInspector(props: Props) {
  const { servo, applied, appliedAddress, control, busy, linked, onLinked } = props;
  const { degrees, connected } = control;
  const routeChanged = endpoint(servo) !== endpoint(applied) || servo.reverse !== applied.reverse;
  const isJaw = servo.dof === "jaw_open";
  const first = connected && control.canPosition && degrees === undefined && !busy && !routeChanged && !(isJaw && linked);
  const address = appliedAddress === undefined ? "" : "0x" + appliedAddress.toString(16).toUpperCase();
  const notice = connected && routeChanged ? "Apply wiring first" :
    control.calibrationOnly && isJaw && linked ? "Disconnect linkage · select Single" :
    control.jawWarning ? "Jaw not aligned" : "";
  const gated = { ...control, blocked: control.blocked || busy || (connected && routeChanged) };
  const guarded = { ...props, control: gated };
  return (
    <aside className="servo-inspector rh-calibration" aria-label="Motor calibration" aria-busy={busy}>
      <header className="rh-calibration-heading">
        <div className="rh-calibration-name">
          <h3>{shortName(servo)}</h3>
          <code>{servo.id}</code>
        </div>
        <span className="rh-calibration-endpoint" title="Applied wiring">B{applied.board} {address} CH{applied.ch}</span>
        <div className="rh-calibration-modes">
          {notice && <span className="rh-calibration-notice" role="status">{notice}</span>}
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
      <Position {...guarded} first={!!first} />
      <div className="rh-reference-targets" role="group" aria-label="Calibration">
        {calibrationFields.map(([target, label]) =>
          <ReferenceCard key={target} target={target} label={label} props={guarded} />)}
        {calibrationFields.map(([target, label]) =>
          <CadField key={"cad-" + target} target={target} label={label} props={props} />)}
      </div>
    </aside>
  );
}
