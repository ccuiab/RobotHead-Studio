import { calibrationFields, endpoint, expansionWarning, type Profile, type Servo } from "../shared/hardware";
import { shortName, type ServoPatch } from "./servoLayout";
import type { JogControl } from "./servoCalibration";

interface Props {
  profile: Profile;
  servo: Servo;
  applied: Servo;
  appliedAddress?: number;
  control: JogControl;
  busy: boolean;
  wide: boolean;
  linked: boolean;
  onWide: (enabled: boolean) => void;
  onLinked: (enabled: boolean) => void;
  onSelect: (id: string) => void;
  onChange: (id: string, patch: ServoPatch) => void;
  onJog: (degrees: number) => void;
}

export default function ServoInspector({
  profile, servo, applied, appliedAddress, control, busy, wide, linked, onWide, onLinked, onSelect, onChange, onJog,
}: Props) {
  const { degrees, min, max, connected, expanded } = control;
  const routeChanged = endpoint(servo) !== endpoint(applied) || servo.reverse !== applied.reverse;
  const blocked = busy || control.blocked || (connected && routeChanged);
  const isJaw = servo.dof === "jaw_open";
  const outside = degrees !== undefined && (degrees < applied.min || degrees > applied.max);
  const address = appliedAddress === undefined ? "" : "0x" + appliedAddress.toString(16).toUpperCase();

  function selectRelative(step: number) {
    const rows = profile.servos;
    const index = rows.findIndex(row => row.id === servo.id);
    onSelect(rows[(index + step + rows.length) % rows.length].id);
  }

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
        <nav aria-label="选择舵机">
          <button type="button" onClick={() => selectRelative(-1)}>上一路</button>
          <button type="button" onClick={() => selectRelative(1)}>下一路</button>
        </nav>
      </header>
      <div className="rh-calibration-body">
        <div className="rh-calibration-jog">
          <div className="rh-calibration-endpoint">
            <span>已应用 <b>B{applied.board} {address} CH{applied.ch}</b></span>
            <span>安全行程 <b>{applied.min}°–{applied.max}°</b></span>
          </div>
          <div className="rh-calibration-step" role="group" aria-label="逐度点动">
            {stepButton(-1)}
            <div className="rh-calibration-target" data-outside={outside}>
              <span>当前目标</span>
              <output aria-label="当前目标角度">{degrees === undefined ? "未知" : degrees + "°"}</output>
              <small>{connected ? (blocked ? "实体点动锁定" : "已确认指令") : "离线预览"}</small>
            </div>
            {stepButton(1)}
          </div>
          {!connected && <input type="range" aria-label="离线预览角度" min={min} max={max}
            value={Math.min(max, Math.max(min, degrees ?? applied.mid))}
            disabled={blocked} onChange={e => onJog(e.currentTarget.valueAsNumber)} />}
          <div className="rh-calibration-modes">
            <label>
              <input type="checkbox" checked={wide} disabled={busy} onChange={e => onWide(e.currentTarget.checked)} />
              扩程 0°–180°
            </label>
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
        <fieldset className="rh-calibration-fields" disabled={busy}>
          <legend>校准草稿</legend>
          <div>
            {calibrationFields.map(([key, label]) => (
              <div key={key} className="rh-calibration-field">
                <label>{label}°
                  <input type="number" aria-label={label + "角度"} min={0} max={180} step={1}
                    data-changed={servo[key] !== applied[key]}
                    value={Number.isFinite(servo[key]) ? servo[key] : ""}
                    onChange={e => onChange(servo.id, { [key]: e.currentTarget.valueAsNumber })} />
                </label>
                <button type="button" disabled={blocked || degrees === undefined}
                  title={degrees === undefined ? undefined : "以当前目标 " + degrees + "° 设为" + label}
                  onClick={() => { if (!blocked && degrees !== undefined) onChange(servo.id, { [key]: degrees }); }}>
                  设为{label}
                </button>
              </div>
            ))}
          </div>
        </fieldset>
        {(degrees === undefined || wide || outside || (isJaw && !linked) || (connected && routeChanged)) && (
          <div className="rh-calibration-notices" role="status">
            {connected && routeChanged && <p>请先应用接线更改再点动。</p>}
            {degrees === undefined && <p>{expansionWarning}。</p>}
            {outside && <p>当前目标超出已应用的安全行程。{!expanded && "请归位或启用扩程逐度返回。"}</p>}
            {wide && (expanded
              ? <p>扩程可超出安全行程，请观察连杆。{connected && "串口每 80 ms 最多 1°。"}</p>
              : <p>下颌联动保持双侧安全行程。</p>)}
            {isJaw && !linked && <p>单侧调试前请解除下颌机械联接。</p>}
          </div>
        )}
      </div>
    </aside>
  );
}
