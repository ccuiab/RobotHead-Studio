import { defaults } from "./hardware";
import {
  newProject, preset, blinkClip, rest,
  browMacros, mouth, mouthMacros, values, uid, type Clip, type Sparse,
  insertClip,
  clipMinDuration,
  evaluateTimeline,
} from "./model";

export function projectWithPresets() {
  return {
    ...newProject(),
    clips: [
      preset("Look Left", { gaze_lr: 0 }, 500),
      preset("Look Right", { gaze_lr: 1 }, 500),
      preset("Look Up", { gaze_ud: 1 }, 500),
      preset("Close Eyes", values("lids", [0, 0, 0, 0]), 500),
      preset("Open Eyes", values("lids", [1, 1, 1, 1]), 500),
      blinkClip(),
      blinkClip(true),
      preset("Open Jaw", { jaw_open: 0.85 }, 500),
      preset("Close Jaw", { jaw_open: 0 }, 500),
      preset("Frown", values("brows", browMacros["Frown"]), 500),
      preset("Smile", mouth(mouthMacros["Smile"]), 650),
      preset("Lift Tongue", { tongue_ud: 0.95 }, 500),
      preset(
        "Startled",
        { gaze_ud: 1, ...values("brows", browMacros["Surprise"]) },
        750,
      ),
      preset("Laugh", { jaw_open: 0.9, ...mouth(mouthMacros["Smile"]) }, 1200),
      preset("Go Home", { ...rest }, 800),
    ],
  };
}

export function legacyDemonstration(profile = defaults()) {
  let p = projectWithPresets();
  p.name = "Look, Blink, Laugh";
  let start = 200;
  for (const name of [
    "Look Left",
    "Blink",
    "Look Right",
    "Startled",
    "Laugh",
    "Go Home",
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
  let p = projectWithPresets();
  p.name = "The Entertainer";
  p.audioPath = DEMO_AUDIO;
  p.clips.unshift(
    phrase("Follow the Sound",
      [300, 300, look(.12, .86)], [1500, 350, look(.87, .6)],
      [2700, 330, look(.34, .16)], [4050, 480, look(.5, .5)]),
    phrase("Brow Wave",
      [300, 300, brow("Raise Left")], [900, 300, brow("Neutral")],
      [1500, 210, brow("Raise Right")], [2250, 350, brow("Neutral")]),
    phrase("Sing Along",
      [150, 150, jaw(.56)], [480, 190, jaw(.06)],
      [750, 170, jaw(.72)], [1100, 210, jaw(.03)]),
    phrase("Sly Grin",
      [450, 450, grin("Smirk")], [1650, 500, grin("Smile")],
      [2850, 520, grin("Pucker")], [4200, 620, grin("Neutral")]),
    phrase("Eye Roll",
      [450, 450, look(.9, .52)], [900, 300, look(.55, .93)],
      [1500, 370, look(.1, .57)], [2250, 420, look(.5, .5)]),
    phrase("Hold Back a Laugh",
      [300, 300, brow("Frown")], [1200, 380, brow("Sad")],
      [1800, 260, brow("Surprise")], [2400, 410, brow("Neutral")]),
    phrase("Double Laugh",
      [240, 240, jaw(.93)], [570, 200, jaw(.19)],
      [840, 190, jaw(.79)], [1200, 280, jaw(0)]),
    phrase("Smiling Eyes",
      [300, 300, values("lids", [.6, .38, .6, .38])],
      [750, 230, values("lids", [.92, .8, .92, .8])],
      [1200, 260, values("lids", [.52, .28, .52, .28])],
      [1800, 350, values("lids", [1, 1, 1, 1])]),
  );

  // 2/4, quarter = 600 ms. Lead the note by the first step's travel time.
  const play = (ms: number, name: string) => {
    const clip = p.clips.find(c => c.name === name)!;
    const next = insertClip(p, clip, ms);
    if (next.items.at(-1)!.startMs !== ms) throw Error("Overlapping demo action " + name);
    p = next;
  };
  play(0, "Follow the Sound");
  play(300, "Brow Wave");
  play(2320, "Blink");
  play(3000, "Frown");
  play(4050, "Startled");

  // A: mouth the repeated E–C leaps, then pause for the answer.
  play(4350, "Sly Grin");
  play(4650, "Sing Along");
  play(4950, "Eye Roll");
  play(5700, "Brow Wave");
  play(5920, "Blink");
  play(7050, "Sing Along");
  play(7650, "Look Left");
  play(8320, "Left Wink");
  play(8850, "Hold Back a Laugh");
  play(9450, "Sing Along");
  play(9600, "Look Right");
  play(10150, "Smile");
  play(10720, "Blink");
  play(11550, "Eye Roll");
  play(11760, "Double Laugh");
  play(12450, "Brow Wave");
  play(13720, "Blink");

  // A′: the wooden bars answer an octave up. Shift focus to the eyes.
  play(14100, "Follow the Sound");
  play(14250, "Sing Along");
  play(14650, "Sly Grin");
  play(15300, "Hold Back a Laugh");
  play(15600, "Smiling Eyes");
  play(16650, "Sing Along");
  play(18000, "Brow Wave");
  play(18450, "Eye Roll");
  play(18900, "Laugh");
  play(19120, "Left Wink");
  play(20160, "Double Laugh");
  play(20700, "Smiling Eyes");
  play(21510, "Double Laugh");
  play(21900, "Hold Back a Laugh");
  play(22650, "Look Left");
  play(23320, "Blink");

  // Tag: the high flourish, one last wink and a slow release.
  play(23550, "Eye Roll");
  play(23850, "Sing Along");
  play(24150, "Sly Grin");
  play(24900, "Frown");
  play(25800, "Startled");
  play(26160, "Double Laugh");
  play(26850, "Eye Roll");
  play(27000, "Smiling Eyes");
  play(27360, "Double Laugh");
  play(28650, "Smile");
  play(29100, "Brow Wave");
  play(29760, "Double Laugh");
  play(29920, "Left Wink");
  play(DEMO_DURATION_MS - 800, "Go Home");
  return p;
}
