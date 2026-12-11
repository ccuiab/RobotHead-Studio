import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { angle, type Profile, type Servo } from "../shared/hardware";
import { servoSpecs } from "../shared/servoSpecs";
import {
  applyServoIdEdit,
  safeJog,
  shortName,
  type ServoPatch,
  type ShaftInfo,
} from "./servoLayout";

interface Props {
  profile: Profile;
  servo: Servo;
  info?: ShaftInfo;
  value: number;
  port: string;
  emergency: boolean;
  ready: boolean;
  online: boolean;
  onJog: (value: number) => void;
  onSaveProfile: (next: Profile) => Promise<void>;
  onOpenHardware: (id: string) => void;
  onConflict: (id: string | null) => void;
  close: () => void;
}

export default function ServoInspector({
  profile,
  servo,
  info,
  value,
  port,
  emergency,
  ready,
  online,
  onJog,
  onSaveProfile,
  onOpenHardware,
  onConflict,
  close,
}: Props) {
  const [patch, setPatch] = useState<ServoPatch>({});
  const [swap, setSwap] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const draft = { ...servo, ...patch };
  const result = useMemo(
    () => applyServoIdEdit(profile, servo.id, patch, swap),
    [profile, servo.id, patch, swap],
  );
  const conflictId = result.conflict?.id ?? null;
  useEffect(() => {
    onConflict(conflictId);
    return () => onConflict(null);
  }, [conflictId, onConflict]);

  function edit(fields: ServoPatch) {
    setPatch({ ...patch, ...fields });
    if ("board" in fields || "ch" in fields) setSwap(false);
    setMessage("");
  }
  async function save() {
    if (busy || !ready || !result.profile) return;
    setBusy(true);
    try {
      await onSaveProfile(result.profile);
      setPatch({});
      setSwap(false);
      setMessage("配置已保存");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function preview(target: number) {
    const step = safeJog(profile, servo, target);
    onJog(step.value);
    if (port && online && !emergency && ready) {
      try {
        await window.studio.send([step.command]);
      } catch (e) {
        setMessage(String(e));
      }
    }
  }

  const resolvedInfo = info ?? servoSpecs[servo.id];
  const jawMounted = /jaw|下颌/i.test(resolvedInfo?.parentFrame ?? "");
  const degrees = angle(servo, value);
  return (
    <aside className="servo-inspector" aria-label="电机配置">
      <header>
        <div>
          <code>{servo.id}</code>
          <h3>{shortName(servo)}</h3>
        </div>
        <button aria-label="关闭电机配置" onClick={close}>
          <X size={15} />
        </button>
      </header>
      <div className="shaft-spec">
        <b>{resolvedInfo?.modelType ?? "型号未标注"}</b>
        <span>CAD 轴 {resolvedInfo?.cadAxis ?? "未标注"}</span>
        {resolvedInfo?.parentFrame && (
          <span title={resolvedInfo.parentFrame}>
            {jawMounted
              ? "随下颌联动"
              : resolvedInfo.parentFrame === "eye_pitch_yoke"
                ? "随眼架俯仰"
                : "骨架"}
          </span>
        )}
      </div>
      <p className="shaft-note">
        {resolvedInfo?.mountNote ??
          (resolvedInfo
            ? "模型未标注机械限位说明"
            : "旧模型按机构枢轴估算位置，未提供安装与限位说明。")}
      </p>
      <fieldset disabled={busy || !ready}>
        <div className="servo-fields">
          <label>
            驱动板
            <select
              value={draft.board}
              onChange={(e) => edit({ board: +e.target.value })}
            >
              {profile.addresses.map((addr, b) => (
                <option key={b} value={b}>
                  B{b} 0x{addr.toString(16).toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <label>
            通道 ID
            <select
              value={draft.ch}
              onChange={(e) => edit({ ch: +e.target.value })}
            >
              {Array.from({ length: 16 }, (_, ch) => (
                <option key={ch} value={ch}>
                  CH{ch}
                </option>
              ))}
            </select>
          </label>
        </div>
        {result.error && (
          <div className="servo-error" role="alert">
            {result.error}
            {result.conflict && (
              <button onClick={() => setSwap(true)}>
                与{shortName(result.conflict)}互换通道
              </button>
            )}
          </div>
        )}
        {swap && result.profile && (
          <small>保存时同步交换两个电机的通道。</small>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={draft.reverse}
            onChange={(e) => edit({ reverse: e.target.checked })}
          />
          方向反转 · {draft.reverse ? "反向" : "正向"}
        </label>
        <div className="servo-range-title">
          电气校准行程{" "}
          <output>
            {Number.isFinite(draft.max - draft.min)
              ? draft.max - draft.min
              : "—"}
            °
          </output>
        </div>
        <div className="servo-fields">
          {(["min", "mid", "max"] as const).map((key) => (
            <label key={key}>
              {key}°
              <input
                type="number"
                min={0}
                max={180}
                value={Number.isFinite(draft[key]) ? draft[key] : ""}
                onChange={(e) => edit({ [key]: e.target.valueAsNumber })}
              />
            </label>
          ))}
        </div>
        <label className="servo-jog">
          <span>
            安全点动试转 <output>{degrees}°</output>
          </span>
          <input
            aria-label="安全点动试转"
            type="range"
            min={servo.min}
            max={servo.max}
            value={degrees}
            onChange={(e) => void preview(+e.target.value)}
          />
          <small>
            已应用 B{servo.board}·CH{servo.ch} · {servo.min}° – {servo.max}° ·{" "}
            {port && !online ? "驱动板离线，仅预览" : emergency && port
              ? "急停中，仅预览"
              : port
                ? "串口已连接"
                : "离线预览"}
          </small>
        </label>
        <button
          className="accent"
          disabled={!result.profile || !Object.keys(patch).length}
          onClick={() => void save()}
        >
          应用并保存
        </button>
      </fieldset>
      {message && <small role="status">{message}</small>}
      <button
        className="servo-hardware-link"
        disabled={busy}
        onClick={() => onOpenHardware(servo.id)}
      >
        打开硬件校准页
      </button>
    </aside>
  );
}
