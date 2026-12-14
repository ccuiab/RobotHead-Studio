import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Menu,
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
  instanceKey,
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
  mappingChanged, frameInterlock,
  validProfile,
  type BoardStatus,
  type ProfileData,
  type ProfileStatus,
  type Profile,
} from "../shared/hardware";
import type { Action, AudioFile, CalibrationStatus } from "../shared/bridge";
import { inspectionTime, timelineInterferences } from "../shared/interference";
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
import firmwareSource from "../firmware/robot_head_nano/robot_head_nano.ino?raw";
import Hardware, { type HardwareEditState } from "./Hardware";
import EmergencyStop from "./EmergencyStop";
import { clearPlaybackTimers, frameThrottle, startPlaybackTimers, type PlaybackTimers } from "./transport";
import { StudioHistory, type HistoryStep, type ProjectStep } from "./studioHistory";
import { manualStep } from "./gazeStroke";
import { gazePreview } from "./gazePreview";
import { startOfflinePreview } from "./offlinePreview";
import "./studio.css";
import "./motors.css";
import "./calibrationTargets.css";
import "./gazePath.css";

const fresh = () => preset("", { gaze_lr: rest.gaze_lr, gaze_ud: rest.gaze_ud }, 500);
type Playback = {
  position: () => number;
  draw: (ms: number) => void;
};
type ViewportSource =
  | { kind: "timeline"; liveDraft?: boolean }
  | { kind: "draft" }
  | { kind: "clip"; pose: Pose };
