"""Scott Joplin, The Entertainer (1902), https://www.loc.gov/item/2023864238/
New stereo arrangement and synthesis with an original reed interlude. No recordings or soundfonts.
Run with Python 3, NumPy and FFmpeg with libvorbis. No app dependencies.
"""
import os
from pathlib import Path
import subprocess

import numpy as np

SR = 44100
TICK = .15  # sixteenth, 100 quarter notes per minute
rng = np.random.default_rng(1902)
mix = np.zeros((round(408 * TICK * SR), 2))


def add(tick, audio, pan=0):
    i = round(tick * TICK * SR)
    gain = np.sqrt([1 - pan, 1 + pan])
    mix[i:i + len(audio)] += audio[:len(mix) - i, None] * gain


def strike(tick, key, length, volume, voice="piano", pan=None):
    """A key, wood bar, bass string or reed. Durations use sixteenths."""
    f = 440 * 2 ** ((key - 69) / 12)
    t = np.arange(round(SR * (length * TICK + .42))) / SR
    end = np.maximum(t - length * TICK, 0)
    if voice == "reed":
        # Air onset, delayed vibrato and a gentle pitch scoop into held notes.
        phase = 2 * np.pi * f * (t - .0005 * (1 - np.exp(-t * 49))
                                 + .000095 * np.sin(2 * np.pi * 5.25 * t) * (1 - np.exp(-t * 6)))
        y = sum(a * np.sin(n * phase) for n, a in enumerate([1, .11, .37, .08, .13, .06, .05], 1))
        y += .012 * rng.normal(size=len(t))
        y *= (1 - np.exp(-t * 81)) * (.62 + .38 * np.exp(-t * 5)) * np.exp(-end / .049)
    else:
        if voice == "wood":
            modes = [(1, 1), (3.98, .33), (9.2, .12), (15.6, .035)]
            decay, release = .225, .08
        elif voice == "bass":
            modes = list(enumerate([1, .85, .4, .14, .18, .08, .04, .04], 1))
            decay, release = .45, .05
        else:
            modes = [(n * (1 + .000075 * n*n), a) for n, a in enumerate(
                [1, .6, .4, .2, .21, .115, .05, .073, .085, .04, .027, .045], 1)]
            decay, release = .66 * (330 / f) ** .32, .061
        y = np.zeros_like(t)
        for ratio, gain in modes:
            if ratio * f > 15000:
                continue
            phase = 2 * np.pi * f * ratio * t
            wave = np.sin(phase)
            if voice == "piano":
                wave = .54 * wave + .27 * np.sin(phase * 1.0019) + .19 * np.sin(phase * .9986)
            y += gain * wave * np.exp(-t * ratio ** .78 / decay)
        y += rng.normal(0, .075, len(t)) * np.exp(-t * 290)
        y *= (1 - np.exp(-t * 600)) * np.exp(-end / release)
    if pan is None:
        pan = {"reed": -.45, "wood": .53, "bass": -.04}.get(voice, (key - 65) * .017)
    add(tick + rng.uniform(0, .032), y * volume * rng.uniform(.95, 1.05), pan)


# Three falling calls and a chromatic pickup.
for bar in range(3):
    for i, note in zip([0, 1, 2, 4, 5, 6], [86, 88, 84, 81, 83, 79]):
        strike(8 * bar + i, note - 12 * bar, 1.5, .72 if i % 2 == 0 else .48, pan=[-.46, .46, -.13][bar])
        strike(8 * bar + i, note - 12 * bar - 12, 1.2, .31)
for i, k in enumerate([43, 47, 50, 53]):
    strike(24 + i, k, .95, .44)

# Onsets in sixteenths from the first downbeat. C5 anticipates the bar line.
theme = [
    (-3, 62), (-2, 63), (-1, 64), (0, 72), (3, 64), (4, 72), (7, 64),
    (8, 72), (14, 72), (15, 74), (16, 75), (17, 76), (19, 72),
    (20, 74), (21, 76), (23, 71), (24, 74), (27, 72),
    (29, 62), (30, 63), (31, 64), (32, 72), (35, 64), (36, 72),
    (39, 64), (40, 72), (45, 69), (46, 67), (47, 66), (48, 69),
    (50, 72), (52, 76), (55, 74), (56, 72), (58, 71), (60, 74),
]
tag = [(-3, 62), (-2, 63), (-1, 64), (0, 72), (3, 64), (4, 72),
       (7, 64), (8, 72), (12, 76), (14, 79), (16, 81), (19, 76),
       (20, 77), (22, 72), (24, 76), (26, 75), (27, 74), (28, 72),
       (30, 69), (32, 67), (34, 64), (36, 65), (37, 66), (38, 67),
       (39, 71), (40, 72)]
