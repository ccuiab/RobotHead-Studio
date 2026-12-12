import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  groupIds,
  groups,
  tracks,
  trackNames,
  compileTimeline,
  compileClip,
  itemStepTimings,
  evaluateTimelineDiagnostics,
  storeClip,
  rest,
  preset,
  clamp,
  type Pose,
  type Sparse,
  type Project,
  type Clip,
  type Item,
  type Group,
  type Track,
} from "../shared/model";
import {
  defaults,
  frames,
  boardWarning,
  endpoint,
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
import Viewport, { defaultServoForHighlight } from "./Viewport";
import type { ShaftInfo } from "./servoLayout";
import { servoSpecs } from "../shared/servoSpecs";
import {
  Editor,
  Library,
  compileStudioTimeline,
  openDraft,
  standaloneDraftPose,
  timelineEditorSelection,
  type DraftState,
} from "./Editor";
import Timeline, { wavePoints, type Wave } from "./Timeline";
import ExportDialog from "./ExportDialog";
import firmwareSource from "../../firmware/robot_head_nano/robot_head_nano.ino?raw";
import { demonstration } from "../shared/demonstration";
import Hardware, { type HardwareEditState } from "./Hardware";
import EmergencyStop from "./EmergencyStop";
import { clearPlaybackTimers, frameThrottle, startPlaybackTimers, type PlaybackTimers } from "./transport";
import "./studio.css";
import "./motors.css";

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
  position: () => number;
  draw: (ms: number) => void;
};
type ViewportSource =
  | { kind: "timeline"; liveDraft?: boolean }
  | { kind: "draft" }
  | { kind: "clip"; clipId: string; pose: Pose };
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
  const [playing, setPlaying] = useState(false);
  const playback = useRef<Playback | null>(null);
  const [libraryFilter, setLibraryFilter] = useState<Track | "all">("all");
  const [active, setActive] = useState<Group>("gaze"),
    [signal, setSignal] = useState(0),
    [expandedGroup, setExpandedGroup] = useState<Group | null>("gaze");
  const [profile, setProfile] = useState<Profile>(defaults);
  const [editor, renderEditor] = useState(() => openDraft(fresh(), profile));
  const currentEditor = useRef(editor);
  const [dragProject, setDragProject] = useState<Project | null>(null);
  const [view, setView] = useState<ViewportSource>(timelineView);
  const liveDraft = view.kind === "timeline" && view.liveDraft ? editor : null;
  const shownProject = dragProject ?? p;
  const timelineAt = useMemo(() => compileStudioTimeline(shownProject, liveDraft, profile), [shownProject, liveDraft, profile]);
  const pose = useMemo(() => {
    if (view.kind === "clip") return view.pose;
    if (view.kind === "draft") return standaloneDraftPose(editor, p.follow, profile);
    return timelineAt(time);
  }, [view, editor, p.follow, profile, timelineAt, time]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [hardwareOpen, setHardwareOpen] = useState(false);
  const hardwareButton = useRef<HTMLButtonElement>(null);
  const [hardwareEdits, setHardwareEdits] = useState<HardwareEditState>({ dirty: false, busy: false, draft: null });
  const showPlayhead = view.kind === "timeline" && !hardwareOpen;
  const [selectedServoId, setSelectedServoId] = useState(() => defaultServoForHighlight(profile, expandedGroup ?? ""));
  const [previewAngles, setPreviewAngles] = useState<Record<string, number>>({});
  const previewJog = useCallback((angles: Record<string, number>) =>
    setPreviewAngles(previous => ({ ...previous, ...angles })), []);
  const [shaftInfo, setShaftInfo] = useState<Record<string, ShaftInfo>>(() => ({ ...servoSpecs }));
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
    if (sync && sendEnabled.current && !emergency && !playing && !dragProject && !hardwareOpen)
      frameOutput.push(pose);
  }, [sync, emergency, playing, dragProject, hardwareOpen, pose, frameOutput]);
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
      run.draw(run.position());
    }
    playback.current = null;
    token.current++;
    clearPlaybackTimers(timers.current);
    if (source.current) {
      source.current.stop();
      source.current.disconnect();
      source.current = null;
    }
    setPlaying(false);
  }
  function showTimeline() {
    setView(timelineView);
  }
  function closeJog() {
    setPreviewAngles({});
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
  function showEditedDraft(next: DraftState) {
    setEditor(next);
    setView(current => current.kind === "timeline" ? { kind: "timeline", liveDraft: true } : { kind: "draft" });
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
        (field.startsWith("3d:") || now - last.when < 450)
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
    showEditedDraft(next);
    if (view.kind === "timeline" && (field === undefined || next.selectedStep !== before.selectedStep)) {
      const item = doc.current.items.find(i => i.id === selectedItemId && i.clipId === next.draft.id);
      if (item) {
        const step = itemStepTimings(next.draft, item)[next.selectedStep];
        setClock(item.startMs + (step.offsetMs + step.durationMs));
      }
    }
  }
  function manipulateDraft(patch: Sparse, field: string) {
    const before = currentEditor.current;
    const step = before.draft.steps[before.selectedStep];
    const touched = groupIds.filter(g => groups[g].some(d => patch[d] !== undefined));
    const values = { ...step.values };
    let baseline: Pose | undefined;
    for (const g of touched) {
      for (const d of groups[g]) {
        if (values[d] !== undefined) continue;
        baseline ??= compileClip(before.draft, rest, false, profile)(step.offsetMs);
        values[d] = baseline[d];
      }
    }
    const steps = before.draft.steps.map((s, i) =>
      i === before.selectedStep ? { ...s, values: { ...values, ...patch } } : s,
    );
    updateDraft({ ...before, draft: { ...before.draft, steps }, modified: true }, field);

    // Keep the composed timeline pose when the playhead is showing this target.
    if (view.kind !== "timeline") return;
    const rowsAtTarget = doc.current.items.filter(item => {
      if (item.clipId !== before.draft.id) return false;
      const timing = itemStepTimings(before.draft, item)[before.selectedStep];
      return Math.abs(position.current - (item.startMs + timing.offsetMs + timing.durationMs)) < 1e-7;
    });
    if (touched.some(g => !rowsAtTarget.some(row => row.track === g))) setView({ kind: "draft" });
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
      const restored = step[direction];
      const item = view.kind === "timeline" && doc.current.items.find(
        i => i.id === selectedItemId && i.clipId === restored.draft.id,
      );
      if (restored.draft.id !== currentEditor.current.draft.id) {
        selectGroup(item ? item.track : clipTracks(restored.draft)[0] ?? "gaze");
      }
      if (!item) setSelectedItemId(null);
      setEditor(restored);
      setView(item ? { kind: "timeline", liveDraft: true } : { kind: "draft" });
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
    if (step.audio) void restoreAudio(step.audio[direction]);
  }
  const undo = () => travel("before"),
    redo = () => travel("after");
  const dirty = p !== saved.current;
  useEffect(() => {
    window.studio.dirty(dirty || editor.modified || hardwareEdits.dirty);
    document.title = p.name + (dirty ? " *" : "") + " · RobotHead Studio";
  }, [dirty, p.name, editor.modified, hardwareEdits.dirty]);
  function selectGroup(g: Group) {
    setActive(g);
    setExpandedGroup(g);
    setSignal(i => i + 1);
  }
  function openInEditor(state: DraftState, group: Group, displaced: boolean) {
    if (displaced) {
      record({ kind: "draft", before: currentEditor.current, after: state, field: "", when: performance.now() });
      notify(`已切换到「${state.draft.name || "新动作"}」编辑（撤销可恢复先前草稿）`);
    }
    setEditor(state);
    selectGroup(group);
  }
  function selectLibraryClip(c: Clip) {
    stop();
    const state = openDraft(c, profile);
    if (state.draft !== c) notify("已按自然位换算目标姿态，保存后更新动作库");
    setSelectedItemId(null);
    setView({ kind: "draft" });
    const before = currentEditor.current;
    openInEditor(state, clipTracks(c)[0] ?? "gaze", before.modified);
  }
  function playLibraryClip(c: Clip) {
    if (playing && view.kind === "clip" && view.clipId === c.id) { stop(); return; }
    selectLibraryClip(c);
    const poseAt = compileClip(c, rest, doc.current.follow, profile);
    runPlayback(0, c.durationMs, () => performance.now(), poseAt, ms => {
      setView({ kind: "clip", clipId: c.id, pose: poseAt(ms) });
    });
  }
  function newDraft() {
    selectLibraryClip(fresh());
  }
  function selectTimelineItem(item: Item | null, intent: "press" | "activate") {
    setSelectedItemId(item?.id ?? null);
    if (!item) return;
    const clip = doc.current.clips.find(c => c.id === item.clipId);
    if (!clip) return;
    stop();
    showTimeline();
    const { draft, group, time, displaced } = timelineEditorSelection(currentEditor.current, clip, item, profile);
    if (intent === "activate") setClock(time);
    else frameOutput.cancel();
    if (libraryFilter !== "all" && !clipTracks(clip).includes(libraryFilter)) setLibraryFilter("all");
    openInEditor(draft, group, displaced);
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
    setHardwareOpen(false);
    closeJog();
    setClock(0);
    history.current = { past: [], future: [] };
    setEditor(openDraft(fresh(), profile));
    setSelectedItemId(null);
    setLibraryFilter("all");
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
  async function start() {
    stop();
    const generation = token.current,
      timeline = doc.current;
    showTimeline();
    const end = Math.max(
      0,
      ...timeline.items.map((i) => i.startMs + i.durationMs),
      (wave?.buffer.duration ?? 0) * 1000,
    );
    if (!end) {
      notify("先从动作库加入动作，或导入音乐");
      return;
    }
    const from = position.current >= end ? 0 : position.current;
    let clock = () => performance.now();
    if (wave) {
      const ctx = audio.current!;
      await ctx.resume();
      if (generation !== token.current) return;
      clock = () => ctx.currentTime * 1000;
      if (from < wave.buffer.duration * 1000) {
        const s = ctx.createBufferSource();
        s.buffer = wave.buffer;
        s.connect(ctx.destination);
        s.start(0, from / 1000);
        source.current = s;
      }
    }
    runPlayback(from, end, clock, compileTimeline(timeline, profile), setClock);
  }
  function runPlayback(from: number, end: number, clock: () => number,
    poseAt: (ms: number) => Pose, draw: (ms: number) => void) {
    const startAt = clock() - from;
    const run: Playback = {
      position: () => clamp(clock() - startAt, 0, end),
      draw,
    };
    playback.current = run;
    setPlaying(true);
    const sendTick = (t = run.position()) => {
      if (playback.current !== run) return;
      if (t >= end) {
        stop();
        return;
      }
      if (sendEnabled.current) frameOutput.push(poseAt(t));
    };
    startPlaybackTimers(timers.current, () => playback.current === run, sendTick, (t = run.position()) => {
      if (t >= end) {
        stop();
        return;
      }
      draw(t);
    }, from);
  }
  const diagnostics = useMemo(() => evaluateTimelineDiagnostics(p, profile), [p, profile]);
  const calibrationAngles = port ? lastAngles : previewAngles;
  const overLimitServoIds = useMemo(() => [
    ...(hardwareOpen ? [] : diagnostics.violations.flatMap(v => v.servoIds)),
    ...profile.servos.filter(s => {
      const a = calibrationAngles[endpoint(s)];
      return a < s.min || a > s.max;
    }).map(s => s.id),
  ], [calibrationAngles, profile, diagnostics, hardwareOpen]);
  function config() {
    if (!hardwareOpen) {
      enable(false);
      stop();
      setSelectedServoId(defaultServoForHighlight(profile, expandedGroup ?? "", selectedServoId));
      setHardwareOpen(true);
    }
  }
  function canCloseHardware() {
    const { dirty, busy } = hardwareEdits;
    return !busy && (!dirty || window.confirm("放弃未应用的硬件配置更改？"));
  }
  function closeHardware() {
    if (!canCloseHardware()) return;
    closeJog();
    setHardwareOpen(false);
    hardwareButton.current?.focus({ preventScroll: true });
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
    if (hardwareOpen && (a === "undo" || a === "redo" || a === "music")) return;
    if (hardwareOpen && (a === "new" || a === "open") && !canCloseHardware()) return;
    if (a === "exportArduino") {
      if (hardwareEdits.dirty || hardwareEdits.busy) { notify("请先应用或放弃硬件配置更改，再导出 Arduino 程序"); return; }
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
      config();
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
      closeJog();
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
      showEditedDraft(after);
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
    closeJog();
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
      <header className="toolbar" data-hardware={hardwareOpen}>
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
            <button key={a} disabled={switching || (a === "exportArduino" && (!confirmed || hardwareEdits.dirty || hardwareEdits.busy))}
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
            disabled={hardwareOpen || !history.current.past.length}
            onClick={undo}
          >
            <Undo2 size={16} />
          </button>
          <button
            aria-label="重做"
            title="重做"
            disabled={hardwareOpen || !history.current.future.length}
            onClick={redo}
          >
            <Redo2 size={16} />
          </button>
        </div>
        {port && <EmergencyStop onStop={emergencyStop} />}
        {!hardwareOpen && <button
          className="port-pill"
          onClick={() =>
            port ? void safe(() => window.studio.disconnect()) : config()
          }
        >
          <i className={"dot " + (port ? "green" : "")} />
          {port ? port.split(/[\\/]/).pop() : "串口未连接"}
        </button>}
        <button className="hardware-btn" ref={hardwareButton} aria-pressed={hardwareOpen} disabled={switching || hardwareEdits.busy}
          onClick={() => hardwareOpen ? closeHardware() : config()}>
          <Settings2 size={15} />
          硬件配置
        </button>
      </header>
      {!hardwareOpen && (!confirmed || missingBoard) && (
        <div role="alert" className="hardware-warning">
          {profileStatus === "loading" && "正在读取接线档案。"}
          {profileNeedsReview && review!.warnings.join(" ")}
          {!confirmed && profileWarning}
          {missingBoard && boardWarning}
          <button onClick={() => config()}>硬件配置</button>
        </div>
      )}
      <div className="workspace" data-mode={hardwareOpen ? "hardware" : "studio"} inert={switching}>
        <Viewport
          pose={pose}
          profile={profile}
          hardwareOpen={hardwareOpen}
          selectedServoId={selectedServoId}
          angles={hardwareOpen ? calibrationAngles : undefined}
          connected={!!port}
          routingDraft={hardwareOpen ? hardwareEdits.draft : null}
          shortcutsDisabled={switching || exportOpen}
          overLimitServoIds={overLimitServoIds}
          onShaftInfo={next => setShaftInfo({ ...servoSpecs, ...next })}
          onSelectServo={setSelectedServoId}
          onCloseHardware={closeHardware}
          activeGroup={expandedGroup}
          onPick={selectGroup}
          onManipulate={manipulateDraft}
        />
        <div className="studio-panes" inert={hardwareOpen}>
          <aside className="inspector editor-pane" aria-labelledby="editor-heading">
            <header className="pane-head">
              <h2 id="editor-heading"><SlidersHorizontal size={15} />动作编辑</h2>
              <button title="新建动作" onClick={newDraft}><Plus size={14} />新建动作</button>
            </header>
            <div className="editor editor-content">
              <Editor
                state={editor}
                profile={profile}
                diagnostics={diagnostics}
                update={updateDraft}
                project={p}
                active={active}
                setActive={setActive}
                onExpandedGroupChange={setExpandedGroup}
                selectSignal={signal}
                follow={p.follow}
                onFollow={() => commit({ ...p, follow: !p.follow })}
                onSave={saveClip}
              />
            </div>
          </aside>
          <aside className="inspector library-pane" aria-labelledby="library-heading">
            <header className="pane-head">
              <h2 id="library-heading">
                <LibraryBig size={15} />动作库
                <small title={p.clips.length + " 个动作"}>{p.clips.length}</small>
              </h2>
              <select
                aria-label="轨道分类"
                value={libraryFilter}
                onChange={e => setLibraryFilter(e.target.value as Track | "all")}
              >
                <option value="all">全部轨道</option>
                {tracks.map(t => <option key={t} value={t}>{trackNames[t]}</option>)}
              </select>
            </header>
            <Library
              project={p}
              filter={libraryFilter}
              selectedClipId={editor.draft.id}
              playingClipId={playing && view.kind === "clip" ? view.clipId : null}
              play={playLibraryClip}
              select={selectLibraryClip}
              add={(c) => put(c)}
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
          </aside>
        </div>
        <Timeline
          selectedId={selectedItemId}
          onSelectItem={selectTimelineItem}
          ghost={dragProject !== p ? dragProject : null}
          onDragProject={next => { if (doc.current === p) setDragProject(next); }}
          switching={switching || hardwareOpen}
          p={p}
          profile={profile}
          diagnostics={diagnostics}
          wave={wave}
          time={time}
          showPlayhead={showPlayhead}
          playing={playing && view.kind === "timeline"}
          shortcuts={!switching && !hardwareOpen && !exportOpen}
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
        <Hardware
          open={hardwareOpen}
          focusServoId={selectedServoId} onSelectServo={setSelectedServoId}
          onEditState={setHardwareEdits} shaftInfo={shaftInfo}
          profile={profile} profileStatus={profileStatus} review={review}
          onReview={v => { enable(false); stop(); setReview(v); }}
          pose={pose} angles={calibrationAngles} onPreview={previewJog}
          boardStatus={boardStatus} emergency={emergency} port={port} logs={logs}
          close={closeHardware} save={saveProfile} notify={notify}
        />
      </div>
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
