import { defaults } from "./hardware";
import {
  newProject,
  insertClip,
  clipMinDuration,
  evaluateTimeline,
} from "./model";

export function demonstration(profile = defaults()) {
  let p = newProject();
  p.name = "扫视、眨眼与笑声";
  let start = 200;
  for (const name of [
    "向左看",
    "双眼眨眼",
    "向右看",
    "惊讶抬头",
    "大笑",
    "全部归自然位",
  ]) {
    const clip = p.clips.find((c) => c.name === name)!;
    const minimum = clipMinDuration(clip, profile, evaluateTimeline(p, start, profile));
    const durationMs = Math.max(clip.durationMs, minimum.minMs);
    p = insertClip(p, clip, start, durationMs);
    start += durationMs + 220;
  }
  return p;
}