type PreviewKind = "action" | "gaze";
const timelineView = { kind: "timeline" } as const;
function Studio() {
  const [p, setP] = useState<Project>(newProject),
    doc = useRef(p),
    saved = useRef<Project | null>(null);
  if (saved.current === null) saved.current = p;
  const currentPath = useRef<string | null>(null);
  const fileBusy = useRef(false),
    [switching, setSwitching] = useState(false);
  const projectName = useRef<HTMLInputElement>(null);
  const [, refreshSaved] = useState(0);
  const history = useRef<StudioHistory>(null!);
  history.current ??= new StudioHistory();
  const [time, setTime] = useState(0),
    position = useRef(0);
  const [playing, setPlaying] = useState(false);
  const playback = useRef<Playback | null>(null);
  const playbackPose = useRef<Pose | null>(null);
  const previewRun = useRef<{ kind: PreviewKind; cancel: () => void } | null>(null);
  const [previewKind, setPreviewKind] = useState<PreviewKind | null>(null);
  const paintMarker = useRef<((ms: number) => void) | null>(null);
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
  const interferences = useMemo(() => timelineInterferences(timelineAt), [timelineAt]);
  const pose = useMemo(() => {
    if (view.kind === "clip") return view.pose;
    if (view.kind === "draft") return standaloneDraftPose(editor, p.follow, profile);
    return timelineAt(time);
  }, [view, editor, p.follow, profile, timelineAt, time]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [hardwareOpen, setMode] = useState(false);
  const workspace = useRef<HTMLDivElement>(null);
  const previousStage = useRef<DOMRect | null>(null);
  function setHardwareOpen(open: boolean) {
    if (hardwareOpen === open) return;
    previousStage.current = workspace.current?.querySelector(".viewport-stage")?.getBoundingClientRect() ?? null;
    setMode(open);
  }
  useLayoutEffect(() => {
    const from = previousStage.current;
    previousStage.current = null;
    const area = workspace.current;
    const stage = area?.querySelector(".viewport-stage");
    if (!from || !area || !stage || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Keep the existing camera centred through the grid resize. On reversal
    // the starting rectangle includes the last painted transform.
    const to = stage.getBoundingClientRect();
    if (!to.height || !from.height) return;
    const x = from.x - to.x + (from.width - to.width) / 2;
    const y = from.y - to.y + (from.height - to.height) / 2;
    const timing = { duration: 190, easing: "cubic-bezier(.2,.7,.28,1)" };
    const animations = [stage.animate([
      { transform: `translate(${x}px, ${y}px) scale(${from.height / to.height})` },
      { transform: "none" },
    ], timing)];
    const panels = hardwareOpen
      ? ".hw-usb, .hw-boards, .hw-output .hw-controls, .hardware-panel, .servo-dock, .hardware-footer"
      : ".studio-panes, .timeline";
    for (const panel of area.querySelectorAll(panels))
      animations.push(panel.animate([{ opacity: .35 }, { opacity: 1 }], timing));
    return () => animations.forEach(animation => animation.cancel());
  }, [hardwareOpen]);
  const hardwareButton = useRef<HTMLButtonElement>(null);
  const [hardwareEdits, setHardwareEdits] = useState<HardwareEditState>({ dirty: false, busy: false, draft: null });
  const showPlayhead = view.kind === "timeline" && !hardwareOpen;
  const [selectedServoId, setSelectedServoId] = useState(() => defaultServoForHighlight(profile, expandedGroup ?? ""));
  const noCommands = useMemo<Record<string, number>>(() => ({}), []);
  const [shaftInfo, setShaftInfo] = useState<Record<string, ShaftInfo>>(() => ({ ...servoSpecs }));
  const [profileStatus, setProfileStatus] = useState<ProfileStatus>("loading");
  const [review, setReview] = useState<ProfileData | null>(null);
  const profileNeedsReview = !!review?.needsReview;
  const confirmed = profileConfirmed(profileStatus, profileNeedsReview);
  const [emergency, setEmergency] = useState(true), emergencyLock = useRef(true);
  const [calibration, setCalibration] = useState<CalibrationStatus>({ mode: "locked", revision: 0, angles: {} });
  const [boardStatus, setBoardStatus] = useState<BoardStatus>({ boards: [false, false], bench: false });
  const boardRef = useRef(boardStatus);
  const lastAngles = useRef<Record<string, number>>({});
  const [, refreshAngles] = useState(0);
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
  const pendingWave = useRef<Promise<Wave | null> | null>(null);
  const linkedAudio = useRef<string | null>(null);
  const sessionId = useRef(0),
    importSeq = useRef(0),
    waveRevision = useRef(0);
  const timers = useRef<PlaybackTimers>({ ticker: null, serialTimer: null }),
    token = useRef(0);
  const [frameOutput] = useState(() => frameThrottle<Pose>(async next => {
    if (!sendEnabled.current || emergencyLock.current) return;
    try {
      const reason = frameInterlock(profileRef.current, lastAngles.current);
      if (reason) throw Error(reason);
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
  const syncLockReason = port && !emergency ? frameInterlock(profile, lastAngles.current) : "";
  const missingBoard = !!port && onlineMask(boardStatus.boards) !== 3;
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
    paintMarker.current?.(t);
    setTime(t);
  }
  const cancelPreview = useCallback(() => {
    previewRun.current?.cancel();
    previewRun.current = null;
    setPreviewKind(null);
  }, []);
  function previewOnce(kind: PreviewKind, duration: number, at: (ms: number) => Pose) {
    const cancel = startOfflinePreview(duration, at, playbackPose, cancelPreview);
    previewRun.current = { kind, cancel };
    setPreviewKind(kind);
  }
  const expandGroup = useCallback((group: Group | null) => {
    if (group !== "gaze" && previewRun.current?.kind === "gaze") cancelPreview();
    setExpandedGroup(group);
  }, [cancelPreview]);
  function stop() {
    cancelPreview();
    setDragProject(null);
    const run = playback.current;
    if (run) {
      frameOutput.cancel();
      playbackPose.current = null;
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
  function seek(t: number) {
    stop();
    showTimeline();
    setClock(t);
  }
  function inspectInterference(ms: number) {
    enable(false);
    stop();
    setView({ kind: "timeline", liveDraft: !!liveDraft });
    setClock(ms);
  }
  function install(next: Project) {
    stop();
    doc.current = next;
    setP(next);
  }
  function record(step: HistoryStep) {
    history.current.record(step);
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
        last = h.last;
      if (
        field &&
        !h.canRedo &&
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
        const clash = field === undefined && interferences.find(c => c.sources.some(s =>
          instanceKey(s.item) === instanceKey(item) && s.stepIndex === next.selectedStep));
        if (clash) return inspectInterference(inspectionTime(clash));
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
      i === before.selectedStep ? manualStep(s, { ...values, ...patch }, touched.includes("gaze")) : s,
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
    const step = history.current.travel(direction, currentEditor.current);
    if (!step) return;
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
  const pendingDraft = () => currentEditor.current.modified || history.current.hasDrafts;
  const dirty = p !== saved.current || pendingDraft();
  useEffect(() => {
    window.studio.dirty(dirty || hardwareEdits.dirty);
    document.title = p.name + (dirty ? " *" : "") + " · RobotHead Studio";
  }, [dirty, p.name, hardwareEdits.dirty]);
  function selectGroup(g: Group) {
    cancelPreview();
    setActive(g);
    setExpandedGroup(g);
    setSignal(i => i + 1);
  }
  function openInEditor(state: DraftState, group: Group, displaced: boolean) {
    if (displaced) {
      record({ kind: "draft", displaced: true, before: currentEditor.current, after: state, field: "", when: performance.now() });
      notify("Draft kept. Undo to restore it.");
    }
    setEditor(state);
    selectGroup(group);
  }
  function selectLibraryClip(c: Clip) {
    stop();
    const before = currentEditor.current;
    const state = before.modified && before.draft.id === c.id ? before : openDraft(c, profile);
    setSelectedItemId(null);
    setView({ kind: "draft" });
    openInEditor(state, clipTracks(state.draft)[0] ?? "gaze", state !== before && before.modified);
  }
  function previewLibraryClip(c: Clip) {
    // Disable sync before changing selection so neither the initial nor the
    // final pose can enter the live frame queue.
    enable(false);
    selectLibraryClip(c);
    const clip = currentEditor.current.modified ? currentEditor.current.draft : c;
    const at = compileClip(clip, rest, doc.current.follow, profile);
    setView({ kind: "clip", pose: at(clip.durationMs) });
    previewOnce("action", clip.durationMs, at);
  }
  function newDraft() {
    selectLibraryClip(fresh());
  }
  function beginGazeDraw() {
    enable(false);
    stop();
  }
  function previewGazePath(clip: Clip, stepIndex: number) {
    beginGazeDraw();
    const preview = gazePreview(doc.current, clip, stepIndex, view.kind === "timeline" ? selectedItemId : null, profile);
    if (!preview || hardwareOpen || switching) return;
    if (preview.timelineEnd !== null) {
      setView({ kind: "timeline", liveDraft: true });
      setClock(preview.timelineEnd);
    } else setView({ kind: "draft" });
    previewOnce("gaze", preview.duration, preview.at);
  }
  function selectTimelineItem(item: Item | null, intent: "press" | "activate") {
    setSelectedItemId(item?.id ?? null);
    if (!item) return;
    const clip = doc.current.clips.find(c => c.id === item.clipId);
    if (!clip) return;
    const issue = interferences.find(c => c.sources.some(s => s.item.id === item.id));
    const { draft, group, time, displaced } = timelineEditorSelection(currentEditor.current, clip, item, profile);
    if (issue) {
      // A prior, held action can finish long before its contact. Inspect
      // the combined pose, keeping any draft that produced this warning.
      if (intent === "activate") inspectInterference(inspectionTime(issue));
      else { stop(); frameOutput.cancel(); }
      if (liveDraft?.modified && displaced) return;
    } else {
      stop();
      showTimeline();
      if (intent === "activate") setClock(time);
      else frameOutput.cancel();
    }
    if (libraryFilter !== "all" && !clipTracks(clip).includes(libraryFilter)) setLibraryFilter("all");
    openInEditor(draft, group, displaced);
  }
  function reset(next: Project, path: string | null, decoded: Wave | null) {
    sessionId.current++;
    importSeq.current++;
    currentPath.current = path;
    pendingWave.current = null;
    linkedAudio.current = decoded?.path ?? null;
    setWave(decoded);
    saved.current = next;
    enable(false);
    install(next);
    showTimeline();
    setHardwareOpen(false);
    setClock(0);
    history.current = new StudioHistory();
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
    pendingWave.current = path ? window.studio.reloadAudio(path).then(decode).catch(() => null) : null;
    if (!pendingWave.current) return;
    const decoded = await pendingWave.current;
    if (!current()) return;
    pendingWave.current = null;
    if (decoded) setWave(decoded);
    else {
      linkedAudio.current = null;
      notify("Couldn't read the audio. Import it again.");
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
      pendingWave.current = null;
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
    const soundtrack = pendingWave.current ? await pendingWave.current : wave;
    if (generation !== token.current) return;
    const end = Math.max(
      0,
      ...timeline.items.map((i) => i.startMs + i.durationMs),
      (soundtrack?.buffer.duration ?? 0) * 1000,
    );
    if (!end) {
      notify("Add an action or import audio first.");
      return;
    }
    const from = position.current >= end ? 0 : position.current;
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
    const poseAt = compileTimeline(timeline, profile);
    // The playback clock drives the live canvas and two marker nodes. Only
    // commit React's editing position at the boundaries of a run.
    setClock(from);
    runPlayback(from, end, clock, poseAt, setClock, ms => {
      playbackPose.current = poseAt(ms);
      position.current = ms;
      paintMarker.current?.(ms);
    });
  }
  function runPlayback(from: number, end: number, clock: () => number,
    poseAt: (ms: number) => Pose, draw: (ms: number) => void, paint = draw) {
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
      paint(t);
    }, from);
  }
  const diagnostics = useMemo(() => evaluateTimelineDiagnostics(p, profile), [p, profile]);
  const modelProfile = hardwareOpen && hardwareEdits.preview ? hardwareEdits.preview : profile;
  const calibrationAngles = !port ? noCommands : emergency ? calibration.angles : lastAngles.current;
  const overLimitServoIds = useMemo(() => [
    ...(hardwareOpen ? [] : diagnostics.violations.flatMap(v => v.servoIds)),
    ...modelProfile.servos.filter(s => {
      const a = calibrationAngles[endpoint(s)];
      return a < s.min || a > s.max;
    }).map(s => s.id),
  ], [calibrationAngles, modelProfile, diagnostics, hardwareOpen]);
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
    return !busy && (!dirty || window.confirm("Discard unapplied hardware changes?"));
  }
  function closeHardware() {
    if (!canCloseHardware()) return;
    setHardwareOpen(false);
    hardwareButton.current?.focus({ preventScroll: true });
  }
  function emergencyStop() {
    enable(false);
    emergencyLock.current = true;
    setEmergency(true);
    setCalibration({ mode: "stopping", revision: 0, angles: {} });
    void safe(async () => {
      try {
        await window.studio.send(["STOP"]);
        notify("Stop confirmed.");
      } catch {
        notify("Stop unconfirmed. Check the port.");
      }
    });
    stop();
  }
  async function action(a: Action) {
    if (fileBusy.current) return;
    if (hardwareOpen && (a === "undo" || a === "redo" || a === "music")) return;
    if (hardwareOpen && (a === "new" || a === "open") && !canCloseHardware()) return;
    if (a === "exportArduino") {
      if (hardwareEdits.dirty || hardwareEdits.busy) { notify("Apply or discard hardware changes before exporting."); return; }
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
          notify(pendingDraft() ? "Project saved. Save action drafts separately. Use Undo to recover an earlier draft." : "Project saved.");
        }
        return;
      }
      setSwitching(true);
      importSeq.current++;
      if (
        (doc.current !== saved.current || pendingDraft()) &&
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
          notify("Couldn't decode the audio. Import it again.");
        }
      } else if (file.project.audioPath)
        notify("Audio missing. Choose a file in the audio track.");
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
      if (!name) { enable(false); lastAngles.current = {}; }
    });
    const offBoards = window.studio.boards(status => {
      boardRef.current = status;
      setBoardStatus(status);
      enable(false);
      lastAngles.current = {};
    });
    const offCalibration = window.studio.calibration(setCalibration);
    const offAngles = window.studio.commanded(angles => {
      lastAngles.current = { ...lastAngles.current, ...angles };
      if (!playback.current) refreshAngles(v => v + 1);
    });
    const offEmergency = window.studio.emergency((locked) => {
      emergencyLock.current = locked;
      setEmergency(locked);
      if (locked) { enable(false); lastAngles.current = {}; }
    });
    const log = window.studio.log((s) =>
      setLogs((old) => [
        ...old.slice(-119),
        new Date().toLocaleTimeString("en-GB") + "  " + s,
      ]),
    );
    void safe(async () => {
      try {
        const v = await window.studio.profile("load");
        if (!v) throw Error("Couldn't load the hardware profile.");
        if (v.needsReview) setReview(v);
        else applyProfile(v.profile);
        setProfileStatus("ready");
      } catch (e) {
        setProfileStatus("error");
        throw e;
      }
    });
    return () => {
      waveRevision.current++;
      off();
      status();
      offEmergency();
      offBoards();
      offCalibration();
      offAngles();
      log();
      sendEnabled.current = false;
      frameOutput.cancel();
      playback.current = null;
      previewRun.current?.cancel();
      previewRun.current = null;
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
      notify("Saved " + c.name);
    } catch (error) {
      notify(String(error));
    }
  }
  function put(c: Clip, snappedStartMs?: number) {
    try {
      const start = snappedStartMs === undefined ? position.current : { snappedStartMs };
      commitTimeline(insertClip(doc.current, c, start));
      notify("Added to timeline: " + c.name);
    } catch (error) {
      notify(String(error));
    }
  }
  function applyProfile(next: Profile) {
    // A run started under the previous calibration has a different step trajectory.
    stop();
    if (mappingChanged(profileRef.current, next)) {
      lastAngles.current = {};
    }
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
    <main className="studio" data-windows={!!window.studio.showAppMenu}>
      <header className="toolbar" data-hardware={hardwareOpen}>
        <button className="app-menu" aria-label="Application menu" title="Application menu"
          aria-haspopup="menu" onClick={() => window.studio.showAppMenu?.()}>
          <Menu size={17} />
        </button>
        <div className="brand">
          <span className="brand-symbol" aria-hidden="true">
            <img src="./brand-mark.png" alt="" width={28} height={28} />
          </span>
          RobotHead <em>Studio</em>
        </div>
        <div className="project-title" inert={switching}>
          <input
            aria-label="Project name"
            key={p.name}
            defaultValue={p.name}
            ref={projectName}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
          {dirty && <span>*</span>}
        </div>
        <div className="tools" inert={switching}>
          {(
            [
              ["New project", "new", FilePlus2],
              ["Open project", "open", FolderOpen],
              ["Save project", "save", Save],
              ["Export Arduino", "exportArduino", Cpu],
            ] as const
          ).map(([label, a, Icon]) => (
            <button key={a} disabled={switching || (a === "exportArduino" && (!confirmed || hardwareEdits.dirty || hardwareEdits.busy))}
              aria-label={label}
              title={a === "exportArduino" && !confirmed ? profileWarning : label}
              onClick={() => void safe(() => action(a))}>
              <Icon size={15} />
              {a === "exportArduino" && <span>{label}</span>}
            </button>
          ))}
          <i />
          <button
            aria-label="Undo"
            title="Undo"
            disabled={hardwareOpen || !history.current.canUndo}
            onClick={undo}
          >
            <Undo2 size={16} />
          </button>
          <button
            aria-label="Redo"
            title="Redo"
            disabled={hardwareOpen || !history.current.canRedo}
            onClick={redo}
          >
            <Redo2 size={16} />
          </button>
        </div>
        {port && <EmergencyStop onStop={emergencyStop} />}
        <button className="port-pill" data-connected={!!port}
          title={port ? "Disconnect " + port : "Choose an Arduino port"}
          disabled={hardwareEdits.busy || switching}
          onClick={() => {
            if (port) void safe(() => window.studio.disconnect());
            else if (hardwareOpen) workspace.current?.querySelector<HTMLSelectElement>(".connection select")?.focus();
            else config();
          }}>
          <i className={"dot " + (port ? "green" : "")} />
          {port ? "Connected" : "Offline"}
        </button>
        <button className="hardware-btn" aria-label="Hardware" title="Hardware" ref={hardwareButton} aria-pressed={hardwareOpen} disabled={switching || hardwareEdits.busy}
          onClick={() => hardwareOpen ? closeHardware() : config()}>
          <Settings2 size={15} />
          <span>Hardware</span>
        </button>
      </header>
      {!hardwareOpen && profileStatus !== "loading" && (!confirmed || missingBoard) && (
        <div role="alert" className="hardware-warning">
          {profileNeedsReview && review!.warnings.join(" ")}
          {!confirmed && profileWarning}
          {missingBoard && boardWarning}
          <button onClick={() => config()}>Hardware</button>
        </div>
      )}
      <div className="workspace" ref={workspace} data-mode={hardwareOpen ? "hardware" : "studio"}
        data-gaze-preview={previewKind === "gaze"} data-action-preview={previewKind === "action"} inert={switching}>
        <Viewport
          pose={hardwareOpen ? rest : pose}
          playbackPose={hardwareOpen ? undefined : playbackPose}
          profile={modelProfile}
          profileReady={confirmed}
          hardwareOpen={hardwareOpen}
          selectedServoId={selectedServoId}
          angles={hardwareOpen ? calibrationAngles : undefined}
          reference={hardwareOpen ? hardwareEdits.reference : undefined}
          connected={!!port}
          routingDraft={hardwareOpen ? hardwareEdits.draft : null}
          shortcutsDisabled={switching || exportOpen}
          overLimitServoIds={overLimitServoIds}
          onShaftInfo={next => setShaftInfo({ ...servoSpecs, ...next })}
          onSelectServo={id => { if (!hardwareEdits.busy) setSelectedServoId(id); }}
          onCloseHardware={closeHardware}
          activeGroup={expandedGroup}
          onPick={selectGroup}
          onManipulate={manipulateDraft}
        />
        <div className="studio-panes" inert={hardwareOpen}>
          <aside className="inspector editor-pane" aria-labelledby="editor-heading">
            <header className="pane-head">
              <h2 id="editor-heading"><SlidersHorizontal size={15} />Action</h2>
              <button title="New action" onClick={newDraft}><Plus size={14} />New</button>
            </header>
            <div className="editor editor-content">
              <Editor
                selectedItemId={selectedItemId}
                interferences={interferences}
                state={editor}
                profile={profile}
                update={updateDraft}
                project={p}
                active={active}
                setActive={setActive}
                onExpandedGroupChange={expandGroup}
                onBeginGazeDraw={beginGazeDraw}
                onPreviewGazePath={previewGazePath}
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
                <LibraryBig size={15} />Actions
                <small title={p.clips.length + " actions"}>{p.clips.length}</small>
              </h2>
              <select
                aria-label="Filter actions by part"
                value={libraryFilter}
                onChange={e => setLibraryFilter(e.target.value as Track | "all")}
              >
                <option value="all">All parts</option>
                {tracks.map(t => <option key={t} value={t}>{trackNames[t]}</option>)}
              </select>
            </header>
            <Library
              project={p}
              filter={libraryFilter}
              selectedClipId={editor.draft.id}
              select={previewLibraryClip}
              add={(c) => put(c)}
              remove={(c) => {
                const placed = p.items.some(i => i.clipId === c.id);
                if (placed && !confirm("Delete this action and all its uses in the timeline?")) return;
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
          interferences={interferences}
          inspectInterference={inspectInterference}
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
          paintMarker={paintMarker}
          showPlayhead={showPlayhead}
          playing={playing && view.kind === "timeline"}
          shortcuts={!switching && !hardwareOpen && !exportOpen}
          sync={sync}
          syncLocked={previewKind !== null || !!syncLockReason}
          syncLockReason={syncLockReason}
          onSync={() => {
            if (previewRun.current) return;
            if (!port) {
              notify("Connect a USB port in Hardware.");
              return;
            }
            if (!confirmed) { notify(profileWarning); return; }
            if (missingBoard) { notify(boardWarning); return; }
            if (emergencyLock.current) {
              notify("Motion is locked. Check the mechanism, then select Go Home.");
              return;
            }
            const reason = frameInterlock(profileRef.current, lastAngles.current);
            if (reason) { notify(reason); return; }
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
          pose={rest} angles={calibrationAngles}
          boardStatus={boardStatus} calibration={calibration} emergency={emergency} port={port} logs={logs}
          save={saveProfile} notify={notify}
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
          <button aria-label="Dismiss" title="Dismiss" onClick={() => setNotice("")}>
            <X size={14} />
          </button>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Studio />);
