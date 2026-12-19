import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Cable, Check, CircuitBoard, Download, Home, Play, PlugZap, Radio, RefreshCw,
  RotateCcw, LockKeyhole, LockKeyholeOpen, ChevronDown, Square, Terminal, Upload,
} from "lucide-react";
import type { Pose } from "../shared/model";
import type { CalibrationStatus } from "../shared/bridge";
import {
  boardWarning, calibrationFields, conflicts, defaultAngle, defaults, frameInterlock, mappingChanged,
  onlineMask, profileConfirmed, profileWarning, validProfile,
  type BoardStatus, type Profile, type ProfileData, type ProfileStatus,
} from "../shared/hardware";
import {
  calibrationReference, motorDraftErrors, parseAddress, swapRoute, sweepReference, validateDraft,
  type CalibrationReference, type CalibrationTarget,
} from "./hardwareDraft";
import { calibrationPoseLabel } from "./servoCalibration";
import { patchServo, shortName, type ServoPatch, type ShaftInfo } from "./servoLayout";
import MotorTable from "./MotorTable";
import ServoInspector from "./ServoInspector";

export interface HardwareEditState {
  dirty: boolean;
  busy: boolean;
  draft: Profile | null;
  preview?: Profile;
  reference?: CalibrationReference;
}

interface Props {
  open: boolean;
  deviceHost?: HTMLDivElement | null;
  motionHost?: HTMLDivElement | null;
  previewHost?: HTMLDivElement | null;
  beforeHome?: () => void;
  onAddressEdit?: () => void;
  sync?: boolean;
  syncLocked?: boolean;
  syncLockReason?: string;
  onSync?: () => void;
  focusServoId: string;
  onSelectServo: (id: string) => void;
  onEditState: (state: HardwareEditState) => void;
  shownReference?: CalibrationReference;
  shaftInfo?: Record<string, ShaftInfo>;
  profile: Profile;
  pose: Pose;
  profileStatus: ProfileStatus;
  review: ProfileData | null;
  onReview: (review: ProfileData) => void;
  boardStatus: BoardStatus;
  calibration: CalibrationStatus;
  angles: Record<string, number>;
  emergency: boolean;
  port: string;
  logs: string[];
  save: (p: Profile) => Promise<void>;
  notify: (s: string) => void;
}

const hex = (address: number) => address.toString(16).toUpperCase().padStart(2, "0");

