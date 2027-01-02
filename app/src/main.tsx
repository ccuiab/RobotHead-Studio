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
  instanceKey,
  clipTracks,
  groupIds,
  groups,
  tracks,
  trackNames,
  itemStepTimings,
  rest,
  preset,
  type Pose,
  type Sparse,
  type Project,
  type Clip,
  type Item,
  type Group,
  type Track,
} from "../core/model";
import { insertClip, storeClip } from "../core/timeline";
import { compileTimeline, compileClip, diagnoseMotion } from "../core/motion";
import {
  boardWarning,
  endpoint,
  profileConfirmed,
  profileWarning,
  validProfile,
  type ProfileData,
  type ProfileStatus,
  type Profile,
} from "../core/hardware";
import type { Action } from "../electron/bridge";
import { inspectionTime, timelineInterferences } from "../core/interference";
import Viewport, { defaultServoForHighlight } from "./viewport/Viewport";
import type { ShaftInfo } from "./hardware/servoLayout";
import { servoSpecs } from "../core/servoSpecs";
import { Editor, Library } from "./editor/Editor";
import {
  StudioHistory, type HistoryStep, type ProjectStep,
  draftChanged,
  openDraft,
  standaloneDraftPose,
  timelineEditorSelection,
  type DraftState,
} from "./editor/studioHistory";
import Timeline from "./editor/Timeline";
import ExportDialog from "./ExportDialog";
import type { Firmware } from "../core/arduinoExport";
import Hardware, { type HardwareEditState } from "./hardware/Hardware";
import EmergencyStop from "./EmergencyStop";
import { usePlayback, type Wave } from "./transport";
import { useRobot } from "./hardware/useRobot";
import { manualStep } from "./editor/gazeStroke";
import { gazePreview } from "./editor/gazePreview";
import "./studio.css";
import "./hardware/motors.css";
import "./hardware/calibrationTargets.css";
import "./editor/gazePath.css";

declare const __FIRMWARE__: Firmware;

