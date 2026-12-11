/// <reference types="vite/client" />
import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Cpu, Download, X } from "lucide-react";
import type { Project } from "../shared/model";
import { profileWarning, type Profile } from "../shared/hardware";
import EmergencyStop from "./EmergencyStop";
import {
  defaultArduinoOptions,
  encodeArduinoTimeline,
  generateRealtimeArduino,
  generateStandaloneArduino,
  hexAddress,
  realtimeMemory,
  type ArduinoExportOptions,
} from "../shared/arduinoExport";

type Props = {
  project: Project;
  profile: Profile;
  firmwareSource: string;
  soundtrackMs: number;
  allowed: boolean;
  onStop?: () => void;
  close(): void;
  notify(message: string): void;
};

export default function ExportDialog({
  project,
  profile,
  firmwareSource,
  soundtrackMs,
  allowed, onStop,
  close,
  notify,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [standalone, setStandalone] = useState(true);
  const [options, setOptions] = useState(defaultArduinoOptions);
  const [exportedAt] = useState(() => new Date().toISOString());
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const timeline = useMemo(
    () =>
      allowed && standalone &&
      encodeArduinoTimeline(project, profile, options.sampleMs, soundtrackMs),
    [allowed, project, profile, options.sampleMs, standalone, soundtrackMs],
  );
  const estimate = timeline ? timeline.estimate : null;
  const validDelay =
    options.startMode === "trigger" ||
    (Number.isInteger(options.startDelayMs) &&
      options.startDelayMs >= 0 &&
      options.startDelayMs <= 0xffffffff);
  const content = useMemo(() => {
    if (!allowed) return "";
    if (!timeline)
      return generateRealtimeArduino(
        project,
        profile,
        firmwareSource,
        exportedAt,
      );
    if (!timeline.estimate.fitsNano || !validDelay) return "";
    return generateStandaloneArduino(
      project,
      profile,
      options,
      exportedAt,
      timeline,
    );
  }, [allowed, timeline, project, profile, firmwareSource, options, exportedAt, validDelay]);
  // Realtime carries only the serial firmware. Reference measured by verify_export_compile.
  const flash = estimate?.estimatedFlashBytes ?? realtimeMemory.flash;
  const percent = (flash / 30720) * 100;
  const tone = percent > 95 ? "high" : percent >= 75 ? "medium" : "low";
  function update<K extends keyof ArduinoExportOptions>(
    key: K,
    value: ArduinoExportOptions[K],
  ) {
    setOptions((prev) => ({ ...prev, [key]: value }));
    setMessage("");
  }
  function selectMode(value: boolean) {
    setStandalone(value);
    setMessage("");
  }
  async function save() {
    if (!allowed || !content) { setMessage(profileWarning); return; }
    setSaving(true);
    try {
      const name = project.name + (standalone ? "" : "_realtime");
      const path = await window.studio.exportArduino(name, content);
      if (path) {
        close();
        notify("已导出至 " + path);
      }
    } catch (e) {
      setMessage(String(e));
    } finally {
      setSaving(false);
    }
  }
  async function copy() {
    if (!allowed || !content) { setMessage(profileWarning); return; }
    try {
      await navigator.clipboard.writeText(content);
      setMessage("代码已复制");
    } catch {
      setPreview(true);
      setMessage("请在预览区选择代码并复制。");
    }
  }
  return (
    <dialog
      className="arduino-export"
      ref={dialog}
      aria-labelledby="export-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="export-head">
        <span className="drawer-icon">
          <Cpu size={22} />
        </span>
        <h2 id="export-title">导出 Arduino 程序</h2>
        {onStop && <EmergencyStop onStop={onStop} />}
        <button aria-label="关闭导出窗口" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="export-body">
        {!allowed && <p className="export-warning" role="alert">{profileWarning}</p>}
        <div className="export-modes" role="group" aria-label="程序模式">
          <button aria-pressed={standalone} onClick={() => selectMode(true)}>
            脱机独立表演程序 (.ino)
          </button>
          <button aria-pressed={!standalone} onClick={() => selectMode(false)}>
            实时联机串口固件 (.ino)
          </button>
        </div>
        {standalone ? (
          <div className="export-options">
            <label>
              采样间隔
              <select
                value={options.sampleMs}
                onChange={(e) =>
                  update(
                    "sampleMs",
                    Number(e.target.value) as ArduinoExportOptions["sampleMs"],
                  )
                }
              >
                {[40, 50, 80, 100].map((ms) => (
                  <option key={ms} value={ms}>
                    {ms} ms
                  </option>
                ))}
              </select>
            </label>
            <label>
              启动方式
              <select
                value={options.startMode}
                onChange={(e) =>
                  update(
                    "startMode",
                    e.target.value as ArduinoExportOptions["startMode"],
                  )
                }
              >
                <option value="auto">上电自动播放</option>
                <option value="trigger">D2 按钮或串口 GO 触发</option>
              </select>
            </label>
            <label>
              上电延时（ms）
              <input
                type="number"
                min="0"
                max="4294967295"
                step="1"
                disabled={options.startMode !== "auto"}
                value={
                  Number.isNaN(options.startDelayMs) ? "" : options.startDelayMs
                }
                onChange={(e) =>
                  update("startDelayMs", e.currentTarget.valueAsNumber)
                }
              />
            </label>
            <label className="export-loop">
              <input
                type="checkbox"
                checked={options.loop}
                onChange={(e) => update("loop", e.target.checked)}
              />
              循环播放
            </label>
          </div>
        ) : (
          <p className="export-note">
            烧录后在 Studio 选择 Nano 串口并连接，即可实时控制舵机。
          </p>
        )}
        <section className="export-stats" aria-label="导出统计">
          <dl>
            <div>
              <dt>工程名</dt>
              <dd>{project.name}</dd>
            </div>
            <div>
              <dt>驱动板 B0 / B1</dt>
              <dd>{profile.addresses.map(hexAddress).join(" / ")}</dd>
            </div>
            {estimate && (
              <>
                <div>
                  <dt>演出总时长</dt>
                  <dd>{(estimate.totalMs / 1000).toFixed(3)} s</dd>
                </div>
                <div>
                  <dt>有效事件</dt>
                  <dd>
                    {estimate.channelWriteCount} 次写入 ·{" "}
                    {estimate.eventGroupCount} 组
                  </dd>
                </div>
              </>
            )}
          </dl>
          <div className="export-flash">
            <label htmlFor="export-flash">
              Nano Flash {standalone ? "估算" : "编译参考"}
            </label>
            <strong>{percent.toFixed(1)}%</strong>
            <progress
              id="export-flash"
              className={tone}
              value={Math.min(100, percent)}
              max={100}
            />
            <small>{flash.toLocaleString()} / 30,720 B</small>
            <small>
              静态 SRAM {estimate?.estimatedSramBytes ?? realtimeMemory.sram} / 2,048 B
            </small>
          </div>
        </section>
        {estimate?.warnings.map((w) => (
          <p key={w} className="export-warning">
            {w}
          </p>
        ))}
        {options.loop && estimate?.terminalStep && <p className="export-warning">
          末尾瞬间跳变后即将循环归位。建议在末尾至少保持 20 ms，让舵机收到一个完整的 PWM 周期。
        </p>}
        {standalone && !validDelay && (
          <p className="export-warning">请输入 0 至 4294967295 的整数毫秒。</p>
        )}
        <details
          open={preview}
          onToggle={(e) => setPreview(e.currentTarget.open)}
        >
          <summary>.ino 代码预览</summary>
          {preview && (
            <pre tabIndex={0}>{content || "请调整配置后预览程序。"}</pre>
          )}
        </details>
        <p className="export-note">
          文件保存在所选路径。Arduino IDE 打开时可按提示创建同名草图目录。
          {standalone && "脱机程序仅包含舵机动作。"}
        </p>
      </div>
      <footer className="export-actions">
        <span role="status">{message}</span>
        <button disabled={!content} onClick={copy}>
          <Copy size={15} />
          复制代码
        </button>
        <button className="accent" disabled={!content || saving} onClick={save}>
          <Download size={15} />
          导出 Arduino 程序 (.ino)
        </button>
      </footer>
    </dialog>
  );
}
