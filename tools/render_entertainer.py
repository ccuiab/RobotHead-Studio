"""Scott Joplin, The Entertainer (1902), https://www.loc.gov/item/2023864238/
RobotHead miniature, new arrangement and synthesis. No recordings or soundfonts.
Run with Python 3, numpy and soundfile >= 0.13. No build/runtime dependencies.
"""
from pathlib import Path

import numpy as np
import soundfile as sf

SR = 44100
TICK = .15  # sixteenth, 100 quarter notes per minute
rng = np.random.default_rng(1902)
mix = np.zeros(round(216 * TICK * SR))


def add(tick, audio):
    i = round(tick * TICK * SR)
    mix[i:i + len(audio)] += audio[:len(mix) - i]


def strike(tick, key, length, volume, voice="piano"):
    """Paired piano strings, plucked bass or a wooden bar with nonharmonic modes."""
    f = 440 * 2 ** ((key - 69) / 12)
    t = np.arange(round(SR * (length * TICK + .32))) / SR
    if voice == "wood":
        modes = [(1, 1), (3.98, .42), (9.2, .13), (15.6, .05)]
        decay, release = .25, .07
    elif voice == "bass":
        modes = list(enumerate([1, .82, .32, .12, .2, .09, .035, .06], 1))
        decay, release = .37, .038
    else:
        modes = [(n * (1 + .00009 * n*n), a) for n, a in enumerate(
            [1, .61, .39, .18, .23, .12, .045, .075, .11, .05, .035, .045], 1)]
        decay, release = .63 * (330 / f) ** .32, .055
    y = np.zeros_like(t)
    for ratio, gain in modes:
        if ratio * f > 15000:
            continue
        phase = 2 * np.pi * f * ratio * t
        wave = np.sin(phase)
        if voice == "piano":
            wave = .58 * wave + .42 * np.sin(phase * 1.0023)
        y += gain * wave * np.exp(-t * ratio ** .78 / decay)
    y += rng.normal(0, .09, len(t)) * np.exp(-t * 290)
    y *= (1 - np.exp(-t * 650)) * np.exp(-np.maximum(t - TICK * length, 0) / release)
    add(tick, y * volume * rng.uniform(.95, 1.05))


# Three falling calls and a chromatic pickup.
for bar in range(3):
    for i, note in zip([0, 1, 2, 4, 5, 6], [86, 88, 84, 81, 83, 79]):
        strike(8 * bar + i, note - 12 * bar, 1.5, .71 if i % 2 == 0 else .48)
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
for start, phrase, strength in [(32, theme, .84), (96, theme, .98), (160, tag, 1)]:
    for j, (i, key) in enumerate(phrase):
        gap = phrase[j+1][0] - i if j+1 < len(phrase) else (10 if phrase == tag else 1)
        v = strength * (1 if i % 4 == 0 else .78 if gap > 1 else .62)
        strike(start+i, key, gap * .86, v)
        if start == 96 or (start == 160 and i >= 12):
            strike(start+i, key+12, gap * .69, v * .36, "wood")
        if gap >= 3:
            strike(start+i, key-12, gap * .72, v * .35)

# Alternating root and fifth under short offbeat chords and brushed backbeats.
chords = dict(C=(36,43,52,55,60), G=(43,38,53,55,59), F=(41,36,53,57,60),
              D=(38,45,54,57,60), A=(45,40,52,57,60))
for bar, symbol in enumerate("CCGCCADG" * 2 + "CCFCG", 4):
    root, fifth, *chord = chords[symbol]
    for offset, bass in [(0, root), (4, fifth)]:
        at = 8 * bar + offset
        strike(at, bass, 2.5, .64 if offset == 0 else .51, "bass")
        for n, key in enumerate(chord):
            strike(at + 2.04 + .019*n, key, 1.05, .22 if bar < 12 else .27)
        t = np.arange(6000) / SR
        noise = rng.normal(size=len(t)+1)
        add(at+2, .046 * np.diff(noise) * np.exp(-t*33))
        add(at, .21 * np.sin(2*np.pi*(58*t + 1.4*(1-np.exp(-t*36)))) * np.exp(-t*27))
for j, k in enumerate([36, 43, 52, 55, 60, 64, 67, 84]):
    strike(200 + j * .051, k, 9, .46 if j < 2 else .31)

# Short room reflections and a tapered decay after the final chord.
dry = mix.copy()
for delay in rng.uniform(.018, .25, 52):
    n = round(delay * SR)
    mix[n:] += dry[:-n] * rng.choice([-1, 1]) * .059 * np.exp(-delay*10)
mix = np.tanh(mix * .51)
mix[-SR:] *= np.linspace(1, 0, SR)
path = Path(__file__).resolve().parents[1] / "examples/The Entertainer/robothead-entertainer.ogg"
path.parent.mkdir(parents=True, exist_ok=True)
sf.write(path, mix * (.86 / max(abs(mix))), SR, subtype="VORBIS", compression_level=.65)
