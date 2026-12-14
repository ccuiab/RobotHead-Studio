import type { BrowserWindow } from "electron";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { clipTracks, compileTimeline, groupIds, groupNames, insertClip, newProject, preset, rest, validateProject } from "../shared/model";
import { DEMO_AUDIO, DEMO_DURATION_MS, demonstration, legacyDemonstration, projectWithPresets } from "../shared/demonstration";
import { angle, commandedAngles, defaultAngle, defaults, frames, naturalAnchor, type ProfileData } from "../shared/hardware";
import { cadAngle } from "../shared/modelCalibration";

export async function fixture(dir: string) {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, "Audio cue — 01.wav");
  const rate = 8000,
    count = rate * 2,
    b = Buffer.alloc(44 + count * 2);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++)
    b.writeInt16LE(
      Math.round(9000 * Math.sin((i * 2 * Math.PI * 220) / rate)),
      44 + i * 2,
    );
  await fs.writeFile(file, b);
  const appliedProfile = path.join(dir, "Mock profile.json");
  await fs.writeFile(appliedProfile, JSON.stringify(defaults()));
  const sketch = path.join(dir, "Lid_check", "Lid_check.ino");
  await fs.mkdir(path.dirname(sketch), { recursive: true });
  return {
    audio: file, project: path.join(dir, "Sequence check.json"), sketch,
    profile: path.join(dir, "Wiring check.json"), appliedProfile,
    allowDiscard: true, discardRequests: 0,
  };
}
export function dropPosition(left: number, width: number, lastItemEnd: number, zoom: number) {
  return left + Math.min(width - 1, lastItemEnd + zoom / 2);
}

