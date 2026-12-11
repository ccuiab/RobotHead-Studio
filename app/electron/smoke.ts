import type { BrowserWindow } from "electron";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { compileTimeline, validateProject } from "../shared/model";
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
  return { audio: file, project: path.join(dir, "编排检查.json") };
}
export function dropPosition(left: number, width: number, lastItemEnd: number, zoom: number) {
  return left + Math.min(width - 1, lastItemEnd + zoom / 2);
}

export async function exercise(
  win: BrowserWindow,
  files: { audio: string; project: string },
) {
  const js = (code: string) => win.webContents.executeJavaScript(code, true);
  // Pointer capture checks the held buttons, which Electron reads from modifiers.
  const press = ({ x, y }: { x: number; y: number }) =>
    win.webContents.sendInputEvent({
      type: "mouseDown", button: "left", modifiers: ["leftbuttondown"], clickCount: 1, x, y,
    });
  const click = (selector: string) =>
    js("document.querySelector(" + JSON.stringify(selector) + ")?.click()");
  const enterValue = (selector: string, value: string) => js(`{
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', {bubbles:true}));
  }`);
  const wait = async (code: string, attempts = 80) => {
    for (let i = 0; i < attempts; i++) {
      if (await js(code)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error("界面验收失败 " + code);
  };
  const menu = (action: string) => win.webContents.send("menu", action);
  const hasPlayhead = "Boolean(document.querySelector('.playhead'))";
  const libraryAction = (name: string, title: string) => js(`Array.from(document.querySelectorAll('.library-clip'))
    .find(card => card.querySelector('b').textContent === ${JSON.stringify(name)})
    .querySelector(${JSON.stringify('button[title="' + title + '"]')}).click()`);
  const afterPaint = () => js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await wait(`${hasPlayhead} && document.documentElement.dataset.modelReady === 'yes' &&
    JSON.stringify(Array.from(document.querySelectorAll('.view-actions button'), b => b.textContent.trim())) ===
      JSON.stringify(['重置视角', '外壳透视 (X)', '电机 ID (I)']) &&
    !document.querySelector('.model-state, .statusbar') && !document.body.innerText.includes('模型就绪')`);
  await wait(`Array.from(document.querySelectorAll('.track-row .lane-label'), l => l.textContent.trim()).join(',') ===
    '眼球,眼皮,眉毛,下颌,嘴唇,嘴角,舌头'`);
  await wait("document.querySelectorAll('.lane-label button, .fold-arrow').length === 0");
  const [originalWidth, originalHeight] = win.getSize();
  for (const [width, height] of [[1440, 900], [1500, 960]]) {
    win.setSize(width, height);
    await afterPaint();
    await wait(`document.querySelector('.timeline-scroll').scrollHeight <= document.querySelector('.timeline-scroll').clientHeight &&
      document.querySelector('.properties').getBoundingClientRect().height === 40 &&
      document.querySelector('.properties').getBoundingClientRect().bottom <= innerHeight`);
  }
  win.setSize(originalWidth, originalHeight);
  await afterPaint();
  await click(".tabs button:nth-child(2)");
  await wait("!!document.querySelector('.properties.empty')");
  await js(`{
    const selectors = ['.viewport', '.inspector', '.timeline', '.timeline-scroll', '.properties'];
    const bar = document.querySelector('.properties');
    window.smokeMeasureLayout = () => {
      const before = selectors.map(s => document.querySelector(s).getBoundingClientRect());
      window.smokeLayoutStable = () => bar === document.querySelector('.properties') &&
        bar.getBoundingClientRect().height === 40 && selectors.every((s, i) => {
          const r = document.querySelector(s).getBoundingClientRect();
          return Math.abs(r.height - before[i].height) === 0 && r.top === before[i].top;
        });
    };
    window.smokeMeasureLayout();
    void 0;
  }`);
  async function clickAction(track: string, clip: string, draft: string, slider: string, value: number, held?: string) {
    const point = await js(`(() => {
      const lane = document.querySelector('[data-track="${track}"]');
      const item = Array.from(lane.querySelectorAll('.timeline-item')).find(b => b.title.split('\\n')[0] === ${JSON.stringify(clip)});
      item.scrollIntoView({block:'nearest', inline:'nearest', behavior:'instant'});
      const r = item.getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};
    })()`);
    press(point);
    // Inspect before release: a move or resize must already have opened the correct editor.
    await wait(`${hasPlayhead} && document.querySelector('.tabs .active').textContent.trim() === '动作编辑' &&
      document.querySelector('.editor-content:not([hidden]) input[aria-label=动作名称]').value === ${JSON.stringify(draft)} &&
      document.querySelector('[data-group="${track}"] .mechanism-toggle').getAttribute('aria-expanded') === 'true' &&
      Number(document.querySelector('input[aria-label="${slider}"]').value) === ${value} &&
      document.querySelector('.properties b').textContent === ${JSON.stringify(clip)} &&
      !document.querySelector('.peak-speed') && !document.querySelector('.properties .min-duration') &&
      window.smokeLayoutStable()`);
    if (held) {
      await afterPaint();
      if (!(await js(held))) throw Error("按下动作块时提前改变了模型预览");
    }
    win.webContents.sendInputEvent({ type: "mouseUp", button: "left", ...point });
    const endMs = await js("Array.from(document.querySelectorAll('.properties input[type=number]')).reduce((sum, input) => sum + input.valueAsNumber, 0)");
    await wait(`${hasPlayhead} && document.querySelector('.timecode').textContent === '${new Date(endMs).toISOString().slice(14, 23)}'`);
  }
  const toggleIds = () => js("Array.from(document.querySelectorAll('.view-actions button')).find(b => b.textContent.includes('电机 ID')).click()");
  await toggleIds();
  const { profile: previewProfile }: ProfileData = await js("window.studio.profile('load')");
  function displayed(id: string, value: number) {
    const servo = previewProfile.servos.find(s => s.id === id)!;
    return `Array.from(document.querySelectorAll('.servo-tag')).find(b => b.querySelector('code').textContent === 'B${servo.board}·CH${servo.ch}')?.querySelector('output').textContent === '${angle(servo, value)}°'`;
  }
  await wait(displayed("brow_l_head", .5));
  await clickAction("brows", "惊讶抬头", "惊讶抬头", "左眉头", 1, displayed("brow_l_head", .5));
  await wait(displayed("brow_l_head", 1) + " && " + displayed("JL", 0));
  await enterValue('input[aria-label=动作名称]', '保留的草稿');
  await clickAction("gaze", "惊讶抬头", "保留的草稿", "上下视线", 1);
  await js(`{
    const curve = document.querySelector('.editor select');
    curve.value = 'easeOut';
    curve.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  await clickAction("jaw", "大笑", "大笑", "下颌开合", .9, displayed("JL", 0));
  await wait(displayed("JL", .9) + " && " + displayed("brow_l_head", 1));
  await enterValue('input[aria-label=下颌开合]', '0.4');
  await wait(`${hasPlayhead} && ${displayed("JL", .4)} && ${displayed("brow_l_head", 1)}`);
  menu("undo");
  await wait(displayed("JL", .9));
  await toggleIds();
  await wait("document.querySelector('.toast')?.textContent.includes('撤销可恢复先前草稿')");
  menu("undo");
  await wait("document.querySelector('input[aria-label=动作名称]').value === '保留的草稿' && document.querySelector('.editor select').value === 'easeOut'");
  menu("redo");
  await wait("document.querySelector('input[aria-label=动作名称]').value === '大笑'");
  const emptyPoint = await js(`(() => {
    document.querySelector('.timeline-scroll').scrollLeft = 0;
    const r = document.querySelector('[data-track="brows"]').getBoundingClientRect();
    return {x:Math.ceil(r.left)+3, y:Math.round(r.top+r.height/2)};
  })()`);
  press(emptyPoint);
  win.webContents.sendInputEvent({ type: "mouseUp", button: "left", ...emptyPoint });
  await wait("!!document.querySelector('.properties.empty') && window.smokeLayoutStable()");
  await toggleIds();
  await clickAction("jaw", "大笑", "大笑", "下颌开合", .9);
  await wait(displayed("JL", .9));
  await click(".tabs button:nth-child(2)");
  await libraryAction("闭眼", "编辑");
  await wait(`!${hasPlayhead} && ${displayed("lid_tl", 0)} && ${displayed("JL", 0)}`);
  await clickAction("jaw", "大笑", "大笑", "下颌开合", .9);
  await wait(displayed("JL", .9));
  const timelineTime = await js("document.querySelector('.timecode').textContent");
  await click('button[title="新建动作"]');
  await wait(`!${hasPlayhead} && document.querySelector('[aria-label=包含眼球]').checked &&
    ${displayed("gaze_lr", .5)} && ${displayed("JL", 0)} && ${displayed("brow_l_head", .5)}`);
  await enterValue('input[aria-label=左右视线]', '0.75');
  await wait(`!${hasPlayhead} && ${displayed("gaze_lr", .75)}`);
  await click(".tabs button:nth-child(2)");
  await libraryAction("闭眼", "试播");
  await wait(`!${hasPlayhead} && document.querySelector('.transport').innerText.includes('暂停试播') &&
    ${displayed("gaze_lr", .5)} && ${displayed("JL", 0)}`);
  await click(".transport .play + button");
  await wait(`!${hasPlayhead} && document.querySelector('.transport').innerText.includes('继续试播')`);
  menu("calibrate");
  await wait(`!${hasPlayhead} && !!document.querySelector('.drawer input[aria-label="左右视线 点动"]')`);
  const gazeServo = previewProfile.servos.find(s => s.id === "gaze_lr")!;
  await enterValue('input[aria-label="左右视线 点动"]', String(angle(gazeServo, 0)));
  await wait(displayed("gaze_lr", 0));
  await click('.drawer-head button[title="关闭"]');
  await wait(`!${hasPlayhead} && !document.querySelector('.drawer') && ${displayed("gaze_lr", .5)} &&
    document.querySelector('.transport').innerText.includes('继续试播')`);
  await click(".transport .play + button");
  await wait(`!${hasPlayhead} && !document.querySelector('.transport').innerText.includes('试播') &&
    document.querySelector('.timecode').textContent === ${JSON.stringify(timelineTime)} &&
    ${displayed("lid_tl", 1)} && ${displayed("JL", 0)} && ${displayed("gaze_lr", .5)}`);
  await click('button[aria-label="播放"]');
  await wait(`${hasPlayhead} && !!document.querySelector('button[aria-label=暂停]')`);
  await click('button[title="停止并归零"]');
  await wait(`${hasPlayhead} && document.querySelector('.timecode').textContent === '00:00.000'`);
  await click(".tabs button:first-child");
  await toggleIds();
  await click('[data-group="brows"] .mechanism-toggle');
  await js(
    "Array.from(document.querySelectorAll('[data-group=brows] .chips button')).find(b => b.textContent === '惊讶').click()",
  );
  await wait(
    "document.querySelector('[aria-label=包含眉毛]').checked && document.querySelectorAll('[data-group=brows] input[type=range]').length === 4",
  );
  await wait(
    `!!document.querySelector('.editor:not([hidden]) select') &&
      !document.querySelector('.editor .duration-field') && !document.querySelector('.editor .min-duration') &&
      !document.querySelector('.mode-switch')`,
  );
  await click(".rest-selected");
  await wait(
    "Number(document.querySelector('[aria-label=左眉头]').value) === 0.5 && document.querySelectorAll('.summary-heading .module-badge').length === 2",
  );
  menu("undo");
  await wait(
    "Number(document.querySelector('[aria-label=左眉头]').value) === 1",
  );
  await enterValue('input[aria-label=动作名称]', '扫视挑眉');
  await click(".clip-save .accent");
  await click(".tabs button:nth-child(2)");
  const card =
    "Array.from(document.querySelectorAll('.library-clip')).find(c => c.querySelector('b').textContent === '扫视挑眉')";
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
    "document.querySelectorAll('.drop-allowed').length === 2 && !document.querySelectorAll('.track-lane')[3].classList.contains('drop-allowed')",
  );
  await js("window.smokeDrop()");
  const blocks =
    "Array.from(document.querySelectorAll('.timeline-item')).filter(i => i.textContent === '扫视挑眉')";
  await wait(`${hasPlayhead} && ${blocks}.length === 2`);
  const left = await js(blocks + "[0].style.left");
  const point = await js(`(() => {
    const r = (${blocks})[1].getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  press(point);
  await wait(
    "document.querySelectorAll('.timeline-item.selected').length === 2 && !document.querySelector('.editor-content').hidden && document.querySelector('[data-group=brows] .mechanism-toggle').getAttribute('aria-expanded') === 'true'",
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
  await wait(
    blocks +
      ".every(i => i.style.left !== " +
      JSON.stringify(left) +
      " && !i.classList.contains('ghost'))",
  );
  menu("undo");
  await wait(
    blocks + ".every(i => i.style.left === " + JSON.stringify(left) + ")",
  );
  menu("redo");
  await wait(
    blocks + ".every(i => i.style.left !== " + JSON.stringify(left) + ")",
  );
  const durationField =
    "document.querySelectorAll('.properties input[type=number]')[1]";
  const warningAfterDelete = (message: string, withRepair = false) => `(() => {
    const warning = document.querySelector('.properties > button + .min-duration[role=status]');
    return warning?.previousElementSibling.textContent.trim() === '删除' &&
      warning.textContent.startsWith(${JSON.stringify(message)}) &&
      ${withRepair
        ? "warning.nextElementSibling?.matches('button.repair-duration:last-child')"
        : "warning.matches(':last-child')"};
  })()`;
  const minMs = Number(await js(durationField + ".min"));
  await wait(
    `Number(${durationField}.value) === 500 && !document.querySelector('.properties .min-duration')`,
  );
  if (!(minMs > 1 && minMs < Number(await js(durationField + ".value"))))
    throw Error("并联动作的物理下限无效");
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
  await wait(atMinMs);
  win.webContents.sendInputEvent({
    type: "mouseUp",
    button: "left",
    x: edge.x - 100,
    y: edge.y,
  });
  await wait(
    `Number(${durationField}.value) === ${minMs} && ${atMinMs} &&
      (${blocks}).every(i => !i.classList.contains('ghost') && !i.classList.contains('too-fast'))`,
  );
  await js(`{
    const field = ${durationField};
    field.focus();
    field.value = "1";
    field.blur();
    if (field.value === "1") field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  }`);
  await wait(
    `Number(${durationField}.value) === ${minMs} && document.querySelector('.toast')?.textContent.includes('最短需 ${minMs} ms')`,
  );
  await js(`{
    window.smokeMeasureLayout();
    const curve = document.querySelector('.properties select');
    curve.value = 'easeIn';
    curve.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  await wait(
    "document.querySelectorAll('.timeline-item.selected.too-fast').length === 2 && window.smokeLayoutStable()",
  );
  const fixedMs = Number(await js(durationField + ".min"));
  await wait(warningAfterDelete(`⚠ 最短 ≥ ${fixedMs}ms`, true));
  await click(".properties .repair-duration");
  await wait(
    `Number(${durationField}.value) === ${fixedMs} &&
      !document.querySelector('.timeline-item.selected.too-fast, .properties .repair-duration') &&
      ${warningAfterDelete(`⚠ 已达物理最快耗时 ${fixedMs}ms`)}`,
  );
  menu("calibrate");
  await wait(`!${hasPlayhead} && document.querySelectorAll('.motor').length===21`);
  await js(
    "const ch=document.querySelectorAll('.motor select[aria-label=\"通道 ID\"]')[1];ch.value='0';ch.dispatchEvent(new Event('change',{bubbles:true}))",
  );
  await wait(
    "document.querySelectorAll('.motor.invalid').length===2 && document.querySelector('.drawer-footer .accent').disabled",
  );
  await click(".drawer-head button");
  menu("music");
  await wait(
    "document.querySelector('.wave-file polygon')?.getAttribute('points').length>4000",
  );
  await click('button[aria-label="播放"]');
  await wait("document.querySelector('.timecode')?.textContent>'00:00.040'");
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
    action.steps[0].values.gaze_lr !== 0.75 ||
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
      window.smokeSnapCaptured = () => down?.target.closest('.timeline-item, [data-edge]') === target &&
        button.hasPointerCapture(down.pointerId);
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
        zoom: Number(document.querySelector('.zoom input').value) };
    })()`);
    press(point);
    await wait("window.smokeSnapCaptured()");
    return point;
  }
  const grab = await pressTarget(lookSelector);
  const xAtStart = (ms: number) => grab.x + Math.round((ms - look.startMs) * grab.zoom / 1000);
  const dragTo = (x: number, y: number) =>
    win.webContents.sendInputEvent({ type: "mouseMove", modifiers: ["leftbuttondown"], x, y });
  const release = (x: number, y: number) =>
    win.webContents.sendInputEvent({ type: "mouseUp", button: "left", x, y });
  const startField = "document.querySelector('.properties input[type=number]')?.valueAsNumber";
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

  // Approach the gaze start from a few pixels away with the blink on the lids track.
  const blink = saved.clips.find(c => c.name === "双眼眨眼")!;
  const blinkItem = saved.items.find(i => i.clipId === blink.id && i.track === "lids")!;
  const blinkSelector = '.timeline-item[aria-label="双眼眨眼 · 眼皮"]';
  const blinkGrab = await pressTarget(blinkSelector);
  const blinkX = blinkGrab.x + Math.round((look.startMs - blinkItem.startMs) * blinkGrab.zoom / 1000) + 3;
  const lookBlock = `document.querySelector('${lookSelector}')`;
  const blinkBlock = `document.querySelector('${blinkSelector}')`;
  dragTo(blinkX, blinkGrab.y);
  await wait(`${startField} === ${look.startMs} && Math.abs(${guideLeft} - ${lookBlock}.getBoundingClientRect().left) < 1`);
  release(blinkX, blinkGrab.y);
  await wait(`${startField} === ${look.startMs} && ${blinkBlock}.style.left === ${lookBlock}.style.left && ${settled}`);
  menu("undo");
  await wait(`${startField} === ${blinkItem.startMs} && ${settled}`);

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
  await js(
    "Array.from(document.querySelectorAll('.view-actions button')).find(b=>b.textContent.includes('电机 ID')).click()",
  );
  await wait(
    "Array.from(document.querySelectorAll('.view-actions button[aria-pressed=true]')).some(b => b.textContent.includes('外壳透视'))",
  );
  await wait("document.querySelectorAll('.servo-tag').length===21");
  await js(
    "Array.from(document.querySelectorAll('.servo-tag')).find(b=>b.textContent.includes('B0·CH5')).click()",
  );
  await wait(
    "document.querySelector('.servo-inspector')?.textContent.includes('SG90') && document.querySelector('.servo-inspector')?.textContent.includes('+Z')",
  );
  await wait(
    "document.querySelector('.servo-range-title output')?.textContent === '60°' && document.querySelector('.servo-jog small')?.textContent.includes('60° – 120°')",
  );
  await new Promise((r) => setTimeout(r, 150));
  const servoPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-servos.png"),
    servoPng.toPNG(),
  );
  const jogSelector = 'input[aria-label=安全点动试转]';
  const [beforeJog, jogAngle] = await js(`(() => {
    const input = document.querySelector('${jogSelector}');
    return [input.value, input.value === input.min ? input.max : input.min];
  })()`);
  const gazeOutput = "Array.from(document.querySelectorAll('.servo-tag')).find(b => b.textContent.includes('B0·CH5')).querySelector('output').textContent";
  await enterValue(jogSelector, jogAngle);
  await wait(`!${hasPlayhead} && ${gazeOutput} === '${jogAngle}°'`);
  await click('button[aria-label="关闭电机配置"]');
  await wait(`${hasPlayhead} && !document.querySelector('.servo-inspector') && ${gazeOutput} === '${beforeJog}°'`);
  menu("calibrate");
  await wait(`!${hasPlayhead} && !!document.querySelector('.drawer input[aria-label="左右视线 点动"]')`);
  await enterValue('input[aria-label="左右视线 点动"]', jogAngle);
  await wait(`${gazeOutput} === '${jogAngle}°'`);
  await click('.drawer-head button[title="关闭"]');
  await wait(`${hasPlayhead} && !document.querySelector('.drawer') && ${gazeOutput} === '${beforeJog}°'`);
  await js(
    "Array.from(document.querySelectorAll('.view-actions button')).find(b=>b.textContent.includes('电机 ID')).click()",
  );
  await wait("document.querySelectorAll('.servo-tag').length===0");
  // Capture the linked expression at its timeline endpoint, with and without the shell.
  await click(".tabs button:nth-child(2)");
  await libraryAction("大笑", "编辑");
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
  await toggleIds();
  await wait(displayed("lid_tl", 0) + " && " + displayed("lid_br", 0));
  await toggleIds();
  await wait("!document.querySelector('.servo-tag')");
  const blinkPng = await win.webContents.capturePage();
  await fs.writeFile(
    path.join(path.dirname(files.project), "..", "smoke-blink-closed.png"),
    blinkPng.toPNG(),
  );
  await click(".tabs button:nth-child(2)");
  await libraryAction("惊讶抬头", "编辑");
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
    await js("window.studio.connect(" + JSON.stringify(virtual) + ")");
    await wait("!!document.querySelector('.toolbar .emergency-stop')");
    await click(".toolbar .emergency-stop");
    menu("hardware");
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('OK:STOP')",
    );
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('PONG,B0:1,B1:1,STOP:1,PWM:500-2500')",
    );
    const home = () =>
      js(
        "Array.from(document.querySelectorAll('.connection button')).find(b=>b.textContent.includes('回自然姿态')).click()",
      );
    await home();
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('ERR:I2C,B1')",
    );
    await wait(
      "Array.from(document.querySelectorAll('.connection button')).find(b=>b.textContent.includes('回自然姿态')).disabled",
    );
    await js('window.studio.send(["PING"])');
    await wait("!Array.from(document.querySelectorAll('.connection button')).find(b=>b.textContent.includes('回自然姿态')).disabled");
    await home();
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('OK:READY')",
    );
    await js('window.studio.send(["J,0,0,120"])');
    await click('.drawer-head button[title="关闭"]');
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
    await wait("document.querySelector('dialog.arduino-export')?.open && !document.querySelector('.sync input').checked");
    await click("dialog.arduino-export .emergency-stop");
    await js('window.studio.send(["PING"])');
    await js("window.studio.disconnect()");
  }
  return [
    "独立草稿、试播和点动隐藏播放头，试播暂停可续播，结束回自然位",
    "七轨与编辑模块一一对应，点选动作块定位到终点并展开对应模块",
    "正视复位、外壳透视与电机 ID 三项视口控制",
    "空选、选中与修正提示共用固定 40 px 详情栏，视口与时间轴高度差 0 px",
    "眼球与眉毛并联动作入库、跨轨拖放与联动移动",
    "物理时长提示与双轨缩放下限",
    "撤销重做",
    "21 路映射",
    "WAV 解码与波形",
    "播放暂停归零",
    "工程文件往返",
    "导出 Arduino 预览",
    "3D 电机 ID 与透视配置",
  ];
}
