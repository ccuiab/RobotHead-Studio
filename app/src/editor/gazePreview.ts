import { compileClip } from "../../core/motion";
import { rest, type Clip, type Project } from "../../core/model";
import type { Profile } from "../../core/hardware";

// Drawing a stroke auditions the editor draft independently of any placement.
export function gazePreview(project: Project, clip: Clip, index: number, profile: Profile) {
  const step = clip.steps[index];
  if (!step?.gazePath || step.durationMs <= 0) return null;
  const at = compileClip(clip, rest, project.follow, profile);
  return { duration: step.durationMs, at: (ms: number) => at(step.offsetMs + ms) };
}
