import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Cable, Check, CircuitBoard, Download, Home, PlugZap, Radio, RefreshCw,
  RotateCcw, LockKeyhole, LockKeyholeOpen, ChevronDown, Terminal, Upload,
} from "lucide-react";
import type { Pose } from "../shared/model";
import { editCadAngle } from "../shared/modelCalibration";
import type { CalibrationStatus } from "../shared/bridge";
import {
  boardWarning, conflicts, defaultAngle, defaults, endpoint, frameInterlock, mappingChanged,
  onlineMask, profileConfirmed, profileWarning, validProfile,
  type BoardStatus, type Profile, type ProfileData, type ProfileStatus,
} from "../shared/hardware";
import {
  calibrationReference, motorDraftErrors, parseAddress, swapRoute, validateDraft,
  type CalibrationReference, type CalibrationTarget,
} from "./hardwareDraft";
import { patchServo, type ServoPatch, type ShaftInfo } from "./servoLayout";
import { calibrationJogger, calibrationStop, jogControl, positionStep } from "./servoCalibration";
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
  port, logs, save, notify, deviceHost, motionHost, beforeHome, onAddressEdit,
  sync, syncLocked, syncLockReason, onSync,
}: Props) {
  const base = review?.profile ?? profile;
  const [edits, setEdits] = useState<Profile | null>(null);
  const [addressText, setAddressText] = useState<string[] | null>(null);
  const [ports, setPorts] = useState<string[]>([]);
  const [device, setDevice] = useState(port);
  const [busy, setBusy] = useState(false);
  const [pingOK, setPingOK] = useState(false);
  const pingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [linked, setLinked] = useState(true);
  const inFlight = useRef(false);
  const [target, setTarget] = useState<{ id: string; key: CalibrationTarget } | null>(null);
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
  const referenceTarget = open && target?.id === focusServoId ? target.key : null;
  function chooseTarget(key: CalibrationTarget | null) {
    setTarget(key === null ? null : { id: focusServoId, key });
  }
  const reference = useMemo(() => referenceTarget ? calibrationReference(selected, referenceTarget) : undefined,
    [selected, referenceTarget]);
  const applied = profile.servos.find(s => s.id === focusServoId)!;
  const conflictIds = useMemo(() => new Set(conflicts(draft)), [draft]);
  const motorErrors = useMemo(() => motorDraftErrors(draft, profile, conflictIds), [draft, profile, conflictIds]);
  const { preview, invalid, blocked } = useMemo(() => validateDraft(draft, profile, !!port), [draft, profile, port]);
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
  const mismatch = endpoint(selected) !== endpoint(applied) ||
    selected.reverse !== applied.reverse || profile.addresses[applied.board] !== draft.addresses[selected.board];
  // Only Position gets the guarded one-degree, full electrical range.
  // Linked jaws, playback and Go Home remain on the applied calibration.
  const jogProfile = port ? profile : preview;
  const motor = jogProfile.servos.find(s => s.id === focusServoId)!;
  const control = jogControl(motor, {
    profile: jogProfile, port, confirmed, emergency, boardStatus, angles, pose, wide: true, jawLinked: linked,
    calibrationReady: calibration.mode === "ready",
    busy: busy || loading || !open || missingBoard || blocked || error, wiringChanged,
  });
  if (port && mismatch) control.degrees = undefined;
  const outside = control.degrees !== undefined &&
    (control.degrees < motor.min || control.degrees > motor.max);
  if (outside && !control.expanded && port) control.blocked = true;
  const jog = useMemo(() => calibrationJogger(lines => window.studio.send(lines)), []);

  useLayoutEffect(() => {
    onEditState({ dirty, busy, draft: open ? draft : null, preview: open ? preview : undefined, reference });
  }, [open, dirty, draft, preview, busy, reference, onEditState]);
  useLayoutEffect(() => {
    setLinked(true);
    setTarget(null);
  }, [port, emergency, boardStatus, profile, open, focusServoId, wiringChanged, calibration.mode]);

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
    setLinked(true);
    chooseTarget(null);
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
      chooseTarget(null);
      setLinked(true);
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

  function changeCadAngle(key: CalibrationTarget, degrees: number) {
    if (busy || loading) return;
    chooseTarget(key);
    setEdits(previous => editCadAngle(previous ?? base, focusServoId, key, degrees));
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
  async function calibrate(degrees: number, start: boolean) {
    if (!port || !open || !confirmed || blocked || error || wiringChanged || !control.calibrationOnly ||
        (start ? !control.canPosition : control.blocked)) return;
    const { id, board, ch, reverse } = applied;
    await window.studio.calibrate({
      id, board, ch, reverse, degrees, start, address: profile.addresses[board],
      revision: calibration.revision, singleJaw: !linked, expanded: control.expanded,
    });
    return degrees;
  }
  function stepPosition(delta: -1 | 1) {
    const next = positionStep(control, delta);
    if (next === undefined || inFlight.current || error || wiringChanged || mismatch) return;
    void run(async () => {
      if (control.calibrationOnly) return calibrate(next, false);
      if (await jog(profile, applied, next, control) !== next) return;
      // Keep controls busy through the full ACK guard. Never queue later taps.
      const until = performance.now() + (control.expanded ? 80 : 40);
      while (performance.now() < until)
        await new Promise(resolve => setTimeout(resolve, Math.ceil(until - performance.now())));
    });
  }
  const referenceShown = !!reference && reference === shownReference;
  function adoptPosition(target: CalibrationTarget) {
    if (!referenceShown || target !== referenceTarget || inFlight.current || error || wiringChanged || mismatch) return;
    const stop = calibrationStop(selected, target, control);
    if (stop.adopt !== undefined) change(focusServoId, { [stop.key]: stop.adopt });
  }
  const home = () => {
    if (canHome) void run(() => {
      chooseTarget(null);
      setLinked(true);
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
    emergency && !control.calibrationOnly ? "Locked" :
    control.jawWarning ? "Jaw link locked" : outside && !control.expanded ? "Out of range" : "";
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
  return (
    <>
      {deviceHost ? createPortal(connection, deviceHost) : deviceHost === undefined && connection}
      {motionHost ? createPortal(motion, motionHost) : motionHost === undefined && motion}
      {open && <>
        {!loading && (!confirmed || missingBoard) && <div className="hardware-warning" role="alert">
          {!confirmed && <>{review?.warnings.join(" ")} {profileWarning} </>}
          {missingBoard && boardWarning}
        </div>}

      <div className="servo-dock">
        <ServoInspector key={focusServoId + ":" + port + ":" + calibration.mode + ":" + linked}
          servo={selected} applied={applied} appliedAddress={profile.addresses[applied.board]}
          busy={busy || loading} control={control} linked={linked}
          onLinked={value => { chooseTarget(null); setLinked(value); }}
          onStep={stepPosition} onAdopt={adoptPosition} onPosition={degrees => void run(() => calibrate(degrees, true))}
          onCadAngle={changeCadAngle}
          referenceShown={referenceShown} referenceTarget={referenceTarget} onReferenceTarget={chooseTarget} />
      </div>

      <div className="hardware-panel">
        <MotorTable profile={draft} applied={profile} selectedId={focusServoId}
          busy={busy || loading} shaftInfo={shaftInfo} onSelect={onSelectServo} onChange={change}
          conflictIds={conflictIds} errors={motorErrors}
          jawMode={control.calibrationOnly ? "calibration" : linked ? "linked" : "single"}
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
