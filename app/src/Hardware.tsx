import { useEffect, useState } from "react";
import {
  Cable,
  SlidersHorizontal,
  FolderOpen,
  X,
  RefreshCw,
  Radio,
  Octagon,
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
  frames,
  conflicts,
  servoName,
  addressCommand,
  validProfile,
  type Servo,
  type Profile,
} from "../shared/hardware";
import { nodeForDof } from "./Viewport";
interface Props {
  profile: Profile;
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
  profile,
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
    [p, setP] = useState<Profile>(() => structuredClone(profile)),
    [ports, setPorts] = useState<string[]>([]),
    [device, setDevice] = useState(port);
  const [busy, setBusy] = useState(false),
    [linked, setLinked] = useState(false),
    [test, setTest] = useState<Record<string, number>>({});
  const [addr, setAddr] = useState(p.addresses.map((a) => a.toString(16))),
    bad = conflicts(p);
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
    void safe(refresh);
  }, []);
  useEffect(() => setPage(tab), [tab]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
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
  function replace(next: Profile) {
    setP(next);
    setAddr(next.addresses.map((a) => a.toString(16)));
    setTest({});
  }
  function change(id: string, patch: Partial<Servo>) {
    setP({
      ...p,
      servos: p.servos.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  }
  async function apply() {
    const next = draft();
    await save(next);
    if (port) await window.studio.send([addressCommand(next)]);
    notify("接线档案已应用");
  }
  async function connect() {
    setBusy(true);
    try {
      if (port) await window.studio.disconnect();
      else {
        const next = draft();
        await save(next);
        await window.studio.connect(device, addressCommand(next));
      }
    } finally {
      setBusy(false);
    }
  }
  function checkLive() {
    const n = draft();
    if (n.addresses.some((a, i) => a !== profile.addresses[i]))
      throw Error("请先应用新的驱动板地址");
    return n;
  }
  async function testAngle(s: Servo, a: number) {
    const current = checkLive(),
      v = normalized(s, a);
    const pair = linked && s.dof === "jaw_open";
    const rows = pair
      ? current.servos.filter((m) => m.dof === "jaw_open")
      : [s];
    const angles = Object.fromEntries(
      rows.map((m) => [m.id, pair ? angle(m, v) : a]),
    );
    setTest((prev) => ({ ...prev, ...angles }));
    onPose({ ...rest, [s.dof]: v }, nodeForDof(s.dof));
    if (port) await window.studio.send(rows.map((m) => jog(m, angles[m.id])));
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
          <button title="关闭" onClick={close}>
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
                  disabled={busy || (!device && !port)}
                  onClick={() => void safe(connect)}
                >
                  <PlugZap size={14} />
                  {busy ? "连接中…" : port ? "断开连接" : "连接串口"}
                </button>
              </div>
              <p className="muted">
                {port ? "已连接 " + port : "未连接"} · 115200 baud
              </p>
              <h3>驱动板地址</h3>
              <div className="addr-row">
                {addr.map((v, i) => (
                  <label key={i}>
                    板 {i} <span>0x</span>
                    <input
                      aria-label={"板 " + i + " 地址"}
                      value={v}
                      onChange={(e) =>
                        setAddr(
                          addr.map((a, j) => (i === j ? e.target.value : a)),
                        )
                      }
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
                  disabled={!port}
                  onClick={() =>
                    void safe(async () => {
                      const n = checkLive();
                      const mid = Object.fromEntries(
                        Object.keys(rest).map((d) => [d, 0.5]),
                      ) as Pose;
                      await window.studio.send(["HOME", ...frames(n, mid)]);
                      onPose(mid, "");
                    })
                  }
                >
                  <Home size={14} />
                  回中位
                </button>
                <button
                  className="danger"
                  disabled={!port}
                  onClick={() =>
                    void safe(async () => {
                      onStop();
                      await window.studio.send(["STOP"]);
                      notify("已发送急停，回中位后可恢复");
                    })
                  }
                >
                  <Octagon size={14} />
                  紧急停止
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
                {port ? "实时点动 · " + port : "离线预览"}
                <span>角度单位 °</span>
              </p>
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
                    .map((s) => (
                      <div
                        key={s.id}
                        className={
                          "motor " + (bad.includes(s.id) ? "invalid" : "")
                        }
                      >
                        <b>{servoName(s)}</b>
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
                              min={0}
                              max={180}
                              value={test[s.id] ?? s.mid}
                              onChange={(e) =>
                                void safe(() => testAngle(s, +e.target.value))
                              }
                            />
                            <output>{test[s.id] ?? s.mid}°</output>
                          </label>
                          <div>
                            {(["min", "mid", "max"] as const).map((k, i) => (
                              <button
                                key={k}
                                onClick={() =>
                                  change(s.id, { [k]: test[s.id] ?? s.mid })
                                }
                              >
                                设为{["最小", "中位", "最大"][i]}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))}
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
                  onClick={() =>
                    void safe(async () => {
                      const next = await window.studio.profile("import");
                      if (next) {
                        replace(next);
                        notify("档案已读入，应用后生效");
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
                  onClick={() => {
                    replace(defaults());
                    notify("已载入默认映射，应用后生效");
                  }}
                >
                  <RefreshCw size={16} />
                  恢复默认映射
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
          <button onClick={close}>关闭</button>
          <button
            className="accent"
            disabled={!!bad.length}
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