export default function Hardware({
  open, focusServoId, onSelectServo, onEditState, shownReference, shaftInfo, profile, pose,
  profileStatus, review, onReview, boardStatus, angles, emergency, calibration,
  port, logs, save, notify, deviceHost, motionHost, previewHost, beforeHome, onAddressEdit,
  sync, syncLocked, syncLockReason, onSync,
}: Props) {
  type PreviewMode =
    | { kind: "focus" | "pinned"; servoId: string; target: CalibrationTarget }
    | { kind: "sweep"; servoId: string };
  const base = review?.profile ?? profile;
  const [edits, setEdits] = useState<Profile | null>(null);
  const [addressText, setAddressText] = useState<string[] | null>(null);
  const [ports, setPorts] = useState<string[]>([]);
  const [device, setDevice] = useState(port);
  const [busy, setBusy] = useState(false);
  const [pingOK, setPingOK] = useState(false);
  const pingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inFlight = useRef(false);
  const [testTarget, setTestTarget] = useState<{ board: number; ch: number } | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode | null>(null);
  const [sweepFrame, setSweepFrame] = useState<CalibrationReference | undefined>(undefined);
  const [source, setSource] = useState("");
  const [beforeRoutes, setBeforeRoutes] = useState<Record<string, Profile>>({});
  const current = edits ?? base;
  const addr = addressText ?? current.addresses.map(hex);
  const draft = useMemo<Profile>(() => addressText ? {
    ...current, addresses: [parseAddress(addressText[0]), parseAddress(addressText[1])],
  } : current, [current, addressText]);
  const confirmed = profileConfirmed(profileStatus, !!review?.needsReview);
  const loading = profileStatus === "loading";
  const dirty = useMemo(() => draft !== base && JSON.stringify(draft) !== JSON.stringify(base), [draft, base]);
  const selected = draft.servos.find(s => s.id === focusServoId)!;
  const activeBoard = testTarget?.board ?? selected.board;
  const activeCh = testTarget?.ch ?? selected.ch;
  const activeRoute = activeBoard + ":" + activeCh;
  const mappedServos = useMemo(
    () => draft.servos.filter(s => s.board === activeBoard && s.ch === activeCh),
    [draft, activeBoard, activeCh],
  );
  const conflictIds = useMemo(() => new Set(conflicts(draft)), [draft]);
  const motorErrors = useMemo(() => motorDraftErrors(draft, profile, conflictIds), [draft, profile, conflictIds]);
  const { preview, invalid } = useMemo(() => validateDraft(draft, profile, !!port), [draft, profile, port]);
  const swaps = new Map<string, Profile>();
  for (const id of conflictIds) {
    const before = beforeRoutes[id];
    const next = before && swapRoute(before, draft, id);
    if (next) swaps.set(id, next);
  }
  const addressError = draft.addresses.some(a => !Number.isFinite(a))
    ? "Use hex addresses 0x08–0x77" : draft.addresses[0] === draft.addresses[1]
      ? "B0 and B1 need different I²C addresses" : "";
  const error = !!(addressError || invalid || motorErrors.size);
  const banner = addressError || (motorErrors.size === 0 ? invalid : "");
  const wiringChanged = mappingChanged(profile, draft);
  const online = onlineMask(boardStatus.boards);
  const missingBoard = !!port && online !== 3;
  const pendingAddress = draft.addresses.some((address, i) => address !== profile.addresses[i]);
  useLayoutEffect(() => {
    setPingOK(false);
    return () => clearTimeout(pingTimer.current);
  }, [open, port, pendingAddress]);
  async function ping() {
    clearTimeout(pingTimer.current);
    setPingOK(false);
    const boards = await window.studio.ping();
    if (!pendingAddress && onlineMask(boards) === 3) {
      setPingOK(true);
      pingTimer.current = setTimeout(() => setPingOK(false), 640);
    }
  }
  const canHome = !!port && !busy && confirmed && !missingBoard && !dirty && !error &&
    !["fault", "reconnect", "stopping"].includes(calibration.mode);
  const calibrationModeReady = !!port && emergency && calibration.mode === "ready" &&
    !missingBoard && !pendingAddress && confirmed;
  const homedModeReady = !!port && !emergency && !missingBoard && !pendingAddress && confirmed;
  const canDirectMove = open && !loading && !busy && (calibrationModeReady || homedModeReady);
  const currentDegrees = port ? angles[activeRoute] : undefined;
  const directNotice = !port ? "Connect Nano to test motors"
    : !confirmed ? "Review and apply the profile first"
    : pendingAddress ? "Apply board addresses first"
    : missingBoard ? "Board offline · run PING"
    : calibration.mode === "stopping" ? "Stopping…"
    : calibration.mode === "fault" || calibration.mode === "reconnect" ? "Reconnect Nano"
    : emergency && calibration.mode === "unsupported" ? "Update Nano firmware for direct test"
    : emergency && calibration.mode === "stopped" ? "Stopped · run PING to resume testing"
    : emergency && calibration.mode === "check" ? "Run PING to check boards"
    : emergency && calibration.mode !== "ready" ? "Motion locked"
    : "";

  const activePreview = open && previewMode?.servoId === focusServoId ? previewMode : null;
  const sweeping = activePreview?.kind === "sweep";
  useEffect(() => {
    if (!sweeping) {
      setSweepFrame(undefined);
      return;
    }
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      setSweepFrame(sweepReference(selected, now - started));
      frame = requestAnimationFrame(tick);
    };
    setSweepFrame(sweepReference(selected, 0));
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      setSweepFrame(undefined);
    };
  }, [sweeping, selected]);
  const reference = useMemo<CalibrationReference | undefined>(() => {
    if (!open || !activePreview) return undefined;
    if (activePreview.kind === "sweep") return sweepFrame ?? sweepReference(selected, 0);
    return calibrationReference(selected, activePreview.target);
  }, [open, activePreview, sweepFrame, selected]);
  const activePreviewTarget: CalibrationTarget | null = activePreview
    ? (activePreview.kind === "sweep" ? (reference?.target ?? null) : activePreview.target)
    : null;
  useEffect(() => {
    if (!open || !activePreview) return;
    function exitPreview(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setPreviewMode(null);
    }
    window.addEventListener("keydown", exitPreview);
    return () => window.removeEventListener("keydown", exitPreview);
  }, [open, activePreview]);
  function handlePreviewFocus(servoId: string, target: CalibrationTarget | null) {
    if (target !== null) {
      setPreviewMode({ kind: "focus", servoId, target });
    } else {
      setPreviewMode(previous =>
        previous?.kind === "focus" && previous.servoId === servoId ? null : previous,
      );
    }
  }

  useLayoutEffect(() => {
    onEditState({ dirty, busy, draft: open ? draft : null, preview: open ? preview : undefined, reference });
  }, [open, dirty, draft, preview, busy, reference, onEditState]);
  useLayoutEffect(() => {
    setTestTarget(null);
  }, [focusServoId, open]);

  async function run(operation: () => Promise<unknown>) {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try { await operation(); }
    catch (e) { notify(String(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  async function refresh() {
    const list = await window.studio.ports();
    setPorts(list);
    setDevice(previous => list.includes(previous) ? previous :
      list.find(path => /cu\.(usb|wch)|tty(USB|ACM)|^COM\d+$/i.test(path)) ?? "");
  }

  function replaceDraft(next: Profile | null, description = "") {
    setBeforeRoutes({});
    setEdits(next);
    setAddressText(null);
    setSource(description);
    setTestTarget(null);
    setPreviewMode(null);
  }

  useEffect(() => {
    if (open) void refresh().catch(e => notify(String(e)));
    else replaceDraft(null);
  }, [open]);

  function change(id: string, patch: ServoPatch) {
    if (busy || loading) return;
    onSelectServo(id);
    if ("board" in patch || "ch" in patch) {
      if (!conflictIds.has(id)) setBeforeRoutes(previous => ({ ...previous, [id]: draft }));
      setTestTarget(null);
    }
    setEdits(previous => {
      const p = previous ?? base;
      return { ...p, servos: p.servos.map(s => {
        if (s.id !== id) return s;
        const next = patchServo(s, patch);
        const original = base.servos.find(row => row.id === id)!;
        // Going back to all three saved stops must also restore a legacy
        // asymmetric knot instead of silently changing an otherwise clean row.
        if (next.min === original.min && next.max === original.max &&
            defaultAngle(next) === defaultAngle(original) && next.reverse === original.reverse)
          return { ...original, board: next.board, ch: next.ch, cadAngles: next.cadAngles };
        return next;
      }) };
    });
  }

  function swapChannel(id: string) {
    const next = swaps.get(id);
    if (!next || busy || loading || addressError) return;
    setEdits(next);
    setBeforeRoutes(previous => {
      const updated = { ...previous };
      delete updated[id];
      return updated;
    });
  }

  async function apply() {
    await save(validProfile(draft));
    replaceDraft(null);
    notify("Profile applied and saved");
  }

  // Never commit unrelated calibration, channel or direction edits from
  // the toolbar. A profile awaiting review still needs the full Apply flow.
  async function applyAddresses() {
    if (!confirmed || !pendingAddress || addressError) return;
    const { addresses } = draft;
    await save(validProfile({ ...profile, addresses }));
    setEdits(previous => previous && { ...previous, addresses });
    setAddressText(null);
    notify("Board addresses saved");
  }

  async function importProfile() {
    const next = await window.studio.profile("import");
    if (!next) return;
    if (next.needsReview) {
      replaceDraft(null);
      onReview(next);
    } else {
      replaceDraft(next.profile, "Imported");
      if (JSON.stringify(next.profile) === JSON.stringify(base)) notify("Profile already matches");
    }
  }

  const replaceable = () => !dirty || window.confirm("Replace unsaved hardware changes?");
  function moveDirect(degrees: number) {
    if (!canDirectMove) return;
    const operation = calibrationModeReady
      ? () => window.studio.calibrate({
          board: activeBoard,
          ch: activeCh,
          degrees,
          revision: calibration.revision,
          address: profile.addresses[activeBoard],
        })
      : () => window.studio.send(["J," + activeBoard + "," + activeCh + "," + degrees]);
    void operation().catch(e => notify(String(e)));
  }
  const home = () => {
    if (canHome) void run(() => {
      setPreviewMode(null);
      beforeHome?.();
      return window.studio.home(calibration.revision);
    });
  };

  const devices = useRef<HTMLDetailsElement>(null);
  const log = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function closeOutside(event: Event) {
      for (const node of [devices.current, log.current]) {
        if (node?.open && !node.contains(event.target as Node)) node.open = false;
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, []);
  function dismiss(event: React.KeyboardEvent<HTMLDetailsElement>) {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.preventDefault();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  }
  const lockReason = !confirmed ? "Review profile" : wiringChanged ? "Apply wiring first" :
    missingBoard ? "Board not ready" :
    calibration.mode === "stopping" ? "Stopping…" :
    calibration.mode === "fault" || calibration.mode === "reconnect" ? "Reconnect" :
    emergency && calibration.mode === "unsupported" ? "Update firmware" :
    emergency && calibration.mode === "stopped" ? "Stopped · PING to check" :
    emergency && calibration.mode === "check" ? "Run PING" :
    emergency && !calibrationModeReady ? "Locked" : "";
  const frameLock = port && !emergency ? frameInterlock(profile, angles) : "";
  const syncHint = open ? "Leave Hardware to sync" : pendingAddress
    ? "Apply or discard the board addresses first" : syncLockReason || frameLock || undefined;
  const available = port ? [port] : ports;
  const locked = !port || emergency;
  const connection = (
    <section className="connection" aria-label="Robot connection">
      <details ref={devices} className="devices" onKeyDown={dismiss}
        onToggle={e => {
          if (e.currentTarget.open && !port) void refresh().catch(e => notify(String(e)));
        }}>
        <summary data-pending={pendingAddress}
          title={pendingAddress ? "Unapplied board addresses" : "Port and board addresses"}>
          <span data-online={!!port} title={port || "Offline"} aria-label={port ? "Nano connected " + port : "Nano offline"}>
            <i className="dot" />Nano
          </span>
          {profile.addresses.map((a, i) => {
            const state = !port ? "Unchecked" : boardStatus.boards[i] ? "Online" : "Offline";
            const label = "B" + i + " · 0x" + hex(a) + " · " + state;
            return <span key={i} title={label} aria-label={label} data-online={!!port && boardStatus.boards[i]}
              data-missing={!!port && !boardStatus.boards[i]} data-ping-ok={!!port && !pendingAddress && pingOK}>
              <i className="dot" />B{i}
            </span>;
          })}
          <ChevronDown size={13} />
        </summary>
        <div className="connect-popover">
          <div className="hw-usb">
            <header>
              <Cable size={15} /><h2>Port</h2>
              <span>Arduino Nano · 115200</span>
            </header>
            <div className="hw-controls">
              <select aria-label="Port" value={port || device} title={port || device}
                disabled={busy || !!port} onChange={e => setDevice(e.target.value)}>
                {!port && <option value="">{available.length ? "Select port" : "No ports"}</option>}
                {available.map(name => <option key={name}>{name}</option>)}
              </select>
              <button aria-label="Refresh ports" title="Refresh ports" disabled={busy || !!port}
                onClick={() => void run(refresh)}><RefreshCw size={14} /></button>
              <button className={port ? "disconnect" : "accent"}
                disabled={busy || (!port && (!device || !confirmed || wiringChanged || error))}
                onClick={() => void run(async () => {
                  if (port) await window.studio.disconnect();
                  else await window.studio.connect(device);
                  if (devices.current) devices.current.open = false;
                })}>
                <PlugZap size={14} />{port ? "Disconnect" : "Connect"}
              </button>
            </div>
          </div>
          <div className="hw-boards">
            <header>
              <CircuitBoard size={15} /><h2>Board Addresses</h2>
              <span>PCA9685 · I²C</span>
            </header>
            <div className="hw-controls">
              {addr.map((value, i) => {
                const changed = draft.addresses[i] !== profile.addresses[i];
                const status = changed ? "Pending" : !port ? "Unchecked" : boardStatus.boards[i] ? "Online" : "Offline";
                return <label key={i} className="hw-address" data-board={i}
                  data-ping-ok={!!port && !missingBoard && !pendingAddress && pingOK}>
                  <b>B{i}</b>
                  <span>0x</span>
                  <input aria-label={"Board " + i + " address"} title={"Applied 0x" + hex(profile.addresses[i])}
                    value={value} disabled={busy || loading} spellCheck={false}
                    aria-invalid={!Number.isFinite(draft.addresses[i]) || draft.addresses[0] === draft.addresses[1]}
                    onFocus={e => e.target.select()}
                    onChange={e => {
                      const text = e.target.value.trim().replace(/^0x/i, "").toUpperCase();
                      if (sync) onAddressEdit?.();
                      setAddressText(addr.map((a, j) => i === j ? text : a));
                    }} />
                  <small data-online={!changed && !!port && boardStatus.boards[i]} data-pending={changed}>{status}</small>
                </label>;
              })}
            </div>
          </div>
          {addressError && <span className="hw-error" role="alert">{addressError}</span>}
          {addressText && draft.addresses.some((a, i) => a !== current.addresses[i]) &&
            <div className="address-actions">
              {!confirmed && <span>Review the hardware profile first.</span>}
              <button disabled={busy} title="Discard address edits"
                onClick={() => setAddressText(null)}>Discard</button>
              <button className="accent" title="Apply board addresses only"
                disabled={busy || !confirmed || !pendingAddress || !!addressError}
                onClick={() => void run(applyAddresses)}>Apply</button>
            </div>}
        </div>
      </details>
      {locked ? <button className="lock-state" data-state="locked" title={port ? lockReason || "Motion locked" : "Offline"}
        onClick={() => notify("Motion locked. Select Go Home to unlock.")}>
        <LockKeyhole size={13} />Locked
      </button> : <span className="lock-state" data-state="unlocked" title={lockReason || frameLock || undefined}>
        <LockKeyholeOpen size={13} />Unlocked
      </span>}
      <button className="ping" disabled={!port || busy} title="Check both boards at the applied addresses"
        onClick={() => void run(ping)}>
        <Radio size={14} />PING
      </button>
      <details className="logs" ref={log} onKeyDown={dismiss}>
        <summary><Terminal size={14} />Log</summary>
        <pre className="scroll" aria-label="Serial log" tabIndex={0}>{logs.slice(-80).reverse().join("\n") || "No messages"}</pre>
      </details>
    </section>
  );
  const motion = <>
    <button disabled={!canHome} className="go-home" onClick={home}
      title={!port ? "Connect Nano first" : dirty ? "Apply or discard hardware changes first" :
        !canHome && lockReason ? lockReason : "Move all motors to their saved home positions"}>
      <Home size={14} />Go Home
    </button>
    <label className="sync" title={syncHint}>
      <input type="checkbox" checked={!!sync && !open} disabled={open || busy || pendingAddress || !!frameLock || syncLocked}
        aria-description={syncLockReason || frameLock || undefined} onChange={onSync} />
      Sync to Robot
    </label>
  </>;
  const posePreview = open ? (
    <div className="rh-pose-preview" role="group" aria-label="3D pose preview">
      <span className="rh-pose-motor" title={shortName(selected)}>{shortName(selected)}</span>
      <div className="rh-pose-stops">
        {calibrationFields.map(([key, label]) => {
          const stopPose = calibrationPoseLabel(selected, key);
          const active = activePreviewTarget === key;
          const pinned = activePreview?.kind === "pinned" && activePreview.target === key;
          return (
            <button
              key={key}
              type="button"
              data-reference-target={key}
              data-active={active}
              aria-pressed={active}
              title={`Preview ${label} (${stopPose}) in 3D`}
              onClick={() => setPreviewMode(pinned ? null : { kind: "pinned", servoId: focusServoId, target: key })}
              onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); setPreviewMode(null); } }}
            >
              <b>{label}</b>
              <small>{stopPose}</small>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="rh-pose-play"
        data-reference-sweep={sweeping}
        aria-pressed={sweeping}
        aria-label={sweeping ? "Stop 3D sweep" : "Animate 3D travel"}
        title={sweeping ? "Stop 3D preview" : "Animate Min, Home and Max in 3D"}
        onClick={() => setPreviewMode(sweeping ? null : { kind: "sweep", servoId: focusServoId })}
        onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); setPreviewMode(null); } }}
      >
        {sweeping ? <Square size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
      </button>
    </div>
  ) : null;
  return (
    <>
      {deviceHost ? createPortal(connection, deviceHost) : deviceHost === undefined && connection}
      {motionHost ? createPortal(motion, motionHost) : motionHost === undefined && motion}
      {previewHost ? createPortal(posePreview, previewHost) : previewHost === undefined && posePreview}
      {open && <>
        {!loading && (!confirmed || missingBoard) && <div className="hardware-warning" role="alert">
          {!confirmed && <>{review?.warnings.join(" ")} {profileWarning} </>}
          {missingBoard && boardWarning}
        </div>}

      <div className="servo-dock">
        <ServoInspector
          board={activeBoard}
          ch={activeCh}
          addresses={profile.addresses}
          onTargetChange={(board, ch) => setTestTarget({ board, ch })}
          mappedServos={mappedServos}
          selectedServo={selected}
          onAssignToSelected={() => change(focusServoId, { board: activeBoard, ch: activeCh })}
          degrees={currentDegrees}
          connected={!!port}
          canMove={canDirectMove}
          busy={busy || loading}
          notice={directNotice || undefined}
          onMove={moveDirect}
        />
      </div>

      <div className="hardware-panel">
        <MotorTable profile={draft} applied={profile} selectedId={focusServoId}
          busy={busy || loading} shaftInfo={shaftInfo} onSelect={onSelectServo} onChange={change}
          conflictIds={conflictIds} errors={motorErrors}
          previewTarget={activePreviewTarget} onPreviewFocus={handlePreviewFocus}
          canSwap={id => !addressError && swaps.has(id)} onSwap={swapChannel} />
      </div>

      <footer className="hardware-footer">
        <div className="hw-files" role="group" aria-label="Profile">
          <b>Profile</b>
          <button disabled={busy || loading} title="Import profile" onClick={() => {
            if (replaceable()) void run(importProfile);
          }}><Upload size={14} />Import</button>
          <button disabled={busy || loading || error} title="Export draft as hardware_profile.json"
            onClick={() => void run(async () => {
              if (await window.studio.profile("export", validProfile(draft))) notify("Profile exported");
            })}><Download size={14} />Export</button>
          <button title="Load factory profile" disabled={busy || loading} onClick={() => {
            if (replaceable()) {
              replaceDraft(defaults(), "Factory settings");
              notify("Factory settings loaded. Review before applying.");
            }
          }}><RotateCcw size={14} />Factory Reset</button>
        </div>
        <span className="hw-draft-status" role="status" data-dirty={dirty}>
          {banner ? <span className="hw-error" role="alert" title={banner}>{banner}</span>
            : dirty ? (source ? source + " · " : "") + (wiringChanged ? "Wiring changes" : "Calibration changes")
            : !confirmed ? "Review profile" : null}
        </span>
        {dirty && <button disabled={busy} onClick={() => replaceDraft(null)}>Discard</button>}
        <button className="accent" title="Apply and save profile" disabled={busy || loading || error || (!dirty && confirmed)}
          onClick={() => void run(apply)}><Check size={15} />Apply</button>
      </footer>
      </>}
    </>
  );
}