const fresh = () => preset("", { gaze_lr: rest.gaze_lr, gaze_ud: rest.gaze_ud }, 500);
type ViewportSource =
  | { kind: "timeline" }
  | { kind: "draft" }
  | { kind: "clip"; pose: Pose };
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
  const playback = usePlayback();
  const { time, position, setClock, playing, playbackPose, paintMarker, previewRun,
    previewKind, previewOnce, cancelPreview, decode } = playback;
  const [libraryFilter, setLibraryFilter] = useState<Track | "all">("all");
  const [active, setActive] = useState<Group>("gaze"),
    [signal, setSignal] = useState(0),
    [expandedGroup, setExpandedGroup] = useState<Group | null>("gaze");
  const [notice, setNotice] = useState("");
  const notify = (msg: string) =>
    setNotice(
      msg.replace(
        /^Error: (?:Error invoking remote method '[^']+': Error: )?/,
        "",
      ),
    );
  const robot = useRobot(notify, playback.isPlaying);
  const { profile, port, calibration, emergency, boardStatus, missingBoard, logs, sync,
    angles: calibrationAngles, frameOutput } = robot;
  const [editor, renderEditor] = useState(() => openDraft(fresh(), profile));
  const currentEditor = useRef(editor);
  const [dragProject, setDragProject] = useState<Project | null>(null);
  const [view, setView] = useState<ViewportSource>(timelineView);
  // Drag previews can change the visible pose but never the playback/export source.
  const motion = useMemo(() => compileTimeline(p, profile), [p, profile]);
  const diagnostics = useMemo(() => diagnoseMotion(motion), [motion]);
  const ghost = useMemo(() => dragProject && dragProject !== p
    ? compileTimeline(dragProject, profile) : null, [dragProject, p, profile]);
  const timelineAt = ghost ?? motion;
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
      ? ".hardware-panel, .servo-dock, .hardware-footer"
      : ".studio-panes, .timeline";
    for (const panel of area.querySelectorAll(panels))
      animations.push(panel.animate([{ opacity: .35 }, { opacity: 1 }], timing));
    return () => animations.forEach(animation => animation.cancel());
  }, [hardwareOpen]);
  const hardwareButton = useRef<HTMLButtonElement>(null);
  const [deviceHost, setDeviceHost] = useState<HTMLDivElement | null>(null);
  const [motionHost, setMotionHost] = useState<HTMLDivElement | null>(null);
  const [previewHost, setPreviewHost] = useState<HTMLDivElement | null>(null);
  const [hardwareEdits, setHardwareEdits] = useState<HardwareEditState>({ dirty: false, busy: false, draft: null });
  const showPlayhead = view.kind === "timeline" && !hardwareOpen;
  const [selectedServoId, setSelectedServoId] = useState(() => defaultServoForHighlight(profile, expandedGroup ?? ""));
  const [shaftInfo, setShaftInfo] = useState<Record<string, ShaftInfo>>(() => ({ ...servoSpecs }));
  const [profileStatus, setProfileStatus] = useState<ProfileStatus>("loading");
  const [review, setReview] = useState<ProfileData | null>(null);
  const profileNeedsReview = !!review?.needsReview;
  const confirmed = profileConfirmed(profileStatus, profileNeedsReview);
  const [wave, setWave] = useState<Wave | null>(null);
  const pendingWave = useRef<Promise<Wave | null> | null>(null);
  const linkedAudio = useRef<string | null>(null);
  const sessionId = useRef(0),
    importSeq = useRef(0),
    waveRevision = useRef(0);
  // Playback has its own 40 ms clock. Drag ghosts and hardware jogs are visual only here.
  useLayoutEffect(() => {
    if (sync && frameOutput.enabled && !emergency && !playing && !dragProject && !hardwareOpen)
      frameOutput.push(pose);
  }, [sync, emergency, playing, dragProject, hardwareOpen, pose, frameOutput]);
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
  const expandGroup = useCallback((group: Group | null) => {
    if (group !== "gaze" && previewRun.current?.kind === "gaze") cancelPreview();
    setExpandedGroup(group);
  }, [cancelPreview]);
  function stop() {
    setDragProject(null);
    if (playback.isPlaying()) frameOutput.cancel();
    playback.stop();
  }
  function goOffline() {
    robot.disableSync();
    stop();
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
    robot.disableSync();
    seek(ms);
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
  function baseline(id: string) {
    return doc.current.clips.find(c => c.id === id) ?? { ...fresh(), id };
  }
  function setEditor(next: DraftState) {
    history.current.remember(next);
    currentEditor.current = next;
    renderEditor(next);
  }
  function showEditedDraft(next: DraftState) {
    setEditor(next);
    setView({ kind: "draft" });
  }
  function updateDraft(next: DraftState, field?: string) {
    const before = currentEditor.current;
    if (field !== undefined) {
      next = { ...next, modified: draftChanged(next.draft, baseline(next.draft.id)) };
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
    if (view.kind === "timeline" && field === undefined && !next.modified) {
      const item = doc.current.items.find(i => i.id === selectedItemId && i.clipId === next.draft.id);
      if (item) {
        setEditor(next);
        const step = itemStepTimings(next.draft, item)[next.selectedStep];
        const clash = interferences.find(c => c.sources.some(s =>
          instanceKey(s.item) === instanceKey(item) && s.stepIndex === next.selectedStep));
        if (clash) return inspectInterference(inspectionTime(clash));
        setClock(item.startMs + (step.offsetMs + step.durationMs));
        return;
      }
    }
    showEditedDraft(next);
  }
  function discardDraft() {
    const before = currentEditor.current;
    const after = openDraft(baseline(before.draft.id), profile);
    after.selectedStep = Math.min(before.selectedStep, after.draft.steps.length - 1);
    record({ kind: "draft", before, after, field: "", when: performance.now() });
    stop();
    showEditedDraft(after);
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
  }
  function travel(direction: "before" | "after") {
    const step = history.current.travel(direction);
    if (!step) return;
    if (step.kind === "draft") {
      stop();
      const restored = step[direction];
      if (restored.draft.id !== currentEditor.current.draft.id) {
        selectGroup(clipTracks(restored.draft)[0] ?? "gaze");
        setSelectedItemId(null);
      }
      showEditedDraft(restored);
      return;
    }
    const edit = step.editor;
    const id = currentEditor.current.draft.id;
    if (edit && (id === edit.before.draft.id || id === edit.after.draft.id)) {
      showEditedDraft(edit[direction]);
    }
    install(step[direction]);
    if (step.timeline || step.audio) showTimeline();
    if (step.audio) void restoreAudio(step.audio[direction]);
  }
  const undo = () => travel("before"),
    redo = () => travel("after");
  const pendingDraft = () => history.current.drafts.size > 0;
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
  function openInEditor(state: DraftState, group: Group) {
    setEditor(state);
    selectGroup(group);
  }
  function selectLibraryClip(c: Clip) {
    stop();
    const state = history.current.drafts.get(c.id) ?? openDraft(c, profile);
    setSelectedItemId(null);
    setView({ kind: "draft" });
    openInEditor(state, clipTracks(state.draft)[0] ?? "gaze");
  }
  function previewLibraryClip(c: Clip) {
    // Disable sync before changing selection so neither the initial nor the
    // final pose can enter the live frame queue.
    robot.disableSync();
    selectLibraryClip(c);
    const clip = currentEditor.current.modified ? currentEditor.current.draft : c;
    const at = compileClip(clip, rest, doc.current.follow, profile);
    setView({ kind: "clip", pose: at(clip.durationMs) });
    previewOnce("action", clip.durationMs, at);
  }
  function newDraft() {
    selectLibraryClip(fresh());
  }
  function previewGazePath(clip: Clip, stepIndex: number) {
    goOffline();
    const preview = gazePreview(doc.current, clip, stepIndex, profile);
    if (!preview || hardwareOpen || switching) return;
    setView({ kind: "draft" });
    previewOnce("gaze", preview.duration, preview.at);
  }
  function selectTimelineItem(item: Item | null, intent: "press" | "activate") {
    setSelectedItemId(item?.id ?? null);
    if (!item) return;
    const clip = doc.current.clips.find(c => c.id === item.clipId);
    if (!clip) return;
    const issue = interferences.find(c => c.sources.some(s => s.item.id === item.id));
    const previous = history.current.drafts.get(clip.id) ?? currentEditor.current;
    const { draft, group, time } = timelineEditorSelection(previous, clip, item, profile);
    if (issue) {
      // A prior, held action can finish long before its contact. Inspect
      // the combined pose of the saved timeline.
      if (intent === "activate") inspectInterference(inspectionTime(issue));
      else { stop(); frameOutput.cancel(); }
    } else {
      stop();
      showTimeline();
      if (intent === "activate") setClock(time);
      else frameOutput.cancel();
    }
    if (libraryFilter !== "all" && !clipTracks(clip).includes(libraryFilter)) setLibraryFilter("all");
    openInEditor(draft, group);
  }
  function reset(next: Project, path: string | null, decoded: Wave | null) {
    sessionId.current++;
    importSeq.current++;
    currentPath.current = path;
    pendingWave.current = null;
    linkedAudio.current = decoded?.path ?? null;
    setWave(decoded);
    saved.current = next;
    robot.disableSync();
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
  function start() {
    stop();
    showTimeline();
    const timeline = doc.current === motion.project ? motion : compileTimeline(doc.current, profile);
    if (frameOutput.enabled) {
      const checks = timeline === motion ? diagnostics : diagnoseMotion(timeline);
      if (checks.speedWarnings.length)
        notify("Some actions may be too fast for the servos. Select a marked action and use Fix Timing.");
    }
    return playback.play(timeline, pendingWave.current ?? wave, frameOutput, stop);
  }
  const modelProfile = hardwareOpen && hardwareEdits.preview ? hardwareEdits.preview : profile;
  const overLimitServoIds = useMemo(() => [
    ...(hardwareOpen ? [] : diagnostics.violations.flatMap(v => v.servoIds)),
    ...modelProfile.servos.filter(s => {
      const a = calibrationAngles[endpoint(s)];
      return a < s.min || a > s.max;
    }).map(s => s.id),
  ], [calibrationAngles, modelProfile, diagnostics, hardwareOpen]);
  function config() {
    if (!hardwareOpen) {
      goOffline();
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
    void robot.emergencyStop();
    stop();
  }
  async function action(a: Action) {
    if (fileBusy.current) return;
    if (hardwareOpen && (a === "undo" || a === "redo" || a === "music")) return;
    if (hardwareOpen && (a === "new" || a === "open") && !canCloseHardware()) return;
    if (a === "exportArduino") {
      if (hardwareEdits.dirty || hardwareEdits.busy) { notify("Apply or discard hardware changes before exporting."); return; }
      if (!confirmed) { notify(profileWarning); return; }
      goOffline();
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
          notify(pendingDraft() ? "Project saved. Unsaved drafts will be lost when you close the project." : "Project saved.");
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
    };
  }, []);
  function saveClip(c: Clip) {
    try {
      const next = storeClip(doc.current, c);
      const after = { ...editor, draft: c, modified: false };
      commit(next, {
        editor: { before: editor, after },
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
    robot.applyProfile(next);
  }
  async function saveProfile(next: Profile) {
    goOffline();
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
        <div className="device-host" ref={setDeviceHost} inert={switching} />
        <EmergencyStop onStop={port ? emergencyStop : undefined} />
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
          motionHost={setMotionHost}
          previewHost={setPreviewHost}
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
                onBeginGazeDraw={goOffline}
                onPreviewGazePath={previewGazePath}
                selectSignal={signal}
                follow={p.follow}
                onFollow={() => commit({ ...p, follow: !p.follow })}
                onSave={saveClip}
                onDiscard={discardDraft}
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
              drafts={history.current.drafts}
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
                const before = history.current.drafts.get(c.id) ?? openDraft(c, profile);
                const after = openDraft(fresh(), profile);
                commit(next, { editor: { before, after }, timeline: placed || undefined });
                if (editor.draft.id === c.id) {
                  setSelectedItemId(null);
                  showEditedDraft(after);
                }
                if (placed) showTimeline();
              }}
            />
          </aside>
        </div>
        <Timeline
          interferences={interferences}
          inspectInterference={inspectInterference}
          selectedId={selectedItemId}
          onSelectItem={selectTimelineItem}
          ghost={ghost}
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
          play={() => void safe(start)}
          pause={stop}
          seek={seek}
          zero={() => seek(0)}
          music={() => void safe(music)}
          commit={commitTimeline}
          add={put}
          notify={notify}
        />
        <Hardware
          open={hardwareOpen}
          deviceHost={deviceHost} motionHost={motionHost} previewHost={previewHost}
          beforeHardwareChange={goOffline}
          sync={sync}
          syncLocked={previewKind !== null}
          onSync={() => {
            if (previewRun.current || hardwareOpen || hardwareEdits.busy) return;
            robot.toggleSync(confirmed);
          }}
          focusServoId={selectedServoId} onSelectServo={setSelectedServoId}
          onEditState={setHardwareEdits} shaftInfo={shaftInfo}
          profile={profile} profileStatus={profileStatus} review={review}
          onReview={v => { goOffline(); setReview(v); }}
          angles={calibrationAngles}
          boardStatus={boardStatus} calibration={calibration} emergency={emergency} port={port} logs={logs}
          save={saveProfile} notify={notify}
        />
      </div>
      {exportOpen && (
        <ExportDialog
          motion={motion}
          firmware={__FIRMWARE__}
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
