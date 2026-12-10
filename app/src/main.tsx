import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Bot,
  FilePlus2,
  FolderOpen,
  Save,
  Undo2,
  Redo2,
  Settings2,
  SlidersHorizontal,
  LibraryBig,
  Plus,
  Activity,
  Layers3,
  X,
} from "lucide-react";
import {
  newProject,
  insertClip,
  evaluateTimeline,
  followLids,
  clipTracks,
  rest,
  preset,
  clamp,
  type Pose,
  type Project,
  type Clip,
  type Group,
} from "../shared/model";
import {
  defaults,
  frames,
  validProfile,
  type Profile,
} from "../shared/hardware";
import type { Action, AudioFile } from "../shared/bridge";
import Viewport from "./Viewport";
import { Editor, Library, type EditorCommands } from "./Editor";
import Timeline, { wavePoints, type Wave } from "./Timeline";
import Hardware from "./Hardware";
import "./studio.css";

const fresh = () => preset("新动作", { gaze_lr: 0.5, gaze_ud: 0.5 });
function demonstration() {
  let p = newProject();
  p.name = "表情联动示例";
  for (const [idx, t] of [
    [0, 350],
    [3, 1400],
    [1, 2200],
    [4, 2600],
    [5, 3750],
    [7, 3900],
    [8, 5350],
    [10, 5500],
  ]) {
    p = insertClip(p, p.clips[idx], t);
  }
  return {
    ...p,
    items: p.items.map((i) => ({
      ...i,
      fadeMs: Math.min(140, Math.floor(i.durationMs * 0.12)),
    })),
  };
}
function Studio() {
  const [p, setP] = useState<Project>(demonstration),
    doc = useRef(p),
    saved = useRef<Project | null>(null);
  if (saved.current === null) saved.current = p;
  const [hasPath, setHasPath] = useState(false);
  const [, refreshSaved] = useState(0);
  const [past, setPast] = useState<Project[]>([]),
    [future, setFuture] = useState<Project[]>([]);
  const [pose, setPose] = useState<Pose>({ ...rest }),
    [time, setTime] = useState(0),
    position = useRef(0),
    [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState("edit"),
    [active, setActive] = useState<Group>("gaze"),
    [signal, setSignal] = useState(0),
    [highlight, setHighlight] = useState("");
  const editorApi = useRef<EditorCommands | null>(null),
    lastChange = useRef<"draft" | "project">("project");
  const [draftHistory, setDraftHistory] = useState({
    undo: false,
    redo: false,
  });
  const [draft, setDraft] = useState<Clip>(fresh),
    [draftKey, setDraftKey] = useState(0);
  const [drawer, setDrawer] = useState<number | null>(null),
    [profile, setProfile] = useState<Profile>(defaults);
  const [port, setPort] = useState(""),
    [sync, setSync] = useState(false),
    sendEnabled = useRef(false);
  const [logs, setLogs] = useState<string[]>([]),
    [notice, setNotice] = useState("");
  const audio = useRef<AudioContext | null>(null),
    buffers = useRef(new Map<string, Wave>()),
    source = useRef<AudioBufferSourceNode | null>(null);
  const wave = p.audioPath ? (buffers.current.get(p.audioPath) ?? null) : null;
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null),
    token = useRef(0);
  const notify = (msg: string) =>
    setNotice(
      msg.replace(
        /^Error: (?:Error invoking remote method '[^']+': Error: )?/,
        "",
      ),
    );
  const safe = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      notify(String(e));
    }
  };
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => setNotice(""), 5400);
      return () => clearTimeout(timer);
    }
  }, [notice]);
  function enable(v: boolean) {
    sendEnabled.current = v;
    setSync(v);
  }
  function stop() {
    token.current++;
    if (ticker.current !== null) clearInterval(ticker.current);
    ticker.current = null;
    if (source.current) {
      source.current.stop();
      source.current.disconnect();
      source.current = null;
    }
    setPlaying(false);
  }
  function setClock(t: number) {
    position.current = t;
    setTime(t);
  }
  function output(next: Pose) {
    setPose(next);
    if (sendEnabled.current)
      void window.studio.send(frames(profile, next)).catch((e) => {
        enable(false);
        notify(String(e));
      });
  }
  function seek(t: number) {
    stop();
    setClock(t);
    output(evaluateTimeline(doc.current, t));
  }
  function install(next: Project) {
    doc.current = next;
    setP(next);
    stop();
    setPose(evaluateTimeline(next, position.current));
  }
  function commit(next: Project) {
    lastChange.current = "project";
    const previous = doc.current;
    setPast((h) => [...h.slice(-79), previous]);
    install(next);
    setFuture([]);
  }
  function undo() {
    if (tab === "edit" && lastChange.current === "draft" && draftHistory.undo) {
      editorApi.current?.undo();
      return;
    }
    const target = past.at(-1);
    if (target) {
      setPast(past.slice(0, -1));
      setFuture([...future, p]);
      install(target);
    }
  }
  function redo() {
    if (tab === "edit" && lastChange.current === "draft" && draftHistory.redo) {
      editorApi.current?.redo();
      return;
    }
    const target = future.at(-1);
    if (target) {
      setFuture(future.slice(0, -1));
      setPast([...past, p]);
      install(target);
    }
  }
  const dirty = p !== saved.current;
  useEffect(() => {
    window.studio.dirty(dirty);
    document.title = p.name + (dirty ? " *" : "") + " · RobotHead Studio";
  }, [dirty, p.name]);
  function editing(c: Clip) {
    stop();
    setDraft(c);
    setDraftKey((k) => k + 1);
    setTab("edit");
    const group = clipTracks(c)[0];
    setActive(group === "mouth" ? "lips" : group);
    setPose(followLids({ ...rest, ...c.keys[0].values }, p.follow));
  }
  function reset(next: Project) {
    saved.current = next;
    install(next);
    setPast([]);
    setFuture([]);
    setClock(0);
    setPose(evaluateTimeline(next, 0));
    setDraft(fresh());
    setDraftKey((k) => k + 1);
    setHighlight("");
    enable(false);
  }
  async function decode(file: AudioFile) {
    const ctx = audio.current ?? (audio.current = new AudioContext());
    const buffer = await ctx.decodeAudioData(new Uint8Array(file.bytes).buffer);
    const w = { path: file.path, buffer, points: wavePoints(buffer) };
    buffers.current.set(file.path, w);
    return w;
  }
  async function music() {
    stop();
    const file = await window.studio.pickAudio();
    if (file) {
      await decode(file);
      commit({ ...doc.current, audioPath: file.path });
    }
  }
  async function start(clip?: Clip) {
    stop();
    const generation = token.current;
    let timeline = doc.current;
    if (clip)
      timeline = insertClip({ ...timeline, clips: [clip], items: [] }, clip, 0);
    const soundtrack = clip ? null : wave;
    const end = Math.max(
      1,
      ...timeline.items.map((i) => i.startMs + i.durationMs),
      (soundtrack?.buffer.duration ?? 0) * 1000,
    );
    if (!clip && !timeline.items.length && !soundtrack) {
      notify("先从片段库加入动作，或导入音乐");
      return;
    }
    let from = clip ? 0 : position.current;
    if (from >= end) from = 0;
    let clock = () => performance.now();
    if (soundtrack) {
      const ctx = audio.current!;
      await ctx.resume();
      if (generation !== token.current) return;
      if (from < soundtrack.buffer.duration * 1000) {
        const s = ctx.createBufferSource();
        s.buffer = soundtrack.buffer;
        s.connect(ctx.destination);
        s.start(0, from / 1000);
        source.current = s;
      }
      clock = () => ctx.currentTime * 1000;
    }
    const startAt = clock() - from;
    setPlaying(true);
    if (!clip) setClock(from);
    function tick() {
      const t = clamp(clock() - startAt, 0, end);
      if (!clip) setClock(t);
      if (t >= end) {
        stop();
        output(evaluateTimeline(doc.current, position.current));
        return;
      }
      output(evaluateTimeline(timeline, t));
    }
    ticker.current = setInterval(tick, 40);
    tick();
  }
  function config(which: number) {
    stop();
    enable(false);
    setDrawer(which);
  }
  async function action(a: Action) {
    if (a === "undo") {
      undo();
      return;
    }
    if (a === "redo") {
      redo();
      return;
    }
    if (a === "hardware" || a === "calibrate") {
      config(a === "hardware" ? 0 : 1);
      return;
    }
    if (a === "music") {
      await music();
      return;
    }
    if (a === "save" || a === "saveAs") {
      const before = doc.current;
      const path = await window.studio.saveProject(before, a === "saveAs");
      if (path) {
        setHasPath(true);
        saved.current = before;
        refreshSaved((v) => v + 1);
        notify("工程已保存");
      }
      return;
    }
    if (dirty && !(await window.studio.discard())) return;
    if (a === "new") {
      await window.studio.clearPath();
      setHasPath(false);
      reset(newProject());
    }
    if (a === "open") {
      stop();
      const file = await window.studio.openProject();
      if (!file) return;
      let next = file.project;
      if (file.audio) {
        try {
          await decode(file.audio);
          next = { ...next, audioPath: file.audio.path };
        } catch {
          notify("音频解码失败，请重新导入音乐");
        }
      } else if (next.audioPath) notify("找不到工程音乐，请点击音乐轨重新选择");
      reset(next);
      setHasPath(true);
    }
  }
  const actionRef = useRef(action);
  actionRef.current = action;
  useEffect(() => {
    const off = window.studio.menu(
      (a) => void safe(() => actionRef.current(a)),
    );
    const status = window.studio.portStatus((name) => {
      setPort(name);
      if (!name) enable(false);
    });
    const log = window.studio.log((s) =>
      setLogs((old) => [
        ...old.slice(-119),
        new Date().toLocaleTimeString("zh-CN") + "  " + s,
      ]),
    );
    void safe(async () => {
      const v = await window.studio.profile("load");
      if (v) setProfile(v);
    });
    return () => {
      off();
      status();
      log();
      stop();
    };
  }, []);
  function storeClip(c: Clip) {
    const has = p.clips.some((x) => x.id === c.id);
    commit({
      ...p,
      clips: has
        ? p.clips.map((x) => (x.id === c.id ? c : x))
        : [...p.clips, c],
      items: p.items.filter(
        (i) => i.clipId !== c.id || clipTracks(c).includes(i.track),
      ),
    });
    notify("已保存「" + c.name + "」");
  }
  function put(c: Clip, ms = position.current) {
    const next = insertClip(p, c, ms);
    commit(next);
    notify("已加入时间轴 · " + c.name);
  }
  async function saveProfile(next: Profile) {
    await window.studio.profile("remember", validProfile(next));
    setProfile(next);
  }
  return (
    <main className="studio">
      <header className="toolbar">
        <div className="brand">
          <span className="brand-symbol">
            <Bot size={21} />
          </span>
          RobotHead <em>Studio</em>
        </div>
        <div className="project-title">
          <input
            aria-label="工程名"
            key={p.name}
            defaultValue={p.name}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== p.name) commit({ ...p, name });
              else e.target.value = p.name;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
          {(!hasPath || dirty) && <span>*</span>}
        </div>
        <div className="tools">
          {(
            [
              ["新建", "new", FilePlus2],
              ["打开", "open", FolderOpen],
              ["保存", "save", Save],
            ] as const
          ).map(([label, a, Icon]) => (
            <button key={a} onClick={() => void safe(() => action(a))}>
              <Icon size={15} />
              {label}
            </button>
          ))}
          <i />
          <button
            aria-label="撤销"
            title="撤销"
            disabled={
              !past.length &&
              !(
                tab === "edit" &&
                lastChange.current === "draft" &&
                draftHistory.undo
              )
            }
            onClick={undo}
          >
            <Undo2 size={16} />
          </button>
          <button
            aria-label="重做"
            title="重做"
            disabled={
              !future.length &&
              !(
                tab === "edit" &&
                lastChange.current === "draft" &&
                draftHistory.redo
              )
            }
            onClick={redo}
          >
            <Redo2 size={16} />
          </button>
        </div>
        <button
          className="port-pill"
          onClick={() =>
            port ? void safe(() => window.studio.disconnect()) : config(0)
          }
        >
          <i className={"dot " + (port ? "green" : "")} />
          {port ? port.split(/[\\/]/).pop() : "串口未连接"}
        </button>
        <button className="hardware-btn" onClick={() => config(0)}>
          <Settings2 size={15} />
          硬件配置
        </button>
      </header>
      <div className="upper">
        <Viewport
          pose={pose}
          highlight={highlight}
          onPick={(g, n) => {
            setHighlight(n);
            setActive(g);
            setSignal((i) => i + 1);
            setTab("edit");
          }}
          onRest={() => {
            stop();
            editorApi.current?.neutral();
            setHighlight("");
            output({ ...rest });
          }}
        />
        <aside className="inspector">
          <nav className="tabs">
            <button
              className={tab === "edit" ? "active" : ""}
              onClick={() => setTab("edit")}
            >
              <SlidersHorizontal size={15} />
              动作编辑
            </button>
            <button
              className={tab === "lib" ? "active" : ""}
              onClick={() => setTab("lib")}
            >
              <LibraryBig size={15} />
              片段库
            </button>
            <button title="新片段" onClick={() => editing(fresh())}>
              <Plus size={16} />
            </button>
          </nav>
          <div className="editor-content" hidden={tab !== "edit"}>
            <div className="group-caption">
              <span>机构通道</span>
              <small>片段包含</small>
            </div>
            <Editor
              historyRef={editorApi}
              historyChanged={(undo, redo, edited) => {
                if (edited) lastChange.current = "draft";
                setDraftHistory({ undo, redo });
              }}
              key={draftKey}
              project={p}
              initial={draft}
              active={active}
              setActive={setActive}
              selectSignal={signal}
              follow={p.follow}
              onFollow={() => commit({ ...p, follow: !p.follow })}
              onPose={(v) => {
                stop();
                setPose(followLids(v, p.follow));
              }}
              onSave={storeClip}
              onPreview={(c) => void safe(() => start(c))}
            />
          </div>
          {tab === "lib" && (
            <Library
              project={p}
              add={(c) => put(c)}
              edit={editing}
              preview={(c) => void safe(() => start(c))}
              copy={storeClip}
              create={() => editing(fresh())}
              remove={(c) => {
                if (
                  p.items.some((i) => i.clipId === c.id) &&
                  !confirm("删除片段和时间轴上的所有引用？")
                )
                  return;
                commit({
                  ...p,
                  clips: p.clips.filter((x) => x.id !== c.id),
                  items: p.items.filter((i) => i.clipId !== c.id),
                });
              }}
            />
          )}
        </aside>
      </div>
      <Timeline
        p={p}
        wave={wave}
        time={time}
        playing={playing}
        sync={sync}
        onSync={() => {
          if (!port) {
            notify("先在硬件配置中连接 USB 串口");
            return;
          }
          enable(!sync);
        }}
        play={() => void safe(() => start())}
        pause={stop}
        seek={seek}
        zero={() => seek(0)}
        music={() => void safe(music)}
        commit={commit}
        add={put}
        notify={notify}
      />
      <footer className="statusbar">
        <span>
          <Activity size={12} />
          {playing ? "正在播放" : "就绪"}
        </span>
        <span>
          <Layers3 size={12} /> 20 个自由度
        </span>
        <span>21 路舵机</span>
        <span className="rate">25 Hz</span>
      </footer>
      {drawer !== null && (
        <Hardware
          profile={profile}
          port={port}
          logs={logs}
          tab={drawer}
          close={() => setDrawer(null)}
          save={saveProfile}
          notify={notify}
          onPose={(v, n) => {
            setPose(v);
            setHighlight(n);
          }}
          onStop={() => {
            stop();
            enable(false);
          }}
        />
      )}
      {notice && (
        <div role="status" className="toast">
          {notice}
          <button aria-label="关闭提示" onClick={() => setNotice("")}>
            <X size={14} />
          </button>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Studio />);
