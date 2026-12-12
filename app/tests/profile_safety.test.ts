import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "../electron/profileStore";
import {
  angle, commandedAngles, defaults, expansionAngle, frames, homeSequence, loadProfileData,
  mappingChanged, profileConfirmed, validProfile, type BoardStatus,
} from "../shared/hardware";
import { rest } from "../shared/model";

function legacy() {
  const { pwmUs, ...factory } = defaults();
  return { ...factory, version: 1 };
}

test("v2 requires the exact PWM declaration and v1 migration preserves pulse widths to half a degree", () => {
  const old = legacy();
  const original = structuredClone(old);
  assert.throws(() => validProfile(old), /v2/);
  for (const pwmUs of [undefined, [1000, 2000], [2500, 500], [500, 2500, 2500]])
    assert.throws(() => validProfile({ ...defaults(), pwmUs }), /PWM/);
  const data = loadProfileData(old);
  assert.ok(data.migratedFromLegacy && data.needsReview && data.warnings.length);
  assert.equal(validProfile(data.profile), data.profile);
  assert.deepEqual(old, original);
  for (const [i, s] of data.profile.servos.entries()) {
    for (const key of ["min", "mid", "max"] as const) {
      const deg = old.servos[i][key];
      assert.equal(s[key], Math.round(45 + deg / 2));
      assert.ok(Math.abs(500 + 2000 * s[key] / 180 - (1000 + 1000 * deg / 180)) <= 2000 / 360 + 1e-9);
    }
  }
  const current = loadProfileData(data.profile);
  assert.deepEqual([current.needsReview, current.migratedFromLegacy, current.warnings], [false, false, []]);
});

test("collapsed ranges, conflicting channels, duplicate addresses and both jaw interlocks require recalibration", () => {
  for (const [corrupt, why] of [
    [(p: ReturnType<typeof legacy>) => Object.assign(p.servos[0], { min: 1, mid: 2, max: 2 }), /lid_tl.*Min/],
    [(p: ReturnType<typeof legacy>) => p.servos[0].ch = p.servos[1].ch, /Duplicate channel/],
    [(p: ReturnType<typeof legacy>) => p.addresses[1] = p.addresses[0], /different I²C addresses/],
    [(p: ReturnType<typeof legacy>) => p.servos.find(s => s.id === "JL")!.board = 0, /same board/],
    [(p: ReturnType<typeof legacy>) => p.servos.find(s => s.id === "JR")!.reverse = true, /Set Reverse on exactly one jaw motor.*JL or JR.*fight and burn out/],
  ] as const) {
    const old = legacy();
    corrupt(old);
    const data = loadProfileData(old);
    assert.ok(data.needsReview);
    assert.match(data.warnings.join(" "), why);
    assert.throws(() => validProfile(data.profile), why);
  }
  for (const raw of [{ ...legacy(), servos: [] }, { ...legacy(), pwmUs: [600, 2000] }]) {
    const result = loadProfileData(raw);
    assert.ok(result.needsReview && !result.migratedFromLegacy);
    assert.match(result.warnings.join(" "), /Cannot safely convert.*Recalibrate/);
  }
});

test("loading or importing never rewrites v1, even on renderer reload or failed apply", async t => {
  const dir = await mkdtemp(join(tmpdir(), "studio-profile-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const active = join(dir, "active.json"), external = join(dir, "source.json");
  const bytes = JSON.stringify(legacy(), null, 3);
  await writeFile(active, bytes);
  await writeFile(external, bytes);
  let rejectSave = true;
  const store = new ProfileStore(active, async (file, value) => {
    if (rejectSave) throw Error("write failed");
    await writeFile(file, JSON.stringify(value));
  });
  assert.throws(() => store.requireConfirmed(), /apply the profile/);
  const pending = await store.load();
  assert.ok(pending.needsReview);
  assert.equal(await readFile(active, "utf8"), bytes);
  await assert.rejects(store.remember(pending.profile), /write failed/);
  assert.throws(() => store.requireConfirmed(), /apply the profile/);
  rejectSave = false;
  await store.remember(pending.profile);
  assert.equal(store.requireConfirmed(), pending.profile);
  const applied = await readFile(active, "utf8");
  assert.equal(JSON.parse(applied).version, 2);
  await store.import(external);
  assert.throws(() => store.requireConfirmed(), /apply the profile/);
  assert.ok((await store.load()).needsReview);
  assert.equal(await readFile(active, "utf8"), applied);
  await store.remember(defaults());
  assert.deepEqual(store.requireConfirmed(), defaults());
  assert.equal(await readFile(external, "utf8"), bytes);
});

test("an absent profile uses v2 defaults and a corrupt persisted file stays locked", async t => {
  const dir = await mkdtemp(join(tmpdir(), "studio-profile-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "profile.json");
  const fresh = () => new ProfileStore(file, async () => assert.fail("unexpected write"));
  const store = fresh();
  assert.equal((await store.load()).needsReview, false);
  assert.deepEqual(store.requireConfirmed(), defaults());
  await assert.rejects(readFile(file), /ENOENT/);
  await writeFile(file, "{");
  const broken = fresh();
  await assert.rejects(broken.load());
  assert.throws(() => broken.requireConfirmed(), /apply the profile/);
  for (const status of ["ready", "loading", "error"] as const) {
    assert.equal(profileConfirmed(status, false), status === "ready");
    assert.equal(profileConfirmed(status, true), false);
  }
});

test("frames, rest and 50% HOME include precisely the allowed board endpoints", () => {
  const p = defaults();
  for (const boards of [[false, false], [false, true], [true, false], [true, true]] as BoardStatus["boards"][]) {
    for (const bench of [true, false]) {
      const status = { boards, bench };
      if (bench ? boards[0] === boards[1] : !boards.every(Boolean)) {
        assert.throws(() => frames(p, rest, status), /0x41/);
        assert.throws(() => homeSequence(p, rest, status), /0x41/);
        continue;
      }
      const mask = Number(boards[0]) + 2 * Number(boards[1]);
      for (const pose of [rest, Object.fromEntries(Object.keys(rest).map(d => [d, .5])) as typeof rest]) {
        const seq = homeSequence(p, pose, status);
        assert.equal(seq[0], "HOME," + mask);
        assert.equal(seq.at(-1), "RESUME");
        const expected = Object.fromEntries(p.servos.filter(s => boards[s.board])
          .map(s => [s.board + ":" + s.ch, angle(s, pose[s.dof])]));
        assert.deepEqual(commandedAngles(seq), expected);
        assert.deepEqual(commandedAngles(frames(p, pose, status)), expected);
      }
    }
  }
});

test("expansion uses the confirmed physical endpoint across calibration edits and invalidates on remap", () => {
  const p = defaults(), custom = defaults();
  custom.servos[0].mid--;
  assert.equal(mappingChanged(p, custom), false);
  const log = { ...commandedAngles(homeSequence(p, rest, {boards:[true,true], bench:false})),
    ...commandedAngles(["F,0:0=117,3=105", "J,1,0,80"]) };
  assert.equal(expansionAngle(log["0:0"], 0), 116);
  assert.equal(expansionAngle(log["1:0"], 140), 81);
  assert.equal(expansionAngle(180, 300), 180);
  assert.throws(() => expansionAngle(undefined, 180), /Go Home and verify position before extending limits 1° at a time/);
  custom.servos[0].ch = 15;
  assert.equal(mappingChanged(p, custom), true);
  assert.equal(mappingChanged(p, { ...p, addresses: [0x42, 0x43] }), true);
});
