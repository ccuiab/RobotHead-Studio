import type { BrowserWindow } from "electron";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { validateProject } from "../shared/model";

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
export async function exercise(
  win: BrowserWindow,
  files: { audio: string; project: string },
) {
  const js = (code: string) => win.webContents.executeJavaScript(code, true);
  const click = (selector: string) =>
    js("document.querySelector(" + JSON.stringify(selector) + ")?.click()");
  const wait = async (code: string) => {
    for (let i = 0; i < 80; i++) {
      if (await js(code)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error("界面验收失败 " + code);
  };
  const menu = (action: string) => win.webContents.send("menu", action);
  await click('[aria-label="包含眼球"]');
  await wait("!document.querySelector('[aria-label=包含眼球]').checked");
  menu("undo");
  await wait("document.querySelector('[aria-label=包含眼球]').checked");
  await click('[data-group="lids"] .mechanism-toggle');
  await js(
    "Array.from(document.querySelectorAll('.chips button')).find(b=>b.textContent==='眨眼').click()",
  );
  await wait("document.querySelectorAll('.keybar button').length===4");
  await click(".clip-save button");
  await click(".tabs button:nth-child(2)");
  await wait("document.querySelectorAll('.library-clip').length===12");
  const count = await js("document.querySelectorAll('.timeline-item').length");
  await click('button[title="加入时间轴"]');
  await wait(
    "document.querySelectorAll('.timeline-item').length===" + (count + 1),
  );
  menu("undo");
  await wait("document.querySelectorAll('.timeline-item').length===" + count);
  menu("redo");
  await wait(
    "document.querySelectorAll('.timeline-item').length===" + (count + 1),
  );
  menu("calibrate");
  await wait("document.querySelectorAll('.motor').length===21");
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
  if (saved.audioPath !== files.audio || saved.items.length !== count + 1)
    throw Error("工程往返内容不一致");
  const blink = saved.clips.find((c) => c.name === "眨眼");
  if (
    !blink ||
    blink.keys.length !== 4 ||
    blink.keys.some(
      (k) =>
        Object.keys(k.values).length !== 4 ||
        Object.keys(k.values).some((d) => !d.startsWith("lid_")),
    )
  )
    throw Error("眨眼片段通道不正确");
  menu("new");
  await wait("document.querySelectorAll('.timeline-item').length===0");
  menu("open");
  await wait(
    "document.querySelectorAll('.timeline-item').length===" +
      (count + 1) +
      " && !!document.querySelector('.wave-file')",
  );
  const virtual = process.env.ROBOTHEAD_TEST_PTY;
  if (virtual) {
    if (!/^\/dev\/(ttys\d+|pts\/\d+)$/.test(virtual))
      throw Error("仅接受测试进程的伪终端");
    await js(
      "window.studio.connect(" + JSON.stringify(virtual) + ',"ADDR,40,41")',
    );
    await js('window.studio.send(["J,0,0,72"])');
    await click(".sync input");
    await click('button[aria-label="播放"]');
    await wait("document.querySelector('.timecode')?.textContent>'00:00.850'");
    await click('button[aria-label="暂停"]');
    menu("hardware");
    await wait("!!document.querySelector('.danger')");
    await click(".danger");
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('OK:STOP')",
    );
    await wait(
      "document.querySelector('.logs pre')?.textContent.includes('PONG,B0:1,B1:0')",
    );
    await js("window.studio.disconnect()");
  }
  return [
    "片段库插入",
    "撤销重做",
    "21 路映射",
    "WAV 解码与波形",
    "播放暂停归零",
    "工程文件往返",
  ];
}
