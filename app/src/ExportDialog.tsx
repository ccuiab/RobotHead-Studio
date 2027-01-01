/// <reference types="vite/client" />
import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Cpu, Download, X } from "lucide-react";
import type { Motion } from "../core/motion";
import { profileWarning, type Profile } from "../core/hardware";
import EmergencyStop from "./EmergencyStop";
import {
  defaultArduinoOptions,
  encodeArduinoTimeline,
  generateRealtimeArduino,
  generateStandaloneArduino,
  hexAddress,
  realtimeMemory,
  type ArduinoExportOptions,
} from "../core/arduinoExport";

type Props = {
  motion: Motion;
  profile: Profile;
  firmwareSource: string;
  soundtrackMs: number;
  allowed: boolean;
  onStop?: () => void;
  close(): void;
  notify(message: string): void;
};

export default function ExportDialog({
  motion,
  profile,
  firmwareSource,
  soundtrackMs,
  allowed, onStop,
  close,
  notify,
}: Props) {
  const { project } = motion;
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
      encodeArduinoTimeline(motion, profile, options.sampleMs, soundtrackMs),
    [allowed, motion, profile, options.sampleMs, standalone, soundtrackMs],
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
        notify("Saved to " + path);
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
      setMessage("Copied");
    } catch {
      setPreview(true);
      setMessage("Select and copy the preview.");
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
        <h2 id="export-title">Export Arduino Sketch</h2>
        {onStop && <EmergencyStop onStop={onStop} />}
        <button aria-label="Close" title="Close" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="export-body">
        {!allowed && <p className="export-warning" role="alert">{profileWarning}</p>}
        <div className="export-modes" role="group" aria-label="Sketch type">
          <button aria-pressed={standalone} onClick={() => selectMode(true)}>
            Standalone Firmware
          </button>
          <button aria-pressed={!standalone} onClick={() => selectMode(false)}>
            Live Firmware
          </button>
        </div>
        {standalone ? (
          <div className="export-options">
            <label>
              Sample interval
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
              Start
              <select
                value={options.startMode}
                onChange={(e) =>
                  update(
                    "startMode",
                    e.target.value as ArduinoExportOptions["startMode"],
                  )
                }
              >
                <option value="auto">Power on</option>
                <option value="trigger">D2 button or GO</option>
              </select>
            </label>
            <label>
              Delay (ms)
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
              Loop
            </label>
          </div>
        ) : (
          <p className="export-note">
            After upload, close Serial Monitor and select Nano → Connect.
          </p>
        )}
        <section className="export-stats" aria-label="Sketch details">
          <dl>
            <div>
              <dt>Project</dt>
              <dd>{project.name}</dd>
            </div>
            <div>
              <dt>Boards B0 / B1</dt>
              <dd>{profile.addresses.map(hexAddress).join(" / ")}</dd>
            </div>
            {estimate && (
              <>
                <div>
                  <dt>Total</dt>
                  <dd>{(estimate.totalMs / 1000).toFixed(3)} s</dd>
                </div>
                <div>
                  <dt>Events</dt>
                  <dd>
                    {estimate.channelWriteCount} writes ·{" "}
                    {estimate.eventGroupCount} groups
                  </dd>
                </div>
              </>
            )}
          </dl>
          <div className="export-flash">
            <label htmlFor="export-flash">
              Nano flash {standalone ? "(estimated)" : "(compiled)"}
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
              Static SRAM {estimate?.estimatedSramBytes ?? realtimeMemory.sram} / 2,048 B
            </small>
          </div>
        </section>
        {estimate?.warnings.map((w) => (
          <p key={w} className="export-warning">
            {w}
          </p>
        ))}
        {standalone && !validDelay && (
          <p className="export-warning">Use a whole-number delay from 0 to 4294967295 ms.</p>
        )}
        <details
          open={preview}
          onToggle={(e) => setPreview(e.currentTarget.open)}
        >
          <summary>Preview .ino</summary>
          {preview && (
            <pre tabIndex={0}>{content || "Check settings to preview."}</pre>
          )}
        </details>
        {standalone && <p className="export-note">Motion only. Motors go Home on power-up.</p>}
      </div>
      <footer className="export-actions">
        <span role="status">{message}</span>
        <button disabled={!content} onClick={copy}>
          <Copy size={15} />
          Copy Code
        </button>
        <button className="accent" disabled={!content || saving} onClick={save}>
          <Download size={15} />
          Export .ino
        </button>
      </footer>
    </dialog>
  );
}
