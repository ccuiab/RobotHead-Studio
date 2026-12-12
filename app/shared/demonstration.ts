import { defaults } from "./hardware";
import {
  newProject,
  browMacros, mouth, mouthMacros, values, uid, type Clip, type Sparse,
  insertClip,
  clipMinDuration,
  evaluateTimeline,
} from "./model";

export function legacyDemonstration(profile = defaults()) {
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

export const DEMO_AUDIO = "robothead-entertainer.ogg";
export const DEMO_DURATION_MS = 32400;

// Each cue gives the landing time and travel time in ms. The gaps are holds,
// editable independently of the motion in the ordinary four-step editor.
type Cue = [number, number, Sparse];
function phrase(name: string, ...cues: [Cue, Cue, Cue, Cue]): Clip {
  return {
    id: uid(), name, durationMs: cues[3][0],
    steps: cues.map(([at, durationMs, values]) => ({
      offsetMs: at - durationMs, durationMs, values,
      mode: "target", easing: "linear",
    })),
  };
}

const look = (lr: number, ud: number) => ({ gaze_lr: lr, gaze_ud: ud });
const brow = (name: string) => values("brows", browMacros[name]);
const grin = (name: string) => mouth(mouthMacros[name]);
const jaw = (jaw_open: number) => ({ jaw_open });

export function demonstration() {
  let p = newProject();
  p.name = "逗乐 · The Entertainer";
  p.audioPath = DEMO_AUDIO;
  p.clips.unshift(
    phrase("循声张望",
      [300, 300, look(.12, .86)], [1500, 350, look(.87, .6)],
      [2700, 330, look(.34, .16)], [4050, 480, look(.5, .5)]),
    phrase("左右挑眉",
      [300, 300, brow("左挑")], [900, 300, brow("自然")],
      [1500, 210, brow("右挑")], [2250, 350, brow("自然")]),
    phrase("切分轻唱",
      [150, 150, jaw(.56)], [480, 190, jaw(.06)],
      [750, 170, jaw(.72)], [1100, 210, jaw(.03)]),
    phrase("偷笑变脸",
      [450, 450, grin("歪嘴笑")], [1650, 500, grin("微笑")],
      [2850, 520, grin("嘟嘴")], [4200, 620, grin("自然")]),
    phrase("绕圈找拍",
      [450, 450, look(.9, .52)], [900, 300, look(.55, .93)],
      [1500, 370, look(.1, .57)], [2250, 420, look(.5, .5)]),
    phrase("忍俊不禁",
      [300, 300, brow("皱眉")], [1200, 380, brow("难过")],
      [1800, 260, brow("惊讶")], [2400, 410, brow("自然")]),
    phrase("开怀两声",
      [240, 240, jaw(.93)], [570, 200, jaw(.19)],
      [840, 190, jaw(.79)], [1200, 280, jaw(0)]),
    phrase("笑弯了眼",
      [300, 300, values("lids", [.6, .38, .6, .38])],
      [750, 230, values("lids", [.92, .8, .92, .8])],
      [1200, 260, values("lids", [.52, .28, .52, .28])],
      [1800, 350, values("lids", [1, 1, 1, 1])]),
  );

  // 2/4, quarter = 600 ms. Lead the note by the first step's travel time.
  const play = (ms: number, name: string) => {
    const clip = p.clips.find(c => c.name === name)!;
    const next = insertClip(p, clip, ms);
    if (next.items.at(-1)!.startMs !== ms) throw Error("演示动作重叠 " + name);
    p = next;
  };
  play(0, "循声张望");
  play(300, "左右挑眉");
  play(2320, "双眼眨眼");
  play(3000, "皱眉");
  play(4050, "惊讶抬头");

  // A: mouth the repeated E–C leaps, then pause for the answer.
  play(4350, "偷笑变脸");
  play(4650, "切分轻唱");
  play(4950, "绕圈找拍");
  play(5700, "左右挑眉");
  play(5920, "双眼眨眼");
  play(7050, "切分轻唱");
  play(7650, "向左看");
  play(8320, "左眼 Wink");
  play(8850, "忍俊不禁");
  play(9450, "切分轻唱");
  play(9600, "向右看");
  play(10150, "微笑");
  play(10720, "双眼眨眼");
  play(11550, "绕圈找拍");
  play(11760, "开怀两声");
  play(12450, "左右挑眉");
  play(13720, "双眼眨眼");

  // A′: the wooden bars answer an octave up. Shift focus to the eyes.
  play(14100, "循声张望");
  play(14250, "切分轻唱");
  play(14650, "偷笑变脸");
  play(15300, "忍俊不禁");
  play(15600, "笑弯了眼");
  play(16650, "切分轻唱");
  play(18000, "左右挑眉");
  play(18450, "绕圈找拍");
  play(18900, "大笑");
  play(19120, "左眼 Wink");
  play(20160, "开怀两声");
  play(20700, "笑弯了眼");
  play(21510, "开怀两声");
  play(21900, "忍俊不禁");
  play(22650, "向左看");
  play(23320, "双眼眨眼");

  // Tag: the high flourish, one last wink and a slow release.
  play(23550, "绕圈找拍");
  play(23850, "切分轻唱");
  play(24150, "偷笑变脸");
  play(24900, "皱眉");
  play(25800, "惊讶抬头");
  play(26160, "开怀两声");
  play(26850, "绕圈找拍");
  play(27000, "笑弯了眼");
  play(27360, "开怀两声");
  play(28650, "微笑");
  play(29100, "左右挑眉");
  play(29760, "开怀两声");
  play(29920, "左眼 Wink");
  play(DEMO_DURATION_MS - 800, "全部归自然位");
  return p;
}
