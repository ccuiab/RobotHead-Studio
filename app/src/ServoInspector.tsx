import { useState } from "react";
import { calibrationValue, defaultAngle, endpoint, type Servo } from "../shared/hardware";
import { shortName, type ServoPatch } from "./servoLayout";
import { calibrationAnchors, type JogControl } from "./servoCalibration";

interface Props {
  servo: Servo;
  applied: Servo;
  limits?: Servo;
  appliedAddress?: number;
  control: JogControl;
  busy: boolean;
  wide: boolean;
  linked: boolean;
  onWide: (enabled: boolean) => void;
  onLinked: (enabled: boolean) => void;
  onChange: (id: string, patch: ServoPatch) => void;
  onJog: (degrees: number) => void;
  onPosition?: (degrees: number) => void;
}

function FirstPosition({ servo, control, onPosition }: {
  servo: Servo;
  control: JogControl;
  onPosition: (degrees: number) => void;
}) {
  const [text, setText] = useState("");
  const degrees = text === "" ? NaN : Number(text);
  const valid = Number.isInteger(degrees) && degrees >= control.min && degrees <= control.max;
  function position() {
    if (!control.canPosition || !valid) return;
    const jaw = servo.dof === "jaw_open" ? "已解除下颌机械联接，" : "";
    const target = shortName(servo) + " · B" + servo.board + " CH" + servo.ch + " → " + degrees + "°";
    if (window.confirm(target + "\n首次定位可能大幅转动。确认" + jaw + "机构可安全转动？"))
      onPosition(degrees);
  }
  return (
    <div className="rh-first-position">
      <label>首次目标°
        <input type="number" aria-label="首次目标角度" value={text} step={1}
          min={control.min} max={control.max} placeholder={control.min + "–" + control.max}
          onChange={e => setText(e.currentTarget.value)} />
      </label>
      <button type="button" disabled={!valid} onClick={position}>仅定位此路</button>
    </div>
  );
}

export default function ServoInspector({
  servo, applied, limits = applied, appliedAddress, control, busy, wide, linked, onWide, onLinked, onChange, onJog, onPosition,
}: Props) {
  const { degrees, min, max, connected, expanded } = control;
  const routeChanged = endpoint(servo) !== endpoint(applied) || servo.reverse !== applied.reverse;
  const blocked = busy || control.blocked || (connected && routeChanged);
  const isJaw = servo.dof === "jaw_open";
  const first = connected && control.canPosition && degrees === undefined &&
    !busy && !routeChanged && !(isJaw && linked);
  const outside = degrees !== undefined && (degrees < limits.min || degrees > limits.max);
  const address = appliedAddress === undefined ? "" : "0x" + appliedAddress.toString(16).toUpperCase();

  const notice =
    connected && routeChanged ? "请先应用接线更改再点动" :
    control.calibrationOnly && isJaw && linked ? "解除机械联接后选单独调试" :
    first ? "首次定位可能大幅转动" :
    degrees === undefined ? "单路定位已锁定" :
    control.jawWarning ? "下颌未对齐，联动已锁定" :
    outside ? (expanded ? "已超限，请逐度返回" : "已超限，请开启扩程返回") :
    isJaw && !linked ? (wide ? "单侧扩程前请解除机械联接" : "单侧调试前请解除机械联接") :
    wide ? (expanded ? "逐度点动，留意连杆" : "下颌联动保持双侧安全行程") : "";

  function stepButton(step: -1 | 1) {
    const target = degrees === undefined ? undefined : degrees + step;
    const allowed = !blocked && target !== undefined && target >= min && target <= max;
    return (
      <button type="button" title={allowed ? "点动至 " + target + "°" : undefined} disabled={!allowed}
        onClick={() => { if (allowed) onJog(target); }}>
        {step < 0 ? "−1°" : "+1°"}
      </button>
    );
  }

  return (
    <aside className="servo-inspector rh-calibration" aria-label="选中电机校准">
      <header className="rh-calibration-heading">
        <div className="rh-calibration-name">
          <h3>{shortName(servo)}</h3>
          <code>{servo.id}</code>
        </div>
      </header>
      <div className="rh-calibration-body">
        <div className="rh-calibration-jog">
          <div className="rh-calibration-endpoint">
            <span>已应用 <b>B{applied.board} {address} CH{applied.ch}</b></span>
            <span>{connected ? "安全行程" : "预览行程"} <b>{limits.min}°–{limits.max}°</b></span>
          </div>
          {first && onPosition ? (
            <FirstPosition key={applied.id + ":" + address + ":" + endpoint(applied)}
              servo={applied} control={control} onPosition={onPosition} />
          ) : <div className="rh-calibration-step" role="group" aria-label="逐度点动">
            {stepButton(-1)}
            <div className="rh-calibration-target" data-outside={outside}>
              <span>当前目标</span>
              <output aria-label="当前目标角度">{degrees === undefined ? "未知" : degrees + "°"}</output>
              <small>{connected ? (blocked ? "实体点动锁定" : "已确认指令") : "离线预览"}</small>
            </div>
            {stepButton(1)}
          </div>}
          {!connected && <input type="range" aria-label="离线预览角度" min={min} max={max}
            value={Math.min(max, Math.max(min, degrees ?? defaultAngle(applied)))}
            disabled={blocked} onChange={e => onJog(e.currentTarget.valueAsNumber)} />}
        </div>
        <fieldset className="rh-calibration-fields" disabled={busy}>
          <legend>校准草稿</legend>
          <div>
            {calibrationAnchors(servo).map(({ key, label, pose }) => {
              const value = calibrationValue(servo, key);
              return (
                <div key={key} className="rh-calibration-field" data-anchor={key}>
                  <label>{label}°
                    <input type="number" aria-label={label + "角度"} min={0} max={180} step={1}
                      data-changed={value !== calibrationValue(applied, key)}
                      value={Number.isFinite(value) ? value : ""}
                      onChange={e => onChange(servo.id, { [key]: e.currentTarget.valueAsNumber })} />
                    <span>{pose}</span>
                  </label>
                  <button type="button" disabled={blocked || degrees === undefined}
                    title={degrees === undefined ? undefined : "以当前目标 " + degrees + "° 设为" + label}
                    onClick={() => { if (!blocked && degrees !== undefined) onChange(servo.id, { [key]: degrees }); }}>
                    设为{label}
                  </button>
                </div>
              );
            })}
          </div>
        </fieldset>
        <div className="rh-calibration-modes">
          <label>
            <input type="checkbox" checked={wide} disabled={busy} onChange={e => onWide(e.currentTarget.checked)} />
            扩程 0°–180°
          </label>
          <span className="rh-calibration-notice" role="status">{notice}</span>
          {isJaw && (
            <select aria-label="下颌调试模式" value={linked ? "linked" : "single"} disabled={busy}
              onChange={e => {
                const next = e.currentTarget.value === "linked";
                if (next || !connected || window.confirm("单独点动前必须解除下颌机械联接。已解除联接？")) onLinked(next);
              }}>
              <option value="linked">JL + JR 联动</option>
              <option value="single">单独调试</option>
            </select>
          )}
        </div>
      </div>
    </aside>
  );
}
