import { compileClip, compileTimeline, instanceKey, itemStepTimings, rest, type Clip, type Project } from "../shared/model";
import type { Profile } from "../shared/hardware";

// Use the selected instance's real lead-in and overlapping modules where
// present. The editor's segment duration controls this one-shot audition.
export function gazePreview(project: Project, clip: Clip, index: number, selectedId: string | null, profile: Profile) {
  const step = clip.steps[index];
  if (!step?.gazePath || step.durationMs <= 0) return null;
  const item = project.items.find(i => i.id === selectedId && i.clipId === clip.id);
  const gaze = item && project.items.find(i => i.track === "gaze" && instanceKey(i) === instanceKey(item));
  if (gaze) {
    const timing = itemStepTimings(clip, gaze)[index];
    const at = compileTimeline({ ...project, clips: project.clips.map(c => c.id === clip.id ? clip : c) }, profile);
    const start = gaze.startMs + timing.offsetMs;
    return {
      duration: step.durationMs, timelineEnd: start + timing.durationMs,
      at: (ms: number) => at(start + ms / step.durationMs * timing.durationMs),
    };
  }
  const at = compileClip(clip, rest, project.follow, profile);
  return { duration: step.durationMs, timelineEnd: null, at: (ms: number) => at(step.offsetMs + ms) };
}
