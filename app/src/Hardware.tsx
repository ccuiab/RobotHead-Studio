import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  Cable, Check, CircuitBoard, Download, Home, PlugZap, Radio, RefreshCw,
  RotateCcw, SlidersHorizontal, Terminal, Upload, X,
} from "lucide-react";
import { groupIds, rest, trackOf, type Pose } from "../shared/model";
import {
  boardWarning, conflicts, defaults, endpoint, homeSequence, mappingChanged,
  onlineMask, profileConfirmed, profileWarning, validProfile,
  type BoardStatus, type Profile, type ProfileData, type ProfileStatus,
} from "../shared/hardware";
import { parseAddress, swapRoute } from "./hardwareDraft";
import { shortName, type ServoPatch, type ShaftInfo } from "./servoLayout";
import { calibrationJogger, jogControl } from "./servoCalibration";
import MotorTable from "./MotorTable";
import ServoInspector from "./ServoInspector";

export interface HardwareEditState {
  dirty: boolean;
  busy: boolean;
  draft: Profile | null;
}

interface Props {
  open: boolean;
  focusServoId: string;
  onSelectServo: (id: string) => void;
  onEditState: (state: HardwareEditState) => void;
  shaftInfo?: Record<string, ShaftInfo>;
  profile: Profile;
  pose: Pose;
  profileStatus: ProfileStatus;
  review: ProfileData | null;
  onReview: (review: ProfileData) => void;
  boardStatus: BoardStatus;
  angles: Record<string, number>;
  emergency: boolean;
  port: string;
  logs: string[];
  close: () => void;
  save: (p: Profile) => Promise<void>;
  notify: (s: string) => void;
  onPreview: (angles: Record<string, number>) => void;
}

const midpoint = Object.fromEntries(Object.keys(rest).map(k => [k, 0.5])) as Pose;
const hex = (address: number) => address.toString(16).toUpperCase().padStart(2, "0");

