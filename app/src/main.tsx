import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  FilePlus2,
  FolderOpen,
  Save,
  Cpu,
  Undo2,
  Redo2,
  Settings2,
  SlidersHorizontal,
  LibraryBig,
  Plus,
  X,
} from "lucide-react";
import {
  newProject,
  insertClip,
  clipTracks,
  compileTimeline,
  evaluateTimelineDiagnostics,
  storeClip,
  rest,
  preset,
  clamp,
  type Pose,
  type Project,
  type Clip,
  type Item,
  type Group,
} from "../shared/model";
import {
  defaults,
  frames,
  boardWarning,
  onlineMask,
  profileConfirmed,
  profileWarning,
  mappingChanged,
  validProfile,
  type BoardStatus,
  type ProfileData,
  type ProfileStatus,
  type Profile,
} from "../shared/hardware";
import type { Action, AudioFile } from "../shared/bridge";
import Viewport from "./Viewport";
import type { ShaftInfo } from "./servoLayout";
import { servoSpecs } from "../shared/servoSpecs";
import {
  Editor,
  Library,
  compileStudioTimeline,
  firstClipItem,
  openDraft,
  standaloneDraftPose,
  timelineEditorSelection,
  type DraftState,
} from "./Editor";
import Timeline, { wavePoints, type Wave } from "./Timeline";
import ExportDialog from "./ExportDialog";
import firmwareSource from "../../firmware/robot_head_nano/robot_head_nano.ino?raw";
import { demonstration } from "../shared/demonstration";
import Hardware from "./Hardware";
import EmergencyStop from "./EmergencyStop";
import { clearPlaybackTimers, frameThrottle, standalonePreview, startPlaybackTimers, type PlaybackTimers } from "./transport";
import "./studio.css";

const fresh = () => preset("", { gaze_lr: rest.gaze_lr, gaze_ud: rest.gaze_ud }, 500);
type HistoryStep =
  | {
      kind: "draft";
      before: DraftState;
      after: DraftState;
      field: string;
      when: number;
    }
  | {
      kind: "project";
      before: Project;
      after: Project;
      timeline?: true;
      audio?: { before: string | null; after: string | null };
      editor?: { before: DraftState; after: DraftState };
    };
type ProjectStep = Extract<HistoryStep, { kind: "project" }>;
type Playback = {
  durationMs: number;
  position: () => number;
  poseAt: (ms: number) => Pose;
  clip?: Clip;
};
type ViewportSource =
  | { kind: "timeline"; liveDraft?: boolean }
  | { kind: "draft" }
  | { kind: "preview"; pose: Pose; paused?: { clip: Clip; ms: number } };
