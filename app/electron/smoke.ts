import type { BrowserWindow } from "electron";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { compileTimeline, groupIds, groupNames, newProject, validateProject } from "../shared/model";
import { angle, commandedAngles, frames, type ProfileData } from "../shared/hardware";

export async function fixture(dir: string) {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, "检查音轨.wav");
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
  return { audio: file, project: path.join(dir, "编排检查.json"), profile: path.join(dir, "接线检查.json") };
}
export function dropPosition(left: number, width: number, lastItemEnd: number, zoom: number) {
  return left + Math.min(width - 1, lastItemEnd + zoom / 2);
}

export async function exercise(
  win: BrowserWindow,
  files: Awaited<ReturnType<typeof fixture>>,
) {
  const js = (code: string) => win.webContents.executeJavaScript(code, true);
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
    throw Error("界面验收失败 " + code);
  };
  const menu = (action: string) => win.webContents.send("menu", action);
  const hasPlayhead = "Boolean(document.querySelector('.playhead'))";
  const editorName = "document.querySelector('.editor-pane input[aria-label=动作名称]')?.value";
  const timecode = "document.querySelector('.timecode')?.textContent";
  const totalMs = `Number.parseInt(document.querySelector('.properties output[aria-label="总时长 (ms)"]')?.textContent, 10)`;
  const noTotalInput = `!document.querySelector('.properties input[aria-label="总时长 (ms)"]')`;
  const noSpeedControls = `!document.querySelector('.editor select, .properties select') &&
    !Array.from(document.querySelectorAll('.editor, .properties')).some(el => /速度曲线|缓入缓出|沿用动作/.test(el.textContent))`;
  const timingSelector = (label: string) => `.properties input[aria-label="${label}"]`;
  const timingInput = (label: string) => `document.querySelector('${timingSelector(label)}')`;
  const libraryCard = (name: string) => `Array.from(document.querySelectorAll('.library-clip'))
    .find(card => card.querySelector('b')?.textContent === ${JSON.stringify(name)})`;
  const selectCard = (name: string) => js(`${libraryCard(name)}.click()`);
  const activeCard = (name: string) => `document.querySelector('.library-clip.active [aria-pressed=true] b')?.textContent === ${JSON.stringify(name)}`;
  const libraryView = (name: string, group: string) => `!${hasPlayhead} && ${activeCard(name)} &&
    ${editorName} === ${JSON.stringify(name)} && !document.querySelector('.timeline-item.selected') &&
    document.querySelector('[data-group="${group}"] .mechanism-toggle')?.getAttribute('aria-expanded') === 'true' &&
    !!document.querySelector('.transport button[aria-label=播放]')`;
  const afterPaint = () => js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await wait(`${hasPlayhead} && document.documentElement.dataset.modelReady === 'yes' &&
    JSON.stringify(Array.from(document.querySelectorAll('.view-actions button'), b => b.textContent.trim())) ===
      JSON.stringify(['重置视角', '外壳透视 (X)']) &&
    !document.querySelector('.model-state, .statusbar') && !document.body.innerText.includes('模型就绪') &&
    !Array.from(document.querySelectorAll('.editor button')).some(b => b.textContent.includes('播'))`);
  const libraryTimings = Object.fromEntries(newProject().clips.map(c => [c.name, [c.steps.length, c.durationMs]]));
  await wait(`(() => {
    const expected = ${JSON.stringify(libraryTimings)};
    const cards = Array.from(document.querySelectorAll('.library-clip'));
    return cards.length === Object.keys(expected).length && cards.every(card => {
      const title = card.querySelector('b');
      if (!title) return false;
      const badge = title.nextElementSibling;
      const [count, duration] = expected[title.textContent] ?? [];
      return badge?.matches('.clip-steps') && badge.textContent === count + '段' &&
        badge.nextElementSibling?.matches('.clip-dur') && badge.nextElementSibling.textContent === duration + 'ms' &&
        (count > 1 ? card.querySelector('.clip-play')?.textContent === '播放' : !card.querySelector('.clip-play'));
    });
  })()`);
  await wait(`Array.from(document.querySelectorAll('.track-row .lane-label'), l => l.textContent.trim()).join(',') ===
    '眼球,眼皮,眉毛,下颌,嘴唇,嘴角,舌头'`);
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
  const jogSelector = ".servo-inspector input[type=range]";
  const applyButton = ".hardware-footer .accent";
  const capture = ".rh-calibration-field button";
  const profileInputs = ".rh-calibration-field input[type=number]";
  const setChoice = (selector: string, value: number) => js(`{
    const select = document.querySelector(${JSON.stringify(selector)});
    select.value = '${value}';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  const screenshot = async (name: string) => {
    await afterPaint();
    const image = await win.webContents.capturePage();
    await fs.writeFile(path.join(path.dirname(files.project), "..", name + ".png"), image.toPNG());
  };
  const hardwareLayout = `(() => {
    const el = s => document.querySelector(s), rect = s => el(s).getBoundingClientRect();
    const v = rect('.viewport'), dock = rect('.servo-inspector'), panel = rect('.hardware-panel');
    const bar = rect('.hardware-bar'), footer = rect('.hardware-footer');
    const tags = Array.from(document.querySelectorAll('.servo-tag'), tag => tag.getBoundingClientRect());
    return el('.workspace').dataset.mode === 'hardware' && el('.hardware-btn').ariaPressed === 'true' &&
      el('.viewport canvas') === window.smokeCanvas && !el('.scrim') &&
      el('.studio-panes').inert && el('.timeline').inert && !el('.hardware-panel').inert && !el('.servo-inspector').inert &&
      bar.bottom === v.top && footer.top === dock.bottom && footer.bottom === innerHeight &&
      ['.connection', '.hardware-footer', '.rh-motors-scroll', '.servo-inspector'].every(s =>
        el(s).scrollWidth <= el(s).clientWidth + 1) &&
      !el('.drawer-tabs') && document.querySelectorAll('.motor').length === 21 &&
      document.querySelectorAll('.rh-calibration-field button').length === 3 &&
      v.left === dock.left && v.right === dock.right && v.bottom === dock.top &&
      panel.left === v.right && panel.top === v.top && panel.bottom === dock.bottom && panel.right === innerWidth &&
      el('.servo-inspector').scrollHeight <= el('.servo-inspector').clientHeight &&
      el('.viewport').contains(document.elementFromPoint(v.left + v.width / 2, v.top + v.height / 2)) &&
      el('.servo-overlay') && getComputedStyle(el('.servo-overlay')).opacity === '1' && getComputedStyle(el('.hardware-panel')).opacity === '1' &&
      document.querySelectorAll('.servo-overlay:not([inert]) .servo-tag').length === 21 &&
      document.querySelectorAll('.servo-overlay circle[cy]').length === 21 &&
      tags.every((a, i) => a.left >= v.left && a.right <= v.right && a.top >= v.top && a.bottom <= v.bottom &&
        tags.slice(i + 1).every(b => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)) &&
      !/点击时间轴中的动作块|Nano A4 接 SDA/.test(document.body.innerText) &&
      !el('.motor input[type=range], .motor input[type=number]');
  })()`;
  const studioLayout = `document.querySelector('.workspace').dataset.mode === 'studio' &&
    document.querySelector('.hardware-btn').ariaPressed === 'false' && !document.querySelector('.servo-overlay') &&
    !document.querySelector('.hardware-panel, .servo-inspector') &&
    ['.studio-panes', '.timeline'].every(s => { const el = document.querySelector(s);
      return !el.inert && getComputedStyle(el).opacity === '1'; }) &&
    document.querySelector('.viewport canvas') === window.smokeCanvas && window.smokeLayoutStable()`;
  type CloseMethod = "toolbar" | "panel" | "Escape";
  async function openServoInspector() {
    await click(hardwareToggle);
    await wait(hardwareLayout);
  }
  async function closeServoInspector(how: CloseMethod = "toolbar") {
    if (how === "Escape") {
      await js("document.querySelector('.hardware-btn').focus()");
      win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    } else await click(how === "toolbar" ? hardwareToggle : ".hw-close");
    await wait(studioLayout);
  }
  const [originalWidth, originalHeight] = win.getSize();
  const sizes = [[1030, 900], [1440, 900], [1500, 960], [1030, 720]];
  for (const [width, height] of sizes) {
    win.setSize(width, height);
    await afterPaint();
    const [actualWidth, actualHeight] = win.getSize();
    if (actualWidth !== width || actualHeight !== height) throw Error(`窗口未达到 ${width}×${height}`);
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
    await click('.timeline-item[aria-label="向左看 · 眼球"]');
    await wait("!!document.querySelector('.properties:not(.empty)') && window.smokeLayoutStable()");
    await click('button[title="新建动作"]');
    await click('button[title="停止并归零"]');
    await wait("document.querySelector('.properties.empty')?.textContent === '' && window.smokeLayoutStable()");
    await openServoInspector();
    await screenshot(`hardware-${width}x${height}`);
    await closeServoInspector();
  }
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
    if (await js(timecode) !== before) throw Error("按下动作块时提前改变了播放位置");
    win.webContents.sendInputEvent({ type: "mouseUp", button: "left", ...point });
    const endMs = await js(`${timingInput("开始 (ms)")}.valueAsNumber + ${totalMs}`);
    await wait(`${hasPlayhead} && ${timecode} === '${new Date(endMs).toISOString().slice(14, 23)}'`);
  }
  const { profile: displayProfile }: ProfileData = await js("window.studio.profile('load')");
  const servoTag = (id: string) => `document.querySelector('.servo-tag[data-servo-id="${id}"]')`;
  const servoOutput = (id: string) => `${servoTag(id)}?.querySelector('output')?.textContent`;
  function displayed(id: string, value: number) {
    const servo = displayProfile.servos.find(s => s.id === id)!;
    return `${servoOutput(id)} === '${angle(servo, value)}°'`;
  }
  async function checkPose(...positions: [string, number][]) {
    await openServoInspector();
    await wait(positions.map(([id, v]) => displayed(id, v)).join(" && "));
    await closeServoInspector();
  }
  async function selectGazeServo() {
    await js(`${servoTag("gaze_lr")}.click()`);
    await wait(`document.querySelector('.servo-inspector header code')?.textContent === 'gaze_lr' &&
      document.querySelector('.servo-inspector header h3')?.textContent === '眼球左右'`);
  }
  const row = (id: string) => `.motor[data-servo-id="${id}"]`;
  const selection = (id: string) => `document.querySelector('.servo-inspector header code')?.textContent === '${id}' &&
    document.querySelector('.servo-tag[data-active=true]')?.dataset.servoId === '${id}' &&
    document.querySelector('.motor[data-focused=true]')?.dataset.servoId === '${id}'`;
  const clickDock = (name: string) => js(`Array.from(document.querySelectorAll('.servo-inspector button'))
    .find(b => b.textContent.trim() === ${JSON.stringify(name)}).click()`);
  const keyAt = (selector: string, key: string) => js(`{
    const el = document.querySelector(${JSON.stringify(selector)});
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));
  }`);
  async function checkCalibrationDock() {
    menu("calibrate");
    await wait(selection("gaze_lr"));
    const servo = displayProfile.servos.find(s => s.id === "gaze_lr")!;
    const idx = displayProfile.servos.indexOf(servo);
    const order: string[] = await js("Array.from(document.querySelectorAll('.motor'), row => row.dataset.servoId)");
    const start = order.indexOf(servo.id);
    for (let n = 1; n <= order.length; n++) {
      await clickDock("下一路");
      await wait(selection(order[(start + n) % order.length]));
    }
    await clickDock("上一路");
    await wait(selection(order[(start + order.length - 1) % order.length]));
    await selectGazeServo();
    const xray = "document.querySelector('.view-actions button[aria-pressed]').ariaPressed";
    const initial = await js(xray);
    await keyAt(hardwareToggle, "x");
    await wait(`${xray} !== '${initial}'`);
    await keyAt(jogSelector, "x");
    await keyAt(jogSelector, "Escape");
    await wait(`${xray} !== '${initial}' && ${selection("gaze_lr")}`);
    await keyAt(hardwareToggle, "x");
    await keyAt(hardwareToggle, "i");
    await wait(`${xray} === '${initial}' && ${hardwareLayout}`);

    const wide = ".rh-calibration-modes input[type=checkbox]";
    await click(wide);
    await wait(`document.querySelector('${wide}').checked &&
      document.querySelector('${jogSelector}').max === '180'`);
    await enterValue(jogSelector, "180");
    await wait(`${servoOutput(servo.id)} === '180°'`);
    await clickDock("设为最大");
    await clickDock("下一路");
    await selectGazeServo();
    await wait(`document.querySelectorAll('${profileInputs}')[2].valueAsNumber === 180 &&
      !document.querySelector('${wide}').checked && document.querySelector('${jogSelector}').max === '${servo.max}'`);
    await enterValue(jogSelector, String(servo.min + 2));
    await clickDock("−1°");
    await wait(`${servoOutput(servo.id)} === '${servo.min + 1}°'`);
    await clickDock("设为最小");
    await enterValue(jogSelector, String(servo.mid));
    await clickDock("+1°");
    await clickDock("设为默认位");
    await enterValue(jogSelector, String(servo.max - 1));
    await clickDock("设为最大");
    const fields = `Array.from(document.querySelectorAll('${row(servo.id)} .rh-motors-angle'), el => Number(el.textContent))`;
    const captured = [servo.min + 1, servo.mid + 1, servo.max - 1];
    await wait(`String(${fields}) === '${captured}' && document.querySelector('${jogSelector}').min === '${servo.min}'`);
    await click(".hw-files button[title^=导出]");
    await wait("document.querySelector('.toast')?.textContent.includes('已导出接线档案')");
    const exported = JSON.parse(await fs.readFile(files.profile, "utf8"));
    if (exported.servos[idx].mid !== captured[1]) throw Error("导出遗漏校准草稿");
    await click(".hardware-footer > button:not([class])");
    await wait(`String(${fields}) === '${[servo.min, servo.mid, servo.max]}'`);
    await click(".hw-files button[title^=导入]");
    await wait(`String(${fields}) === '${captured}' && !document.querySelector('${applyButton}').disabled`);
    await click(applyButton);
    await wait(`document.querySelector('${jogSelector}').min === '${servo.min + 1}'`);
    await closeServoInspector();
    await openServoInspector();
    await selectGazeServo();
    await wait(`String(${fields}) === '${captured}' && document.querySelector('${applyButton}').disabled`);
    for (const [i, value] of [servo.min, servo.mid, servo.max].entries())
      await enterValue(`.rh-calibration-field:nth-child(${i + 1}) input`, String(value));
    await click(applyButton);
    await wait(`document.querySelector('${jogSelector}').min === '${servo.min}' &&
      String(${fields}) === '${[servo.min, servo.mid, servo.max]}'`);
  }
  async function checkJogViews(restoredView: string, how: CloseMethod) {
    await wait(restoredView);
    const clock = await js(timecode);
    await openServoInspector();
    const allAngles = "Array.from(document.querySelectorAll('.servo-tag output'), el => el.textContent).join(',')";
    const original = await js(allAngles);
    await selectGazeServo();
    menu("calibrate");
    await wait(selection("gaze_lr"));
    const jogAngle = await js(`(() => { const s = document.querySelector('${jogSelector}');
      return s.value === s.min ? s.max : s.min; })()`);
    await enterValue(jogSelector, jogAngle);
    await wait(`!${hasPlayhead} && ${servoOutput("gaze_lr")} === '${jogAngle}°' &&
      document.querySelector('.rh-calibration-target output').textContent === '${jogAngle}°'`);
    await click(row("gaze_ud"));
    await wait(selection("gaze_ud"));
    const tableTarget = await js(`(() => { const s = document.querySelector('${jogSelector}');
      return s.value === s.min ? s.max : s.min; })()`);
    await enterValue(jogSelector, tableTarget);
    await wait(`${selection("gaze_ud")} && document.querySelector('${jogSelector}').value === '${tableTarget}' &&
      ${servoOutput("gaze_ud")} === '${tableTarget}°'`);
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
    await openServoInspector();
    await wait(`!${hasPlayhead} && ${displayed("JL", 0)}`);
    const restHeight = await js(jawTravel);
    await closeServoInspector();
    await wait(hasPlayhead);

    const picked = "document.querySelector('.picked')?.textContent";
    const toggle = (g: string) => `[data-group="${g}"] .mechanism-toggle`;
    for (const g of groupIds) {
      if (g !== "gaze") await click(toggle(g));
      await wait(`${picked} === '${groupNames[g]}' && document.querySelector('${toggle(g)}')?.ariaExpanded === 'true'`);
    }
    await click(toggle("jaw"));
    const jawValue = "document.querySelector('input[aria-label=下颌开合]')?.valueAsNumber";
    const included = "document.querySelector('[aria-label=包含下颌]')?.checked";
    await wait(`${picked} === '下颌' && ${jawValue} === 0 && ${included} === false`);
    // In the reset front view this ray hits the visible lower gum, below the lips.
    const point = await js(`(() => {
      const r = document.querySelector('.render-host canvas').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + .88 * r.height) };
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
      throw Error(`下颌悬停检查失败，坐标 (${target.x}, ${target.y}) 的光标未变为 grab`);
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
    if (lit.equals(collapsedPixels)) throw Error("收起下颌后，模型表面的高亮未清除");

    press(point);
    release(point.x, point.y);
    await wait(`${picked} === '下颌' && ${jawValue} === 0`);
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
    await wait(`!!document.querySelector('.render-host:not([data-part-cursor=grabbing])') && ${picked} === '下颌'`);
    await openServoInspector();
    await wait(`${servoOutput("JL")} && !(${displayed("JL", 0)}) && ${jawTravel} > ${restHeight} + 1`);
    await closeServoInspector();
    menu("undo");
    await wait(`${jawValue} === 0 && ${included} === false`);
    await openServoInspector();
    await wait(`${displayed("JL", 0)} &&
      Math.abs(${jawTravel} - ${restHeight}) < .25`);
    await closeServoInspector();

    const percent = '.editor-pane .fine-row input[aria-label="下颌开合百分比"]';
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
    await openServoInspector();
    await wait(`${displayed("JL", .6)} && ${displayed("JR", .6)} && ${jawTravel} > ${restHeight} + 1`);
    await closeServoInspector();
    await commitNumber(percent, "");
    await wait(`${field}.value === '60' && ${jawValue} === .6`);
    menu("undo");
    await wait(`${field}.value === '0' && ${jawValue} === 0 && !${included}`);
    await openServoInspector();
    await wait(`${displayed("JL", 0)} && Math.abs(${jawTravel} - ${restHeight}) < .25`);
    await closeServoInspector();
    for (const [typed, bounded] of [[105, 100], [-5, 0]]) {
      await commitNumber(percent, typed);
      await wait(`${field}.valueAsNumber === ${bounded} && ${jawValue} === ${bounded / 100} && ${included}`);
      menu("undo");
      await wait(`${field}.value === '0' && !${included}`);
    }
  }
  await checkJawEdits();
  await click('button[title="新建动作"]');
  const editorField = (name: string) => `.editor input[aria-label="${name}"]`;
  const editorMs = (name: string) => `document.querySelector('${editorField(name)}')?.valueAsNumber`;
  const timingFits = `(() => {
    const row = document.querySelector('.editor .step-timing');
    const labels = Array.from(row.querySelectorAll('label'));
    return Math.abs(row.getBoundingClientRect().right - labels.at(-1)?.getBoundingClientRect().right) < 1 &&
      labels.every(label => label.scrollWidth <= label.clientWidth && label.querySelector('input')?.clientWidth > 0);
  })()`;
  const noEditorTotal = `!document.querySelector('${editorField("默认总时长")}, ${editorField("默认时长")}')`;
  await wait(`${noEditorTotal} && ${noSpeedControls} && ${editorMs("本段时长")} === 500 && ${timingFits} &&
    !document.querySelector('.editor .step-rhythm, ${editorField("段前停顿")}')`);
  await wait(`document.querySelector('.gaze-box [aria-label=视线摇杆]') &&
    document.querySelector('.gaze-box b')?.textContent === '视线方向' &&
    document.querySelector('.gaze-box button')?.textContent === '居中' && !document.querySelector('.chips')`);
  await commitNumber(editorField("本段时长"), 100);
  await wait(`${editorMs("本段时长")} === 100`);
  await click(".step-strip .add-step");
  await wait(`${noEditorTotal} && ${noSpeedControls} && ${editorMs("本段时长")} === 100 && ${editorMs("段前停顿")} === 50 && ${timingFits}`);
  await enterValue(editorField("动作名称"), "两段视线");
  await click(".clip-save .accent");
  const rhythmCard = libraryCard("两段视线");
  const cardDuration = `${rhythmCard}?.querySelector('.clip-title .clip-dur')?.textContent`;
  await wait(`${cardDuration} === '250ms' && ${rhythmCard}?.querySelector('.clip-steps')?.textContent === '2段'`);
  await commitNumber(editorField("本段时长"), 140, true);
  await commitNumber(editorField("段前停顿"), 30);
  const editedRhythm = `${editorName} === '两段视线' && ${editorMs("本段时长")} === 140 && ${editorMs("段前停顿")} === 30`;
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
  await click('.transport button[aria-label="播放"]');
  await wait(`${hasPlayhead} && !!document.querySelector('.transport button[aria-label=暂停]')`);
  const blinkCard = libraryCard("双眼眨眼");
  await js(`{
    const card = ${blinkCard};
    window.smokeClipStarted = false;
    const observer = new MutationObserver(() => {
      if (card.querySelector('.clip-play.playing')?.textContent === '停止' &&
          !${hasPlayhead} && document.querySelector('.transport button[aria-label=播放]')) {
        window.smokeClipStarted = true;
        observer.disconnect();
      }
    });
    observer.observe(card, { subtree:true, attributes:true, childList:true, characterData:true });
    card.querySelector('.clip-play').click();
  }`);
  await wait(`window.smokeClipStarted && ${libraryView("双眼眨眼", "lids")} &&
    ${blinkCard}?.querySelector('.clip-play')?.textContent === '播放'`);
  await checkPose(["lid_tl", 1]);
  await wait(`document.querySelector('[data-group=lids] .check input[type=checkbox]')?.parentElement?.textContent.trim() ===
    '眼皮随视线上下微动' && !document.querySelector('.chips')`);
  menu("undo");
  await wait(`${editedRhythm} && !${hasPlayhead}`);
  await click('button[title="新建动作"]');
  await click('button[title="停止并归零"]');
  await wait(hasPlayhead);
  await checkPose(["brow_l_head", .5]);
  await clickAction("brows", "惊讶抬头", "惊讶抬头", "左眉头", 1);
  await checkPose(["brow_l_head", 1], ["JL", 0]);
  await enterValue('input[aria-label=动作名称]', '保留的草稿');
  await clickAction("gaze", "惊讶抬头", "保留的草稿", "上下视线", 1);
  await commitNumber(editorField("本段时长"), 620);
  await wait(`${editorName} === '保留的草稿' && ${editorMs("本段时长")} === 620`);
  await clickAction("jaw", "大笑", "大笑", "下颌开合", .9);
  await checkPose(["JL", .9], ["brow_l_head", 1]);
  await wait("document.querySelector('.toast')?.textContent.includes('撤销可恢复先前草稿')");
  await enterValue('input[aria-label=下颌开合]', '0.4');
  const liveLaugh = `${hasPlayhead} && document.querySelector('input[aria-label=下颌开合]').valueAsNumber === .4`;
  await checkPose(["JL", .4], ["brow_l_head", 1]);
  await checkJogViews(liveLaugh, "Escape");
  menu("undo");
  await wait(hasPlayhead);
  await checkPose(["JL", .9], ["brow_l_head", 1]);
  menu("undo");
  await wait(`!${hasPlayhead} && ${editorName} === '保留的草稿' && ${editorMs("本段时长")} === 620`);
  menu("redo");
  await wait(`!${hasPlayhead} && ${editorName} === '大笑'`);
  const emptyPoint = await js(`(() => {
    document.querySelector('.timeline-scroll').scrollLeft = 0;
    const r = document.querySelector('[data-track="brows"]').getBoundingClientRect();
    return {x:Math.ceil(r.left)+3, y:Math.round(r.top+r.height/2)};
  })()`);
  press(emptyPoint);
  win.webContents.sendInputEvent({ type: "mouseUp", button: "left", ...emptyPoint });
  await wait("!!document.querySelector('.properties.empty') && window.smokeLayoutStable()");
  await clickAction("jaw", "大笑", "大笑", "下颌开合", .9);
  const laughTime = `${timecode} === '00:04.250'`;
  const timelineLaugh = `${hasPlayhead} && ${laughTime} &&
    Math.abs(document.querySelector('.playhead')?.getBoundingClientRect().left -
      document.querySelector('.timeline-item[aria-label="大笑 · 下颌"]')?.getBoundingClientRect().right) < 1`;
  await wait(timelineLaugh);
  await checkPose(["JL", .9], ["brow_l_head", 1]);
  const closedView = libraryView("闭眼", "lids");
  const closedCard = libraryCard("闭眼");
  const closedBlock = "document.querySelector('.timeline-item[aria-label=\"闭眼 · 眼皮\"]')";
  await js(`${closedCard}.querySelector('button[title=加入时间轴]').click()`);
  await wait(`${closedBlock} && ${activeCard("大笑")} && ${editorName} === '大笑'`);
  menu("undo");
  await wait(`!${closedBlock} && ${timelineLaugh}`);
  await js(`${closedCard}.querySelector('button[title=删除]').click()`);
  await wait(`!${closedCard} && ${activeCard("大笑")} && ${editorName} === '大笑'`);
  menu("undo");
  await wait(`${closedCard} && ${timelineLaugh}`);
  await click('button[title="停止并归零"]');
  await click('button[aria-label="播放"]');
  await wait(`${hasPlayhead} && !!document.querySelector('button[aria-label=暂停]')`);
  await selectCard("闭眼");
  await afterPaint();
  if (!(await js(closedView))) throw Error("选择闭眼后未立即显示独立目标姿态");
  const stoppedAt = await js(timecode);
  await new Promise(r => setTimeout(r, 1300));
  if (!stoppedAt || !(await js(`${closedView} && ${timecode} === ${JSON.stringify(stoppedAt)}`)))
    throw Error("浏览动作时模型或时间轴仍在移动");
  const staticLaugh = libraryView("大笑", "jaw");
  await checkPose(["lid_tl", 0], ["JL", 0]);
  await selectCard("大笑");
  await afterPaint();
  if (!(await js(staticLaugh)))
    throw Error("动作库的大笑未显示独立目标姿态");
  await commitNumber(editorField("下颌开合百分比"), 59.6);
  const editedLaugh = `${staticLaugh} && document.querySelector('input[aria-label=下颌开合]').valueAsNumber === .6`;
  await checkPose(["JL", .6], ["brow_l_head", .5]);
  await wait(editedLaugh);
  await click(".clip-save .accent");
  await wait(`${editedLaugh} && document.querySelector('.toast')?.textContent.includes('已保存「大笑」')`);
  menu("undo");
  await wait(staticLaugh);
  await checkPose(["JL", .9], ["brow_l_head", .5]);
  await js(`{
    const filter = document.querySelector('select[aria-label=轨道分类]');
    filter.value = 'lids';
    filter.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  await wait(`!${libraryCard("大笑")}`);
  await clickAction("jaw", "大笑", "大笑", "下颌开合", .9);
  await wait(timelineLaugh);
  await click('button[title="新建动作"]');
  await wait(`!${hasPlayhead} && !document.querySelector('.library-clip.active, .timeline-item.selected') &&
    document.querySelector('[data-group=gaze].open [aria-label=包含眼球]')?.checked`);
  await checkPose(["gaze_lr", .5], ["JL", 0], ["brow_l_head", .5]);
  await enterValue('input[aria-label=左右视线]', '0.75');
  const editedGaze = `!${hasPlayhead} && ${editorName} === '' && document.querySelector('input[aria-label=左右视线]').valueAsNumber === .75`;
  await wait(editedGaze);
  await click('button[title="新建动作"]');
  await wait(`!${hasPlayhead}`);
  await checkPose(["gaze_lr", .5]);
  menu("undo");
  await wait(editedGaze);
  await js(`{
    const target = ${closedCard}.querySelector('[role=button]');
    target.focus();
    target.dispatchEvent(new KeyboardEvent('keydown', {key:' ', code:'Space', bubbles:true, cancelable:true}));
  }`);
  await wait(`${closedView} && ${laughTime} && document.querySelector('.toast')?.textContent.includes('撤销可恢复先前草稿')`);
  await checkJogViews(closedView, "toolbar");
  menu("undo");
  await wait(editedGaze);
  await click('button[aria-label="播放"]');
  await wait(`${hasPlayhead} && !!document.querySelector('button[aria-label=暂停]')`);
  await click('button[title="停止并归零"]');
  await wait(`${hasPlayhead} && ${timecode} === '00:00.000'`);
  await click('[data-group="brows"] .mechanism-toggle');
  await wait("document.querySelectorAll('[data-group=brows] input[type=range]').length === 4 && !document.querySelector('.chips')");
  await enterValue('input[aria-label="左眉头"]', '1');
  await wait("document.querySelector('[aria-label=包含眉毛]')?.checked");
  await wait(
    `${noSpeedControls} &&
      !document.querySelector('.editor .duration-field') && !document.querySelector('.editor .min-duration') &&
      !document.querySelector('.mode-switch')`,
  );
  await click(".rest-selected");
  await wait(
    "Number(document.querySelector('[aria-label=左眉头]')?.value) === 0.5 && document.querySelectorAll('.summary-heading .module-badge').length === 2",
  );
  menu("undo");
  await wait(
    "Number(document.querySelector('[aria-label=左眉头]')?.value) === 1",
  );
  await enterValue('input[aria-label=动作名称]', '扫视挑眉');
  await click(".clip-save .accent");
  const card = libraryCard("扫视挑眉");
  await wait(card + "?.querySelectorAll('.module-badge').length === 2");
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
  const blocks = `Array.from(document.querySelectorAll('.timeline-item[aria-label^="扫视挑眉 · "]'))`;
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
  const firstStep = timingInput("第1段时长");
  const warningAfterDelete = (message: string, withRepair = false) => `(() => {
    const warning = document.querySelector('.properties > button + .min-duration[role=status]');
    return warning?.previousElementSibling?.textContent.trim() === '删除' &&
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
    throw Error("并联动作的物理下限无效");
  await commitNumber(timingSelector("第1段时长"), 600);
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
  const atMinMs = warningAfterDelete(`⚠ 已达物理最快耗时 ${minMs}ms`);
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
  await commitNumber(timingSelector("第1段时长"), 1);
  await wait(
    `${totalMs} === ${minMs} && ${firstStep}?.valueAsNumber === ${minMs} &&
      document.querySelector('.toast')?.textContent.includes('最短需 ${minMs} ms')`,
  );
  await js("window.smokeMeasureLayout()");
  await click('[data-group="gaze"] .mechanism-toggle[aria-expanded="false"]');
  await wait(`${editorName} === '扫视挑眉' && document.querySelector('${editorField("左右视线")}')?.valueAsNumber === 0.75`);
  await enterValue(editorField("左右视线"), "1");
  await click(".clip-save .accent");
  await wait(
    `${totalMs} === ${minMs} && Number(${firstStep}?.min) > ${minMs} &&
      ${bothBlocks("i.matches('.timeline-item.selected.too-fast')")} && window.smokeLayoutStable()`,
  );
  const fixedMs = Number(await js(firstStep + ".min"));
  await wait(warningAfterDelete(`⚠ 最短 ≥ ${fixedMs}ms`, true));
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
      ${warningAfterDelete(`⚠ 已达物理最快耗时 ${fixedMs}ms`)}`,
  );
  await checkRepairLayout();
  menu("calibrate");
  await wait(`!${hasPlayhead} && ${hardwareLayout} &&
    Array.from(document.querySelectorAll('.rh-motors thead th')).some(el => el.textContent === '默认位°') &&
    Array.from(document.querySelectorAll('${capture}')).some(el => el.textContent === '设为默认位')`);
  const ch = row("lid_bl") + " select[aria-label$=通道]";
  await setChoice(ch, 0);
  const conflicts = "document.querySelectorAll('.motor[data-conflict=true]').length";
  await wait(`${conflicts} === 2 && document.querySelector('${applyButton}').disabled`);
  await click(".hw-error button");
  await wait(`${conflicts} === 0 && ${servoTag("lid_tl")}.querySelector('code').textContent === 'B0·CH1'`);
  await setChoice(ch, 1);
  await wait(`${conflicts} === 2`);
  await js(`window.smokeConfirm = window.confirm; window.confirm = message => {
    window.smokeDiscardPrompt = message; return false;
  }; void 0`);
  await click(hardwareToggle);
  await wait(`window.smokeDiscardPrompt.includes('硬件配置') && ${conflicts} === 2`);
  await js("window.confirm = () => true; void 0");
  await closeServoInspector("panel");
  await js("window.confirm = window.smokeConfirm; delete window.smokeConfirm; void 0");
  menu("music");
  await wait(
    "document.querySelector('.wave-file polygon')?.getAttribute('points')?.length>4000",
  );
  await click('button[aria-label="播放"]');
  await wait(`${timecode} > '00:00.040'`);
  await click('button[aria-label="暂停"]');
  await click('button[title="停止并归零"]');
  menu("save");
  await wait(
    "document.querySelector('.toast')?.textContent.includes('工程已保存')",
  );
  const saved = validateProject(
    JSON.parse(await fs.readFile(files.project, "utf8")),
  );
  if (saved.audioPath !== files.audio || saved.items.length !== count + 2)
    throw Error("工程往返内容不一致");
  const action = saved.clips.find((c) => c.name === "扫视挑眉");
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
    throw Error("并联动作保存或移动不一致");

  // Hold one gesture through both sides of the gaze obstacle, then undo the placement.
  const gazeItem = (name: string) => {
    const clip = saved.clips.find(c => c.name === name)!;
    return saved.items.find(i => i.clipId === clip.id && i.track === "gaze")!;
  };
  const look = gazeItem("向右看"), surprise = gazeItem("惊讶抬头");
  const entryStart = surprise.startMs - look.durationMs;
  const exitStart = surprise.startMs + surprise.durationMs;
  const lookSelector = '.timeline-item[aria-label="向右看 · 眼球"]';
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
  const startField = `${timingInput("开始 (ms)")}?.valueAsNumber`;
  const guideLeft = "document.querySelector('.snap-guide')?.getBoundingClientRect().left";
  const obstacleRect = `document.querySelector('.timeline-item[aria-label="惊讶抬头 · 眼球"]')?.getBoundingClientRect()`;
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
      await wait(`${settled} && !document.querySelector('.toast')?.textContent.includes('重叠')`);
    } catch (cause) {
      const state = await js(`({
        startField: ${startField} ?? null,
        guideLeft: ${guideLeft} ?? null,
        obstacleRight: ${obstacleRect}?.right ?? null,
        ghostCount: document.querySelectorAll('.timeline-item.ghost').length,
        selectedTrack: document.querySelector('.timeline-item.selected')?.closest('[data-track]')?.dataset.track ?? null,
      })`);
      throw new Error(`时间轴吸附检查失败 (${iteration}) ${JSON.stringify(state)}`, { cause });
    }
  }
  menu("undo");
  await wait(`${startField} === ${look.startMs} && ${settled}`);

  const blink = saved.clips.find(c => c.name === "双眼眨眼")!;
  const blinkItem = saved.items.find(i => i.clipId === blink.id && i.track === "lids")!;
  const blinkSelector = '.timeline-item[aria-label="双眼眨眼 · 眼皮"]';
  const blinkBlock = `document.querySelector('${blinkSelector}')`;
  const secondStep = timingInput("第2段时长"), gap = timingInput("第2段前停顿");
  const zoomBefore = await js("document.querySelector('.zoom input').value");
  await enterValue(".zoom input", "200");
  await click(blinkSelector);
  const defaultBlink = `${noTotalInput} && ${firstStep}?.valueAsNumber === 80 && ${secondStep}?.valueAsNumber === 80 &&
    ${gap}?.valueAsNumber === 60 && ${totalMs} === 220 &&
    !document.querySelector('.properties .min-duration') && window.smokeLayoutStable()`;
  await wait(`${defaultBlink} &&
    Array.from(document.querySelectorAll('.properties input[aria-label^="第"]'), el => el.ariaLabel).join(',') ===
      '第1段时长,第2段前停顿,第2段时长' && ${blinkBlock}?.querySelectorAll('.step-divider').length === 2 &&
    !!${blinkBlock}?.querySelector('.step-gap')`);
  const firstMin = Number(await js(firstStep + ".min"));
  const secondMin = Number(await js(secondStep + ".min"));
  if (!(firstMin > 0 && firstMin < 80 && secondMin > 0 && secondMin < 80)) throw Error("默认眨眼应高于各段的物理下限");
  const seam = await pressTarget(blinkSelector + ' [data-divider=end][data-step="0"]');
  dragTo(seam.x - 3, seam.y);
  await afterPaint();
  dragTo(seam.x - 18, seam.y);
  const hit = warningAfterDelete(`⚠ 第1段已达最快 ${firstMin}ms`);
  await wait(`${firstStep}?.valueAsNumber === ${firstMin} && ${gap}?.valueAsNumber === ${140 - firstMin} &&
    ${totalMs} === 220 && ${hit} && !!document.querySelector('.timeline-item.ghost')`);
  release(seam.x - 18, seam.y);
  await wait(`${hit} && ${settled} && ${gap}?.valueAsNumber === ${140 - firstMin} && ${totalMs} === 220`);
  menu("undo");
  await wait(defaultBlink);
  await commitNumber(timingSelector("第1段时长"), 1, true);
  await wait(`${hit} && ${firstStep}?.valueAsNumber === ${firstMin} && ${totalMs} === ${140 + firstMin} &&
    ${gap}?.valueAsNumber === 60 && document.querySelector('.toast')?.textContent.includes('第1段最短需 ${firstMin} ms')`);
  await click('.step-strip button[aria-pressed]');
  const firstEnd = new Date(blinkItem.startMs + firstMin).toISOString().slice(14, 23);
  await wait(`${hasPlayhead} && ${timecode} === '${firstEnd}'`);
  await commitNumber(timingSelector("第2段前停顿"), -20);
  await wait(`${gap}?.valueAsNumber === 0 && ${totalMs} === ${firstMin + 80} &&
    !!${blinkBlock}?.querySelector('[data-divider=joint]') && !${blinkBlock}?.querySelector('.step-gap')`);
  await commitNumber(timingSelector("第2段时长"), 1);
  await wait(`${secondStep}?.valueAsNumber === ${secondMin} && ${totalMs} === ${firstMin + secondMin} &&
    document.querySelector('.toast')?.textContent.includes('第2段最短需 ${secondMin} ms')`);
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

  await click('button[title="新建动作"]');
  await wait(`!${hasPlayhead}`);
  menu("new");
  await wait(`${hasPlayhead} && document.querySelectorAll('.timeline-item').length===0`);
  await click('button[title="新建动作"]');
  await wait(`!${hasPlayhead}`);
  menu("open");
  await wait(
    hasPlayhead + " && document.querySelectorAll('.timeline-item').length===" +
      (count + 2) +
      " && !!document.querySelector('.wave-file')",
  );
  await click('button[aria-label="播放"]');
  await wait("!!document.querySelector('button[aria-label=暂停]')");
  menu("exportArduino");
  await wait("document.querySelector('dialog.arduino-export')?.open && !!document.querySelector('button[aria-label=播放]')");
  await click("dialog.arduino-export summary");
  await wait(
    "document.querySelector('dialog.arduino-export pre')?.textContent.includes('PROGMEM')",
  );
  await click("dialog.arduino-export .export-modes button:nth-child(2)");
  await wait(
    "document.querySelector('dialog.arduino-export pre')?.textContent.includes('PONG,B0:')",
  );
  await click('button[aria-label="关闭导出窗口"]');
  await wait("!document.querySelector('dialog.arduino-export')");
  await js(
    "Array.from(document.querySelectorAll('.view-actions button')).find(b=>b.textContent.includes('外壳透视')).click()",
  );
  await openServoInspector();
  await wait(
    "Array.from(document.querySelectorAll('.view-actions button[aria-pressed=true]')).some(b => b.textContent.includes('外壳透视'))",
  );
  await selectGazeServo();
  await wait(
    `!document.querySelector('.servo-inspector .shaft-spec, .servo-inspector .shaft-note') &&
      Array.from(document.querySelectorAll('.servo-inspector .rh-calibration-field input[type=number]'), el =>
        el.closest('label').textContent.trim()).join(',') === '最小°,默认位°,最大°' &&
      !document.querySelector('.servo-inspector').textContent.includes('mid°')`,
  );
  await wait(
    `document.querySelector('.rh-calibration-endpoint')?.textContent.includes('60°–120°') &&
      document.querySelector('${jogSelector}').min === '60' && document.querySelector('${jogSelector}').max === '120'`,
  );
  await new Promise((r) => setTimeout(r, 150));
  const servoPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-servos.png"),
    servoPng.toPNG(),
  );
  await checkCalibrationDock();
  await closeServoInspector();
  await checkJogViews(hasPlayhead, "panel");
  // Capture the linked expression at its timeline endpoint, with and without the shell.
  await click('.timeline-item[aria-label="大笑 · 下颌"]');
  await wait(`${hasPlayhead} && ${laughTime} && ${activeCard("大笑")}`);
  await js(
    "Array.from(document.querySelectorAll('.view-actions button')).find(b => b.textContent.includes('重置视角')).click()",
  );
  await new Promise((r) => setTimeout(r, 150));
  const laughXrayPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-laugh-front-xray.png"),
    laughXrayPng.toPNG(),
  );
  await js(
    "Array.from(document.querySelectorAll('.view-actions button')).find(b=>b.textContent.includes('外壳透视')).click()",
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
  press(blinkPoint);
  win.webContents.sendInputEvent({ type: "mouseUp", button: "left", ...blinkPoint });
  await openServoInspector();
  await wait(displayed("lid_tl", 0) + " && " + displayed("lid_br", 0));
  await closeServoInspector();
  const blinkPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-blink-closed.png"),
    blinkPng.toPNG(),
  );
  await click('.timeline-item[aria-label="惊讶抬头 · 眉毛"]');
  await wait(`${hasPlayhead} && ${activeCard("惊讶抬头")}`);
  await new Promise((r) => setTimeout(r, 150));
  const surprisedPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-surprised.png"),
    surprisedPng.toPNG(),
  );
  const virtual = process.env.ROBOTHEAD_TEST_PTY;
  if (virtual) {
    if (!/^\/dev\/(ttys\d+|pts\/\d+)$/.test(virtual))
      throw Error("仅接受测试进程的伪终端");
    menu("hardware");
    await wait(`${hardwareLayout} && !!document.querySelector('.connection select')`);
    // OS port discovery omits PTYs. Add the isolated fixture to the same selector used for USB devices.
    await js(`{
      const port = document.querySelector('.connection select');
      port.add(new Option(${JSON.stringify(virtual)}, ${JSON.stringify(virtual)}));
      port.value = ${JSON.stringify(virtual)};
      port.dispatchEvent(new Event('change', { bubbles:true }));
    }`);
    await click(".connection .accent");
    await wait("!!document.querySelector('.toolbar .emergency-stop')");
    await click(".toolbar .emergency-stop");
    await js(`${servoTag("lid_tl")}.click()`);
    await wait(`!document.querySelector('${jogSelector}') &&
      document.querySelector('.rh-calibration-target output').textContent === '未知' &&
      Array.from(document.querySelectorAll('${capture}, .rh-calibration-step button')).every(b => b.disabled)`);
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('OK:STOP')",
    );
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('PONG,B0:1,B1:1,STOP:1,PWM:500-2500')",
    );
    const homeButton = "Array.from(document.querySelectorAll('.connection button')).find(b => b.textContent.includes('回自然姿态'))";
    const home = () => js(`${homeButton}.click()`);
    await home();
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('ERR:I2C,B1')",
    );
    await wait(`${homeButton}?.disabled === true`);
    await js("Array.from(document.querySelectorAll('.connection button')).find(b => b.textContent.trim() === 'PING').click()");
    await wait(`${homeButton}?.disabled === false`);
    await home();
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('OK:READY')",
    );
    await wait(`!document.querySelector('.rh-calibration-step button').disabled && ${servoOutput("lid_tl")} === '120°'`);
    await clickDock("−1°");
    await wait(`${servoOutput("lid_tl")} === '119°'`);
    await clickDock("+1°");
    await wait(`${servoOutput("lid_tl")} === '120°' &&
      document.querySelector('.logs pre').textContent.includes('J,0,0,120')`);
    await closeServoInspector("panel");
    await click('button[title="停止并归零"]');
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
    await click(".sync input");
    await click('button[aria-label="播放"]');
    await wait("!!document.querySelector('button[aria-label=暂停]')");
    await wait("!!document.querySelector('button[aria-label=播放]')", Math.ceil(duration / 50) + 80);
    await wait("window.smokeAtEnd === true");
    await js("window.smokeOffFrames()");
    menu("exportArduino");
    await wait("document.querySelector('dialog.arduino-export')?.open && document.querySelector('.sync input')?.checked === false");
    await click("dialog.arduino-export .emergency-stop");
    await js('window.studio.send(["PING"])');
    await js("window.studio.disconnect()");
  }
  return [
    "三栏并排显示，动作库卡片立即打开独立静态姿态并隐藏播放头",
    "四段动作的默认节奏、动作库分段播放和草稿撤销",
    "七个编辑模块的 3D 高亮、下颌直接拖动与一次撤销",
    "通道百分比输入、微调箭头、3D 姿态与单次撤销",
    "时间轴分界拖动、逐段最短耗时、停顿输入与撤销",
    "点动和硬件校准关闭后恢复原草稿或时间轴姿态",
    "七轨与编辑模块一一对应，点选动作块定位到终点并展开对应模块",
    "正视复位、两种模式下的外壳透视",
    "空选、选中与修正提示共用固定 40 px 详情栏，视口与时间轴高度差 0 px",
    "眼球与眉毛并联动作入库、跨轨拖放与联动移动",
    "物理时长提示与双轨缩放下限",
    "撤销重做",
    "21 路映射",
    "WAV 解码与波形",
    "播放暂停归零",
    "工程文件往返",
    "导出 Arduino 预览",
    "硬件配置联动 21 个舵机标注、左下校准面板和右侧映射表",
  ];
}