function validationError(draft: Profile) {
  try {
    validProfile(draft);
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

export default function Hardware({
  open, focusServoId, onSelectServo, onEditState, shaftInfo, profile, pose,
  profileStatus, review, onReview, boardStatus, angles, emergency,
  port, logs, close, save, notify, onPreview,
}: Props) {
  const base = review?.profile ?? profile;
  const [edits, setEdits] = useState<Profile | null>(null);
  const [addressText, setAddressText] = useState<string[] | null>(null);
  const [ports, setPorts] = useState<string[]>([]);
  const [device, setDevice] = useState(port);
  const [busy, setBusy] = useState(false);
  const [linked, setLinked] = useState(true);
  const [wide, setWide] = useState(false);
  const [source, setSource] = useState("");
  const [beforeRoute, setBeforeRoute] = useState<Profile | null>(null);
  const current = edits ?? base;
  const addr = addressText ?? current.addresses.map(hex);
  const draft = useMemo<Profile>(() => addressText ? {
    ...current, addresses: [parseAddress(addressText[0]), parseAddress(addressText[1])],
  } : current, [current, addressText]);
  const confirmed = profileConfirmed(profileStatus, !!review?.needsReview);
  const loading = profileStatus === "loading";
  const dirty = useMemo(() => draft !== base && JSON.stringify(draft) !== JSON.stringify(base), [draft, base]);
  const orderedDraft = useMemo(() => ({
    ...draft, servos: groupIds.flatMap(group => draft.servos.filter(s => trackOf(s.dof) === group)),
  }), [draft]);
  const selected = draft.servos.find(s => s.id === focusServoId)!;
  const applied = profile.servos.find(s => s.id === focusServoId)!;
  const bad = conflicts(draft);
  const collision = bad.includes(selected.id)
    ? draft.servos.find(s => s.id !== selected.id && endpoint(s) === endpoint(selected))
    : undefined;
  const swapped = collision && beforeRoute
    ? swapRoute(beforeRoute, draft, selected.id) : null;
  const addressError = draft.addresses.some(a => !Number.isFinite(a))
    ? "地址须为 0x08–0x77 之间的十六进制数" : draft.addresses[0] === draft.addresses[1]
      ? "B0 与 B1 的 I²C 地址不能相同" : "";
  const error = addressError || (collision
    ? "B" + selected.board + " CH" + selected.ch + " 同时分配给" + shortName(selected) + "和" + shortName(collision)
    : bad.length ? bad.length + " 路电机重复占用通道" : validationError(draft));
  const wiringChanged = mappingChanged(profile, draft);
  const online = onlineMask(boardStatus.boards);
  const missingBoard = !!port && !boardStatus.bench && online !== 3;
  const canHome = !!port && !busy && confirmed && !missingBoard && !dirty && !error;
  const offlineBoard = !!port && boardStatus.bench && !boardStatus.boards[applied.board];
  const mismatch = endpoint(selected) !== endpoint(applied) ||
    profile.addresses[applied.board] !== draft.addresses[selected.board];
  // The profile and its acknowledged endpoints stay together until application succeeds.
  // Draft limits must never move a stop while the operator is recording the other two points.
  const control = jogControl(applied, {
    port, confirmed, emergency, boardStatus, angles, pose, wide, jawLinked: linked,
    busy: busy || loading || !open || !!bad.length || !!addressError, wiringChanged,
  });
  if (port && mismatch) control.degrees = undefined;
  const outside = control.degrees !== undefined &&
    (control.degrees < applied.min || control.degrees > applied.max);
  if (outside && !control.expanded && port) control.blocked = true;
  const jog = useMemo(() => calibrationJogger(lines => window.studio.send(lines), onPreview), [onPreview]);

  useLayoutEffect(() => {
    onEditState({ dirty: open && dirty, busy, draft: open ? draft : null });
  }, [open, dirty, draft, busy, onEditState]);
  useLayoutEffect(() => {
    setWide(false);
    setLinked(true);
  }, [port, emergency, boardStatus, profile, open, focusServoId, wiringChanged]);

  async function run(operation: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    try { await operation(); }
    catch (e) { notify(String(e)); }
    finally { setBusy(false); }
  }

  async function refresh() {
    const list = await window.studio.ports();
    setPorts(list);
    setDevice(previous => list.includes(previous) ? previous :
      list.find(path => /cu\.(usb|wch)|tty(USB|ACM)|^COM\d+$/i.test(path)) ?? "");
  }

  function replaceDraft(next: Profile | null, description = "") {
    setBeforeRoute(null);
    setEdits(next);
    setAddressText(null);
    setSource(description);
    setLinked(true);
    setWide(false);
  }

  useEffect(() => {
    if (open) void refresh().catch(e => notify(String(e)));
    else replaceDraft(null);
  }, [open]);

  function change(id: string, patch: ServoPatch) {
    if (busy || loading) return;
    onSelectServo(id);
    if ("board" in patch || "ch" in patch) {
      if (!bad.includes(id)) setBeforeRoute(draft);
      setWide(false);
      setLinked(true);
    }
    setEdits(previous => {
      const p = previous ?? base;
      return { ...p, servos: p.servos.map(s => s.id === id ? { ...s, ...patch } : s) };
    });
  }

  async function apply() {
    await save(validProfile(draft));
    replaceDraft(null);
    notify(port && wiringChanged ? "已保存接线配置，请重新归位" : "接线档案已应用并保存");
  }

  async function importProfile() {
    const next = await window.studio.profile("import");
    if (!next) return;
    if (next.needsReview) {
      replaceDraft(null);
      onReview(next);
    } else {
      replaceDraft(next.profile, "已导入档案");
      if (JSON.stringify(next.profile) === JSON.stringify(base)) notify("导入的档案与当前配置相同");
    }
  }

  const replaceable = () => !dirty || window.confirm("替换尚未应用的硬件配置草稿？");
  function testAngle(target: number) {
    if (control.blocked) return;
    const output = () => jog(profile, applied, target, control);
    if (port) void run(output);
    else void output().catch(e => notify(String(e)));
  }
  const home = (target: Pose) => {
    if (canHome) void run(() => {
      setWide(false);
      setLinked(true);
      return window.studio.send(homeSequence(profile, target, boardStatus));
    });
  };

  if (!open) return null;
  const lockReason = !confirmed ? "请先核对档案" : wiringChanged ? "请先应用接线改动" :
    missingBoard ? "驱动板未就绪" : offlineBoard ? "所选板已离线" :
    emergency || control.degrees === undefined ? "请先归位" :
    outside && !control.expanded ? "已超出原行程，请开启扩程或归位" : "";
  const mode = !port ? "离线预览" : lockReason || "实体点动已就绪";
  const available = port ? [port] : ports;
  return (
    <>
      <section className="hardware-bar" aria-label="硬件配置">
        <div className="connection">
          <div className="hw-usb">
            <header>
              <Cable size={15} /><h2>USB 串口</h2>
              <span>Arduino Nano · 115200</span>
              <b data-online={!!port}><i className="dot" />{port ? "已连接" : "未连接"}</b>
            </header>
            <div className="hw-controls">
              <select aria-label="串口" value={port || device} title={port || device}
                disabled={busy || !!port} onChange={e => setDevice(e.target.value)}>
                {!port && <option value="">{available.length ? "请选择 Arduino 串口" : "未发现串口"}</option>}
                {available.map(name => <option key={name}>{name}</option>)}
              </select>
              <button aria-label="刷新串口" title="刷新串口" disabled={busy || !!port}
                onClick={() => void run(refresh)}><RefreshCw size={14} /></button>
              <button className={port ? "disconnect" : "accent"}
                disabled={busy || (!port && (!device || !confirmed || wiringChanged || !!error))}
                onClick={() => void run(() => port ? window.studio.disconnect() : window.studio.connect(device))}>
                <PlugZap size={14} />{port ? "断开连接" : "连接串口"}
              </button>
            </div>
          </div>
          <div className="hw-boards">
            <header>
              <CircuitBoard size={15} /><h2>驱动板地址</h2>
              <span>PCA9685 · I²C</span>
            </header>
            <div className="hw-controls">
              {addr.map((value, i) => {
                const changed = draft.addresses[i] !== profile.addresses[i];
                const status = changed ? "待应用" : !port ? "未检测" : boardStatus.boards[i] ? "在线" : "离线";
                return <label key={i} className="hw-address" data-board={i}>
                  <b>B{i}</b>
                  <span>0x</span>
                  <input aria-label={"板 " + i + " 地址"} title={"已应用地址 0x" + hex(profile.addresses[i])}
                    value={value} disabled={busy || loading} spellCheck={false}
                    aria-invalid={!Number.isFinite(draft.addresses[i]) || draft.addresses[0] === draft.addresses[1]}
                    onFocus={e => e.target.select()}
                    onChange={e => {
                      const text = e.target.value.trim().replace(/^0x/i, "").toUpperCase();
                      setAddressText(addr.map((a, j) => i === j ? text : a));
                    }} />
                  <small data-online={status === "在线"} data-pending={changed}>{status}</small>
                </label>;
              })}
            </div>
          </div>
          <div className="hw-output">
            <header>
              <SlidersHorizontal size={15} /><h2>实体控制</h2>
              <strong data-state={!port ? "idle" : lockReason ? "locked" : "ready"}>{mode}</strong>
              <details className="logs" onBlur={e => {
                if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
              }} onKeyDown={e => {
                if (e.key === "Escape") { e.preventDefault(); e.currentTarget.open = false; }
              }}>
                <summary><Terminal size={14} />串口日志</summary>
                <pre className="scroll" tabIndex={0}>{logs.slice(-80).reverse().join("\n") || "暂无收发记录"}</pre>
              </details>
            </header>
            <div className="hw-controls">
              <button disabled={!port || busy} title="检查已应用地址的板卡状态"
                onClick={() => void run(() => window.studio.send(["PING"]))}>
                <Radio size={14} />PING
              </button>
              <button disabled={!canHome} onClick={() => home(rest)} title="按已应用配置睁眼、闭嘴并解锁点动">
                <Home size={14} />回自然姿态
              </button>
              <button disabled={!canHome} onClick={() => home(midpoint)} title="将所有已接入的舵机移到标定的默认位">
                50% 中位<span>（装舵臂）</span>
              </button>
              <label className="hw-bench" title="仅在另一块驱动板已断电或断开时启用">
                <input type="checkbox" checked={boardStatus.bench}
                  disabled={!port || busy || wiringChanged || (online !== 1 && online !== 2)}
                  onChange={e => {
                    const enabled = e.target.checked;
                    if (enabled && !window.confirm("请确认另一块驱动板已断电或断开。启用单板调试后需要重新归位。")) return;
                    void run(() => window.studio.setBench(enabled));
                  }} />
                单板调试
              </label>
            </div>
          </div>
        </div>
        {(!confirmed || missingBoard) && <div className="hardware-warning" role="alert">
          {loading ? "正在读取接线档案" : !confirmed && <>{review?.warnings.join(" ")} {profileWarning} </>}
          {missingBoard && boardWarning}
        </div>}
      </section>

      <div className="servo-dock">
        <ServoInspector profile={orderedDraft} servo={selected} applied={applied} appliedAddress={profile.addresses[applied.board]}
          busy={busy || loading} control={control} wide={wide} linked={linked}
          onWide={setWide} onLinked={value => { setLinked(value); setWide(false); }}
          onSelect={onSelectServo} onChange={change} onJog={testAngle} />
      </div>

      <div className="hardware-panel">
        {error && <div className="hw-error" role="alert">
          <span>{error}</span>
          {swapped && !addressError && <button disabled={busy} onClick={() => {
            setEdits(swapped);
            setBeforeRoute(null);
          }}>互换通道</button>}
          {!collision && !!bad.length && <button onClick={() => onSelectServo(bad[0])}>定位冲突</button>}
        </div>}
        <MotorTable profile={draft} applied={profile} selectedId={focusServoId}
          busy={busy || loading} shaftInfo={shaftInfo} onSelect={onSelectServo} onChange={change} />
      </div>

      <footer className="hardware-footer">
        <div className="hw-files" role="group" aria-label="接线档案">
          <b>接线档案</b>
          <button disabled={busy || loading} title="导入接线档案" onClick={() => {
            if (replaceable()) void run(importProfile);
          }}><Upload size={14} />导入</button>
          <button disabled={busy || loading || !!error} title="导出当前草稿为 hardware_profile.json"
            onClick={() => void run(async () => {
              if (await window.studio.profile("export", validProfile(draft))) notify("已导出接线档案");
            })}><Download size={14} />导出</button>
          <button title="恢复出厂默认 v2 档案" disabled={busy || loading} onClick={() => {
            if (replaceable()) {
              replaceDraft(defaults(), "已载入出厂参考值");
              notify("已载入出厂参考值，核对后应用配置");
            }
          }}><RotateCcw size={14} />恢复出厂</button>
        </div>
        <span className="hw-draft-status" role="status" data-dirty={dirty}>
          {dirty ? (source ? source + " · " : "") + (wiringChanged ? "接线更改待应用" : "校准更改待应用")
            : !confirmed ? "档案待核对" : "角度为指令值，无位置反馈"}
        </span>
        {dirty && <button disabled={busy} onClick={() => replaceDraft(null)}>放弃更改</button>}
        <button className="hw-close" disabled={busy} onClick={close}><X size={14} />关闭</button>
        <button className="accent" title="应用并保存接线档案" disabled={busy || loading || !!error || (!dirty && confirmed)}
          onClick={() => void run(apply)}><Check size={15} />应用配置</button>
      </footer>
    </>
  );
}