const timelineView = { kind: "timeline" } as const;
function Studio() {
  const [p, setP] = useState<Project>(demonstration),
    doc = useRef(p),
    saved = useRef<Project | null>(null);
  if (saved.current === null) saved.current = p;
  const currentPath = useRef<string | null>(null);
  const fileBusy = useRef(false),
    [switching, setSwitching] = useState(false);
  const projectName = useRef<HTMLInputElement>(null);
  const [, refreshSaved] = useState(0);
  const history = useRef<{ past: HistoryStep[]; future: HistoryStep[] }>({
    past: [],
    future: [],
  });
  const [time, setTime] = useState(0),
    position = useRef(0);
  const [playing, setPlaying] = useState<"timeline" | "preview" | null>(null);
  const playback = useRef<Playback | null>(null);
  const [tab, setTab] = useState("edit"),
    [active, setActive] = useState<Group>("gaze"),
    [signal, setSignal] = useState(0),
    [highlight, setHighlight] = useState("gaze");
  const [profile, setProfile] = useState<Profile>(defaults);
  const [editor, renderEditor] = useState(() => openDraft(fresh(), profile));
  const currentEditor = useRef(editor);
  const [dragProject, setDragProject] = useState<Project | null>(null);
  const [view, setView] = useState<ViewportSource>(timelineView);
  const [jogPose, setJogPose] = useState<Pose | null>(null);
  const pausedPreview = view.kind === "preview" ? view.paused : undefined;
  const liveDraft = view.kind === "timeline" && view.liveDraft ? editor : null;
  const shownProject = dragProject ?? p;
  const timelineAt = useMemo(() => compileStudioTimeline(shownProject, liveDraft, profile), [shownProject, liveDraft, profile]);
  const pose = useMemo(() => {
    if (jogPose) return jogPose;
    if (view.kind === "preview") {
      if (view.paused) return standalonePreview(view.paused.clip, p.follow, profile).poseAt(view.paused.ms);
      return view.pose;
    }
    if (view.kind === "draft") return standaloneDraftPose(editor, p.follow, profile);
    return timelineAt(time);
  }, [jogPose, view, editor, p.follow, profile, timelineAt, time]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [drawer, setDrawer] = useState<number | null>(null);
  const showPlayhead = view.kind === "timeline" && drawer === null && jogPose === null;
  const [focusServoId, setFocusServoId] = useState<string | null>(null);
  const [shaftInfo, setShaftInfo] = useState<Record<string, ShaftInfo>>(() => ({
    ...servoSpecs,
  }));
  const [overLimitServoIds, setOverLimitServoIds] = useState<string[]>([]);
  const [profileStatus, setProfileStatus] = useState<ProfileStatus>("loading");
  const [review, setReview] = useState<ProfileData | null>(null);
  const profileNeedsReview = !!review?.needsReview;
  const confirmed = profileConfirmed(profileStatus, profileNeedsReview);
  const [emergency, setEmergency] = useState(true), emergencyLock = useRef(true);
  const [boardStatus, setBoardStatus] = useState<BoardStatus>({ boards: [false, false], bench: false });
  const boardRef = useRef(boardStatus);
  const [lastAngles, setLastAngles] = useState<Record<string, number>>({});
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const [port, setPort] = useState(""),
    [sync, setSync] = useState(false),
    sendEnabled = useRef(false);
  const [logs, setLogs] = useState<string[]>([]),
    [notice, setNotice] = useState("");
  const audio = useRef<AudioContext | null>(null),
    source = useRef<AudioBufferSourceNode | null>(null);
  const [wave, setWave] = useState<Wave | null>(null);
  const linkedAudio = useRef<string | null>(null);
  const sessionId = useRef(0),
    importSeq = useRef(0),
    waveRevision = useRef(0);
  const timers = useRef<PlaybackTimers>({ ticker: null, serialTimer: null }),
    token = useRef(0);
  const [frameOutput] = useState(() => frameThrottle<Pose>(async next => {
    if (!sendEnabled.current || emergencyLock.current) return;
    try {
      await window.studio.send(frames(profileRef.current, next, boardRef.current));
    } catch (error) {
      enable(false);
      notify(String(error));
    }
  }));
  // Playback has its own 40 ms clock. Drag ghosts and hardware jogs are visual only here.
  useLayoutEffect(() => {
    if (sync && sendEnabled.current && !emergency && !playing && !dragProject && drawer === null && !jogPose)
      frameOutput.push(pose);
  }, [sync, emergency, playing, dragProject, drawer, jogPose, pose, frameOutput]);
  const missingBoard = !!port && !boardStatus.bench && onlineMask(boardStatus.boards) !== 3;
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
    if (!v) frameOutput.cancel();
    setSync(v);
  }
  function setClock(t: number) {
    position.current = t;
    setTime(t);
  }
  function stop() {
    setDragProject(null);
    const run = playback.current;
    if (run) {
      frameOutput.cancel();
      const t = run.position();
      if (run.clip) {
        setView({
          kind: "preview", pose: run.poseAt(t),
          paused: t < run.durationMs ? { clip: run.clip, ms: t } : undefined,
        });
      } else setClock(t);
    }
    playback.current = null;
    token.current++;
    clearPlaybackTimers(timers.current);
    if (source.current) {
      source.current.stop();
      source.current.disconnect();
      source.current = null;
    }
    setPlaying(null);
  }
  function showTimeline() {
    setJogPose(null);
    setView(timelineView);
  }
  function closeJog() {
    setJogPose(null);
    setView(current => current.kind === "timeline" ? timelineView : current);
  }
  function seek(t: number) {
    stop();
    showTimeline();
    setClock(t);
  }
  function install(next: Project) {
    stop();
    doc.current = next;
    setP(next);
  }
  function record(step: HistoryStep) {
    const h = history.current;
    h.past.push(step);
    if (h.past.length > 80) h.past.shift();
    h.future = [];
  }
  function commit(
    next: Project,
    extra?: Pick<ProjectStep, "audio" | "editor" | "timeline">,
  ) {
    record({ kind: "project", before: doc.current, after: next, ...extra });
    install(next);
  }
  function commitTimeline(next: Project) {
    commit(next, { timeline: true });
    showTimeline();
  }
  function setEditor(next: DraftState) {
    currentEditor.current = next;
    renderEditor(next);
  }
  function showDraft(next: DraftState) {
    const placement = firstClipItem(doc.current, next.draft.id);
    setEditor(next);
    setJogPose(null);
    setView(placement ? { kind: "timeline", liveDraft: true } : { kind: "draft" });
    return placement;
  }
  function updateDraft(next: DraftState, field?: string) {
    const before = currentEditor.current;
    if (field !== undefined) {
      const now = performance.now();
      const h = history.current,
        last = h.past.at(-1);
      if (
        field &&
        !h.future.length &&
        last?.kind === "draft" &&
        last.after === before &&
        last.field === field &&
        now - last.when < 450
      ) {
        last.after = next;
        last.when = now;
      } else
        record({
          kind: "draft",
          before,
          after: next,
          field,
          when: now,
        });
    }
    stop();
    showDraft(next);
  }
  function travel(direction: "before" | "after") {
    const h = history.current;
    const [from, to] =
      direction === "before" ? [h.past, h.future] : [h.future, h.past];
    const step = from.pop();
    if (!step) return;
    to.push(step);
    if (step.kind === "draft") {
      stop();
      setTab("edit");
      showDraft(step[direction]);
      return;
    }
    const next = step[direction],
      id = editor.draft.id;
    const oldClip = doc.current.clips.find((c) => c.id === id);
    const nextClip = next.clips.find((c) => c.id === id);
    if (
      step.editor &&
      id === step.editor[direction === "before" ? "after" : "before"].draft.id
    ) {
      setEditor(step.editor[direction]);
    } else if (oldClip !== nextClip) {
      setEditor(nextClip ? openDraft(nextClip, profile) : { ...editor, modified: true });
    }
    install(next);
    if (step.timeline || step.audio) showTimeline();
    else if (view.kind === "draft" || (view.kind === "timeline" && view.liveDraft))
      showDraft(currentEditor.current);
    if (step.audio) void restoreAudio(step.audio[direction]);
  }
  const undo = () => travel("before"),
    redo = () => travel("after");
  const dirty = p !== saved.current;
  useEffect(() => {
    window.studio.dirty(dirty || editor.modified);
    document.title = p.name + (dirty ? " *" : "") + " · RobotHead Studio";
  }, [dirty, p.name, editor.modified]);
  function selectGroup(g: Group) {
    setActive(g);
    setHighlight(g === "gaze" ? "gaze" : "");
  }
  function editing(c: Clip) {
    if (editor.modified && !confirm("放弃当前动作尚未入库的修改？")) return;
    const state = openDraft(c, profile);
    if (state.draft !== c) notify("已按自然位试播结果换算目标姿态，保存后更新动作库");
    stop();
    const first = showDraft(state);
    if (first) setClock(first.startMs + first.durationMs);
    setSelectedItemId(first?.id ?? null);
    setTab("edit");
    selectGroup(first?.track ?? clipTracks(c)[0] ?? "gaze");
    setSignal((i) => i + 1);
  }
  function selectTimelineItem(item: Item | null, intent: "press" | "activate") {
    setSelectedItemId(item?.id ?? null);
    if (!item) return;
    const clip = doc.current.clips.find(c => c.id === item.clipId);
    if (!clip) return;
    stop();
    showTimeline();
    const { tab, draft, group, time, displaced } = timelineEditorSelection(currentEditor.current, clip, item, profile);
    if (intent === "activate") setClock(time);
    else frameOutput.cancel();
    setTab(tab);
    selectGroup(group);
    setSignal(i => i + 1);
    if (displaced) {
      record({ kind: "draft", before: currentEditor.current, after: draft, field: "", when: performance.now() });
      notify(`已切换到「${clip.name}」编辑（撤销可恢复先前草稿）`);
    }
    setEditor(draft);
  }
  function reset(next: Project, path: string | null, decoded: Wave | null) {
    sessionId.current++;
    importSeq.current++;
    currentPath.current = path;
    linkedAudio.current = decoded?.path ?? null;
    setWave(decoded);
    saved.current = next;
    enable(false);
    install(next);
    showTimeline();
    setDrawer(null);
    setFocusServoId(null);
    setOverLimitServoIds([]);
    setClock(0);
    history.current = { past: [], future: [] };
    setEditor(openDraft(fresh(), profile));
    setSelectedItemId(null);
    selectGroup("gaze");
  }
  async function decode(file: AudioFile): Promise<Wave> {
    const ctx = audio.current ?? (audio.current = new AudioContext());
    const buffer = await ctx.decodeAudioData(new Uint8Array(file.bytes).buffer);
    return { path: file.path, buffer, points: wavePoints(buffer) };
  }
  function beginImport() {
    const session = sessionId.current,
      sequence = ++importSeq.current;
    return () =>
      sessionId.current === session && importSeq.current === sequence;
  }
  async function restoreAudio(path: string | null) {
    importSeq.current++;
    const session = sessionId.current,
      revision = ++waveRevision.current;
    const current = () =>
      sessionId.current === session && waveRevision.current === revision;
    linkedAudio.current = path;
    setWave(null);
    if (!path) return;
    try {
      const decoded = await decode(await window.studio.reloadAudio(path));
      if (current()) setWave(decoded);
    } catch {
      if (current()) {
        linkedAudio.current = null;
        notify("音乐无法读取或解码，请重新导入");
      }
    }
  }
  async function music() {
    if (fileBusy.current) return;
    const current = beginImport();
    stop();
    showTimeline();
    try {
      const file = await window.studio.pickAudio();
      if (!file || !current()) return;
      const decoded = await decode(file);
      if (!current()) return;
      commit(
        { ...doc.current, audioPath: file.path },
        { audio: { before: linkedAudio.current, after: file.path } },
      );
      waveRevision.current++;
      linkedAudio.current = file.path;
      setWave(decoded);
    } catch (error) {
      if (current()) notify(String(error));
    }
  }
  async function start(clip?: Clip, previewMs = 0) {
    stop();
    const generation = token.current,
      timeline = doc.current;
    if (clip) setJogPose(null);
    else showTimeline();
    const preview = clip && standalonePreview(clip, timeline.follow, profile);
    const soundtrack = clip ? null : wave;
    const end =
      preview?.durationMs ??
      Math.max(
        0,
        ...timeline.items.map((i) => i.startMs + i.durationMs),
        (soundtrack?.buffer.duration ?? 0) * 1000,
      );
    if (!end) {
      notify("先从动作库加入动作，或导入音乐");
      return;
    }
    const from = clip
      ? previewMs
      : position.current >= end
        ? 0
        : position.current;
    let clock = () => performance.now();
    if (soundtrack) {
      const ctx = audio.current!;
      await ctx.resume();
      if (generation !== token.current) return;
      clock = () => ctx.currentTime * 1000;
      if (from < soundtrack.buffer.duration * 1000) {
        const s = ctx.createBufferSource();
        s.buffer = soundtrack.buffer;
        s.connect(ctx.destination);
        s.start(0, from / 1000);
        source.current = s;
      }
    }
    const startAt = clock() - from;
    const run: Playback = {
      durationMs: end,
      position: () => clamp(clock() - startAt, 0, end),
      poseAt: preview?.poseAt ?? compileTimeline(timeline, profile),
      clip,
    };
    playback.current = run;
    setPlaying(clip ? "preview" : "timeline");
    const sendTick = (t = run.position()) => {
      if (playback.current !== run) return;
      if (t >= end) {
        stop();
        return;
      }
      if (sendEnabled.current) frameOutput.push(run.poseAt(t));
    };
    startPlaybackTimers(timers.current, () => playback.current === run, sendTick, (t = run.position()) => {
      if (t >= end) {
        stop();
        return;
      }
      if (clip) setView({ kind: "preview", pose: run.poseAt(t) });
      else setClock(t);
    }, from);
  }
  const diagnostics = useMemo(() => evaluateTimelineDiagnostics(p, profile), [p, profile]);
  const combinedOverLimitServoIds = useMemo(
    () => [
      ...new Set([
        ...overLimitServoIds,
        ...diagnostics.violations.flatMap((v) => v.servoIds),
      ]),
    ],
    [overLimitServoIds, diagnostics],
  );
  function config(which: number) {
    enable(false);
    stop();
    setDrawer(which);
  }
  function emergencyStop() {
    enable(false);
    emergencyLock.current = true;
    setEmergency(true);
    void safe(async () => {
      await window.studio.send(["STOP"]);
      notify("已急停。请检查机构后点击「回自然姿态」。");
    });
    stop();
  }
  async function action(a: Action) {
    if (fileBusy.current) return;
    if (a === "exportArduino") {
      if (!confirmed) { notify(profileWarning); return; }
      enable(false);
      stop();
      commitName();
      setExportOpen(true);
      return;
    }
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
    commitName();
    fileBusy.current = true;
    try {
      if (a === "save" || a === "saveAs") {
        if (playback.current?.clip) stop();
        const before = doc.current;
        const path = await window.studio.saveProject(
          before,
          a === "saveAs",
          currentPath.current,
        );
        if (path) {
          currentPath.current = path;
          saved.current = before;
          refreshSaved((v) => v + 1);
          notify("工程已保存");
        }
        return;
      }
      setSwitching(true);
      importSeq.current++;
      if (
        (doc.current !== saved.current || editor.modified) &&
        !(await window.studio.discard())
      )
        return;
      if (a === "new") {
        reset(newProject(), null, null);
        return;
      }
      stop();
      const file = await window.studio.openProject();
      if (!file) return;
      let decoded: Wave | null = null;
      if (file.audio) {
        try {
          decoded = await decode(file.audio);
        } catch {
          notify("音频解码失败，请重新导入音乐");
        }
      } else if (file.project.audioPath)
        notify("找不到工程音乐，请点击音乐轨重新选择");
      reset(
        decoded ? { ...file.project, audioPath: decoded.path } : file.project,
        file.path,
        decoded,
      );
    } finally {
      fileBusy.current = false;
      setSwitching(false);
    }
  }
  function commitName() {
    const input = projectName.current;
    if (!input) return;
    const name = input.value.trim() || doc.current.name;
    input.value = name;
    if (name !== doc.current.name) commit({ ...doc.current, name });
  }
  const actionRef = useRef(action);
  actionRef.current = action;
  useEffect(() => {
    const off = window.studio.menu(
      (a) => void safe(() => actionRef.current(a)),
    );
    const status = window.studio.portStatus((name) => {
      setPort(name);
      if (!name) { enable(false); setLastAngles({}); }
    });
    const offBoards = window.studio.boards(status => {
      boardRef.current = status;
      setBoardStatus(status);
      enable(false);
      setLastAngles({});
    });
    const offAngles = window.studio.commanded(angles => setLastAngles(prev => ({ ...prev, ...angles })));
    const offEmergency = window.studio.emergency((locked) => {
      emergencyLock.current = locked;
      setEmergency(locked);
      if (locked) { enable(false); setLastAngles({}); }
    });
    const log = window.studio.log((s) =>
      setLogs((old) => [
        ...old.slice(-119),
        new Date().toLocaleTimeString("zh-CN") + "  " + s,
      ]),
    );
    void safe(async () => {
      try {
        const v = await window.studio.profile("load");
        if (!v) throw Error("接线档案加载失败");
        if (v.needsReview) setReview(v);
        else applyProfile(v.profile);
        setProfileStatus("ready");
      } catch (e) {
        setProfileStatus("error");
        throw e;
      }
    });
    return () => {
      off();
      status();
      offEmergency();
      offBoards();
      offAngles();
      log();
      sendEnabled.current = false;
      frameOutput.cancel();
      playback.current = null;
      token.current++;
      clearPlaybackTimers(timers.current);
      source.current?.stop();
      source.current?.disconnect();
    };
  }, []);
  function saveClip(c: Clip) {
    try {
      const previous = doc.current.clips.find((x) => x.id === c.id);
      const next = storeClip(doc.current, c);
      const after = { ...editor, draft: c, modified: false };
      commit(next, {
        editor: { before: previous ? openDraft(previous, profile) : editor, after },
      });
      if (view.kind === "preview") setEditor(after);
      else showDraft(after);
      notify("已保存「" + c.name + "」");
    } catch (error) {
      notify(String(error));
    }
  }
  function put(c: Clip, snappedStartMs?: number) {
    try {
      const start = snappedStartMs === undefined ? position.current : { snappedStartMs };
      commitTimeline(insertClip(doc.current, c, start));
      notify("已加入时间轴 · " + c.name);
    } catch (error) {
      notify(String(error));
    }
  }
  function applyProfile(next: Profile) {
    // A run started under the previous calibration has a different step trajectory.
    stop();
    if (mappingChanged(profileRef.current, next)) setLastAngles({});
    profileRef.current = next;
    setProfile(next);
  }
  async function saveProfile(next: Profile) {
    enable(false);
    stop();
    await window.studio.profile("remember", validProfile(next));
    applyProfile(next);
    setProfileStatus("ready");
    setReview(null);
  }
  return (
    <main className="studio">
      <header className="toolbar">
        <div className="brand">
          <span className="brand-symbol" aria-hidden="true">
            <img src="./brand-mark.png" alt="" width={28} height={28} />
          </span>
          RobotHead <em>Studio</em>
        </div>
        <div className="project-title" inert={switching}>
          <input
            aria-label="工程名"
            key={p.name}
            defaultValue={p.name}
            ref={projectName}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
          {(!currentPath.current || dirty) && <span>*</span>}
        </div>
        <div className="tools" inert={switching}>
          {(
            [
              ["新建", "new", FilePlus2],
              ["打开", "open", FolderOpen],
              ["保存", "save", Save],
              ["导出 Arduino", "exportArduino", Cpu],
            ] as const
          ).map(([label, a, Icon]) => (
            <button key={a} disabled={switching || (a === "exportArduino" && !confirmed)}
              title={a === "exportArduino" && !confirmed ? profileWarning : label}
              onClick={() => void safe(() => action(a))}>
              <Icon size={15} />
              {label}
            </button>
          ))}
          <i />
          <button
            aria-label="撤销"
            title="撤销"
            disabled={!history.current.past.length}
            onClick={undo}
          >
            <Undo2 size={16} />
          </button>
          <button
            aria-label="重做"
            title="重做"
            disabled={!history.current.future.length}
            onClick={redo}
          >
            <Redo2 size={16} />
          </button>
        </div>
        {port && <EmergencyStop onStop={emergencyStop} />}
        <button
          className="port-pill"
          onClick={() =>
            port ? void safe(() => window.studio.disconnect()) : config(0)
          }
        >
          <i className={"dot " + (port ? "green" : "")} />
          {port ? port.split(/[\\/]/).pop() : "串口未连接"}
        </button>
        <button className="hardware-btn" disabled={switching} onClick={() => config(0)}>
          <Settings2 size={15} />
          硬件配置
        </button>
      </header>
      {(!confirmed || missingBoard) && (
        <div role="alert" className="hardware-warning">
          {profileStatus === "loading" && "正在读取接线档案。"}
          {profileNeedsReview && review!.warnings.join(" ")}
          {!confirmed && profileWarning}
          {missingBoard && boardWarning}
          <button onClick={() => config(confirmed ? 0 : 2)}>硬件配置</button>
        </div>
      )}
      <div className="upper" inert={switching}>
        <Viewport
          pose={pose}
          profile={profile}
          profileReady={confirmed}
          boards={boardStatus.boards}
          port={port}
          emergency={emergency}
          shortcutsDisabled={switching || drawer !== null || exportOpen}
          overLimitServoIds={combinedOverLimitServoIds}
          onShaftInfo={(next) => setShaftInfo({ ...servoSpecs, ...next })}
          onSaveProfile={saveProfile}
          onOpenHardware={id => { setFocusServoId(id); config(1); }}
          onPreview={next => { enable(false); stop(); setJogPose(next); }}
          onCloseInspector={closeJog}
          highlight={highlight}
          onPick={(g, n) => {
            setHighlight(n);
            setActive(g);
            setSignal((i) => i + 1);
            setTab("edit");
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
              动作库
            </button>
            <button title="新建动作" onClick={() => editing(fresh())}>
              <Plus size={16} />
              新建动作
            </button>
          </nav>
          <div className="editor editor-content" hidden={tab !== "edit"}>
            <Editor
              state={editor}
              profile={profile}
              diagnostics={diagnostics}
              update={updateDraft}
              project={p}
              active={active}
              setActive={selectGroup}
              selectSignal={signal}
              follow={p.follow}
              onFollow={() => commit({ ...p, follow: !p.follow })}
              onSave={saveClip}
              onPreview={(c) => void safe(() => start(c))}
            />
          </div>
          {tab === "lib" && (
            <Library
              project={p}
              add={(c) => put(c)}
              edit={editing}
              preview={(c) => void safe(() => start(c))}
              remove={(c) => {
                const placed = p.items.some(i => i.clipId === c.id);
                if (placed && !confirm("删除动作和时间轴上的所有引用？")) return;
                const next = {
                  ...p,
                  clips: p.clips.filter((x) => x.id !== c.id),
                  items: placed ? p.items.filter(i => i.clipId !== c.id) : p.items,
                };
                if (placed) commitTimeline(next);
                else commit(next);
              }}
            />
          )}
        </aside>
      </div>
      <Timeline
        selectedId={selectedItemId}
        onSelectItem={selectTimelineItem}
        ghost={dragProject !== p ? dragProject : null}
        onDragProject={next => { if (doc.current === p) setDragProject(next); }}
        switching={switching}
        p={p}
        profile={profile}
        diagnostics={diagnostics}
        wave={wave}
        time={time}
        showPlayhead={showPlayhead}
        playing={playing === "timeline"}
        preview={
          playing === "preview" ? "playing" : pausedPreview ? "paused" : null
        }
        togglePreview={() => {
          if (playing === "preview") stop();
          else if (pausedPreview)
            void safe(() => start(pausedPreview.clip, pausedPreview.ms));
        }}
        shortcuts={!switching && drawer === null && !exportOpen}
        sync={sync}
        onSync={() => {
          if (!port) {
            notify("先在硬件配置中连接 USB 串口");
            return;
          }
          if (!confirmed) { notify(profileWarning); return; }
          if (missingBoard) { notify(boardWarning); return; }
          if (emergencyLock.current) {
            notify("硬件已锁定，请检查机构后在硬件配置中点击「回自然姿态」。");
            return;
          }
          if (jogPose) closeJog();
          enable(!sync);
        }}
        play={() => void safe(() => start())}
        pause={() => stop()}
        seek={seek}
        zero={() => seek(0)}
        music={() => void safe(music)}
        commit={commitTimeline}
        add={put}
        notify={notify}
      />
      {exportOpen && (
        <ExportDialog
          project={p}
          firmwareSource={firmwareSource}
          soundtrackMs={(wave?.buffer.duration ?? 0) * 1000}
          profile={profile}
          allowed={confirmed}
          onStop={port ? emergencyStop : undefined}
          close={() => setExportOpen(false)}
          notify={notify}
        />
      )}
      {drawer !== null && (
        <Hardware
          pose={pose}
          focusServoId={focusServoId}
          shaftInfo={shaftInfo}
          onOverLimits={setOverLimitServoIds}
          profile={profile}
          profileStatus={profileStatus}
          review={review}
          onReview={v => { enable(false); stop(); setReview(v); }}
          boardStatus={boardStatus}
          lastAngles={lastAngles}
          emergency={emergency}
          port={port}
          logs={logs}
          tab={drawer}
          close={() => {
            closeJog();
            setDrawer(null);
            setFocusServoId(null);
            setOverLimitServoIds([]);
          }}
          save={saveProfile}
          notify={notify}
          onPose={(v, n) => {
            setJogPose(v);
            setHighlight(n);
          }}
          onStop={emergencyStop}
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