export async function exercise(
  win: BrowserWindow,
  files: Awaited<ReturnType<typeof fixture>>,
  isDirty: () => boolean,
  hasCad: boolean,
) {
  const js = (code: string) => win.webContents.executeJavaScript(code, true);
  if (process.argv.includes("--force-prefers-reduced-motion") &&
      !await js("matchMedia('(prefers-reduced-motion: reduce)').matches"))
    throw Error("Reduced motion is disabled in the test window");
  // Pointer capture checks the held buttons, which Electron reads from modifiers.
  const press = ({ x, y }: { x: number; y: number }) =>
    win.webContents.sendInputEvent({
      type: "mouseDown", button: "left", modifiers: ["leftbuttondown"], clickCount: 1, x, y,
    });
  const dragTo = (x: number, y: number) =>
    win.webContents.sendInputEvent({ type: "mouseMove", modifiers: ["leftbuttondown"], x, y });
  const release = (x: number, y: number) =>
    win.webContents.sendInputEvent({ type: "mouseUp", button: "left", x, y });
  const click = (selector: string) =>
    js("document.querySelector(" + JSON.stringify(selector) + ")?.click()");
  const enterValue = (selector: string, value: string) => js(`{
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', {bubbles:true}));
  }`);
  const commitNumber = (selector: string, value: number | string, enter = false) => js(`{
    const field = document.querySelector(${JSON.stringify(selector)});
    field.focus();
    field.value = ${JSON.stringify(String(value))};
    ${enter ? "field.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))" : "field.blur()"};
    // A pending numeric edit after blur reveals a missed focusout in a background window.
    if (field.isConnected && !document.hasFocus() && field.value !== field.defaultValue &&
        (!${enter} || document.activeElement !== field)) {
      field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    }
  }`);
  const wait = async (code: string, attempts = 80) => {
    for (let i = 0; i < attempts; i++) {
      if (await js(code)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    const failed = await win.webContents.capturePage();
    await fs.writeFile(path.join(path.dirname(files.project), "..", "smoke-failure.png"), failed.toPNG());
    throw Error("UI assertion failed " + code);
  };
  const menu = (action: string) => win.webContents.send("menu", action);
  const hasPlayhead = "Boolean(document.querySelector('.playhead'))";
  const editorName = "document.querySelector('.editor-pane input[aria-label=\"Action name\"]')?.value";
  const timecode = "document.querySelector('.timecode')?.textContent";
  const totalMs = `Number.parseInt(document.querySelector('.properties output[aria-label="Total (ms)"]')?.textContent, 10)`;
  const noTotalInput = `!document.querySelector('.properties input[aria-label="Total (ms)"]')`;
  const noSpeedControls = `!document.querySelector('.editor select, .properties select') &&
    !Array.from(document.querySelectorAll('.editor, .properties')).some(el => /Speed Curve|Ease In|Use Action/.test(el.textContent))`;
  const timingSelector = (label: string) => `.properties input[aria-label="${label}"]`;
  const timingInput = (label: string) => `document.querySelector('${timingSelector(label)}')`;
  const libraryCard = (name: string) => `Array.from(document.querySelectorAll('.library-clip'))
    .find(card => card.querySelector('b')?.textContent === ${JSON.stringify(name)})`;
  const actionPreview = "document.querySelector('.workspace').dataset.actionPreview === 'true'";
  const selectCard = (name: string) => js(`${libraryCard(name)}.querySelector('[role=button]').click()`);
  const activeCard = (name: string) => `document.querySelector('.library-clip.active [aria-pressed=true] b')?.textContent === ${JSON.stringify(name)}`;
  const libraryView = (name: string, group: string) => `!${hasPlayhead} && ${activeCard(name)} &&
    ${editorName} === ${JSON.stringify(name)} && !document.querySelector('.timeline-item.selected') &&
    document.querySelector('[data-group="${group}"] .mechanism-toggle')?.getAttribute('aria-expanded') === 'true' &&
    !!document.querySelector('.transport button[aria-label=Play]')`;
  const afterPaint = () => js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  async function screenshot(name: string, selector?: string) {
    await afterPaint();
    const region = selector && await js(`(() => {
      const { x, y, width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(x), y: Math.round(y), width: Math.floor(width), height: Math.floor(height) };
    })()`);
    const image = await win.webContents.capturePage(region || undefined);
    await fs.writeFile(path.join(path.dirname(files.project), "..", name + ".png"), image.toPNG());
  }
  const englishUI = `(() => {
    const han = /\\p{Script=Han}/u;
    return document.documentElement.lang === 'en' && !han.test(document.body.innerText) &&
      [...document.querySelectorAll('[title], [aria-label], [aria-description], [placeholder]')].every(el =>
        ['title', 'aria-label', 'aria-description', 'placeholder'].every(attr => !han.test(el.getAttribute(attr) ?? '')));
  })()`;
  const layoutRects = (selectors: string[]) => js(`Object.fromEntries(${JSON.stringify(selectors)}.map(s => {
    const r = document.querySelector(s).getBoundingClientRect();
    return [s, [r.x, r.y, r.width, r.height]];
  }))`);
  const stable = (selectors: string[]) => layoutRects(selectors).then(JSON.stringify);
  await wait(`${hasPlayhead} && ${englishUI} && !document.querySelector('.editor button[aria-label=Play]')`);
  if (!hasCad) await wait(`!document.querySelector('.viewport') &&
    document.querySelector('.editor-pane').getBoundingClientRect().left === 0`);
  else await wait(`${hasPlayhead} && document.documentElement.dataset.modelReady === 'yes' &&
    JSON.stringify(Array.from(document.querySelectorAll('.view-actions button'), b => b.textContent.trim())) ===
      JSON.stringify(['Reset View', 'X-Ray (X)', 'Show Motors', 'Go Home']) &&
    !document.querySelector('.model-state, .statusbar') && !document.body.innerText.includes('Model ready')`);
  const blank = `document.title === "Untitled · RobotHead Studio" &&
    document.querySelector('.project-title input').value === 'Untitled' &&
    !document.querySelector('.project-title span, .library-clip, .timeline-item, .wave-file') &&
    document.querySelectorAll('.step-rhythm button').length === 1 &&
    document.querySelector('.step-strip .remove-step').disabled && ${timecode} === '00:00.000'`;
  await wait(`${blank} && !document.querySelector('.toast')`);
  if (isDirty()) throw Error("Startup marked a blank project as modified");
  await screenshot("empty-studio");
  // Exercise the Windows toolbar CSS at minimum size even on a macOS build host.
  async function checkTitleBar() {
    if (process.platform === "win32" && win.isMenuBarVisible()) throw Error("Duplicate Windows menu bar");
    await wait(`(() => {
      const studio = document.querySelector('.studio');
      const toolbar = document.querySelector('.toolbar');
      const menu = toolbar.querySelector('.app-menu');
      const windows = ${process.platform === "win32"};
      if (!!window.studio.showAppMenu !== windows || !!menu.offsetWidth !== windows) return false;
      studio.dataset.windows = 'true';
      try {
        const style = getComputedStyle(toolbar);
        const reserved = parseFloat(style.paddingRight);
        return toolbar.offsetHeight === 48 && menu.offsetWidth > 0 && reserved > 100 &&
          style.webkitAppRegion === 'drag' &&
          [...toolbar.children].filter(el => !el.matches('.brand')).every(el =>
            getComputedStyle(el).webkitAppRegion === 'no-drag' &&
            el.getBoundingClientRect().right <= innerWidth - reserved + 1);
      } finally {
        studio.dataset.windows = String(windows);
      }
    })()`);
  }
  const [initialWidth, initialHeight] = win.getSize();
  const [minimumWidth, minimumHeight] = win.getMinimumSize();
  win.setSize(minimumWidth, minimumHeight);
  await afterPaint();
  await checkTitleBar();
  await wait("document.querySelector('.toolbar .emergency-stop:disabled')?.offsetWidth > 0");
  win.setSize(initialWidth, initialHeight);
  await afterPaint();
  // Exercise the editor popover without entering Hardware or touching real ports.
  const addressInput = '[aria-label="Board 1 address"]';
  const addressApply = ".address-actions .accent";
  await click(".devices summary");
  await wait(`document.querySelector('.devices').open && !document.querySelector('${addressInput}').disabled &&
    !document.querySelector('.edit-boards, .address-actions, .hardware-panel')`);
  for (const bad of ["40", "78", "gg"]) {
    await enterValue(addressInput, bad);
    await wait(`document.querySelector('${addressApply}')?.disabled && !!document.querySelector('.devices .hw-error')`);
  }
  await enterValue(addressInput, "0x42");
  await wait(`!document.querySelector('${addressApply}').disabled && document.querySelector('.sync input').disabled`);
  await screenshot("edit-board-addresses", ".connect-popover");
  await click(".devices summary");
  await wait("!!document.querySelector('.devices summary[data-pending=true]')");
  await click(".devices summary");
  await click('.address-actions [title="Discard address edits"]');
  await wait(`!document.querySelector('.address-actions') && document.querySelector('${addressInput}').value === '41'`);
  for (const value of ["42", "41"]) {
    await enterValue(addressInput, value);
    await click(addressApply);
    await wait(`!document.querySelector('.address-actions, .hardware-panel') &&
      document.querySelector('${addressInput}').title === 'Applied 0x${value}'`);
    const written = JSON.parse(await fs.readFile(files.appliedProfile, "utf8"));
    if (written.addresses[1] !== parseInt(value, 16)) throw Error("Toolbar address did not persist");
  }
  await click(".devices summary");
  await click(".toast button");
  await wait(`${blank} && !document.querySelector('.toast, .devices[open]')`);
  const controls = ['.summary-heading', '.groups', '.step-strip', '.clip-save', '.timeline'];
  const original = await stable(controls);
  await click('[aria-label="Include Eyes"]');
  await wait(`!document.querySelector('.summary-heading .module-badge, .empty-warning') &&
    document.querySelector('.clip-save .accent:disabled') && document.querySelector('.add-step:disabled')`);
  if (await stable(controls) !== original) throw Error("Empty selection shifted the editor");
  menu("new");
  await wait(`${blank} && document.querySelector('.clip-save .accent:enabled')`);
  if (hasCad) {
    await click(".view-actions .motor-display");
    await wait(defaults().servos.map(s =>
      `document.querySelector('.servo-tag[data-servo-id="${s.id}"] output')?.textContent === '${angle(s, rest[s.dof])}°'`
    ).join(" && "));
    await click(".view-actions .motor-display");
  }
  async function checkInterference() {
    const transport = [".play", ".timecode", ".sync", ".zoom"];
    const clean = await stable(transport);
    const down = preset("Look Down", { gaze_ud: 0 }, 1100);
    const wide = preset("Open Wide", { lid_tl: 1 }, 1200);
    const jaw = preset("Drop Jaw", { jaw_open: .6 }, 900);
    let p = { ...newProject(), name: "Lid check", clips: [down, wide, jaw] };
    p = insertClip(p, down, 0);
    p = insertClip(p, jaw, 800);
    p = insertClip(p, wide, 1800);
    await fs.writeFile(files.project, JSON.stringify(p));
    menu("open");
    await wait(`document.querySelectorAll('.timeline-item.interference-hit').length === 2 &&
      document.querySelector('.timeline-item:not(.interference-hit)')?.ariaLabel.startsWith('Drop Jaw') &&
      [...document.querySelectorAll('.timeline-item.interference-hit')].every(el =>
        el.title.includes('Look Down') && el.title.includes('Open Wide'))`);
    await click(".toast button");
    if (await stable(transport) !== clean) throw Error("Interference count shifted playback controls");
    const parts = "document.querySelector('.viewport')?.dataset.contactParts";
    const highlighted = hasCad
      ? `${parts} === 'LidBR_85 EyeAdaptor_95' && !document.querySelector('.model-limit').textContent`
      : "!document.querySelector('.viewport')";
    const inspecting = `${timecode} > '00:02.000' && ${timecode} < '00:03.000' &&
      ${highlighted} &&
      !document.querySelector('.sync input').checked && !document.querySelector('.servo-overlay')`;
    const held = await js(`(() => {
      const r = document.querySelector('.timeline-item[aria-label^="Look Down"]').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    press(held);
    release(held.x, held.y);
    await wait(`${inspecting} && !!document.querySelector('.step-strip .interference-hit')`);
    await click('.timeline-item[aria-label^="Drop Jaw"]');
    await wait(`!${parts} && ${timecode} === '00:01.700'`);
    await click('.timeline-item[aria-label^="Open Wide"]');
    await wait(inspecting);
    await screenshot("interference");
    await screenshot("contact-timeline", ".timeline");
    await screenshot("lid-action", ".editor-pane");
    await click(".toolbar .hardware-btn");
    await wait(`document.querySelectorAll('.motor').length === 21 && !document.querySelector('.sync input').checked`);
    if (hasCad) await wait(`document.querySelector('.viewtitle strong')?.textContent === 'Home' &&
      !${parts} && !document.querySelector('.viewport').dataset.calibrationTarget`);
    const hardware = ['.toolbar', '.hardware-panel', '.rh-motors-scroll', '.servo-dock', '.hardware-footer'];
    const prior = await stable(hardware);
    const address = '[aria-label="Board 1 address"]';
    await enterValue(address, "40");
    await wait("!!document.querySelector('.hw-error')");
    if (await stable(hardware) !== prior) throw Error("Address error moved the motor table");
    await enterValue(address, "41");
    await wait("!document.querySelector('.hw-error, .hw-draft-status[data-dirty=true]')");
    await click(".toolbar .hardware-btn");
    await wait(`!document.querySelector('.hardware-panel') && ${inspecting}`);
    await click('button[title="Stop and rewind"]');
    await wait(`!${parts}`);
    await click(".transport .interference-warning");
    await wait(inspecting);
    menu("exportArduino");
    await wait("!!document.querySelector('dialog.arduino-export button.accent:enabled')");
    await click("dialog.arduino-export summary");
    await wait("document.querySelector('dialog.arduino-export pre')?.textContent.includes('EVENTS[]')");
    const preview = await js("document.querySelector('dialog.arduino-export pre').textContent");
    await click("dialog.arduino-export button.accent");
    await wait("!document.querySelector('dialog.arduino-export')");
    if (await fs.readFile(files.sketch, "utf8") !== preview) throw Error("Export differs from interference preview");
    await click(".toast button");
    await click('.timeline-item[aria-label^="Open Wide"]');
    await wait(`${editorName} === 'Open Wide'`);
    await enterValue('[aria-label="L Upper Lid"]', '0.5');
    await click(".clip-save .accent");
    await wait("!document.querySelector('.timeline-item.interference-hit, .interference-warning')");
    menu("new");
    await wait(blank);
  }
  await checkInterference();
  async function checkDemo() {
    // Open a copy through the real File > Open flow only after checking cold start.
    // All save, move and missing-file checks run on the isolated fixture.
    const example = process.env.ROBOTHEAD_TEST_EXAMPLE;
    const source = example || path.resolve("..", "examples", "The Entertainer");
    const sibling = path.join(path.dirname(files.project), DEMO_AUDIO);
    const demo = demonstration();
    if (example) await fs.copyFile(path.join(source, "entertainer.json"), files.project);
    else await fs.writeFile(files.project, JSON.stringify(demo));
    await fs.copyFile(path.join(source, DEMO_AUDIO), sibling);
    menu("open");
    const loaded = `document.title.startsWith(${JSON.stringify(demo.name)}) &&
      document.querySelectorAll('.library-clip').length === ${demo.clips.length} &&
      document.querySelectorAll('.timeline-item').length === ${demo.items.length} &&
      document.querySelector('.wave-file polygon')?.getAttribute('points')?.length > 4000 &&
      ${timecode} === '00:00.000' && !!document.querySelector('.transport button[aria-label=Play]')`;
    await wait(loaded);
    await click(".toast button");
    await screenshot("entertainer");
    await screenshot("music-timeline", ".timeline");
    // Observe the real audio buffer while keeping the test window muted.
    async function playSample() {
      await js(`{
        const proto = AudioBufferSourceNode.prototype, start = proto.start;
        window.smokeScore = null;
        proto.start = function (...args) {
          proto.start = start;
          start.apply(this, args);
          const music = this.buffer;
          if (music.getChannelData(0).some(v => Math.abs(v) > .01))
            window.smokeScore = music.duration * 1000;
        };
        void 0;
      }`);
      await click('.transport button[aria-label="Play"]');
      await wait(`${timecode} > '00:00.100' && Math.abs(window.smokeScore - ${DEMO_DURATION_MS}) < 30`);
      await click('.transport button[aria-label="Pause"]');
      await click('button[title="Stop and rewind"]');
      await wait(loaded);
    }
    await playSample();
    menu("save");
    await wait("document.querySelector('.toast')?.textContent.includes('Project saved')");
    const project = validateProject(JSON.parse(await fs.readFile(files.project, "utf8")));
    if (project.audioPath !== DEMO_AUDIO || project.items.length !== demo.items.length)
      throw Error("The example lost audio or actions on save");
    menu("new");
    await wait(blank);
    if (isDirty()) throw Error("New blank project marked as modified");
    menu("open");
    await wait(loaded);
    await playSample();
    await click(".toast button");
    if (!hasCad) return;
    const showMotors = ".view-actions .motor-display";
    const readings = "Array.from(document.querySelectorAll('.servo-overlay[data-mode=studio] .servo-tag output'), el => el.textContent)";
    await wait(`document.querySelector('${showMotors}').ariaPressed === 'false' && !document.querySelector('.servo-overlay')`);
    await click(showMotors);
    await wait(`${readings}.length === 21 && ${readings}.every(value => /^\\d+°$/.test(value)) &&
      [...document.querySelectorAll('.servo-tag')].every(tag => tag.tagName === 'DIV' &&
        getComputedStyle(tag).pointerEvents === 'none' &&
        tag.getBoundingClientRect().top >= (document.querySelector('.picked')?.getBoundingClientRect().bottom ?? 0))`);
    const neutral = JSON.stringify(await js(readings));
    await click('.transport button[aria-label="Play"]');
    await wait(`JSON.stringify(${readings}) !== ${JSON.stringify(neutral)} && ${timecode} > '00:00.100'`);
    await click('.transport button[aria-label="Pause"]');
    await screenshot("studio-motor-angles");
    const paused = await js(timecode);
    await click(".toolbar .hardware-btn");
    await wait(`document.querySelector('${showMotors}:disabled') &&
      document.querySelectorAll('.servo-overlay[data-mode=hardware] button.servo-tag').length === 21 &&
      !document.querySelector('.servo-tag output') && ${timecode} === ${JSON.stringify(paused)}`);
    await click(".toolbar .hardware-btn");
    await wait(`${readings}.length === 21 && document.querySelector('${showMotors}').ariaPressed === 'true' &&
      ${timecode} === ${JSON.stringify(paused)}`);
    const scrub = await js(`(() => {
      const ruler = document.querySelector('.ruler').getBoundingClientRect();
      const pixels = Number(document.querySelector('.zoom input').value);
      return {x: Math.round(ruler.left + 1.8 * pixels), y: Math.round(ruler.top + ruler.height / 2)};
    })()`);
    await wait(`document.elementFromPoint(${scrub.x}, ${scrub.y})?.closest('.ruler')`);
    press(scrub);
    release(scrub.x, scrub.y);
    await wait(`${timecode} >= '00:01.775' && ${timecode} <= '00:01.825'`);
    const [minute, seconds] = String(await js(timecode)).split(":").map(Number);
    const applied = defaults();
    const shown = compileTimeline(project, applied)((minute * 60 + seconds) * 1000);
    const want = Object.fromEntries(applied.servos.map(s => [s.id, angle(s, shown[s.dof]) + "°"]));
    await wait(`(() => {
      const expected = ${JSON.stringify(want)};
      return [...document.querySelectorAll('.servo-overlay[data-mode=studio] .servo-tag')].every(tag =>
        tag.querySelector('output')?.textContent === expected[tag.dataset.servoId]);
    })()`);
    await click(showMotors);
    await wait("!document.querySelector('.servo-overlay')");
    await click('button[title="Stop and rewind"]');
    await click('.timeline-item[aria-label="Follow the Sound · Eyes"]');
    const [demoWidth, demoHeight] = win.getSize();
    for (const [width, height] of [[1500, 960], win.getMinimumSize()]) {
      win.setSize(width, height);
      await afterPaint();
      await wait(`(() => {
        const row = document.querySelector('.properties');
        const steps = row.querySelectorAll('.prop-step input');
        const gaps = row.querySelectorAll('.prop-gap input');
        const start = row.querySelector('.prop-start input');
        if (!start || steps.length !== 4 || gaps.length !== 3) return false;
        const styles = [start, ...steps, ...gaps].map(el => getComputedStyle(el));
        const label = el => getComputedStyle(el.parentElement).color;
        return new Set(styles.map(s => s.backgroundColor)).size === 1 &&
          new Set(styles.map(s => s.borderColor)).size === 1 &&
          new Set(styles.map(s => s.color)).size === 1 &&
          label(start) === label(gaps[0]) && label(start) !== label(steps[0]) &&
          styles.every(s => s.height === styles[0].height && s.fontSize === styles[0].fontSize &&
            s.fontWeight === styles[0].fontWeight && s.borderRadius === styles[0].borderRadius) &&
          row.querySelector('.prop-total + button')?.ariaLabel === 'Delete' &&
          row.scrollWidth <= row.clientWidth && row.getBoundingClientRect().bottom <= innerHeight;
      })()`);
      await screenshot(`four-steps-${width}x${height}`);
    }
    win.setSize(demoWidth, demoHeight);
    await afterPaint();
    const pan = ".timeline-pan";
    const position = "document.querySelector('.timeline-scroll').scrollLeft";
    const zoom = "Number(document.querySelector('.zoom input').value)";
    await wait(`document.querySelector('${pan}').valueAsNumber === ${position} && document.querySelector('${pan}').max > 100`);
    const browseEnd: number = await js(`Number(document.querySelector('${pan}').max)`);
    const rulerStart: number = await js("document.querySelector('.ruler-label').getBoundingClientRect().left");
    const beforePan = await js(`[${zoom}, ${timecode}, document.querySelector('.prop-start input').value]`);
    for (const left of [Math.round(browseEnd / 2), browseEnd, 0]) {
      await enterValue(pan, String(left));
      await wait(`${position} === ${left} && document.querySelector('${pan}').valueAsNumber === ${left}`);
      if (!await js(`JSON.stringify([${zoom}, ${timecode}, document.querySelector('.prop-start input').value]) ===
        ${JSON.stringify(JSON.stringify(beforePan))} && document.querySelector('.ruler-label').getBoundingClientRect().left === ${rulerStart}`))
        throw Error("Timeline pan changed the zoom, playhead or selection");
    }
    const nearEdge = await js(`(() => {
      const ruler = document.querySelector('.ruler').getBoundingClientRect();
      const view = document.querySelector('.timeline-scroll').clientWidth - 112;
      return {x: Math.round(ruler.left + view * .76 - 12), y: Math.round(ruler.top + ruler.height / 2)};
    })()`);
    await wait(`document.elementFromPoint(${nearEdge.x}, ${nearEdge.y})?.closest('.ruler')`);
    press(nearEdge);
    release(nearEdge.x, nearEdge.y);
    await wait(`${timecode} > '00:02.000'`);
    await afterPaint();
    await click('.transport button[aria-label="Play"]');
    await wait(`document.querySelector('.transport button[aria-label="Pause"]') &&
      ${position} > 12 && document.querySelector('${pan}').valueAsNumber === ${position}`);
    await screenshot("timeline-follow");
    await enterValue(pan, String(browseEnd));
    await wait(`${position} === ${browseEnd}`);
    const movingAt = await js(timecode);
    await wait(`${timecode} > ${JSON.stringify(movingAt)}`);
    if (await js(position) !== browseEnd) throw Error("Playhead follow interrupted manual browsing");
    await click('.transport button[aria-label="Pause"]');
    await wait(`${position} === ${browseEnd}`);
    await click('.transport button[aria-label="Play"]');
    await wait(`${position} < ${browseEnd}`);
    await click('.transport button[aria-label="Pause"]');
    await click('button[title="Stop and rewind"]');
    await enterValue(pan, "0");
    await wait(loaded);
    await click(".toast button");
    await selectCard("Sly Grin");
    await wait(`${activeCard("Sly Grin")} && ${actionPreview} && !document.querySelector('.toast') &&
      Array.from(${libraryCard("Sly Grin")}.querySelectorAll('.clip-rail span'), band => band.title).join(',') === 'Lips,Cheeks'`);
    await screenshot("action-swatches");
    await enterValue('input[aria-label="Action name"]', "Sly Grin draft");
    await wait(`${editorName} === 'Sly Grin draft'`);
    await selectCard("Sly Grin");
    await wait(`${editorName} === 'Sly Grin draft' && !document.querySelector('.toast')`);
    menu("undo");
    await wait(`${editorName} === 'Sly Grin'`);
    for (const audioPath of [DEMO_AUDIO, sibling, "C:\\Legacy project\\" + DEMO_AUDIO]) {
      await fs.writeFile(files.project, JSON.stringify({ ...project, audioPath }));
      const local = await js("window.studio.openProject().then(file => file.audio?.path)");
      if (local !== sibling) throw Error("Audio next to the project was not loaded");
    }
    await fs.unlink(sibling);
    const missing = path.join(path.dirname(files.project), "missing", DEMO_AUDIO);
    await fs.writeFile(files.project, JSON.stringify({ ...project, audioPath: missing }));
    if (await js("window.studio.openProject().then(file => !!file.audio)"))
      throw Error("Missing user audio was replaced with built-in audio");

    // Keep the fixed-time drag and frame tests on their original six clips.
    const legacy = legacyDemonstration();
    await fs.writeFile(files.project, JSON.stringify(legacy));
    menu("open");
    await wait(`document.title.startsWith(${JSON.stringify(legacy.name)}) && !document.querySelector('.wave-file')`);
    await click(".toast button");
  }
  await checkDemo();
  if (!hasCad) return [
    "Stable editor, transport and motor map with no assembly",
    "Two red actions, advisory Arduino export and corrected lid",
    "Example playback, portable audio, save and reopen",
  ];
  const libraryTimings = Object.fromEntries(projectWithPresets().clips.map(c =>
    [c.name, [c.steps.length, c.durationMs, clipTracks(c).map(t => groupNames[t])]]));
  await wait(`(() => {
    const expected = ${JSON.stringify(libraryTimings)};
    const cards = Array.from(document.querySelectorAll('.library-clip'));
    return cards.length === Object.keys(expected).length && cards.every(card => {
      const title = card.querySelector('b');
      if (!title) return false;
      const badge = title.nextElementSibling;
      const [count, duration, parts] = expected[title.textContent] ?? [];
      const swatches = [...card.querySelectorAll('.module-badge')];
      const rail = [...card.querySelectorAll('.clip-rail > span')];
      const face = card.querySelector('[role=button]');
      const remove = card.querySelector('.library-actions button[aria-label=Delete]');
      return badge?.matches('.clip-steps') && badge.textContent === String(count) &&
        badge.title === count + (count === 1 ? ' step' : ' steps') &&
        badge.nextElementSibling?.matches('.clip-dur') && badge.nextElementSibling.textContent === duration + 'ms' &&
        !card.querySelector('.clip-play') && face.tabIndex === 0 && face.title === 'Preview offline' &&
        getComputedStyle(badge).color === swatches[0].style.backgroundColor &&
        getComputedStyle(badge).borderTopWidth === '1px' && getComputedStyle(badge).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
        remove?.textContent === '' && JSON.stringify(swatches.map(s => s.ariaLabel)) === JSON.stringify(parts) &&
        rail.length === swatches.length && rail.every((band, i) => swatches[i].textContent === '' &&
          band.style.backgroundColor === swatches[i].style.backgroundColor &&
          Math.abs(band.offsetHeight - rail[0].offsetHeight) <= 1);
    });
  })()`);
  await wait(`Array.from(document.querySelectorAll('.track-row .lane-label'), l => l.textContent.trim()).join(',') ===
    'Eyes,Lids,Brows,Jaw,Lips,Cheeks,Tongue'`);
  await wait("document.querySelectorAll('.lane-label button, .fold-arrow').length === 0");
  await js(`{
    window.smokeCanvas = document.querySelector('.viewport canvas');
    const selectors = ['.viewport', '.editor-pane', '.library-pane', '.timeline', '.timeline-scroll', '.properties'];
    const bar = document.querySelector('.properties');
    const rect = selector => document.querySelector(selector)?.getBoundingClientRect();
    const baseline = new Map();
    const size = () => innerWidth + 'x' + innerHeight;
    window.smokeMeasureLayout = () => {
      baseline.set(size(), selectors.map(rect));
    };
    window.smokeLayoutStable = () => {
      const before = baseline.get(size());
      return before && bar === document.querySelector('.properties') &&
        bar?.getBoundingClientRect().height === 40 && selectors.every((s, i) => {
          const r = rect(s);
          return r && before[i] && r.height === before[i].height && r.top === before[i].top;
        });
    };
    window.smokeMeasureLayout();
    void 0;
  }`);
  const hardwareToggle = ".toolbar .hardware-btn";
  const applyButton = ".hardware-footer .accent";
  const discardButton = ".hardware-footer > button:not([class])";
  type ReferenceTarget = "min" | "home" | "max";
  const targetButton = (key: ReferenceTarget) => `.rh-reference-targets [data-reference-target="${key}"]`;
  const stepButton = (delta: -1 | 1) => `.rh-position [data-step="${delta}"]`;
  const step = (delta: -1 | 1) => click(stepButton(delta));
  const stopValue = (key: ReferenceTarget) => `parseInt(document.querySelector('${targetButton(key)} strong').textContent, 10)`;
  const setButton = (key: ReferenceTarget) => `.rh-reference [data-set="${key}"]`;
  const setStop = async (key: ReferenceTarget) => {
    await wait(`document.querySelector('${setButton(key)}:enabled') &&
      document.querySelectorAll('.rh-reference [data-set]:enabled').length === 1`);
    await click(setButton(key));
    await wait(`document.querySelector('${setButton(key)}').disabled`);
  };
  const modelTarget = "document.querySelector('.viewport').dataset.calibrationTarget";
  async function selectReference(key: ReferenceTarget) {
    if (await js(modelTarget) !== key) await click(targetButton(key));
    await wait(`${modelTarget} === '${key}' && document.querySelector('${targetButton(key)}').dataset.active === 'true'`);
  }
  const setChoice = (selector: string, value: number | "swap") => js(`{
    const select = document.querySelector(${JSON.stringify(selector)});
    select.value = '${value}';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  const hardwareLayout = `(() => {
    const el = s => document.querySelector(s), rect = s => el(s).getBoundingClientRect();
    const v = rect('.viewport'), dock = rect('.servo-inspector'), panel = rect('.hardware-panel');
    const bar = rect('.toolbar'), footer = rect('.hardware-footer');
    const tags = Array.from(document.querySelectorAll('.servo-tag'), tag => tag.getBoundingClientRect());
    return el('.workspace').dataset.mode === 'hardware' && el('.hardware-btn').ariaPressed === 'true' &&
      el('.viewport canvas') === window.smokeCanvas && !el('.scrim') &&
      el('.studio-panes').inert && el('.timeline').inert && !el('.hardware-panel').inert && !el('.servo-inspector').inert &&
      bar.bottom === v.top && el('.sync input').disabled && !el('.sync input').checked &&
      el('.view-actions').scrollWidth <= el('.view-actions').clientWidth + 1 &&
      rect('.motor-display').right <= rect('.go-home').left && rect('.go-home').right <= rect('.sync').left && footer.top === dock.bottom && footer.bottom === innerHeight &&
      ['.connection', '.hardware-footer', '.rh-motors-scroll', '.servo-inspector'].every(s =>
        el(s).scrollWidth <= el(s).clientWidth + 1) &&
      !el('.drawer-tabs, .hw-bench, .hw-close, .rh-calibration-heading nav') && document.querySelectorAll('.motor').length === 21 &&
      el('.rh-motors-heading').textContent === 'Motor Map' && !el('.rh-motors-heading small') &&
      [...document.querySelectorAll('.motor select')].every(select =>
        select.offsetWidth >= (select.ariaLabel.endsWith(' CH') ? 60 : 48)) &&
      document.querySelectorAll('.rh-motors-note').length === 21 &&
      [...document.querySelectorAll('.rh-motors-note')].every(model => /^(SG90|MG90S|MG996R)$/.test(model.textContent)) &&
      document.querySelectorAll('button.rh-reference-face').length === 3 &&
      document.querySelectorAll('.rh-cad input[type=number]').length === 3 &&
      [...document.querySelectorAll('.rh-cad')].every(el => el.scrollWidth <= el.clientWidth + 1) &&
      v.left === dock.left && v.right === dock.right && v.bottom === dock.top &&
      panel.left === v.right && panel.top === v.top && panel.bottom === dock.bottom && panel.right === innerWidth &&
      el('.servo-inspector').scrollHeight <= el('.servo-inspector').clientHeight &&
      el('.viewport').contains(document.elementFromPoint(v.left + v.width / 2, v.top + v.height / 2)) &&
      el('.servo-overlay') && getComputedStyle(el('.servo-overlay')).opacity === '1' && getComputedStyle(el('.hardware-panel')).opacity === '1' &&
      [...document.querySelectorAll('.servo-tag')].every(tag => !tag.querySelector('output') &&
        !/[°]|Unknown/.test(tag.textContent) && tag.querySelector('span').scrollWidth <= tag.querySelector('span').clientWidth &&
        /^B[01]·CH\\d+$/.test(tag.querySelector('code').textContent.trim())) &&
      document.querySelectorAll('.servo-overlay:not([inert]) .servo-tag').length === 21 &&
      document.querySelectorAll('.servo-overlay circle[cy]').length === 21 &&
      getComputedStyle(el('.servo-overlay g[data-active=true] line')).strokeWidth === '2.8px' &&
      getComputedStyle(el('.servo-overlay g[data-active=false] line')).strokeWidth === '1.6px' &&
      tags.every((a, i) => a.left >= v.left && a.right <= v.right && a.top >= v.top && a.bottom <= v.bottom &&
        tags.slice(i + 1).every(b => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)) &&
      !el('.motor input[type=range]') && document.querySelectorAll('.motor input[type=number]').length === 61;
  })()`;
  const studioLayout = `document.querySelector('.workspace').dataset.mode === 'studio' &&
    document.querySelector('.hardware-btn').ariaPressed === 'false' && !document.querySelector('.servo-overlay') &&
    !document.querySelector('.hardware-panel, .servo-inspector') &&
    ['.studio-panes', '.timeline'].every(s => { const el = document.querySelector(s);
      return !el.inert && getComputedStyle(el).opacity === '1'; }) &&
    document.querySelector('.viewport canvas') === window.smokeCanvas && window.smokeLayoutStable()`;
  type CloseMethod = "toolbar" | "Escape";
  async function openServoInspector() {
    await click(hardwareToggle);
    await wait(hardwareLayout);
  }
  async function closeServoInspector(how: CloseMethod = "toolbar") {
    if (how === "Escape") {
      await js("document.querySelector('.hardware-btn').focus()");
      win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    } else await click(hardwareToggle);
    await wait(studioLayout);
  }
  const [originalWidth, originalHeight] = win.getSize();
  const sizes = [[1030, 900], [1440, 900], [1500, 960], win.getMinimumSize()];
  const measurements: { label: string; before: object; after: object }[] = [];
  const anchors = [".devices summary", ".toolbar .emergency-stop", hardwareToggle];
  async function checkLogs(name: string, empty = false) {
    const controls = [...anchors, ".connection .ping", ".viewport canvas", ".servo-inspector"];
    const before = await layoutRects(controls);
    await click(".logs summary");
    await wait(`(() => {
      const panel = document.querySelector('.logs pre'), r = panel.getBoundingClientRect();
      const toolbar = document.querySelector('.connection .ping').getBoundingClientRect();
      return getComputedStyle(panel).backgroundColor === 'rgb(21, 29, 37)' &&
        getComputedStyle(panel).userSelect === 'text' && panel.scrollWidth <= panel.clientWidth &&
        r.top >= toolbar.bottom && r.right <= innerWidth && r.bottom <= innerHeight &&
        [r.top + 6, r.top + r.height / 2, r.bottom - 6].every(y =>
          document.elementFromPoint(r.left + 28, y) === panel);
    })()`);
    if (JSON.stringify(before) !== JSON.stringify(await layoutRects(controls))) throw Error("The serial log displaced the workspace");
    if (empty) await wait("document.querySelector('.logs pre').textContent === 'No messages'");
    else {
      await js(`{
        const panel = document.querySelector('.logs pre');
        panel.scrollTop = 48;
        const selection = window.getSelection();
        selection.selectAllChildren(panel);
      }`);
      await wait("window.getSelection().toString().length > 200 && document.querySelector('.logs pre').scrollTop > 0");
      await js("window.getSelection().removeAllRanges(); document.querySelector('.logs pre').scrollTop = 0");
    }
    await screenshot(name);
    await click(".logs summary");
    await wait("!document.querySelector('details.logs').open");
  }
  async function checkReferenceCards(label: string, jaw: boolean) {
    const selectors = [...anchors, ".viewport canvas", ".servo-inspector", ".rh-calibration-heading",
      targetButton("min"), targetButton("home"), targetButton("max"), stepButton(-1)];
    if (jaw) selectors.push(".rh-calibration-modes select");
    const before = await layoutRects(selectors);
    await selectReference("min");
    await wait(`(() => {
      const faces = [...document.querySelectorAll('.rh-reference-face')];
      return document.querySelectorAll('.rh-position input[type=range]:disabled').length === 1 &&
        document.querySelectorAll('.rh-position button:disabled').length === 2 &&
        document.querySelectorAll('.rh-reference [data-set]:disabled').length === 3 &&
        [...faces, ...document.querySelectorAll('.rh-calibration-heading, .rh-reference, .rh-reference-face strong, .rh-position, .rh-reference [data-set]')]
          .every(field => field.scrollWidth <= field.clientWidth + 1 && field.scrollHeight <= field.clientHeight + 1) &&
        faces.every(face => Math.abs(face.offsetWidth - faces[0].offsetWidth) <= 1 && face.getAttribute("aria-pressed") !== null);
    })()`);
    await afterPaint();
    const after = await layoutRects(selectors);
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw Error("Selecting a reference displaced the model or controls: " + label);
    measurements.push({ label, before, after });
    await screenshot(label);
    await click(targetButton("min"));
    await wait(`!${modelTarget} && ${hardwareLayout}`);
  }
  for (const [width, height] of sizes) {
    win.setSize(width, height);
    await afterPaint();
    const [actualWidth, actualHeight] = win.getSize();
    if (actualWidth !== width || actualHeight !== height) throw Error(`Unexpected window size, expected ${width}×${height}`);
    await wait(`(() => {
      const upper = document.querySelector('.workspace[data-mode=studio]');
      if (!upper) return false;
      const [viewport, editor, library] = ['.viewport', '.editor-pane', '.library-pane']
        .map(s => upper.querySelector(s)?.getBoundingClientRect());
      if (!viewport || !editor || !library) return false;
      const timeline = upper.querySelector('.timeline').getBoundingClientRect();
      const heads = Array.from(upper.querySelectorAll('.pane-head'));
      const rows = Array.from(upper.querySelectorAll('.editor-pane .fine-row'));
      const containers = [upper, ...upper.querySelectorAll('.studio-panes, .inspector, .pane-head, .editor-content, .groups, .library')];
      return [viewport, editor, library].every(r => r.width > 0 && r.height > 43 && r.top === viewport.top) &&
        timeline.left === viewport.left && timeline.right === library.right && timeline.top === viewport.bottom &&
        viewport.left >= 0 && viewport.right <= editor.left && editor.right <= library.left && library.right <= innerWidth &&
        document.documentElement.scrollWidth <= document.documentElement.clientWidth && containers.every(el => el.scrollWidth <= el.clientWidth) &&
        rows.length > 0 && rows.every(row => row.scrollWidth <= row.clientWidth && !row.textContent.includes('°')) &&
        heads.length === 2 && heads.every(head => {
          const bounds = head.getBoundingClientRect(), title = head.querySelector('h2')?.getBoundingClientRect();
          const control = head.querySelector('button, select')?.getBoundingClientRect();
          return title && control && bounds.height === 43 && title.left >= bounds.left && title.right <= control.left &&
            control.right <= bounds.right && title.top < control.bottom && control.top < title.bottom;
        });
    })()`);
    await wait(`(() => {
      const scroll = document.querySelector('.timeline-scroll');
      const bar = document.querySelector('.properties')?.getBoundingClientRect();
      return !!scroll && scroll.scrollHeight <= scroll.clientHeight && bar?.height === 40 && bar.bottom <= innerHeight;
    })()`);
    await js("window.smokeMeasureLayout()");
    await click('.timeline-item[aria-label="Look Left · Eyes"]');
    await wait("!!document.querySelector('.properties:not(.empty)') && window.smokeLayoutStable()");
    await click('button[title="New action"]');
    await click('button[title="Stop and rewind"]');
    await wait("document.querySelector('.properties.empty')?.textContent === '' && window.smokeLayoutStable()");
    const toolbar = await layoutRects(anchors);
    await openServoInspector();
    await wait(englishUI);
    if (JSON.stringify(toolbar) !== JSON.stringify(await layoutRects(anchors))) throw Error("Port status moved on entering Hardware");
    await screenshot(`hardware-${width}x${height}`);
    if (height === 720) await checkLogs("logs-empty-minimum", true);
    if (height === 960 || height === 720) {
      await click('.motor[data-servo-id="brow_l_head"] button');
      await wait("document.querySelector('.servo-inspector header code').textContent === 'brow_l_head'");
      await checkReferenceCards(`references-${width}x${height}`, false);
      await click('.motor[data-servo-id="JL"] button');
      await wait("!!document.querySelector('.rh-calibration-modes select')");
      await checkReferenceCards(`jaw-references-${width}x${height}`, true);
    }
    await closeServoInspector();
    if (JSON.stringify(toolbar) !== JSON.stringify(await layoutRects(anchors))) throw Error("Port status moved on leaving Hardware");
  }
  await fs.writeFile(path.join(path.dirname(files.project), "..", "layout.json"), JSON.stringify(measurements, null, 2));
  for (let n = 0; n < 4; n++) {
    await click(hardwareToggle);
    await afterPaint();
  }
  await wait(`${studioLayout} && !document.querySelector('.viewport-stage').getAnimations().length &&
    document.activeElement === document.querySelector('.hardware-btn')`);
  win.setSize(originalWidth, originalHeight);
  await afterPaint();
  await wait("!!document.querySelector('.properties.empty')");
  await js("window.smokeMeasureLayout()");
  async function clickAction(track: string, clip: string, draft: string, slider: string, value: number) {
    const before = await js(timecode);
    const point = await js(`(() => {
      const lane = document.querySelector('[data-track="${track}"]');
      const item = Array.from(lane.querySelectorAll('.timeline-item')).find(b => b.title.split('\\n')[0] === ${JSON.stringify(clip)});
      item.scrollIntoView({block:'nearest', inline:'nearest', behavior:'instant'});
      const r = item.getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};
    })()`);
    press(point);
    // Inspect before release: a move or resize must already have opened the correct editor.
    await wait(`${hasPlayhead} && ${activeCard(clip)} && ${editorName} === ${JSON.stringify(draft)} &&
      document.querySelector('[data-group="${track}"] .mechanism-toggle')?.getAttribute('aria-expanded') === 'true' &&
      Number(document.querySelector('input[aria-label="${slider}"]')?.value) === ${value} &&
      document.querySelector('.properties b')?.textContent === ${JSON.stringify(clip)} &&
      ${noTotalInput} && ${noSpeedControls} && Number.isFinite(${totalMs}) &&
      !document.querySelector('.peak-speed') && !document.querySelector('.properties .min-duration') &&
      window.smokeLayoutStable()`);
    if (await js(timecode) !== before) throw Error("Pointer down changed the playhead before release");
    win.webContents.sendInputEvent({ type: "mouseUp", button: "left", ...point });
    const endMs = await js(`${timingInput("Start (ms)")}.valueAsNumber + ${totalMs}`);
    await wait(`${hasPlayhead} && ${timecode} === '${new Date(endMs).toISOString().slice(14, 23)}'`);
  }
  const { profile: displayProfile }: ProfileData = await js("window.studio.profile('load')");
  const servoTag = (id: string) => `document.querySelector('.servo-tag[data-servo-id="${id}"]')`;
  const servoOutput = (id: string) => `(() => {
    const tag = ${servoTag(id)};
    if (tag) return tag.dataset.commandAngle === undefined ? 'Unknown' : tag.dataset.commandAngle + '°';
  })()`;
  function displayed(id: string, value: number) {
    const servo = displayProfile.servos.find(s => s.id === id)!;
    return `${servoOutput(id)} === '${angle(servo, value)}°'`;
  }
  async function checkPose(...positions: [string, number][]) {
    await click(".motor-display");
    await wait(positions.map(([id, v]) => displayed(id, v)).join(" && "));
    await click(".motor-display");
    await wait("!document.querySelector('.servo-overlay')");
  }
  async function selectGazeServo() {
    await js(`${servoTag("gaze_lr")}.click()`);
    await wait(`document.querySelector('.servo-inspector header code')?.textContent === 'gaze_lr' &&
      document.querySelector('.servo-inspector header h3')?.textContent === 'Eye Pan'`);
  }
  const row = (id: string) => `.motor[data-servo-id="${id}"]`;
  const tableAngle = (id: string, key: ReferenceTarget) => row(id) + ` [data-anchor=${key}] input`;
  const cadField = (key: ReferenceTarget) => `.rh-cad input[data-cad="${key}"]`;
  const cadValue = (key: ReferenceTarget) => `document.querySelector('${cadField(key)}').valueAsNumber`;
  const tableAngles = (id: string) => `Array.from(document.querySelectorAll('${row(id)} .rh-motors-angle'),
    cell => cell.querySelector('input')?.value ?? cell.textContent).join(',')`;
  const selection = (id: string) => `document.querySelector('.servo-inspector header code')?.textContent === '${id}' &&
    document.querySelector('.servo-tag[data-active=true]')?.dataset.servoId === '${id}' &&
    document.querySelector('.motor[data-focused=true]')?.dataset.servoId === '${id}'`;
  const keyAt = (selector: string, key: string) => js(`{
    const el = document.querySelector(${JSON.stringify(selector)});
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));
  }`);
  async function checkCalibrationDock() {
    menu("calibrate");
    await wait(selection("gaze_lr"));
    await screenshot("eye-pan", ".servo-inspector");
    const servo = displayProfile.servos.find(s => s.id === "gaze_lr")!;
    const idx = displayProfile.servos.indexOf(servo);
    // Address Apply must neither commit nor discard a pending servo calibration.
    await enterValue(tableAngle(servo.id, "min"), "45");
    await click(".devices summary");
    for (const value of ["42", "41"]) {
      await enterValue(addressInput, value);
      await click(addressApply);
      await wait(`!document.querySelector('.address-actions') &&
        document.querySelector('${addressInput}').title === 'Applied 0x${value}' &&
        document.querySelector('${tableAngle(servo.id, "min")}').value === '45'`);
      const applied = JSON.parse(await fs.readFile(files.appliedProfile, "utf8"));
      if (applied.servos[idx].min !== servo.min) throw Error("Address edit committed a motor draft");
    }
    await click(".devices summary");
    await click(discardButton);
    await click(".toast button");
    await wait(`document.querySelector('${tableAngle(servo.id, "min")}').value === '44'`);
    const order: string[] = await js("Array.from(document.querySelectorAll('.motor'), row => row.dataset.servoId)");
    for (const id of order) {
      await click(row(id) + " .rh-motors-select");
      const motor = displayProfile.servos.find(s => s.id === id)!;
      const key = naturalAnchor(motor);
      const same = key === "min" ? "= Min" : "= Max";
      await wait(`${selection(id)} &&
        document.querySelectorAll('button.rh-reference-face').length === 3 &&
        ${cadValue("min")} === ${cadAngle(motor, "min")} && ${cadValue("home")} === ${cadAngle(motor, "home")} &&
        ${cadValue("max")} === ${cadAngle(motor, "max")} &&
        ${key === "home"
          ? `document.querySelector('${tableAngle(id, "home")}').valueAsNumber === ${defaultAngle(motor)}`
          : `document.querySelector('${row(id)} [data-anchor=home]').textContent === '${same}'`}`);
    }
    await click(row("brow_r_tail") + " button");
    await wait(selection("brow_r_tail"));
    await selectReference("min");
    await wait(`document.querySelector('${targetButton("min")} small').textContent === 'Up' &&
      ${stopValue("min")} === 67 && ${stopValue("home")} === 90 && ${stopValue("max")} === 124`);
    await click(".toast button");
    await screenshot("calibration-reference");
    await click(targetButton("min"));
    await wait(`!${modelTarget}`);

    // A preview card cannot turn a motor or edit a stop, even when focused.
    await selectReference("min");
    await keyAt(targetButton("min"), "ArrowUp");
    await js(`document.querySelector('${targetButton("min")}').dispatchEvent(
      new WheelEvent("wheel", {deltaY: -200, bubbles: true, cancelable: true}))`);
    await click(setButton("min"));
    await step(-1);
    await wait(`${stopValue("min")} === 67 && ${modelTarget} === 'min' && document.querySelector('${applyButton}').disabled`);
    await enterValue(tableAngle("brow_r_tail", "min"), "66");
    await wait(`${stopValue("min")} === 66 && ${modelTarget} === 'min'`);
    await enterValue(tableAngle("brow_r_tail", "min"), "67");
    await wait(`${stopValue("min")} === 67 && document.querySelector('${applyButton}').disabled`);

    await click(row("lid_tl") + " button");
    await wait(selection("lid_tl"));
    await selectReference("home");
    await enterValue(tableAngle("lid_tl", "home"), "119");
    await wait(`document.querySelector('${tableAngle("lid_tl", "home")}').value === '119' &&
      ${stopValue("home")} === 119 && ${stopValue("max")} === 162 && ${modelTarget} === 'home'`);
    await click(discardButton);
    await wait(`document.querySelector('${tableAngle("lid_tl", "home")}').value === '120'`);
    await selectReference("max");
    await click(row("gaze_ud") + " button");
    await wait(`${selection("gaze_ud")} && !${modelTarget}`);
    const face = await js(`(() => {
      const r = document.querySelector('.viewport canvas').getBoundingClientRect();
      return {x: Math.round(r.left + r.width / 2 - 140), y: Math.round(r.top + r.height / 2 - 95), width: 280, height: 190};
    })()`);
    const geometry = async () => {
      await afterPaint();
      return (await win.webContents.capturePage(face)).toBitmap();
    };
    await selectReference("min");
    await wait(`${stopValue("min")} === 60`);
    await new Promise(resolve => setTimeout(resolve, 250));
    const low = await geometry();
    await enterValue(cadField("min"), "350");
    await wait(`${cadValue("min")} === 350 && ${stopValue("min")} === 60 && ${modelTarget} === 'min'`);
    if (low.equals(await geometry())) throw Error("Editing the 3D reference did not move the model");
    await click('[aria-label="Restore 3D Min"]');
    await wait(`${cadValue("min")} === 330 && !document.querySelector('.hw-draft-status[data-dirty=true]')`);
    if (!low.equals(await geometry())) throw Error("Restoring the 3D reference did not restore the model");
    await selectReference("home");
    if (low.equals(await geometry())) throw Error("Min and Home show the same eye pose");
    await selectReference("min");
    for (let n = 61; n <= 74; n++) {
      await enterValue(tableAngle("gaze_ud", "min"), String(n));
      await wait(`${stopValue("min")} === ${n} && ${modelTarget} === 'min'`);
    }
    await wait(`document.querySelector('${tableAngle("gaze_ud", "min")}').value === '74'`);
    if (!low.equals(await geometry())) throw Error("Adjusting Min moved the fixed reference");
    await click(discardButton);
    await selectGazeServo();
    for (const [key, value] of [["min", 122], ["home", 140], ["max", 160]] as const)
      await enterValue(tableAngle(servo.id, key), String(value));
    await wait(`${stopValue("min")} === 122 && ${stopValue("home")} === 140 && ${stopValue("max")} === 160`);
    await selectReference("home");
    await enterValue(tableAngle(servo.id, "home"), "141");
    await wait(`${stopValue("home")} === 141 && ${modelTarget} === 'home'`);
    await click(discardButton);
    await wait(`${stopValue("min")} === 44 && ${stopValue("max")} === 130 && !${modelTarget}`);
    const xray = "document.querySelector('.view-actions button[aria-pressed]').ariaPressed";
    const initial = await js(xray);
    await keyAt(hardwareToggle, "x");
    await wait(`${xray} !== '${initial}'`);
    await keyAt(targetButton("min"), "x");
    await keyAt(targetButton("min"), "Escape");
    await wait(`${xray} !== '${initial}' && ${selection("gaze_lr")}`);
    await keyAt(hardwareToggle, "x");
    await keyAt(hardwareToggle, "i");
    await wait(`${xray} === '${initial}' && ${hardwareLayout}`);
    for (const [key, near, boundary] of [["min", 1, 0], ["max", 179, 180]] as const) {
      await enterValue(tableAngle(servo.id, key), String(near));
      await enterValue(tableAngle(servo.id, key), String(boundary));
      await wait(`${stopValue(key)} === ${boundary} && document.querySelector('${setButton(key)}').disabled`);
    }
    await click(row("lid_tl") + " button");
    await selectGazeServo();
    await wait(`${stopValue("min")} === 0 && ${stopValue("max")} === 180 && !${modelTarget}`);
    await click(discardButton);
    const fields = tableAngles(servo.id);
    const captured = [servo.min + 1, servo.mid + 1, servo.max - 1];
    for (const [i, key] of (["min", "home", "max"] as const).entries())
      await enterValue(tableAngle(servo.id, key), String(captured[i]));
    await enterValue(cadField("home"), "359");
    await wait(`${cadValue("home")} === 359 && ${modelTarget} === 'home'`);
    await enterValue(cadField("home"), "360");
    await wait(`${cadValue("home")} === 0`);
    await enterValue(cadField("home"), "-1");
    await wait(`${cadValue("home")} === 359`);
    await wait(`String(${fields}) === '${captured}' && ${stopValue("min")} === ${servo.min + 1}`);
    await click(".hw-files button[title^=Export]");
    await wait("document.querySelector('.toast')?.textContent.includes('Profile exported')");
    const exported = JSON.parse(await fs.readFile(files.profile, "utf8"));
    if (defaultAngle(exported.servos[idx]) !== captured[1]) throw Error("Export omitted the calibration draft");
    if (cadAngle(exported.servos[idx], "home") !== 359) throw Error("Missing 3D Home in exported profile");
    await click(".hardware-footer > button:not([class])");
    await wait(`String(${fields}) === '${[servo.min, servo.mid, servo.max]}' && ${cadValue("home")} === 0`);
    await click(".hw-files button[title^=Import]");
    await wait(`String(${fields}) === '${captured}' && ${cadValue("home")} === 359 && !document.querySelector('${applyButton}').disabled`);
    await click(applyButton);
    await wait(`${stopValue("min")} === ${servo.min + 1} &&
      !document.querySelector('.hw-draft-status[data-dirty=true]') && !document.querySelector('${tableAngle(servo.id, "min")}').disabled`);
    await selectReference("home");
    await closeServoInspector();
    await openServoInspector();
    await selectGazeServo();
    await wait(`String(${fields}) === '${captured}' && ${cadValue("home")} === 359 && !${modelTarget} && document.querySelector('${applyButton}').disabled`);
    for (const [key, value] of [["min", servo.min], ["home", servo.mid], ["max", servo.max]] as const)
      await enterValue(tableAngle(servo.id, key), String(value));
    await click('[aria-label="Restore 3D Home"]');
    await wait(`${cadValue("home")} === 0`);
    await click(applyButton);
    await wait(`${stopValue("min")} === ${servo.min} &&
      String(${fields}) === '${[servo.min, servo.mid, servo.max]}'`);
  }
  async function checkJogViews(restoredView: string, how: CloseMethod) {
    await wait(restoredView);
    const clock = await js(timecode);
    await openServoInspector();
    const allAngles = "Array.from(document.querySelectorAll('.servo-tag'), el => el.dataset.commandAngle).join(',')";
    const original = await js(allAngles);
    await selectGazeServo();
    menu("calibrate");
    await wait(selection("gaze_lr"));
    await selectReference("min");
    await wait(`!${hasPlayhead} && ${modelTarget} === 'min'`);
    await click(row("gaze_ud"));
    await wait(`${selection("gaze_ud")} && !${modelTarget}`);
    await selectReference("max");
    await enterValue(tableAngle("gaze_ud", "max"), "125");
    await wait(`${modelTarget} === 'max' && ${stopValue("max")} === 125`);
    await click(discardButton);
    await wait(`!${modelTarget} && ${stopValue("max")} === 124`);
    await closeServoInspector(how);
    await wait(`${restoredView} && ${timecode} === ${JSON.stringify(clock)}`);
    await openServoInspector();
    await wait(`${allAngles} === ${JSON.stringify(original)}`);
    await closeServoInspector();
  }
  async function checkJawEdits() {
    // These callout dots project real CAD mounts. The lower lip rides on the jaw,
    // while the JL hinge stays on the skull.
    const mountY = (id: string) => {
      const i = displayProfile.servos.findIndex(s => s.id === id);
      return `document.querySelectorAll('.servo-overlay circle')[${i}]?.cy.baseVal.value`;
    };
    const jawTravel = `(${mountY("lip_ll")} - ${mountY("JL")})`;
    await click(".motor-display");
    await wait(`${hasPlayhead} && ${displayed("JL", 0)}`);
    const restHeight = await js(jawTravel);
    await click(".motor-display");
    await wait(hasPlayhead);

    const picked = "document.querySelector('.picked')?.textContent";
    const toggle = (g: string) => `[data-group="${g}"] .mechanism-toggle`;
    for (const g of groupIds) {
      if (g !== "gaze") await click(toggle(g));
      await wait(`${picked} === '${groupNames[g]}' && document.querySelector('${toggle(g)}')?.ariaExpanded === 'true'`);
    }
    await click(toggle("jaw"));
    const jawValue = "document.querySelector('input[aria-label=\"Jaw Open\"]')?.valueAsNumber";
    const included = "document.querySelector('[aria-label=\"Include Jaw\"]')?.checked";
    await wait(`${picked} === 'Jaw' && ${jawValue} === 0 && ${included} === false`);
    // In the reset front view this ray hits the visible lower gum, below the lips.
    const point = await js(`(() => {
      const r = document.querySelector('.render-host canvas').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + .83 * r.height) };
    })()`);
    const jawPixels = async () => {
      await afterPaint();
      return (await win.webContents.capturePage({ ...point, width: 4, height: 4 })).toBitmap();
    };
    const cursor = "document.querySelector('.render-host')?.dataset.partCursor";
    async function hoverGrab(target: { x: number; y: number }) {
      for (let attempt = 0; attempt < 40; attempt++) {
        // Nudge first so Electron sees movement even just after release at the target.
        win.webContents.sendInputEvent({ type: "mouseMove", x: target.x - 1, y: target.y });
        win.webContents.sendInputEvent({ type: "mouseMove", ...target });
        if (await js(`${cursor} === 'grab'`)) return;
        await new Promise(r => setTimeout(r, 50));
      }
      throw Error(`Expected the grab cursor over the jaw at (${target.x}, ${target.y})`);
    }
    await hoverGrab(point);
    const lit = await jawPixels();
    await click(toggle("jaw"));
    await wait(`!document.querySelector('.picked') && document.querySelector('${toggle("jaw")}')?.ariaExpanded === 'false'`);
    let collapsedPixels = await jawPixels();
    for (let attempt = 1; attempt < 20 && lit.equals(collapsedPixels); attempt++) {
      await new Promise(r => setTimeout(r, 40));
      collapsedPixels = await jawPixels();
    }
    if (lit.equals(collapsedPixels)) throw Error("Jaw highlight remained after collapsing the group");

    press(point);
    release(point.x, point.y);
    await wait(`${picked} === 'Jaw' && ${jawValue} === 0`);
    await hoverGrab(point);
    press(point);
    await wait(`${cursor} === 'grabbing'`);
    dragTo(point.x, point.y + 10);
    await wait(`${jawValue} > 0 && ${included}`);
    const firstValue = await js(jawValue);
    // Keep holding beyond the normal time window for coalescing slider edits.
    await new Promise(r => setTimeout(r, 500));
    dragTo(point.x, point.y + 26);
    await wait(`${jawValue} > ${firstValue} && ${cursor} === 'grabbing'`);
    release(point.x, point.y + 26);
    await wait(`!!document.querySelector('.render-host:not([data-part-cursor=grabbing])') && ${picked} === 'Jaw'`);
    await click(".motor-display");
    await wait(`${servoOutput("JL")} && !(${displayed("JL", 0)}) && ${jawTravel} > ${restHeight} + 1`);
    await click(".motor-display");
    menu("undo");
    await wait(`${jawValue} === 0 && ${included} === false`);
    await click(".motor-display");
    await wait(`${displayed("JL", 0)} &&
      Math.abs(${jawTravel} - ${restHeight}) < .25`);
    await click(".motor-display");

    const percent = '.editor-pane .fine-row input[aria-label="Jaw Open percent"]';
    const field = `document.querySelector('${percent}')`;
    await js(`${field}.focus()`);
    for (const digits of ["1", "10", "100"]) {
      await enterValue(percent, digits);
      await wait(`${field}.value === '${digits}' && ${jawValue} === 0 && !${included}`);
    }
    await keyAt(percent, "Escape");
    await wait(`${field}.value === '0' && document.activeElement !== ${field} && !${included}`);

    await js(`${field}.focus()`);
    await enterValue(percent, "60");
    for (const [keyCode, expected] of [["Up", 61], ["Down", 60]] as const) {
      win.webContents.sendInputEvent({ type: "keyDown", keyCode });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode });
      await wait(`${field}.valueAsNumber === ${expected} && ${jawValue} === 0 && !${included}`);
    }
    await commitNumber(percent, 60, true);
    await wait(`${jawValue} === .6 && ${field}.value === '60' && ${included}`);
    await click(".motor-display");
    await wait(`${displayed("JL", .6)} && ${displayed("JR", .6)} && ${jawTravel} > ${restHeight} + 1`);
    await click(".motor-display");
    await openServoInspector();
    await wait(displayProfile.servos.map(s => displayed(s.id, rest[s.dof])).join(" && "));
    await wait(`document.querySelector('.viewtitle strong').textContent === 'Home' && !${modelTarget}`);
    await closeServoInspector();
    await checkPose(["JL", .6], ["JR", .6]);
    await commitNumber(percent, "");
    await wait(`${field}.value === '60' && ${jawValue} === .6`);
    menu("undo");
    await wait(`${field}.value === '0' && ${jawValue} === 0 && !${included}`);
    await click(".motor-display");
    await wait(`${displayed("JL", 0)} && Math.abs(${jawTravel} - ${restHeight}) < .25`);
    await click(".motor-display");
    for (const [typed, bounded] of [[105, 100], [-5, 0]]) {
      await commitNumber(percent, typed);
      await wait(`${field}.valueAsNumber === ${bounded} && ${jawValue} === ${bounded / 100} && ${included}`);
      menu("undo");
      await wait(`${field}.value === '0' && !${included}`);
    }
  }
  // Check the actual IPC flag, including a cancelled project change while a
  // new draft is recoverable. Undoing the edit must clear it again.
  await click('button[title="New action"]');
  await enterValue('input[aria-label="Action name"]', "Draft before switching");
  await selectCard("Close Eyes");
  await wait(`${editorName} === 'Close Eyes' && document.title.includes(' *')`);
  await afterPaint();
  if (!isDirty()) throw Error("Switching actions cleared the unsaved draft flag");
  files.allowDiscard = false;
  const previousRequests = files.discardRequests;
  menu("new");
  await afterPaint();
  if (files.discardRequests !== previousRequests + 1 || !await js(`${editorName} === 'Close Eyes'`))
    throw Error("Unsaved draft discarded without confirmation");
  files.allowDiscard = true;
  const draftCard = (name: string) => `${libraryCard(name)}?.dataset.draft === 'true'`;
  const discard = "document.querySelector('.rest-selected + .discard-draft')";
  await wait(`${draftCard("Draft before switching")} && !${discard}`);
  await selectCard("Draft before switching");
  await wait(`${editorName} === 'Draft before switching' && ${discard}`);
  menu("undo");
  await wait(`${editorName} === '' && !document.title.includes(' *')`);
  await afterPaint();
  if (isDirty()) throw Error("Undo retained the dirty draft flag");
  menu("redo");
  await wait(`${editorName} === 'Draft before switching'`);
  await click(".discard-draft");
  await wait(`${editorName} === '' && !document.title.includes(' *')`);
  await click('button[title="New action"]');
  await click('button[title="Stop and rewind"]');
  await wait(hasPlayhead);
  await checkJawEdits();
  await click('button[title="New action"]');
  const editorField = (name: string) => `.editor input[aria-label="${name}"]`;
  const editorMs = (name: string) => `document.querySelector('${editorField(name)}')?.valueAsNumber`;
  const timingFits = `(() => {
    const row = document.querySelector('.editor .step-timing');
    const labels = Array.from(row.querySelectorAll('label'));
    return Math.abs(row.getBoundingClientRect().right - labels.at(-1)?.getBoundingClientRect().right) < 1 &&
      labels.every(label => label.scrollWidth <= label.clientWidth && label.querySelector('input')?.clientWidth > 0);
  })()`;
  const noEditorTotal = `!document.querySelector('${editorField("Default total")}, ${editorField("Default duration")}')`;
  await wait(`${noEditorTotal} && ${noSpeedControls} && ${editorMs("Duration")} === 500 && ${timingFits} &&
    !document.querySelector('${editorField("Gap")}')`);
  const singleStep = `document.querySelectorAll('.editor .step-rhythm button').length === 1 &&
    document.querySelector('.editor .step-rhythm button').style.width === '100%' &&
    document.querySelector('.editor .step-rhythm button').ariaPressed === 'true' &&
    document.querySelector('.editor .step-strip .remove-step:disabled')`;
  await wait(singleStep);
  const segmentSelectors = [".editor .step-rhythm", ".editor .remove-step"];
  const singleStepLayout = await layoutRects(segmentSelectors);
  await selectCard("Look Left");
  await wait(`${singleStep} && ${editorName} === 'Look Left' && ${actionPreview}`);
  await js(`${libraryCard("Look Left")}.querySelector('[role=button]').focus()`);
  for (const keyCode of ["Enter", "Space"]) {
    await wait(`!(${actionPreview})`);
    for (const type of ["keyDown", "keyUp"] as const) win.webContents.sendInputEvent({ type, keyCode });
    await wait(`${actionPreview} && !${hasPlayhead} && ${singleStep}`);
  }
  await wait(`!(${actionPreview})`);
  await click(".toast button");
  await screenshot("editor-single-step");
  await click('button[title="New action"]');
  await wait(`${singleStep} && ${editorName} === ''`);
  await click(".step-strip .remove-step");
  await wait(singleStep);
  await click(".step-strip .add-step");
  await wait(`document.querySelectorAll('.editor .step-rhythm button').length === 2 &&
    !document.querySelector('.editor .step-strip .remove-step').disabled`);
  if (JSON.stringify(await layoutRects(segmentSelectors)) !== JSON.stringify(singleStepLayout))
    throw Error("Adding a second step moved the timing bar or delete button");
  await click(".step-strip .remove-step");
  await wait(singleStep);
  await wait(`document.querySelector('.gaze-box [aria-label="Gaze pad"]') &&
    document.querySelector('.gaze-box b')?.textContent === 'Gaze' &&
    document.querySelector('.gaze-box button')?.textContent === 'Center' && !document.querySelector('.chips')`);
  await commitNumber(editorField("Duration"), 100);
  await wait(`${editorMs("Duration")} === 100`);
  await click(".step-strip .add-step");
  await wait(`${noEditorTotal} && ${noSpeedControls} && ${editorMs("Duration")} === 100 && ${editorMs("Gap")} === 50 && ${timingFits}`);
  await enterValue(editorField("Action name"), "Two-Step Gaze");
  await click(".clip-save .accent");
  const rhythmCard = libraryCard("Two-Step Gaze");
  const cardDuration = `${rhythmCard}?.querySelector('.clip-title .clip-dur')?.textContent`;
  await wait(`${cardDuration} === '250ms' && ${rhythmCard}?.querySelector('.clip-steps')?.title === '2 steps'`);
  await commitNumber(editorField("Duration"), 140, true);
  await commitNumber(editorField("Gap"), 30);
  const editedRhythm = `${editorName} === 'Two-Step Gaze' && ${editorMs("Duration")} === 140 && ${editorMs("Gap")} === 30`;
  await wait(`${editedRhythm} && ${cardDuration} === '250ms'`);
  await click(".clip-save .accent");
  await wait(`${editedRhythm} && ${cardDuration} === '270ms'`);
  menu("undo");
  await wait(`${cardDuration} === '250ms'`);
  menu("redo");
  await wait(`${editedRhythm} && ${cardDuration} === '270ms'`);
  for (const n of [3, 4]) {
    await click(".step-strip .add-step");
    await wait(`document.querySelectorAll('.step-rhythm button').length === ${n}`);
  }
  await wait("document.querySelector('.add-step')?.disabled");
  for (const n of [3, 2]) {
    await click(".step-strip .remove-step");
    await wait(`document.querySelectorAll('.step-strip [aria-pressed]').length === ${n}`);
  }
  await wait(`${editedRhythm} && ${noEditorTotal}`);
  await click('.transport button[aria-label="Play"]');
  await wait(`${hasPlayhead} && !!document.querySelector('.transport button[aria-label=Pause]')`);
  const blinkCard = libraryCard("Blink");
  await selectCard("Blink");
  await wait(`${actionPreview} && ${libraryView("Blink", "lids")} && !${blinkCard}.querySelector('.clip-play')`);
  await wait(`!(${actionPreview}) && ${libraryView("Blink", "lids")}`);
  await checkPose(["lid_tl", rest.lid_tl]);
  await wait(`document.querySelector('[data-group=lids] .check input[type=checkbox]')?.parentElement?.textContent.trim() ===
    'Follow gaze' && !document.querySelector('.chips')`);
  await selectCard("Two-Step Gaze");
  await wait(`!(${draftCard("Two-Step Gaze")}) && !${discard}`);
  await click(".step-rhythm button:last-child");
  await wait(`${editedRhythm} && !${hasPlayhead}`);
  await click('button[title="New action"]');
  await click('button[title="Stop and rewind"]');
  await wait(hasPlayhead);
  await checkPose(["brow_l_head", .5]);
  await clickAction("brows", "Startled", "Startled", "L Inner Brow", 1);
  await checkPose(["brow_l_head", 1], ["JL", 0]);
  await enterValue('input[aria-label="Action name"]', 'Preserved draft');
  await clickAction("gaze", "Startled", "Preserved draft", "Eye Tilt", 1);
  await commitNumber(editorField("Duration"), 620);
  await wait(`${editorName} === 'Preserved draft' && ${editorMs("Duration")} === 620`);
  await clickAction("jaw", "Laugh", "Laugh", "Jaw Open", .9);
  await checkPose(["JL", .9], ["brow_l_head", 1]);
  await wait(`${draftCard("Startled")} && !${discard} && !document.querySelector('.toast')?.textContent.includes('Undo')`);
  await enterValue('input[aria-label="Jaw Open"]', '0.4');
  const liveLaugh = `!${hasPlayhead} && document.querySelector('input[aria-label="Jaw Open"]').valueAsNumber === .4`;
  await checkPose(["JL", .4], ["brow_l_head", .5]);
  await checkJogViews(liveLaugh, "Escape");
  await wait(`${draftCard("Laugh")} && ${draftCard("Startled")} && ${discard}`);
  await clickAction("jaw", "Laugh", "Laugh", "Jaw Open", .4);
  await checkPose(["JL", .9], ["brow_l_head", 1]);
  await selectCard("Startled");
  await wait(`!${hasPlayhead} && ${editorName} === 'Preserved draft' && ${editorMs("Duration")} === 620`);
  await selectCard("Laugh");
  await wait(`${liveLaugh} && ${discard}`);
  await click(".toast button");
  await screenshot("action-drafts");
  await click(".discard-draft");
  await wait(`!${discard} && !(${draftCard("Laugh")}) && ${draftCard("Startled")}`);
  await checkPose(["JL", .9], ["brow_l_head", .5]);
  menu("undo");
  await wait(`${liveLaugh} && ${discard}`);
  menu("redo");
  await wait(`!${discard} && !(${draftCard("Laugh")})`);
  const emptyPoint = await js(`(() => {
    document.querySelector('.timeline-scroll').scrollLeft = 0;
    const r = document.querySelector('[data-track="brows"]').getBoundingClientRect();
    return {x:Math.ceil(r.left)+3, y:Math.round(r.top+r.height/2)};
  })()`);
  press(emptyPoint);
  win.webContents.sendInputEvent({ type: "mouseUp", button: "left", ...emptyPoint });
  await wait("!!document.querySelector('.properties.empty') && window.smokeLayoutStable()");
  await clickAction("jaw", "Laugh", "Laugh", "Jaw Open", .9);
  const laughTime = `${timecode} === '00:04.250'`;
  const timelineLaugh = `${hasPlayhead} && ${laughTime} &&
    Math.abs(document.querySelector('.playhead')?.getBoundingClientRect().left -
      document.querySelector('.timeline-item[aria-label="Laugh · Jaw"]')?.getBoundingClientRect().right) < 1`;
  await wait(timelineLaugh);
  await checkPose(["JL", .9], ["brow_l_head", 1]);
  const closedView = libraryView("Close Eyes", "lids");
  const closedCard = libraryCard("Close Eyes");
  const closedBlock = "document.querySelector('.timeline-item[aria-label=\"Close Eyes · Lids\"]')";
  await js(`${closedCard}.querySelector('button[title="Add to Timeline"]').click()`);
  await wait(`!(${actionPreview}) && ${closedBlock} && ${activeCard("Laugh")} && ${editorName} === 'Laugh'`);
  menu("undo");
  await wait(`!${closedBlock} && ${timelineLaugh}`);
  await js(`${closedCard}.querySelector('button[aria-label=Delete]').click()`);
  await wait(`!(${actionPreview}) && !${closedCard} && ${activeCard("Laugh")} && ${editorName} === 'Laugh'`);
  menu("undo");
  await wait(`${closedCard} && ${timelineLaugh}`);
  await click('button[title="Stop and rewind"]');
  await click('.transport button[aria-label="Play"]');
  await wait(`${hasPlayhead} && !!document.querySelector('.transport button[aria-label=Pause]')`);
  await selectCard("Close Eyes");
  await afterPaint();
  if (!(await js(closedView))) throw Error("Close Eyes did not show its isolated target pose");
  const stoppedAt = await js(timecode);
  await new Promise(r => setTimeout(r, 1300));
  if (!stoppedAt || !(await js(`${closedView} && ${timecode} === ${JSON.stringify(stoppedAt)}`)))
    throw Error("The model or playhead kept moving while browsing");
  const staticLaugh = libraryView("Laugh", "jaw");
  await checkPose(["lid_tl", 0], ["JL", 0]);
  await selectCard("Laugh");
  await afterPaint();
  if (!(await js(staticLaugh)))
    throw Error("Laugh did not show its isolated target pose");
  await commitNumber(editorField("Jaw Open percent"), 59.6);
  const editedLaugh = `${staticLaugh} && document.querySelector('input[aria-label="Jaw Open"]').valueAsNumber === .6`;
  await checkPose(["JL", .6], ["brow_l_head", .5]);
  await wait(editedLaugh);
  await click(".clip-save .accent");
  await wait(`${editedLaugh} && document.querySelector('.toast')?.textContent.includes('Saved Laugh')`);
  menu("undo");
  await wait(`${editedLaugh} && ${discard}`);
  await click(".discard-draft");
  await wait(staticLaugh);
  await checkPose(["JL", .9], ["brow_l_head", .5]);
  await js(`{
    const filter = document.querySelector('select[aria-label="Filter actions by part"]');
    filter.value = 'lids';
    filter.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  await wait(`!${libraryCard("Laugh")}`);
  await clickAction("jaw", "Laugh", "Laugh", "Jaw Open", .9);
  await wait(timelineLaugh);
  await click('button[title="New action"]');
  await wait(`!${hasPlayhead} && !document.querySelector('.library-clip.active, .timeline-item.selected') &&
    document.querySelector('[data-group=gaze].open [aria-label="Include Eyes"]')?.checked`);
  await checkPose(["gaze_lr", .5], ["JL", 0], ["brow_l_head", .5]);
  await enterValue('input[aria-label="Eye Pan"]', '0.75');
  const editedGaze = `!${hasPlayhead} && ${editorName} === '' && document.querySelector('input[aria-label="Eye Pan"]').valueAsNumber === .75`;
  await wait(editedGaze);
  await click('button[title="New action"]');
  await wait(`!${hasPlayhead}`);
  await checkPose(["gaze_lr", .5]);
  await selectCard("New Action");
  await wait(editedGaze);
  await js(`{
    const target = ${closedCard}.querySelector('[role=button]');
    target.focus();
    target.dispatchEvent(new KeyboardEvent('keydown', {key:' ', code:'Space', bubbles:true, cancelable:true}));
  }`);
  await wait(`${closedView} && ${laughTime} && !document.querySelector('.toast')?.textContent.includes('Undo')`);
  await checkJogViews(closedView, "toolbar");
  await selectCard("New Action");
  await wait(editedGaze);
  await click('.transport button[aria-label="Play"]');
  await wait(`${hasPlayhead} && !!document.querySelector('.transport button[aria-label=Pause]')`);
  await click('button[title="Stop and rewind"]');
  await wait(`${hasPlayhead} && ${timecode} === '00:00.000'`);
  await click('[data-group="brows"] .mechanism-toggle');
  await wait("document.querySelectorAll('[data-group=brows] input[type=range]').length === 4 && !document.querySelector('.chips')");
  await enterValue('input[aria-label="L Inner Brow"]', '1');
  await wait("document.querySelector('[aria-label=\"Include Brows\"]')?.checked");
  await wait(
    `${noSpeedControls} &&
      !document.querySelector('.editor .duration-field') && !document.querySelector('.editor .min-duration') &&
      !document.querySelector('.mode-switch')`,
  );
  await click(".rest-selected");
  await wait(
    "Number(document.querySelector('[aria-label=\"L Inner Brow\"]')?.value) === 0.5 && document.querySelectorAll('.summary-heading .module-badge').length === 2",
  );
  menu("undo");
  await wait(
    "Number(document.querySelector('[aria-label=\"L Inner Brow\"]')?.value) === 1",
  );
  await enterValue('input[aria-label="Action name"]', 'Look and Raise Brows');
  await click(".clip-save .accent");
  const card = libraryCard("Look and Raise Brows");
  await wait(`Array.from(document.querySelectorAll('.summary-heading .module-badge'),
    s => s.ariaLabel + ':' + s.textContent).join(',') === 'Eyes:,Brows:' &&
    Array.from(${card}.querySelectorAll('.clip-rail span'), s => s.title).join(',') === 'Eyes,Brows'`);
  const count = await js("document.querySelectorAll('.timeline-item').length");
  // Drop onto the jaw lane. Both destination lanes should light up and receive the action.
  const bounds = await js(`(() => {
    const ruler = document.querySelector('.ruler').getBoundingClientRect();
    const zoom = Number(document.querySelector('.zoom input').value);
    const tail = Math.max(0, ...Array.from(document.querySelectorAll('.timeline-item'),
      item => parseFloat(item.style.left) + parseFloat(item.style.width)));
    return { left:ruler.left, width:ruler.width, tail, zoom };
  })()`);
  const dropX = dropPosition(bounds.left, bounds.width, bounds.tail, bounds.zoom);
  await js(`{
    const transfer = new DataTransfer();
    const lane = document.querySelectorAll('.track-lane')[3];
    const clientX = ${dropX};
    const event = type => new DragEvent(type, { bubbles:true, cancelable:true, dataTransfer:transfer, clientX });
    (${card}).dispatchEvent(event('dragstart'));
    lane.dispatchEvent(event('dragover'));
    window.smokeDrop = () => { lane.dispatchEvent(event('drop')); };
    void 0;
  }`);
  await wait(
    "document.querySelectorAll('.drop-allowed').length === 2 && document.querySelectorAll('.track-lane')[3]?.classList.contains('drop-allowed') === false",
  );
  await js("window.smokeDrop()");
  const blocks = `Array.from(document.querySelectorAll('.timeline-item[aria-label^="Look and Raise Brows · "]'))`;
  const bothBlocks = (condition: string) => `((items) => items.length === 2 && items.every(i => ${condition}))(${blocks})`;
  await wait(`${hasPlayhead} && ${blocks}.length === 2`);
  const left = await js(blocks + "[0].style.left");
  const point = await js(`(() => {
    const r = (${blocks})[1].getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  press(point);
  await wait(
    "document.querySelectorAll('.timeline-item.selected').length === 2 && document.querySelector('.editor-content')?.hidden === false && document.querySelector('[data-group=brows] .mechanism-toggle')?.getAttribute('aria-expanded') === 'true'",
  );
  win.webContents.sendInputEvent({
    type: "mouseMove",
    modifiers: ["leftbuttondown"],
    x: point.x + 22,
    y: point.y,
  });
  await wait(`${hasPlayhead} && document.querySelectorAll('.timeline-item.ghost').length === 2`);
  win.webContents.sendInputEvent({
    type: "mouseUp",
    button: "left",
    x: point.x + 22,
    y: point.y,
  });
  await wait(bothBlocks(`i.style.left !== ${JSON.stringify(left)} && !i.classList.contains('ghost')`));
  menu("undo");
  await wait(bothBlocks(`i.style.left === ${JSON.stringify(left)}`));
  menu("redo");
  await wait(bothBlocks(`i.style.left !== ${JSON.stringify(left)}`));
  const firstStep = timingInput("Step 1 duration");
  const warningAfterDelete = (message: string, withRepair = false) => `(() => {
    const warning = document.querySelector('.properties > button + .min-duration[role=status]');
    return warning?.previousElementSibling?.ariaLabel === 'Delete' &&
      warning.textContent.startsWith(${JSON.stringify(message)}) &&
      ${withRepair
        ? "warning.nextElementSibling?.matches('button.repair-duration:last-child')"
        : "warning.matches(':last-child')"};
  })()`;
  await wait(
    `${noTotalInput} && ${totalMs} === 500 && ${firstStep}?.valueAsNumber === 500 &&
      !document.querySelector('.properties .min-duration')`,
  );
  const minMs = Number(await js(firstStep + ".min"));
  if (!(minMs > 1 && minMs < 500))
    throw Error("Invalid timing floor for a linked action");
  await commitNumber(timingSelector("Step 1 duration"), 600);
  await wait(`${totalMs} === 600 && ${firstStep}?.valueAsNumber === 600`);
  menu("undo");
  await wait(`${totalMs} === 500 && ${firstStep}?.valueAsNumber === 500`);
  const edge = await js(`(() => {
    const r = (${blocks})[0].querySelector('[data-edge=right]').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  press(edge);
  win.webContents.sendInputEvent({
    type: "mouseMove",
    modifiers: ["leftbuttondown"],
    x: edge.x - 100,
    y: edge.y,
  });
  const atMinMs = warningAfterDelete(`⚠ Minimum ${minMs}ms`);
  await wait(`${totalMs} === ${minMs} && ${firstStep}?.valueAsNumber === ${minMs} && ${atMinMs} &&
    !!document.querySelector('.timeline-item.ghost')`);
  win.webContents.sendInputEvent({
    type: "mouseUp",
    button: "left",
    x: edge.x - 100,
    y: edge.y,
  });
  await wait(
    `${totalMs} === ${minMs} && ${atMinMs} &&
      ${bothBlocks("!i.classList.contains('ghost') && !i.classList.contains('too-fast')")}`,
  );
  await commitNumber(timingSelector("Step 1 duration"), 1);
  await wait(
    `${totalMs} === ${minMs} && ${firstStep}?.valueAsNumber === ${minMs} &&
      document.querySelector('.toast')?.textContent.includes('needs at least ${minMs} ms')`,
  );
  await js("window.smokeMeasureLayout()");
  await click('[data-group="gaze"] .mechanism-toggle[aria-expanded="false"]');
  await wait(`${editorName} === 'Look and Raise Brows' && document.querySelector('${editorField("Eye Pan")}')?.valueAsNumber === 0.75`);
  await enterValue(editorField("Eye Pan"), "1");
  await click(".clip-save .accent");
  await wait(
    `${totalMs} === ${minMs} && Number(${firstStep}?.min) > ${minMs} &&
      ${bothBlocks("i.matches('.timeline-item.selected.too-fast')")} && window.smokeLayoutStable()`,
  );
  const fixedMs = Number(await js(firstStep + ".min"));
  await wait(warningAfterDelete(`⚠ Duration ≥ ${fixedMs} ms`, true));
  async function checkRepairLayout() {
    for (const [width, height] of sizes) {
      win.setSize(width, height);
      await afterPaint();
      await wait("window.smokeLayoutStable()");
    }
    win.setSize(originalWidth, originalHeight);
    await afterPaint();
    await wait("window.smokeLayoutStable()");
  }
  await checkRepairLayout();
  await click(".properties .repair-duration");
  await wait(
    `${totalMs} === ${fixedMs} && ${firstStep}?.valueAsNumber === ${fixedMs} &&
      !document.querySelector('.timeline-item.selected.too-fast, .properties .repair-duration') &&
      ${warningAfterDelete(`⚠ Minimum ${fixedMs}ms`)}`,
  );
  await checkRepairLayout();
  menu("calibrate");
  await wait(`!${hasPlayhead} && ${hardwareLayout} &&
    Array.from(document.querySelectorAll('.rh-motors thead th')).some(el => el.textContent === 'Home°') &&
    !!document.querySelector('.rh-reference-targets')`);
  const conflicts = "document.querySelectorAll('.motor[data-conflict=true]').length";
  const channel = (id: string) => row(id) + " select[aria-label$=CH]";
  const outlined = "Array.from(document.querySelectorAll('.motor[aria-invalid=true]'), row => row.dataset.servoId).sort().join(',')";
  const redFrame = `(() => {
    const red = style => style.includes('rgb(224, 120, 114)');
    return [...document.querySelectorAll('.motor')].every(row =>
      [...row.cells].every(cell => red(getComputedStyle(cell).boxShadow) ===
        (row.ariaInvalid === 'true' && cell.scope !== 'rowgroup')) &&
      [...row.querySelectorAll('select')].every(field => !red(getComputedStyle(field).borderColor)));
  })()`;
  const mappingLayout = () => js(`Array.from(document.querySelectorAll('.rh-motors-heading, .rh-motors thead, .motor'), el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const top = el.matches('.motor') ? document.querySelector('.rh-motors-scroll').scrollTop : 0;
    return [x, y + top, width, height];
  })`);
  const jawBoard = row("JL") + " select[aria-label$=Board]";
  await js(`{
    const field = document.querySelector('${jawBoard}');
    field.focus();
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  }`);
  await wait(selection("JL"));
  await wait(`document.querySelector('.rh-motors-jaw [data-jaw-link=linked]') &&
    document.querySelector('${row("JR")}').dataset.linked === 'true' &&
    document.querySelector('${row("JR")} button').ariaPressed === 'false'`);
  await click(".toast button");
  await screenshot("mapping-jaw-linked");
  const jawSelector = ".rh-calibration-modes select";
  await js(`{
    const field = document.querySelector('${jawSelector}');
    field.value = 'single';
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  await wait(`document.querySelector('.rh-motors-jaw [data-jaw-link=single]') &&
    !document.querySelector('.motor[data-linked=true]') && ${selection("JL")}`);
  await screenshot("mapping-jaw-single");
  await js(`{
    const field = document.querySelector('${jawSelector}');
    field.value = 'linked';
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  await wait("!!document.querySelector('.rh-motors-jaw [data-jaw-link=linked]')");
  const tableBefore = await mappingLayout();
  await setChoice(jawBoard, 0);
  await wait(`${outlined} === 'JL,lid_tl' && ${redFrame} && !document.querySelector('.hw-error') &&
    document.querySelector('${applyButton}').disabled &&
    [...document.querySelectorAll('.rh-motors-note')].every(note => /^(SG90|MG90S|MG996R)$/.test(note.textContent))`);
  if (JSON.stringify(await mappingLayout()) !== JSON.stringify(tableBefore)) throw Error("The motor table shifted on a conflict");
  await wait(`document.querySelector('${row("tongue_ud")}').getBoundingClientRect().bottom <=
    document.querySelector('.rh-motors-scroll').getBoundingClientRect().bottom + 1`);
  await click(".toast button");
  await screenshot("mapping-conflict");
  const [mapMinWidth, mapMinHeight] = win.getMinimumSize();
  win.setSize(mapMinWidth, mapMinHeight);
  await afterPaint();
  await js("document.querySelector('.rh-motors-scroll').scrollTop = 48");
  await wait(`${outlined} === 'JL,lid_tl' && ${redFrame} && ${hardwareLayout} &&
    document.querySelector('.rh-motors-scroll').scrollTop > 0`);
  await screenshot("mapping-conflict-minimum");
  await js("const map = document.querySelector('.rh-motors-scroll'); map.scrollTop = map.scrollHeight; void 0");
  await wait(`(() => {
    const map = document.querySelector('.rh-motors-scroll');
    const ch = document.querySelector('${channel("tongue_ud")}');
    const rect = ch.getBoundingClientRect(), visible = map.getBoundingClientRect();
    return ch.selectedOptions[0].textContent === 'CH10' && ch.offsetWidth >= 60 &&
      rect.bottom <= visible.bottom && rect.right <= visible.right;
  })()`);
  await screenshot("mapping-compact-ch10");
  win.setSize(originalWidth, originalHeight);
  await afterPaint();
  await setChoice(jawBoard, 1);
  await wait(`${outlined} === '' && ${redFrame}`);
  const ch = channel("lid_bl");
  await setChoice(ch, 0);
  await setChoice(channel("lid_tr"), 0);
  await setChoice(channel("gaze_lr"), 4);
  await wait(`${outlined} === 'gaze_lr,gaze_ud,lid_bl,lid_tl,lid_tr' && ${redFrame} &&
    !document.querySelector('${ch} option[value=swap]') &&
    document.querySelector('${channel("gaze_lr")} option[value=swap]')`);
  await setChoice(channel("gaze_lr"), "swap");
  await wait(`${outlined} === 'lid_bl,lid_tl,lid_tr'`);
  await setChoice(channel("lid_tr"), 2);
  await wait(`${conflicts} === 2 && document.querySelector('${ch} option[value=swap]')`);
  await setChoice(ch, "swap");
  await wait(`${conflicts} === 0 && ${servoTag("lid_tl")}.querySelector('code').textContent === 'B0·CH1'`);
  await setChoice(ch, 1);
  await wait(`${conflicts} === 2`);
  await js(`window.smokeConfirm = window.confirm; window.confirm = message => {
    window.smokeDiscardPrompt = message; return false;
  }; void 0`);
  await click(hardwareToggle);
  await wait(`window.smokeDiscardPrompt.includes('hardware changes') && ${conflicts} === 2`);
  await js("window.confirm = () => true; void 0");
  await closeServoInspector();
  await js("window.confirm = window.smokeConfirm; delete window.smokeConfirm; void 0");
  menu("music");
  await wait(
    "document.querySelector('.wave-file polygon')?.getAttribute('points')?.length>4000",
  );
  await click('.transport button[aria-label="Play"]');
  await wait(`${timecode} > '00:00.040'`);
  await click('.transport button[aria-label="Pause"]');
  await click('button[title="Stop and rewind"]');
  menu("save");
  await wait(
    "document.querySelector('.toast')?.textContent.includes('Project saved')",
  );
  const saved = validateProject(
    JSON.parse(await fs.readFile(files.project, "utf8")),
  );
  await wait(`${draftCard("Startled")} && document.querySelector('.toast')?.textContent.includes('Unsaved drafts will be lost when you close the project.')`);
  if (!saved.clips.some(c => c.name === "Startled") || saved.clips.some(c => c.name === "Preserved draft"))
    throw Error("A session draft leaked into project storage");
  if (saved.audioPath !== path.basename(files.audio) || saved.items.length !== count + 2)
    throw Error("Project contents changed on round trip");
  const action = saved.clips.find((c) => c.name === "Look and Raise Brows");
  const placed = saved.items.filter((i) => i.clipId === action?.id);
  if (
    !action ||
    action.steps[0].mode !== "target" ||
    action.steps[0].values.brow_l_head !== 1 ||
    action.steps[0].values.gaze_lr !== 1 ||
    placed.length !== 2 ||
    placed.some((i) => i.durationMs !== fixedMs) ||
    placed[0].instanceId !== placed[1].instanceId ||
    placed[0].startMs !== placed[1].startMs
  )
    throw Error("Linked action changed on save or move");

  // Hold one gesture through both sides of the gaze obstacle, then undo the placement.
  const gazeItem = (name: string) => {
    const clip = saved.clips.find(c => c.name === name)!;
    return saved.items.find(i => i.clipId === clip.id && i.track === "gaze")!;
  };
  const look = gazeItem("Look Right"), surprise = gazeItem("Startled");
  const entryStart = surprise.startMs - look.durationMs;
  const exitStart = surprise.startMs + surprise.durationMs;
  const lookSelector = '.timeline-item[aria-label="Look Right · Eyes"]';
  async function pressTarget(selector: string) {
    const point = await js(`(() => {
      const target = document.querySelector(${JSON.stringify(selector)});
      target.scrollIntoView({block:'nearest', inline:'center', behavior:'instant'});
      const r = target.getBoundingClientRect();
      const button = target.closest('.timeline-item');
      let down;
      document.addEventListener('pointerdown', e => { down = e; }, { capture: true, once: true });
      window.smokeSnapCaptured = () => down?.target?.closest('.timeline-item, [data-edge], [data-divider]') === target &&
        button?.hasPointerCapture(down.pointerId);
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
        zoom: Number(document.querySelector('.zoom input').value) };
    })()`);
    press(point);
    await wait("window.smokeSnapCaptured()");
    return point;
  }
  const grab = await pressTarget(lookSelector);
  const xAtStart = (ms: number) => grab.x + Math.round((ms - look.startMs) * grab.zoom / 1000);
  const startField = `${timingInput("Start (ms)")}?.valueAsNumber`;
  const guideLeft = "document.querySelector('.snap-guide')?.getBoundingClientRect().left";
  const obstacleRect = `document.querySelector('.timeline-item[aria-label="Startled · Eyes"]')?.getBoundingClientRect()`;
  const guideAt = (edge: "left" | "right") => `Math.abs(${guideLeft} - ${obstacleRect}?.${edge}) < 1`;
  dragTo(xAtStart(entryStart) - 4, grab.y);
  await wait(`${startField} === ${entryStart} && ${guideAt("left")}`);
  const acrossX = xAtStart(exitStart - surprise.durationMs / 4);
  dragTo(acrossX, grab.y);
  await wait(`${startField} === ${exitStart} && ${guideAt("right")}`);
  release(acrossX, grab.y);
  const settled = "!document.querySelector('.snap-guide, .timeline-item.ghost')";
  await wait(`${startField} === ${exitStart} && ${settled}`);

  // Both the block and its left resize handle are already flush with the obstacle.
  for (const iteration of ["parked", "handle"]) {
    try {
      const selector = iteration === "parked" ? lookSelector : `${lookSelector} [data-edge=left]`;
      const point = await pressTarget(selector);
      dragTo(point.x - 4, point.y);
      await wait(`${startField} === ${exitStart} && ${guideAt("right")} && !document.querySelector('.timeline-item.ghost')`);
      release(point.x - 4, point.y);
      await wait(`${settled} && !document.querySelector('.toast')?.textContent.includes('overlapping')`);
    } catch (cause) {
      const state = await js(`({
        startField: ${startField} ?? null,
        guideLeft: ${guideLeft} ?? null,
        obstacleRight: ${obstacleRect}?.right ?? null,
        ghostCount: document.querySelectorAll('.timeline-item.ghost').length,
        selectedTrack: document.querySelector('.timeline-item.selected')?.closest('[data-track]')?.dataset.track ?? null,
      })`);
      throw new Error(`Timeline snap check failed (${iteration}) ${JSON.stringify(state)}`, { cause });
    }
  }
  menu("undo");
  await wait(`${startField} === ${look.startMs} && ${settled}`);

  const blink = saved.clips.find(c => c.name === "Blink")!;
  const blinkItem = saved.items.find(i => i.clipId === blink.id && i.track === "lids")!;
  const blinkSelector = '.timeline-item[aria-label="Blink · Lids"]';
  const blinkBlock = `document.querySelector('${blinkSelector}')`;
  const secondStep = timingInput("Step 2 duration"), gap = timingInput("Gap before Step 2");
  const zoomBefore = await js("document.querySelector('.zoom input').value");
  await enterValue(".zoom input", "200");
  await click(blinkSelector);
  const defaultBlink = `${noTotalInput} && ${firstStep}?.valueAsNumber === 80 && ${secondStep}?.valueAsNumber === 80 &&
    ${gap}?.valueAsNumber === 60 && ${totalMs} === 220 &&
    !document.querySelector('.properties .min-duration') && window.smokeLayoutStable()`;
  await wait(`${defaultBlink} &&
    Array.from(document.querySelectorAll('.properties .prop-step input, .properties .prop-gap input'), el => el.ariaLabel).join(',') ===
      'Step 1 duration,Gap before Step 2,Step 2 duration' && ${blinkBlock}?.querySelectorAll('.step-divider').length === 2 &&
    !!${blinkBlock}?.querySelector('.step-gap')`);
  const firstMin = Number(await js(firstStep + ".min"));
  const secondMin = Number(await js(secondStep + ".min"));
  if (!(firstMin > 0 && firstMin < 80 && secondMin > 0 && secondMin < 80)) throw Error("Default blink timings should exceed the minimum for each step");
  const seam = await pressTarget(blinkSelector + ' [data-divider=end][data-step="0"]');
  dragTo(seam.x - 3, seam.y);
  await afterPaint();
  dragTo(seam.x - 18, seam.y);
  const hit = warningAfterDelete(`⚠ Step 1 minimum ${firstMin}ms`);
  await wait(`${firstStep}?.valueAsNumber === ${firstMin} && ${gap}?.valueAsNumber === ${140 - firstMin} &&
    ${totalMs} === 220 && ${hit} && !!document.querySelector('.timeline-item.ghost')`);
  release(seam.x - 18, seam.y);
  await wait(`${hit} && ${settled} && ${gap}?.valueAsNumber === ${140 - firstMin} && ${totalMs} === 220`);
  menu("undo");
  await wait(defaultBlink);
  await commitNumber(timingSelector("Step 1 duration"), 1, true);
  await wait(`${hit} && ${firstStep}?.valueAsNumber === ${firstMin} && ${totalMs} === ${140 + firstMin} &&
    ${gap}?.valueAsNumber === 60 && document.querySelector('.toast')?.textContent.includes('Step 1 needs at least ${firstMin} ms')`);
  await click('.step-strip button[aria-pressed]');
  const firstEnd = new Date(blinkItem.startMs + firstMin).toISOString().slice(14, 23);
  await wait(`${hasPlayhead} && ${timecode} === '${firstEnd}'`);
  await commitNumber(timingSelector("Gap before Step 2"), -20);
  await wait(`${gap}?.valueAsNumber === 0 && ${totalMs} === ${firstMin + 80} &&
    !!${blinkBlock}?.querySelector('[data-divider=joint]') && !${blinkBlock}?.querySelector('.step-gap')`);
  await commitNumber(timingSelector("Step 2 duration"), 1);
  await wait(`${secondStep}?.valueAsNumber === ${secondMin} && ${totalMs} === ${firstMin + secondMin} &&
    document.querySelector('.toast')?.textContent.includes('Step 2 needs at least ${secondMin} ms')`);
  menu("undo");
  await wait(`${secondStep}?.valueAsNumber === 80 && ${gap}?.valueAsNumber === 0 && ${totalMs} === ${firstMin + 80}`);
  menu("undo");
  await wait(`${gap}?.valueAsNumber === 60 && ${totalMs} === ${firstMin + 140} && ${firstStep}?.valueAsNumber === ${firstMin}`);
  menu("undo");
  await wait(defaultBlink);

  // Approach the gaze start from a few pixels away with the blink on the lids track.
  const blinkGrab = await pressTarget(blinkSelector);
  const blinkX = blinkGrab.x + Math.round((look.startMs - blinkItem.startMs) * blinkGrab.zoom / 1000) + 3;
  const lookBlock = `document.querySelector('${lookSelector}')`;
  dragTo(blinkX, blinkGrab.y);
  await wait(`${startField} === ${look.startMs} && Math.abs(${guideLeft} - ${lookBlock}?.getBoundingClientRect().left) < 1`);
  release(blinkX, blinkGrab.y);
  await wait(`(() => {
    const blink = ${blinkBlock}, look = ${lookBlock};
    return ${startField} === ${look.startMs} && !!blink && !!look && blink.style.left === look.style.left && ${settled};
  })()`);
  menu("undo");
  await wait(`${startField} === ${blinkItem.startMs} && ${settled}`);
  await enterValue(".zoom input", zoomBefore);

  await click('button[title="New action"]');
  await wait(`!${hasPlayhead}`);
  menu("new");
  await wait(`${hasPlayhead} && document.querySelectorAll('.timeline-item').length===0`);
  await click('button[title="New action"]');
  await wait(`!${hasPlayhead}`);
  menu("open");
  await wait(
    hasPlayhead + " && document.querySelectorAll('.timeline-item').length===" +
      (count + 2) +
      " && !!document.querySelector('.wave-file')",
  );
  await click('.transport button[aria-label="Play"]');
  await wait("!!document.querySelector('.transport button[aria-label=Pause]')");
  menu("exportArduino");
  await wait("document.querySelector('dialog.arduino-export')?.open && !!document.querySelector('.transport button[aria-label=Play]')");
  await click("dialog.arduino-export summary");
  await wait(
    "document.querySelector('dialog.arduino-export pre')?.textContent.includes('PROGMEM')",
  );
  await click("dialog.arduino-export .export-modes button:nth-child(2)");
  await wait(
    "document.querySelector('dialog.arduino-export pre')?.textContent.includes('PONG,B0:')",
  );
  await click('button[aria-label="Close"]');
  await wait("!document.querySelector('dialog.arduino-export')");
  await js(
    "Array.from(document.querySelectorAll('.view-actions button')).find(b=>b.textContent.includes('X-Ray')).click()",
  );
  await openServoInspector();
  await wait(
    "Array.from(document.querySelectorAll('.view-actions button[aria-pressed=true]')).some(b => b.textContent.includes('X-Ray'))",
  );
  await selectGazeServo();
  await wait(
    `!document.querySelector('.servo-inspector .shaft-spec, .servo-inspector .shaft-note, .servo-inspector input[type=number]:not([data-cad])') &&
      Array.from(document.querySelectorAll('.rh-reference-face span'), el =>
        el.textContent).join(',') === 'Min,Home,Max' &&
      !document.querySelector('.servo-inspector').textContent.includes('mid°')`,
  );
  await wait(
    `document.querySelector('.rh-calibration-endpoint')?.textContent.includes('B0 0x40 CH5') &&
      ${stopValue("min")} === 44 && ${stopValue("max")} === 130`,
  );
  await new Promise((r) => setTimeout(r, 150));
  const servoPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-servos.png"),
    servoPng.toPNG(),
  );
  await checkCalibrationDock();
  await closeServoInspector();
  await checkJogViews(hasPlayhead, "toolbar");
  // Capture the linked expression at its timeline endpoint, with and without the shell.
  await click('.timeline-item[aria-label="Laugh · Jaw"]');
  await wait(`${hasPlayhead} && ${laughTime} && ${activeCard("Laugh")}`);
  await js(
    "Array.from(document.querySelectorAll('.view-actions button')).find(b => b.textContent.includes('Reset View')).click()",
  );
  await new Promise((r) => setTimeout(r, 150));
  const laughXrayPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-laugh-front-xray.png"),
    laughXrayPng.toPNG(),
  );
  await js(
    "Array.from(document.querySelectorAll('.view-actions button')).find(b=>b.textContent.includes('X-Ray')).click()",
  );
  await new Promise((r) => setTimeout(r, 250));
  const laughFrontPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-laugh-front.png"),
    laughFrontPng.toPNG(),
  );
  // The placed blink is closed between its two transitions. Scrub into that hold.
  const hold = (blink.steps[0].durationMs + blink.steps[1].offsetMs) / 2;
  const blinkTime = blinkItem.startMs + hold * blinkItem.durationMs / blink.durationMs;
  const blinkPoint = await js(`(() => {
    const scroll = document.querySelector('.timeline-scroll');
    const x = ${blinkTime} * Number(document.querySelector('.zoom input').value) / 1000;
    scroll.scrollLeft = Math.max(0, x - scroll.clientWidth / 2);
    const r = document.querySelector('.ruler').getBoundingClientRect();
    return {x:Math.round(r.left + x), y:Math.round(r.top + r.height / 2)};
  })()`);
  await wait(`document.elementFromPoint(${blinkPoint.x}, ${blinkPoint.y})?.closest('.ruler')`);
  press(blinkPoint);
  win.webContents.sendInputEvent({ type: "mouseUp", button: "left", ...blinkPoint });
  await wait(`(() => {
    const [minutes, seconds] = ${timecode}.split(':').map(Number);
    return Math.abs((minutes * 60 + seconds) * 1000 - ${blinkTime}) < 16;
  })()`);
  await checkPose(["lid_tl", 0], ["lid_br", 0]);
  const blinkPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-blink-closed.png"),
    blinkPng.toPNG(),
  );
  await click('.timeline-item[aria-label="Startled · Brows"]');
  await wait(`${hasPlayhead} && ${activeCard("Startled")}`);
  await new Promise((r) => setTimeout(r, 150));
  const surprisedPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-surprised.png"),
    surprisedPng.toPNG(),
  );
  const drawing = "document.querySelector('.joystick')?.dataset.drawing";
  const previewing = "document.querySelector('.workspace').dataset.gazePreview === 'true'";
  const trace = "document.querySelector('.joystick .gaze-trace polyline')";
  async function drawStroke() {
    if (!await js("!!document.querySelector('.joystick')"))
      await click('[data-group="gaze"] .mechanism-toggle');
    await click(".gaze-actions button[aria-pressed]");
    await wait(`${drawing} === 'true' && !document.querySelector('.sync input').checked`);
    await js("document.querySelector('.joystick').scrollIntoView({block:'center', behavior:'instant'})");
    await afterPaint();
    const [x, y, width, height] = (await layoutRects([".joystick"]))[".joystick"];
    const point = (i: number) => ({
      x: Math.round(x + width * (.5 + .33 * Math.cos(i * Math.PI / 8))),
      y: Math.round(y + height * (.5 + .35 * Math.sin(i * Math.PI / 8))),
    });
    press(point(0));
    for (let i = 1; i <= 16; i++) {
      const p = point(i);
      dragTo(p.x, p.y);
      await js("new Promise(requestAnimationFrame)");
    }
    release(point(0).x, point(0).y);
    await wait(`${drawing} === 'false' && ${trace}?.points.length > 5 && !document.querySelector('.sync input').checked`);
  }
  async function checkGaze() {
    files.project = path.join(path.dirname(files.project), "Gaze loop ↺.json");
    const projectName = "Rehearsal · Gaze Ø";
    const projectField = 'input[aria-label="Project name"]';
    const projectTitle = `document.querySelector('${projectField}')?.value === ${JSON.stringify(projectName)}`;
    menu("new");
    await wait("!document.querySelector('.timeline-item, .wave-file')");
    await click('button[title="New action"]');
    await enterValue(editorField("Action name"), "Gaze loop ↺");
    await commitNumber(editorField("Duration"), 1600);
    await wait(`${editorMs("Duration")} === 1600`);
    await drawStroke();
    await wait(`${previewing} && document.querySelector('.sync input').disabled`);
    const face = await js(`(() => {
      const r = document.querySelector('.viewport canvas').getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2)-135,y:Math.round(r.top+r.height/2)-70,width:270,height:140};
    })()`);
    const first = await win.webContents.capturePage(face);
    await new Promise(r => setTimeout(r, 450));
    const midway = await win.webContents.capturePage(face);
    if (first.toBitmap().equals(midway.toBitmap())) throw Error("Gaze stayed fixed during path preview");
    await screenshot("gaze-preview");
    await wait(`!(${previewing}) && !document.querySelector('.sync input').checked`);
    menu("undo");
    await wait(`!${trace} && ${editorName} === "Gaze loop ↺" && ${editorMs("Duration")} === 1600`);
    menu("redo");
    await wait(`!!${trace}`);
    await click(".gaze-actions button:first-child");
    await wait(`!${trace}`);
    menu("undo");
    await wait(`!!${trace}`);
    await click(".clip-save .accent");
    await wait(`!!${libraryCard("Gaze loop ↺")}`);
    await selectCard("Gaze loop ↺");
    await wait(`${actionPreview} && !${hasPlayhead} && !!${trace}`);
    await wait(`!(${actionPreview}) && !document.querySelector('.sync input').checked`);
    await js(`${libraryCard("Gaze loop ↺")}.querySelector('button[title="Add to Timeline"]').click()`);
    await wait("document.querySelectorAll('.timeline-item').length === 1");
    await click(".toast button");
    await enterValue(projectField, projectName);
    await js(`document.querySelector('${projectField}').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`);
    await wait(projectTitle);
    menu("save");
    await wait("document.querySelector('.toast')?.textContent.includes('Project saved')");
    const doc = validateProject(JSON.parse(await fs.readFile(files.project, "utf8")));
    const clip = doc.clips.find(c => c.name === "Gaze loop ↺");
    const pathPoints = clip?.steps[0].gazePath;
    if (doc.name !== projectName || !pathPoints || pathPoints.length <= 5 || pathPoints.length > 64 || clip?.steps.length !== 1 ||
      pathPoints[0].x !== pathPoints.at(-1)!.x || pathPoints[0].y !== pathPoints.at(-1)!.y)
      throw Error("A closed path did not round-trip as a single step");
    menu("new");
    await wait("!document.querySelector('.timeline-item')");
    menu("open");
    await wait("document.querySelectorAll('.timeline-item').length === 1");
    await click(".timeline-item");
    await wait(`${projectTitle} && !!${trace} && ${totalMs} === 1600 &&
      ${editorName} === "Gaze loop ↺" && document.querySelector('.timeline-item').ariaLabel === 'Gaze loop ↺ · Eyes'`);
    menu("exportArduino");
    await wait("document.querySelector('dialog.arduino-export')?.open");
    await screenshot("standalone-export", "dialog.arduino-export");
    await click("dialog.arduino-export summary");
    await wait("document.querySelector('dialog.arduino-export pre')?.textContent.includes('PROGMEM')");
    await click('button[aria-label="Close"]');
  }
  const virtual = process.env.ROBOTHEAD_TEST_PTY;
  if (virtual) {
    if (!/^\/dev\/(ttys\d+|pts\/\d+)$/.test(virtual))
      throw Error("Only the test process PTY is allowed");
    menu("hardware");
    await wait(`${hardwareLayout} && !!document.querySelector('.connection select')`);
    await click(".devices summary");
    await wait("document.querySelector('details.devices').open");
    await afterPaint();
    // OS port discovery omits PTYs. Add the isolated fixture to the same selector used for USB devices.
    await js(`{
      const port = document.querySelector('.connection select');
      port.add(new Option(${JSON.stringify(virtual)}, ${JSON.stringify(virtual)}));
      port.value = ${JSON.stringify(virtual)};
      port.dispatchEvent(new Event('change', { bubbles:true }));
    }`);
    await click(".toast button");
    const offlineAnchors = await layoutRects(anchors);
    await click(".connection .accent");
    await wait("document.querySelector('.devices summary span')?.dataset.online === 'true' && !!document.querySelector('.toolbar .emergency-stop:enabled')");
    await wait("!document.querySelector('details.devices').open && document.querySelectorAll('.devices summary [data-online=true]').length === 3");
    await click(".devices summary");
    if (JSON.stringify(offlineAnchors) !== JSON.stringify(await layoutRects(anchors))) throw Error("Connection moved STOP or neighboring controls");
    await screenshot("connected-devices", ".connect-popover");
    await click(".devices summary");
    await click(".lock-state");
    await wait("document.querySelector('.toast')?.textContent.includes('Motion locked. Select Go Home to unlock.')");
    await click(".toast button");
    const [minWidth, minHeight] = win.getMinimumSize();
    win.setSize(minWidth, minHeight);
    await afterPaint();
    await checkTitleBar();
    await wait(`document.querySelector('.toolbar .hardware-btn').getBoundingClientRect().right <= innerWidth &&
      document.querySelector('.connection').getBoundingClientRect().right <
      document.querySelector('.toolbar .emergency-stop').getBoundingClientRect().left`);
    win.setSize(originalWidth, originalHeight);
    await afterPaint();

    const pingButton = "Array.from(document.querySelectorAll('.connection button')).find(b => b.textContent.trim() === 'PING')";
    const firstTarget = '.rh-first-position input';
    const stepReady = "document.querySelector('.servo-inspector').ariaBusy === 'false' && !!document.querySelector('.rh-position [data-step]:enabled')";
    const motionLocked = "!document.querySelector('.rh-position [data-step]:enabled, .rh-reference [data-set]:enabled')";
    const unknown = "(!document.querySelector('.rh-confirmation output') || document.querySelector('.rh-confirmation output').textContent === 'Unknown')";
    const target = "document.querySelector('.rh-calibration-endpoint').textContent";
    const idle = "document.querySelector('.servo-inspector').ariaBusy === 'false'";
    const position = (confirm: boolean) => js(`{
      const old = window.confirm;
      window.confirm = message => { window.smokePosition = message; return ${confirm}; };
      try { document.querySelector('.rh-first-position button').click(); }
      finally { window.confirm = old; }
    }`);
    await click(row("JL") + " button");
    await wait(`${selection("JL")} && !document.querySelector('${firstTarget}') &&
      document.querySelector('.rh-calibration-notice').textContent.includes('Disconnect linkage') &&
      document.querySelector('.rh-motors-jaw [data-jaw-link=calibration]') && !document.querySelector('.motor[data-linked=true]')`);
    await click(row("gaze_ud") + " button");
    await wait(`${selection("gaze_ud")} && document.querySelector('${firstTarget}')?.value === '' &&
      document.querySelector('.rh-first-position button').disabled &&
      ${servoOutput("gaze_ud")} === 'Unknown' && ${motionLocked}`);
    await selectReference("min");
    await wait(`${servoOutput("gaze_ud")} === 'Unknown' && ${motionLocked} && ${stopValue("min")} === 60`);
    await screenshot("calibration-reference-unconfirmed");
    await enterValue(firstTarget, "75");
    await position(false);
    await wait(`window.smokePosition.includes('B0 CH4') && window.smokePosition.includes('75°') &&
      document.querySelector('${firstTarget}').value === '75'`);
    await screenshot("hardware-first-target");
    await position(true);
    await wait(`${servoOutput("gaze_ud")} === 'Unknown' && ${motionLocked}`);
    await wait(`${stepReady} && ${servoOutput("gaze_ud")} === '75°' && ${stopValue("min")} === 60`);
    await enterValue(cadField("min"), "350");
    await wait(`${cadValue("min")} === 350 && ${servoOutput("gaze_ud")} === '75°' && ${stopValue("min")} === 60`);
    await click('[aria-label="Restore 3D Min"]');
    await wait(`${cadValue("min")} === 330 && ${servoOutput("gaze_ud")} === '75°'`);
    const slider = '.rh-position input[type=range]';
    const point = await js(`(() => {
      const r = document.querySelector('${slider}').getBoundingClientRect();
      return { x: Math.round(r.left + r.width * .15), y: Math.round(r.top + r.height / 2) };
    })()`);
    press(point);
    await wait(`${stepReady} && ${servoOutput("gaze_ud")} === '74°' && ${modelTarget} === 'min' &&
      ${stopValue("min")} === 60 && document.querySelector('${setButton("min")}:enabled')`);
    dragTo(point.x + 100, point.y);
    release(point.x + 100, point.y);
    await screenshot("hardware-position");
    await setStop("min");
    await wait(`${stopValue("min")} === 74 && ${servoOutput("gaze_ud")} === '74°'`);
    await step(-1);
    await wait(`!(${idle}) && ${motionLocked} && ${stopValue("min")} === 74`);
    await step(-1); // never queued while the first step is awaiting its receipt
    await wait(`${stepReady} && ${servoOutput("gaze_ud")} === '73°' && ${stopValue("min")} === 74`);
    await keyAt(slider, "ArrowRight");
    await wait(`${stepReady} && ${servoOutput("gaze_ud")} === '74°' && ${stopValue("min")} === 74 &&
      document.querySelector('${tableAngle("gaze_ud", "min")}').value === '74' &&
      !document.querySelector('${applyButton}').disabled`);
    await screenshot("hardware-calibration-74");
    await click(discardButton);
    await js(`${pingButton}.click()`);
    await wait(`!${pingButton}.disabled && ${stepReady} && ${servoOutput("gaze_ud")} === '74°' && ${stopValue("min")} === 60`);
    await click(row("gaze_lr") + " button");
    await wait(`document.querySelector('${firstTarget}')?.value === '' && ${servoOutput("gaze_lr")} === 'Unknown'`);
    await enterValue(firstTarget, "100");
    await position(true);
    await wait(`${stepReady} && ${servoOutput("gaze_lr")} === '100°'`);
    await selectReference("home");
    await setStop("home");
    await wait(`${stopValue("home")} === 100`);
    await step(1);
    await wait(`!(${idle}) && ${motionLocked}`);
    await selectReference("max");
    await wait(`${stepReady} && ${servoOutput("gaze_lr")} === '101°' && ${modelTarget} === 'max' &&
      ${stopValue("home")} === 100 && ${stopValue("max")} === 130`);
    await setStop("max");
    await wait(`${stopValue("max")} === 101`);
    await step(1);
    await wait(`${stepReady} && ${servoOutput("gaze_lr")} === '102°' && ${stopValue("max")} === 101`);
    await setStop("max");
    await wait(`${stopValue("max")} === 102`);
    await selectReference("home");
    await step(-1);
    await wait(`${stepReady} && ${servoOutput("gaze_lr")} === '101°' && ${stopValue("home")} === 100`);
    await step(-1);
    await wait(`${stepReady} && ${servoOutput("gaze_lr")} === '100°' && ${stopValue("home")} === 100`);
    await step(1);
    await wait(`${stepReady} && ${servoOutput("gaze_lr")} === '101°' && ${stopValue("home")} === 100`);
    await setStop("home");
    await wait(`${stopValue("home")} === 101 && document.querySelector('${setButton("home")}').disabled`);
    await enterValue(tableAngle("gaze_lr", "min"), "101");
    await wait(`document.querySelector('${row("gaze_lr")}').ariaInvalid === 'true' && ${motionLocked} &&
      !document.querySelector('.hw-error') && document.querySelector('${applyButton}').disabled &&
      document.querySelector('.hw-files button[title^=Export]').disabled`);
    await enterValue(tableAngle("gaze_lr", "min"), "100");
    await wait(`${stepReady} && ${tableAngles("gaze_lr")} === '100,101,102'`);
    await click(discardButton);
    await click(row("gaze_ud") + " button");
    await wait(`${stepReady} && ${servoOutput("gaze_ud")} === '74°'`);
    await click(".toolbar .emergency-stop");
    await js(`${servoTag("lid_tl")}.click()`);
    await wait(`${unknown} && ${motionLocked}`);
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('OK:STOP')",
    );
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('PONG,B0:1,B1:1,STOP:1,PWM:500-2500')",
    );
    const homeButton = "document.querySelector('.view-actions .go-home')";
    const home = () => js(`${homeButton}.click()`);
    await home();
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('ERR:I2C,B1')",
    );
    await wait("document.querySelector('.devices [data-missing=true]')?.textContent === 'B1'");
    await screenshot("board-offline");
    await wait(`${homeButton}?.disabled === true &&
      ${motionLocked} &&
      !document.querySelector('.connection input[type=checkbox]')`);
    await home();
    await step(-1);
    const litBoards = "document.querySelectorAll('.hw-address[data-ping-ok=true]').length";
    await wait(`${litBoards} === 0 && !${pingButton}.disabled`);
    await js(`${pingButton}.click()`);
    await wait(`!${pingButton}.disabled && ${litBoards} === 0 && ${homeButton}.disabled`);
    for (let attempt = 0; attempt < 2; attempt++) {
      await js(`${pingButton}.click()`);
      await wait(`${litBoards} === 2`);
      if (!attempt) await screenshot("hardware-virtual-ping");
      await wait(`${litBoards} === 0`);
    }
    await wait(`${homeButton}?.disabled === false`);
    await closeServoInspector();
    await wait("!document.querySelector('.go-home').disabled");
    await home();
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('OK:READY')",
    );
    await wait("document.querySelector('span.lock-state')?.dataset.state === 'unlocked' && !document.querySelector('.sync input').checked");
    await screenshot("unlocked-studio");
    await openServoInspector();
    await click(row("lid_tl") + " button");
    await wait(`${stepReady} && ${servoOutput("lid_tl")} === '120°' && !document.querySelector('${firstTarget}')`);
    await step(-1);
    await wait(`${stepReady} && ${servoOutput("lid_tl")} === '119°' && ${stopValue("home")} === 120 && ${stopValue("max")} === 162`);
    await step(1);
    await wait(`${stepReady} && ${servoOutput("lid_tl")} === '120°' && ${stopValue("home")} === 120 &&
      document.querySelector('.logs pre').textContent.includes('J,0,0,120')`);
    const canStep = stepReady;
    await click(row("JL") + " button");
    await wait(`${selection("JL")} && ${canStep}`);
    await step(-1);
    await wait(`${stepReady} && ${servoOutput("JL")} === '89°' && ${servoOutput("JR")} === '91°' &&
      ${stopValue("max")} === 90 && ${stopValue("home")} === 90`);
    await selectReference("home");
    await setStop("home");
    await wait(`${stopValue("max")} === 89 && ${stopValue("home")} === 89`);
    await step(1);
    await wait(`${stepReady} && ${servoOutput("JL")} === '90°' && ${servoOutput("JR")} === '90°'`);
    const jawMode = (mode: "single" | "linked") => js(`{
      const select = document.querySelector('.rh-calibration-modes select');
      const confirm = window.confirm;
      window.confirm = () => true;
      try {
        select.value = '${mode}';
        select.dispatchEvent(new Event("change", {bubbles: true}));
      } finally { window.confirm = confirm; }
    }`);
    await jawMode("single");
    for (const degrees of [89, 88]) {
      await step(-1);
      await wait(`${servoOutput("JL")} === '${degrees}°' && ${canStep}`);
    }
    await jawMode("linked");
    await wait(`${motionLocked} && document.querySelector('.rh-calibration-notice').textContent.includes('not aligned')`);
    await step(-1);
    await click(discardButton);
    await wait(`${stopValue("max")} === 90 && ${servoOutput("JL")} === '88°' && ${motionLocked}`);
    await closeServoInspector();
    await wait("document.querySelector('.sync input').disabled && document.querySelector('.sync').title.includes('Jaw not aligned')");
    await openServoInspector();
    await click(row("gaze_lr") + " button");
    await click(row("lid_tl") + " button");
    await wait(`${selection("lid_tl")} && ${canStep}`);
    const reverse = row("lid_tl") + " input[type=checkbox]";
    await click(reverse);
    await wait(`${motionLocked} && ${homeButton}.disabled &&
      document.querySelector('${tableAngle("lid_tl", "home")}').value === '120' &&
      document.querySelector('${targetButton("min")} small').textContent === 'Open' &&
      document.querySelector('${targetButton("home")} small').textContent === 'Neutral' `);
    await click(reverse);
    const b1 = '.hw-address[data-board="1"] input';
    await enterValue(b1, "40");
    await wait(`${motionLocked} && document.querySelector('${applyButton}').disabled &&
      document.querySelector('.hw-error').textContent.includes('need different I²C addresses')`);
    await enterValue(b1, "0x42");
    await js(`${pingButton}.click()`);
    await wait(`!${pingButton}.disabled && ${litBoards} === 0`);
    await setChoice(row("lid_tl") + " select[aria-label$=Board]", 1);
    await wait(`${conflicts} === 2 && ${motionLocked} && document.querySelector('${applyButton}').disabled`);
    await setChoice(row("lid_tl") + " select[aria-label$=CH]", 15);
    await wait(`${conflicts} === 0 && ${motionLocked} && ${unknown} &&
      ${target}.includes('B0 0x40 CH0') && ${servoTag("lid_tl")}.querySelector('code').textContent === 'B1·CH15'`);
    await enterValue(tableAngle("lid_tl", "home"), "101");
    await enterValue(tableAngle("lid_tl", "max"), "102");
    await click(applyButton);
    await wait(`${target}.includes('B1 0x42 CH15') && ${unknown} && ${motionLocked} &&
      !${homeButton}.disabled && document.querySelector('.logs pre').textContent.includes('ADDR,40,42')`);
    await home();
    await wait(`${servoOutput("lid_tl")} === '101°' && ${canStep}`);
    await step(-1);
    await wait(`${servoOutput("lid_tl")} === '100°' && ${canStep} &&
      document.querySelector('.logs pre').textContent.includes('J,1,15,100')`);
    await wait(`document.querySelector('${applyButton}').disabled`);
    await selectReference("home");
    await setStop("home");
    await wait(`!document.querySelector('${applyButton}').disabled`);
    await click(applyButton);
    await wait(`${stopValue("home")} === 100 && ${canStep} && document.querySelector('${applyButton}').disabled`);
    await click(".toast button");
    await screenshot("hardware-virtual-calibration");
    await checkLogs("logs-virtual-connected");
    await step(1);
    await wait(`${servoOutput("lid_tl")} === '101°' && ${canStep}`);
    await step(1);
    await wait(`${servoOutput("lid_tl")} === '102°' && ${canStep}`);
    await step(1);
    await wait(`${servoOutput("lid_tl")} === '103°' && ${canStep} && ${stopValue("max")} === 102 &&
      document.querySelector('.logs pre').textContent.includes('J,1,15,103')`);
    await selectReference("max");
    await setStop("max");
    await wait(`${stopValue("max")} === 103`);
    await click(discardButton);
    await wait(`${stopValue("max")} === 102 && ${servoOutput("lid_tl")} === '103°'`);
    await click(row("gaze_lr") + " button");
    await closeServoInspector();
    await wait("document.querySelector('.sync input').disabled && document.querySelector('.sync').title.includes('outside limits')");
    await click(".sync input");
    const remapped: ProfileData = await js("window.studio.profile('load')");
    const atRest = frames(remapped.profile, rest);
    if (!await js(`window.studio.send(${JSON.stringify(atRest)}).then(() => false, e => String(e).includes('outside limits'))`))
      throw Error("Full frames remained enabled outside the applied limits");
    await wait("!document.querySelector('.sync input').checked");
    await openServoInspector();
    await click(row("lid_tl") + " button");
    await wait(`${selection("lid_tl")} && ${servoOutput("lid_tl")} === '103°' && ${canStep}`);
    await step(-1);
    await wait(`${servoOutput("lid_tl")} === '102°' && ${canStep} && ${stopValue("max")} === 102 &&
      document.querySelector('${applyButton}').disabled`);
    await closeServoInspector();
    await wait("!document.querySelector('.sync input').disabled && !document.querySelector('.sync input').checked");
    await openServoInspector();
    await click(row("lid_tl") + " button");
    await wait(selection("lid_tl"));
    await click(".hw-files button[title^=Load]");
    await wait(`!document.querySelector('${applyButton}').disabled && ${motionLocked}`);
    await click(applyButton);
    await wait(`${target}.includes('B0 0x40 CH0') && ${unknown} && ${motionLocked} && !${homeButton}.disabled`);
    await home();
    await wait(`${servoOutput("lid_tl")} === '120°' && ${canStep}`);
    const toolbar = await layoutRects(anchors);
    await closeServoInspector();
    if (JSON.stringify(toolbar) !== JSON.stringify(await layoutRects(anchors))) throw Error("Connecting displaced the toolbar");
    await wait("!!document.querySelector('.toolbar .emergency-stop:enabled')");
    await click('button[title="Stop and rewind"]');
    const { profile }: ProfileData = await js("window.studio.profile('load')");
    const poseAt = compileTimeline(saved);
    const duration = Math.max(2000, ...saved.items.map(i => i.startMs + i.durationMs));
    const last = frames(profile, poseAt(duration));
    await fs.writeFile(path.join(path.dirname(files.project), "serial-reference.json"), JSON.stringify({
      duration, first: frames(profile, poseAt(0)), last,
    }));
    await js(`window.smokeOffFrames = window.studio.commanded(a => {
      window.smokeAtEnd = Object.entries(${JSON.stringify(commandedAngles(last))}).every(([key, value]) => a[key] === value);
    }); void 0`);
    await click(".view-actions .motor-display");
    await wait("document.querySelectorAll('.servo-overlay[data-mode=studio] .servo-tag output').length === 21");
    await click(".sync input");
    await click('.transport button[aria-label="Play"]');
    await wait("!!document.querySelector('.transport button[aria-label=Pause]')");
    await wait("!!document.querySelector('.transport button[aria-label=Play]')", Math.ceil(duration / 50) + 80);
    await wait("window.smokeAtEnd === true");
    await click(".view-actions .motor-display");
    await js("window.smokeOffFrames()");
    await js('window.studio.send(["PING"])');
    await selectCard("Look Left");
    await wait(`${actionPreview} && !document.querySelector('.sync input').checked && !${hasPlayhead}`);
    await selectCard("Look Left");
    await selectCard("Blink");
    await wait(`${actionPreview} && ${activeCard("Blink")}`);
    await wait(`!(${actionPreview}) && !document.querySelector('.sync input').checked`);
    await selectCard("Look Left");
    await drawStroke();
    await wait(`!(${previewing}) && !document.querySelector('.sync input').checked`);
    // Change addresses from the connected editor and confirm the lock before export.
    await click(".devices summary");
    for (const value of ["43", "41"]) {
      await enterValue(addressInput, value);
      await click(addressApply);
      await wait(`!document.querySelector('.hardware-panel, .address-actions') &&
        !!document.querySelector('.lock-state[data-state=locked]') &&
        document.querySelector('${addressInput}').title === 'Applied 0x${value}' &&
        document.querySelector('.logs pre').textContent.includes('ADDR,40,${value}')`);
    }
    await click(".devices summary");
    menu("exportArduino");
    await wait("document.querySelector('dialog.arduino-export')?.open && document.querySelector('.sync input')?.checked === false");
    await click("dialog.arduino-export .emergency-stop");
    await js('window.studio.send(["PING"])');
    await js("window.studio.disconnect()");
    await wait("!!document.querySelector('.toolbar .emergency-stop:disabled') && document.querySelector('.devices summary span')?.dataset.online === 'false'");
    await click('button[aria-label="Close"]');
    await openServoInspector();
    win.setSize(minWidth, minHeight);
    await afterPaint();
    await checkLogs("logs-disconnected-minimum");
    win.setSize(originalWidth, originalHeight);
    await afterPaint();
    await closeServoInspector();
  }
  await checkGaze();
  return [
    "Blank startup and external project with portable audio",
    "English labels, accessible color swatches and segmented action card rails",
    "Gaze path drawing, offline preview, undo and Arduino export",
    "Unicode project name, action name and file path preserved on save and reopen",
    "Red source actions, yellow contact parts, hardware Home and advisory export",
    "The Entertainer audio, playback, save, reopen and sibling audio resolution",
    "Draft recovery, cancellation and undo/redo",
    "Single-step and four-step editing, action playback and fixed layout",
    "3D part picking, jaw dragging, fine input and undo",
    "Timeline following, manual panning, snapping, timing and drag repair",
    "All 21 command angles, independent Position, 3D reference selection and guarded Set",
    "Motor map row frames, channel swap, jaw flags and x-ray highlights",
    "Hardware logs, profile import/export, playback position and Arduino preview",
  ];
}