# Eight-bar reed question and a syncopated wooden-bar answer in F.
question = [
    (-3, 67), (-2, 69), (-1, 70), (0, 72), (3, 69), (5, 65), (7, 67),
    (8, 68), (11, 72), (14, 70), (15, 68), (16, 67), (20, 64), (23, 67),
    (24, 69), (27, 73), (28, 76), (31, 73), (32, 74), (34, 69), (36, 65),
    (39, 64), (40, 62), (43, 65), (45, 69), (46, 71), (48, 72),
    (52, 67), (55, 64), (56, 65), (58, 67), (60, 71),
]
answer = [
    (-3, 72), (-2, 76), (-1, 79), (0, 81), (2, 77), (4, 72), (7, 74),
    (8, 78), (10, 74), (12, 72), (14, 69), (16, 67), (17, 69), (18, 71),
    (20, 74), (23, 71), (24, 72), (28, 64), (30, 67), (32, 69), (35, 72),
    (36, 76), (38, 72), (40, 74), (43, 69), (44, 66), (46, 69),
    (48, 77), (50, 76), (52, 74), (54, 72), (56, 71), (58, 67), (60, 55),
]
sections = [(32, theme, .82), (96, theme, .94), (160, question, .74),
            (224, answer, .88), (288, theme, .94), (352, tag, 1)]
for start, phrase, strength in sections:
    for j, (i, key) in enumerate(phrase):
        gap = phrase[j+1][0] - i if j+1 < len(phrase) else (10 if phrase is tag else 1)
        v = strength * (1 if i % 4 == 0 else .82 if gap > 1 else .66)
        if phrase is question or (phrase is answer and 24 <= i < 40):
            strike(start+i, key, gap * .9, v, "reed")
            if gap >= 3:
                strike(start+i+1.95, key+12, .75, v * .33, "wood")
        else:
            strike(start+i, key, gap * .83, v)
            if start == 96 or phrase is answer or (phrase is tag and i >= 12):
                strike(start+i, key+12, gap * .63, v * .36, "wood")
            if start == 288 and gap >= 2:
                strike(start+i+.035, key, gap * .76, v * .42, "reed")
            if gap >= 3:
                strike(start+i, key-12, gap * .71, v * .31)

# Alternating bass, offbeat chords and brushes. Leave space for the quiet solo.
chords = dict(C=(36,43,52,55,60), G=(43,38,53,55,59), F=(41,36,53,57,60),
              D=(38,45,54,57,60), A=(45,40,52,57,60), f=(41,36,53,56,60),
              a=(45,40,55,57,61), d=(38,45,53,57,60))
for bar, symbol in enumerate("CCGCCADG" * 2 + "FfCadGCGFDGCADdG" + "CCGCCADG" + "CCFCG", 4):
    root, fifth, *chord = chords[symbol]
    level = .68 if 20 <= bar < 28 else 1.04 if bar >= 36 else .91
    for offset, bass in [(0, root), (4, fifth)]:
        at = 8 * bar + offset
        strike(at, bass, 2.7, level * (.67 if offset == 0 else .54), "bass")
        for n, key in enumerate(chord):
            strike(at + 2.05 + .021*n, key, 1.1, level * .23, pan=-.21)
        t = np.arange(6800) / SR
        noise = rng.normal(size=len(t)+1)
        add(at+2.03, .037 * level * np.diff(noise) * np.exp(-t*29), .24)
        add(at, .21 * level * np.sin(2*np.pi*(58*t + 1.4*(1-np.exp(-t*36)))) * np.exp(-t*27))
    if bar in (11, 27, 35, 43, 48):
        for i, note in enumerate((55, 59, 62)):
            strike(bar*8 + 5 + i, note, .76, .23 + i * .04, "wood")

for j, k in enumerate([36, 43, 52, 55, 60, 64, 67, 84]):
    strike(392 + j * .051, k, 9, .46 if j < 2 else .31)

# Cross-channel room reflections, soft peaks and a tapered release.
dry = mix.copy()
for delay in rng.uniform(.018, .22, 36):
    n = round(delay * SR)
    mix[n:] += dry[:-n, ::-1] * rng.choice([-1, 1]) * .05 * np.exp(-delay*11)
mix = np.tanh(mix * .32)
mix *= np.interp(np.arange(len(mix)) / SR,
                 [0, 4.8, 14.4, 22.8, 24, 32.4, 36, 42.9, 50, 56.4, 58.8],
                 [.87, .93, 1, .94, .73, .87, 1, 1.04, .88, .99, 1.06])[:, None]
mix[-SR:] *= np.linspace(1, 0, SR)[:, None]
path = Path(__file__).resolve().parents[1] / "examples/The Entertainer/robothead-entertainer.ogg"
path.parent.mkdir(parents=True, exist_ok=True)
pcm = (mix * (.81 / np.max(np.abs(mix)))).astype("<f4")
encoded = subprocess.run([
    os.environ.get("FFMPEG", "ffmpeg"), "-v", "error", "-f", "f32le", "-ar", str(SR),
    "-ac", "2", "-i", "pipe:0", "-c:a", "libvorbis", "-q:a", "6", "-fflags", "+bitexact",
    "-f", "ogg", "pipe:1",
], input=pcm.tobytes(), stdout=subprocess.PIPE, check=True)
path.write_bytes(encoded.stdout)
