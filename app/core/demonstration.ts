import { defaults } from "./hardware";
import {
  newProject,
  preset,
  blinkClip,
  rest,
  browMacros,
  mouth,
  mouthMacros,
  values,
  uid,
  type Clip,
  type Sparse,
} from "./model";
import { insertClip } from "./timeline";
import { clipMinDuration, evaluateTimeline } from "./motion";

export function projectWithPresets() {
  return {
    ...newProject(),
    clips: [
      preset("Look Left", { gaze_lr: 0 }, 500),
      preset("Look Right", { gaze_lr: 1 }, 500),
      preset("Look Up", { gaze_ud: 1 }, 500),
      preset("Close Eyes", values("lids", [0, 0, 0, 0]), 500),
      preset("Open Eyes", values("lids", [.5, .5, .5, .5]), 500),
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
export const DEMO_DURATION_MS = 61200;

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
function sweep(name: string, ms: number, ...points: [number, number][]) {
  const clip = preset(name, look(...points.at(-1)!), ms);
  clip.steps[0].gazePath = points.map(([x, y]) => ({ x, y }));
  return clip;
}

export function demonstration() {
  let p = projectWithPresets();
  p.name = "The Entertainer";
  p.audioPath = DEMO_AUDIO;
  p.clips.unshift(
    phrase("Follow the Sound",
      [300, 300, look(.12, .86)], [1500, 420, look(.87, .6)],
      [2700, 330, look(.34, .16)], [4050, 480, look(.5, .5)]),
    phrase("Brow Wave",
      [300, 300, brow("Raise Left")], [900, 300, brow("Neutral")],
      [1500, 210, brow("Raise Right")], [2250, 350, brow("Neutral")]),
    phrase("Sing Along",
      [280, 280, jaw(.56)], [610, 190, jaw(.2)],
      [880, 260, jaw(.72)], [1230, 330, jaw(.06)]),
    phrase("Sly Grin",
      [450, 450, grin("Smirk")], [1650, 500, grin("Smile")],
      [2850, 520, grin("Pucker")], [4200, 620, grin("Neutral")]),
    phrase("Eye Roll",
      [450, 450, look(.9, .52)], [900, 300, look(.55, .93)],
      [1500, 370, look(.1, .57)], [2250, 420, look(.5, .5)]),
    phrase("Hold Back a Laugh",
      [300, 300, brow("Frown")], [1200, 380, brow("Sad")],
      [1800, 320, brow("Surprise")], [2400, 410, brow("Neutral")]),
    phrase("Double Laugh",
      [300, 300, jaw(.6)], [630, 300, jaw(.12)],
      [900, 200, jaw(.5)], [1200, 300, jaw(0)]),
    phrase("Smiling Eyes",
      [300, 300, values("lids", [.3, .19, .3, .19])],
      [750, 230, values("lids", [.46, .4, .46, .4])],
      [1200, 260, values("lids", [.26, .14, .26, .14])],
      [1800, 350, values("lids", [.5, .5, .5, .5])]),
    phrase("Listen Closely",
      [270, 270, brow("Raise Left")], [1060, 370, values("brows", [.68, .38, .83, .39])],
      [1650, 260, brow("Raise Right")], [2400, 440, brow("Neutral")]),
    phrase("Quiet Reply",
      [300, 300, jaw(.29)], [750, 230, jaw(.1)],
      [1200, 240, jaw(.55)], [2100, 580, jaw(.02)]),
    phrase("Tongue Accent",
      [360, 360, jaw(.72)], [570, 150, { tongue_ud: .9 }],
      [780, 170, { tongue_ud: .5 }], [1130, 350, jaw(.04)]),
    phrase("Catch the Beat",
      [180, 180, values("lids", [.65, .54, .65, .54])],
      [830, 360, values("lids", [.47, .39, .47, .39])],
      [1230, 170, values("lids", [.24, .13, .51, .45])],
      [1680, 280, values("lids", [.5, .5, .5, .5])]),
    phrase("Crooked Smile",
      [530, 530, grin("Smirk")], [1360, 420, grin("Smile")],
      [2490, 610, mouth([.45, .8, .42, .65, .35, 1, .4, .85])],
      [3600, 680, grin("Neutral")]),
    sweep("Follow the Reed", 2430, [.09, .44], [.18, .62], [.34, .73],
      [.56, .75], [.72, .66], [.87, .45], [.82, .38], [.73, .41]),
    sweep("Trace the Run", 1830, [.76, .52], [.64, .69], [.47, .74],
      [.3, .65], [.24, .46], [.34, .3], [.49, .29], [.58, .4], [.5, .5]),
    preset("Right Wink", { lid_tr: 0, lid_br: 0 }, 480, true),
    preset("Breathe Out", { ...grin("Neutral"), ...jaw(0) }, 600),
  );

  // 2/4, quarter = 600 ms. Lead the note by the first step's travel time.
  const score: [number, string, number?][] = [
    // Three descending calls
    [0, "Follow the Sound"], [300, "Brow Wave"], [2240, "Blink"],
    [3000, "Frown"], [4050, "Startled"],
    // The piano jumps between E and C, with a pause for the answer.
    [4350, "Sly Grin"], [4520, "Sing Along"], [4950, "Eye Roll"],
    [5700, "Brow Wave"], [5840, "Blink"], [6920, "Sing Along"],
    [7650, "Look Left"], [8240, "Left Wink"], [8850, "Hold Back a Laugh"],
    [9320, "Sing Along"], [9500, "Look Right", 600], [10150, "Smile"],
    [10640, "Blink"], [11550, "Eye Roll"], [11700, "Double Laugh"],
    [12450, "Brow Wave"], [13640, "Blink"],
    // The wooden bars enter an octave up.
    [14100, "Follow the Sound"], [14120, "Sing Along"], [14650, "Sly Grin"],
    [15300, "Hold Back a Laugh"], [15600, "Smiling Eyes"], [16520, "Sing Along"],
    [18000, "Brow Wave"], [18450, "Eye Roll"], [18900, "Laugh"],
    [19040, "Left Wink"], [20100, "Double Laugh"], [20700, "Smiling Eyes"],
    [21450, "Double Laugh"], [21900, "Hold Back a Laugh"], [22650, "Look Left"],
    // The eyes turn before the reed answers.
    [23100, "Breathe Out"], [23240, "Blink"], [23670, "Follow the Reed"],
    [23700, "Quiet Reply"], [24150, "Crooked Smile"], [24300, "Listen Closely"],
    [25240, "Blink"], [26190, "Trace the Run"], [26250, "Quiet Reply"],
    [26550, "Catch the Beat"], [27300, "Hold Back a Laugh"], [28350, "Look Left"],
    [28440, "Tongue Accent"], [28650, "Smile"], [29760, "Listen Closely"],
    [29850, "Quiet Reply"], [29840, "Left Wink"], [30450, "Follow the Reed"],
    [32100, "Breathe Out"], [32540, "Blink"],
    // Short replies alternate between the reed and the bars.
    [33150, "Trace the Run"], [33300, "Brow Wave"], [33320, "Sing Along"],
    [33600, "Sly Grin"], [34500, "Catch the Beat"], [34590, "Tongue Accent"],
    [35400, "Look Left"], [35720, "Sing Along"], [36150, "Listen Closely"],
    [36508, "Right Wink"], [36750, "Follow the Reed"], [37020, "Quiet Reply"],
    [38250, "Crooked Smile"], [38700, "Smiling Eyes"], [39180, "Double Laugh"],
    [39300, "Trace the Run"], [39750, "Hold Back a Laugh"], [40440, "Tongue Accent"],
    [41440, "Blink"], [42150, "Startled"],
    // Reprise with the full ensemble
    [42900, "Brow Wave"], [42900, "Follow the Sound"], [42920, "Sing Along"],
    [43200, "Sly Grin"], [43920, "Left Wink"], [45320, "Sing Along"],
    [45750, "Listen Closely"], [46040, "Blink"], [46950, "Eye Roll"],
    [47700, "Double Laugh"], [47850, "Smile"], [48000, "Smiling Eyes"],
    [48840, "Brow Wave"], [48960, "Tongue Accent"], [49350, "Trace the Run"],
    [50400, "Breathe Out"], [51078, "Right Wink"],
    // A high flourish and one last wink before Home.
    [52350, "Eye Roll"], [52520, "Sing Along"], [52950, "Crooked Smile"],
    [53700, "Frown"], [54600, "Startled"], [54900, "Double Laugh"],
    [55650, "Eye Roll"], [55800, "Smiling Eyes"], [56100, "Double Laugh"],
    [57450, "Smile"], [57900, "Brow Wave"], [58500, "Double Laugh"],
    [58640, "Left Wink"],
    [DEMO_DURATION_MS - 800, "Go Home"],
  ];
  const library = new Map(p.clips.map(c => [c.name, c]));
  for (const [ms, name, durationMs] of score) {
    const clip = library.get(name);
    if (!clip) throw Error("Unknown demo action " + name);
    p = insertClip(p, clip, ms, durationMs);
    if (p.items.at(-1)!.startMs !== ms) throw Error("Overlapping demo action " + name + " at " + ms);
  }
  return p;
}
