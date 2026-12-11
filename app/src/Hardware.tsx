import { useEffect, useRef, useState } from "react";
import {
  Cable,
  SlidersHorizontal,
  FolderOpen,
  X,
  RefreshCw,
  Radio,
  Home,
  Download,
  Upload,
  Check,
  PlugZap,
} from "lucide-react";
import { groups, groupIds, groupNames, rest, type Pose } from "../shared/model";
import {
  defaults,
  angle,
  normalized,
  jog,
  homeSequence, boardWarning, onlineMask, endpoint, expansionWarning, expansionAngle,
  profileConfirmed, profileWarning, type ProfileData, type BoardStatus, type ProfileStatus,
  servoAngleClamped,
  conflicts,
  servoName,
  validProfile,
  type Servo,
  type Profile,
} from "../shared/hardware";
import { nodeForDof } from "./Viewport";
import type { ShaftInfo } from "./servoLayout";
import EmergencyStop from "./EmergencyStop";
interface Props {
  focusServoId?: string | null;
  shaftInfo?: Record<string, ShaftInfo>;
  onOverLimits?: (ids: string[]) => void;
  profile: Profile;
  pose: Pose;
  profileStatus: ProfileStatus;
  review: ProfileData | null;
  onReview: (review: ProfileData) => void;
  boardStatus: BoardStatus;
  lastAngles: Record<string, number>;
  emergency?: boolean;
  port: string;
  logs: string[];
  tab: number;
  close: () => void;
  save: (p: Profile) => Promise<void>;
  notify: (s: string) => void;
  onPose: (p: Pose, node: string) => void;
  onStop: () => void;
}
export default function Hardware({
  focusServoId, shaftInfo, onOverLimits,
  profile, pose,
  profileStatus, review, onReview, boardStatus, lastAngles,
  emergency = false,
  port,
  logs,
  tab,
  close,
  save,
  notify,
  onPose,
  onStop,
}: Props) {
  const [page, setPage] = useState(tab),
    [p, setP] = useState<Profile>(() => structuredClone(review?.profile ?? profile)),
    [ports, setPorts] = useState<string[]>([]),
    [device, setDevice] = useState(port);
  const [busy, setBusy] = useState(false),
    [linked, setLinked] = useState(true),
    [wide, setWide] = useState(false),
    [test, setTest] = useState<Record<string, number>>({});
  const [addr, setAddr] = useState(p.addresses.map((a) => a.toString(16))),
    bad = conflicts(p);
  const edited = useRef(false);
  const currentPose = useRef(pose);
  currentPose.current = pose;
  const open = useRef(false);
  const focusRow = useRef<HTMLDivElement>(null);
  const confirmed = profileConfirmed(profileStatus, !!review?.needsReview);
  const online = onlineMask(boardStatus.boards);
  const missingBoard = !!port && !boardStatus.bench && online !== 3;
  useEffect(() => {
    if (focusServoId && page === 1) focusRow.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [page, focusServoId]);
  useEffect(() => {
    onOverLimits?.(profile.servos.filter(s => {
      const a = port ? lastAngles[endpoint(s)] : test[s.id];
      return a < s.min || a > s.max;
    }).map(s => s.id));
  }, [profile, port, lastAngles, test, onOverLimits]);
  const lastStep = useRef(-Infinity);
  const stepping = useRef(false);
  const live = (id: string) => profile.servos.find((row) => row.id === id)!;
  const physical = (s: Servo) => (port ? lastAngles[endpoint(s)] : test[s.id]) ?? angle(s, rest[s.dof]);
  const wiringChanged =
    addr.some(
      (a, i) =>
        !/^(0x)?[a-f\d]{1,2}$/i.test(a) ||
        parseInt(a, 16) !== profile.addresses[i],
    ) ||
    p.servos.some(
      (s) => s.board !== live(s.id).board || s.ch !== live(s.id).ch,
    );
  const wiringNotice = "接线草稿有未应用改动，请先点应用配置（或恢复草稿）";
  const safe = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      notify(String(e));
    }
  };
  async function refresh() {
    const list = await window.studio.ports();
    setPorts(list);
    setDevice((v) => (list.includes(v) ? v : (list[0] ?? "")));
  }
  useEffect(() => {
    open.current = true;
    void safe(refresh);
    return () => { open.current = false; };
  }, []);
  useEffect(() => setPage(tab), [tab]);
  useEffect(() => {
    if (review) replace(review.profile);
    else if (!edited.current) replace(profile, false);
    setTest({});
    setWide(false);
  }, [profile, review]);
  useEffect(() => {
    setWide(false);
    setTest({});
  }, [port, emergency]);
  function dismiss() {
    open.current = false;
    close();
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [close]);
  function draft() {
    return validProfile({
      ...p,
      addresses: addr.map((a) =>
        /^(0x)?[a-f\d]{1,2}$/i.test(a) ? parseInt(a, 16) : NaN,
      ),
    });
  }
  function replace(next: Profile, dirty = true) {
    edited.current = dirty;
    setP(next);
    setAddr(next.addresses.map((a) => a.toString(16)));
  }
  function change(id: string, patch: Partial<Servo>) {
    if (busy) return;
    edited.current = true;
    setP({
      ...p,
      servos: p.servos.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  }
  async function apply(next = draft()) {
    setBusy(true);
    try {
      await save(next);
      replace(next, false);
      notify("接线档案已应用");
    } finally {
      setBusy(false);
    }
  }
  async function connect() {
    setBusy(true);
    try {
      if (port) await window.studio.disconnect();
      else if (profileStatus === "ready")
        await window.studio.connect(device);
    } finally {
      setBusy(false);
    }
  }
  async function home(pose: Pose) {
    if (!confirmed) throw Error(profileWarning);
    if (wiringChanged) throw Error(wiringNotice);
    setBusy(true);
    setWide(false);
    try {
      await window.studio.send(homeSequence(profile, pose, boardStatus));
      if (open.current) onPose(pose, "");
    } finally {
      setBusy(false);
    }
  }
  async function testAngle(s: Servo, target: number) {
    if (wiringChanged) throw Error(wiringNotice);
    if (port && !confirmed) throw Error(profileWarning);
    if (port && (missingBoard || !boardStatus.boards[s.board])) throw Error(boardWarning);
    const paired = linked && s.dof === "jaw_open";
    const allowWide = wide && !paired;
    let a = servoAngleClamped(s, target, allowWide);
    if (allowWide && port) {
      const now = performance.now();
      if (stepping.current || now - lastStep.current < 80) return;
      a = expansionAngle(lastAngles[endpoint(s)], a);
      lastStep.current = now;
    }
    const v = normalized(s, a);
    const rows = paired
      ? profile.servos.filter((m) => m.dof === "jaw_open")
      : [s];
    const angles = Object.fromEntries(
      rows.map((m) => [m.id, m.id === s.id ? a : angle(m, v)]),
    );
    if (port) {
      if (allowWide) stepping.current = true;
      try {
        await window.studio.send(paired
          ? ["F," + s.board + ":" + rows.map(m => m.ch + "=" + angles[m.id]).join(",")]
          : [jog(s, a)]);
      } finally { if (allowWide) stepping.current = false; }
    } else setTest((prev) => ({ ...prev, ...angles }));
    currentPose.current = { ...currentPose.current, [s.dof]: v };
    if (open.current) onPose(currentPose.current, nodeForDof(s.dof));
  }
  const tabs = [
    ["串口与驱动板", Cable],
    ["电机通道与校准", SlidersHorizontal],
    ["接线档案", FolderOpen],
  ] as const;
  return (
    <div className="scrim">
      <section
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="硬件配置"
      >
        <header className="drawer-head">
          <span className="drawer-icon">
            <SlidersHorizontal size={21} />
          </span>
          <div>
            <h2>硬件配置</h2>
            <small>Arduino Nano · 双 PCA9685</small>
          </div>
          {port && <EmergencyStop onStop={onStop} />}
          <button title="关闭" onClick={dismiss}>
            <X size={18} />
          </button>
        </header>
        <nav className="drawer-tabs">
          {tabs.map(([name, Icon], i) => (
            <button
              className={page === i ? "active" : ""}
              key={name}
              onClick={() => setPage(i)}
            >
              <Icon size={15} />
              {name}
            </button>
          ))}
        </nav>
        {(!confirmed || missingBoard) && <div className="hardware-warning" role="alert">
          {review?.warnings.join(" ")} {!confirmed && profileWarning} {missingBoard && boardWarning}
        </div>}
        <div className="drawer-content scroll">
          {page === 0 && (
            <>
              <h3>USB 串口</h3>
              <div className="connection">
                <select
                  aria-label="串口"
                  value={device}
                  onChange={(e) => setDevice(e.target.value)}
                  disabled={!!port}
                >
                  {!ports.length && <option value="">未发现串口</option>}
                  {ports.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <button onClick={() => void safe(refresh)}>
                  <RefreshCw size={14} />
                  刷新
                </button>
                <button
                  className="accent"
                  disabled={
                    busy || (!port && (!device || profileStatus !== "ready"))
                  }
                  onClick={() => void safe(connect)}
                >
                  <PlugZap size={14} />
                  {port ? "断开连接" : "连接串口"}
                </button>
              </div>
              <p className="muted">
                {port ? "已连接 " + port : "未连接"} · 115200 baud
                {profileStatus === "loading" && " · 正在加载接线档案"}
                {profileStatus === "error" &&
                  " · 档案加载失败，请检查并应用配置"}
                {port && emergency && " · 急停锁定，请归位后恢复"}
              </p>
              <h3>驱动板地址</h3>
              <p className="muted">Nano A4 接 SDA、A5 接 SCL。逻辑 VCC 接 5V，舵机 V+ 接独立 5–6V 大电流电源，Nano、两块板和电源必须共 GND。
                接入 V+ 前断电核对 A0 跳线（出厂 B0 = 0x40，B1 = 0x41）。先取下舵臂，将舵机归到 50% 中位，再装舵臂并检查机械限位。</p>
              {port && <p>B0 {boardStatus.boards[0] ? "在线" : "离线"} · B1 {boardStatus.boards[1] ? "在线" : "离线"}</p>}
              <label className="wide-mode">
                <input type="checkbox" checked={boardStatus.bench}
                  disabled={!port || busy || (online !== 1 && online !== 2)}
                  onChange={e => { const checked = e.target.checked; void safe(async () => {
                    setBusy(true);
                    try { await window.studio.setBench(checked); } finally { setBusy(false); }
                  }); }} />
                单板调试模式（确认仅接入 1 块驱动板，另一块已断电/断开）
              </label>
              <div className="addr-row">
                {addr.map((v, i) => (
                  <label key={i}>
                    板 {i} <span>0x</span>
                    <input
                      aria-label={"板 " + i + " 地址"}
                      value={v}
                      disabled={busy}
                      onChange={(e) => {
                        edited.current = true;
                        setAddr(
                          addr.map((a, j) => (i === j ? e.target.value : a)),
                        );
                      }}
                    />
                  </label>
                ))}
              </div>
              <h3>实体控制</h3>
              <div className="connection">
                <button
                  disabled={!port}
                  onClick={() => void safe(() => window.studio.send(["PING"]))}
                >
                  <Radio size={14} />
                  PING
                </button>
                <button
                  disabled={!port || busy || !confirmed || missingBoard || wiringChanged}
                  onClick={() => void safe(() => home(rest))}
                >
                  <Home size={14} />
                  回自然姿态（归位）
                </button>
                <button
                  disabled={!port || busy || !confirmed || missingBoard || wiringChanged}
                  onClick={() =>
                    void safe(() =>
                      home(
                        Object.fromEntries(
                          Object.keys(rest).map((d) => [d, 0.5]),
                        ) as Pose,
                      ),
                    )
                  }
                >
                  舵机 50% 中位（装舵臂）
                </button>
              </div>
              <details className="logs">
                <summary>串口收发日志（{logs.length}）</summary>
                <pre>
                  {logs.slice(-80).reverse().join("\n") || "暂无收发记录"}
                </pre>
              </details>
            </>
          )}
          {page === 1 && (
            <>
              <p className="cal-status">
                <i className={"dot " + (port ? "green" : "")} />
                {port ? (emergency ? "已锁定 · " : "实时点动 · ") + port : "离线预览"}
                <span>角度单位 °</span>
              </p>
              <label className="wide-mode">
                <input
                  type="checkbox"
                  checked={wide}
                  onChange={(e) => setWide(e.target.checked)}
                />
                扩程标定模式（0°–180°）
              </label>
              {(!port || profile.servos.some(s => boardStatus.boards[s.board] && lastAngles[endpoint(s)] === undefined)) &&
                <p className="cal-warning">{expansionWarning}</p>}
              {wide && (
                <p className="cal-warning" role="status">
                  扩程会超出已应用的安全行程。请观察连杆，拖动或用方向键逐度寻位，每
                  80 ms 最多 1°。
                  下颌联动保持双侧安全行程，单侧扩程请先解除机械联接，再选单独调试。
                </p>
              )}
              {wiringChanged && (
                <p className="cal-warning">
                  {wiringNotice}
                  <button
                    disabled={busy}
                    onClick={() => replace(review?.profile ?? profile, !!review)}
                  >
                    恢复草稿
                  </button>
                </p>
              )}
              {groupIds.map((g) => (
                <section className="motor-group" key={g}>
                  <header>
                    <b>{groupNames[g]}</b>
                    {g === "jaw" && (
                      <select
                        aria-label="下颌调试模式"
                        value={linked ? "linked" : "single"}
                        onChange={(e) => setLinked(e.target.value === "linked")}
                      >
                        <option value="single">单独调试</option>
                        <option value="linked">JL + JR 联动测试</option>
                      </select>
                    )}
                  </header>
                  <div className="motor-table-scroll">
                    <div className="map-head">
                      <span>实体电机</span>
                      <span>板</span>
                      <span>通道</span>
                      <span>反向</span>
                      <span>最小</span>
                      <span>中位</span>
                      <span>最大</span>
                      <span>点动与标定</span>
                    </div>
                    {p.servos
                      .filter((s) =>
                        (groups[g] as readonly string[]).includes(s.dof),
                      )
                      .map((s) => {
                        const applied = live(s.id);
                        const a = physical(applied);
                        const expanded =
                          wide && !(linked && s.dof === "jaw_open");
                        const known = !!port && lastAngles[endpoint(applied)] !== undefined;
                        const offline = !!port && !boardStatus.boards[applied.board];
                        const blocked = busy || !confirmed || wiringChanged || (!!port && (emergency || missingBoard || offline));
                        return (
                          <div
                            key={s.id}
                            ref={focusServoId === s.id ? focusRow : undefined}
                            data-focused={focusServoId === s.id}
                            className={
                              "motor " + (bad.includes(s.id) ? "invalid" : "")
                            }
                          >
                            <b>{servoName(s)}<small className="motor-spec">
                              {shaftInfo?.[s.id]?.modelType ?? "型号未标注"} · {shaftInfo?.[s.id]?.cadAxis ?? "轴向未标注"}
                            </small></b>
                            <select
                              aria-label="驱动板"
                              value={s.board}
                              onChange={(e) =>
                                change(s.id, { board: +e.target.value })
                              }
                            >
                              <option>0</option>
                              <option>1</option>
                            </select>
                            <select
                              aria-label="通道 ID"
                              value={s.ch}
                              onChange={(e) =>
                                change(s.id, { ch: +e.target.value })
                              }
                            >
                              {Array.from({ length: 16 }, (_, i) => (
                                <option key={i} value={i}>
                                  CH{i}
                                </option>
                              ))}
                            </select>
                            <input
                              type="checkbox"
                              aria-label="反向"
                              checked={s.reverse}
                              onChange={(e) =>
                                change(s.id, { reverse: e.target.checked })
                              }
                            />
                            {(["min", "mid", "max"] as const).map((k) => (
                              <input
                                key={k}
                                type="number"
                                aria-label={k}
                                min="0"
                                max="180"
                                value={s[k]}
                                onChange={(e) =>
                                  change(s.id, { [k]: +e.target.value })
                                }
                              />
                            ))}
                            <div className="jog">
                              <label>
                                <input
                                  aria-label={servoName(s) + " 点动"}
                                  type="range"
                                  disabled={blocked || (!!port && expanded && !known)}
                                  min={expanded ? 0 : applied.min}
                                  max={expanded ? 180 : applied.max}
                                  value={servoAngleClamped(
                                    applied,
                                    a,
                                    expanded,
                                  )}
                                  onChange={(e) =>
                                    void safe(() =>
                                      testAngle(applied, +e.target.value),
                                    )
                                  }
                                />
                                <output title="最近一次已确认的指令角度">{port && !known ? "未知" : a + "°"}</output>
                              </label>
                              {expanded && <div>
                                {[-1, 1].map(step => <button key={step}
                                  disabled={blocked || !known || a + step < 0 || a + step > 180}
                                  title={known ? "逐度扩程" : expansionWarning}
                                  onClick={() => void safe(() => testAngle(applied, a + step))}>
                                  {step < 0 ? "−1°" : "+1°"}
                                </button>)}
                                {!known && <small>{expansionWarning}</small>}
                              </div>}
                              {(a < applied.min || a > applied.max) && (
                                <strong className="cal-limit">
                                  超出安全行程 {applied.min}°–{applied.max}°
                                </strong>
                              )}
                              <div>
                                {(["min", "mid", "max"] as const).map(
                                  (k, i) => (
                                    <button
                                      key={k}
                                      disabled={!!port && !known}
                                      onClick={() => change(s.id, { [k]: a })}
                                    >
                                      设为{["最小", "中位", "最大"][i]}
                                    </button>
                                  ),
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </section>
              ))}
            </>
          )}
          {page === 2 && (
            <>
              <h3>接线档案</h3>
              <p className="muted">
                档案保存驱动板地址、通道分配、反向和校准角度。更换实体头后，可继续使用原有动作工程。
              </p>
              <div className="profile-list">
                <button
                  disabled={busy}
                  onClick={() =>
                    void safe(async () => {
                      setBusy(true);
                      try {
                        const next = await window.studio.profile("import");
                        if (next) {
                          replace(next.profile);
                          if (next.needsReview) onReview(next);
                          notify(next.needsReview ? profileWarning : "档案已读入，应用后生效");
                        }
                      } finally {
                        setBusy(false);
                      }
                    })
                  }
                >
                  <Upload size={16} />
                  导入接线档案
                </button>
                <button
                  onClick={() =>
                    void safe(() => window.studio.profile("export", draft()))
                  }
                >
                  <Download size={16} />
                  导出 hardware_profile.json
                </button>
                <button
                  disabled={busy || profileStatus === "loading"}
                  onClick={() => void safe(() => apply(defaults()))}
                >
                  <RefreshCw size={16} />
                  恢复出厂默认 v2 档案
                </button>
              </div>
            </>
          )}
        </div>
        <footer className="drawer-footer">
          <small className={bad.length ? "error" : ""}>
            {bad.length
              ? "通道重复占用：" + bad.length + " 路"
              : "2 块驱动板 · 21 路实体电机"}
          </small>
          <button onClick={dismiss}>关闭</button>
          <button
            className="accent"
            disabled={!!bad.length || busy || profileStatus === "loading"}
            onClick={() => void safe(apply)}
          >
            <Check size={14} />
            应用配置
          </button>
        </footer>
      </section>
    </div>
  );
}
