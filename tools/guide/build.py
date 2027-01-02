"""Build the A4 desktop guides from local Electron verification captures."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from pypdf import PdfWriter

ROOT = Path(__file__).resolve().parents[2]
VERSION = json.loads((ROOT / 'app/package.json').read_text())['version']
LINK = 'https://github.com/ccuiab/RobotHead-Studio/releases/latest'
STYLE = (Path(__file__).parent / 'guide.css').read_text()


def render(folder, lang):
    pages = []
    titles = []

    def tr(text):
        return text.split('|')[-1 if lang == 'en' else 0]

    def add(markup):
        pages[-1] += markup

    def page(section, title, intro):
        num = len(pages) + 1
        titles.append(tr(title))
        pages.append(f'<section id="p{num}"><header><b>RobotHead Studio</b> / {VERSION}<span>{tr(section)}</span></header>')
        add(f'<h1>{tr(title)}</h1><p class="lead">{tr(intro)}</p>')

    def h(text):
        add(f'<h2>{tr(text)}</h2>')

    def p(text):
        add(f'<p>{tr(text)}</p>')

    def steps(*items):
        add('<ol>' + ''.join(f'<li>{tr(i)}</li>' for i in items) + '</ol>')

    def note(label, text, caution=False):
        cls = 'warn' if caution else 'hint'
        add(f'<aside class="{cls}"><b>{tr(label)}</b> {tr(text)}</aside>')

    def table(*rows):
        add('<table>')
        for row in rows:
            add('<tr>' + ''.join(f'<td>{tr(c)}</td>' for c in row) + '</tr>')
        add('</table>')

    def fig(name, caption, crop=None, width=100, marks=()):
        src = (folder / (name + '.png')).resolve(strict=True).as_uri()
        add(f'<figure style="width:{width}%">')
        if crop:
            # A viewBox keeps the original screenshots intact and crops in print.
            x, y, w, height = crop
            add(f'<svg viewBox="{x} {y} {w} {height}"><image href="{src}" width="1500" height="928"/></svg>')
        else:
            add(f'<img src="{src}">')
        for x, y, text in marks:
            add(f'<i style="left:{x}%;top:{y}%">{text}</i>')
        add(f'<figcaption>{tr(caption)}</figcaption></figure>')

    def pair():
        add('<div class="pair"><div>')

    def nextcol():
        add('</div><div>')

    def endpair():
        add('</div></div>')

    page('用户指南|User guide', '打开示例，认识工作区|Explore the workspace',
         '用 The Entertainer 熟悉从动作到时间轴的工作流程。离线预览无需连接 Arduino。|Open The Entertainer to see how individual actions form a show. You can rehearse without an Arduino.')
    fig('entertainer', 'A　模型预览　　 B　动作编辑器　　 C　动作库　　 D　时间轴|A　Model preview　　 B　Action editor　　 C　Action library　　 D　Timeline',
        width=95, marks=[(4, 21, 'A'), (80, 11, 'B'), (97, 23, 'C'), (3, 68, 'D')])
    h('播放第一个项目|Play your first project')
    steps(f'在 <a href="{LINK}">下载页</a>选择 macOS Apple 芯片版或 Windows x64 版。解压 <a href="{LINK}/download/RobotHead-Studio-Examples.zip">Examples</a>，将 JSON 和 Ogg 音频保留在同一文件夹。|Install the macOS Apple silicon or Windows x64 build from <a href="{LINK}">Releases</a>. Extract <a href="{LINK}/download/RobotHead-Studio-Examples.zip">Examples</a> and keep the JSON and Ogg files together.',
          '选择 <b>File → Open Project</b>，打开 <b>entertainer.json</b>。Windows 从左上角菜单进入，macOS 使用系统菜单栏。|Choose <b>File → Open Project</b> and open <b>entertainer.json</b>. Use the top-left menu on Windows or the system menu bar on macOS.',
          '保持 <b>Sync to Robot</b> 关闭。单击 <b>Play</b>，观察播放头经过波形和动作块时的模型变化。按空格暂停。|Leave <b>Sync to Robot</b> off. Select <b>Play</b> and watch the head as the playhead passes each block. Press Space to pause.')
    h('按任务查找|Find a task')
    add('<nav>')
    for n, title in enumerate(['创建动作与路径|Create an action', '编排时间轴|Time a placement', '保存与放弃草稿|Manage drafts', '音频与检查|Rehearse with sound',
                               '接线与通道|Wire the boards', '联机与应答|Connect the Nano', '直接测试舵机|Test one motor', '限位与 3D 预览|Limits and 3D preview',
                               '同步与停止|Sync and stop', '独立播放|Export a show', '故障排查|Troubleshoot'], 2):
        add(f'<a href="#p{n}"><b>{n:02}</b> {tr(title)}</a>')
    add('</nav>')

    page('动作编辑|Action editing', '创建一段视线动作|Create a gaze action',
         '让眼睛在 1.6 秒内沿闭合曲线移动。先在动作编辑器预览，再把动作放到时间轴。|Make the eyes follow a loop over 1.6 seconds. Preview the movement before placing it on the timeline.')
    pair()
    fig('gaze-preview', '视线轨迹与动作时长|Gaze path and duration', (901, 54, 360, 540))
    nextcol()
    h('绘制轨迹|Draw the path')
    steps('选择 <b>File → New Project</b>。在 <b>Action</b> 下只勾选 <b>Eyes</b> 并展开。|Choose <b>File → New Project</b>. In <b>Action</b>, enable only <b>Eyes</b> and expand it.',
          '把 <b>Duration</b> 设为 <b>1600 ms</b>。单击 <b>Draw Path</b>，在方框内按住鼠标画一圈。|Set <b>Duration</b> to <b>1600 ms</b>. Click <b>Draw Path</b> and drag a loop inside the pad.',
          '松开鼠标自动离线预览。要重画，重新选择 <b>Draw Path</b>。按 Esc 取消绘制。|Release to preview offline. Select <b>Draw Path</b> again to redraw. Press Esc to cancel drawing.',
          '输入名称 <b>Gaze loop</b>，单击 <b>Save</b>。右侧动作卡片显示时长，此时还没有时间轴片段。|Name it <b>Gaze loop</b> and select <b>Save</b>. A card with the duration appears in the library. The timeline is still empty.')
    endpair()
    h('用关键姿态编排分步动作|Build a sequence of poses')
    p('如需停顿后再转向，单击 <b>New</b> 新建另一个动作。用滑块指定目标，按步骤旁的 <b>+</b> 添加下一步。每个动作最多四步。|For a glance with a hold, click <b>New</b>. Use the sliders to set a target and the <b>+</b> beside the steps to add the next pose. One action supports up to four steps.')
    table(('步骤|Step', '目标|Target', 'Duration', 'Gap'), ('1', 'Eye Pan 70% · Eye Tilt 50%', '400 ms', '—'), ('2', 'Center', '400 ms', '200 ms'))
    note('预览结果|Check', '视线移动 400 ms，保持 200 ms，再用 400 ms 回到中心。单击动作卡片可离线预览这 1 秒的动作。|The eyes move for 400 ms, hold for 200 ms and return to center over 400 ms. Click the action card to preview the full second offline.')

    page('时间轴|Timeline', '放置动作并调整节奏|Place and time an action',
         '一个动作可以在同一项目中使用多次。选中时间轴上的片段，只调整这一次播放的位置和节奏。|Use the same action repeatedly. Select a block in the timeline to change the start and rhythm of that occurrence.')
    fig('four-steps-1030x720', '示例项目中的 Follow the Sound 跨四步，总时长 4050 ms。|Follow the Sound in the example project has four steps spanning 4,050 ms.', width=91)
    h('在播放头插入|Insert at the playhead')
    steps('单击时间标尺定位播放头。单击动作卡片上的 <b>+ Add</b>，或把卡片拖到时间轴。|Click the ruler to position the playhead. Select <b>+ Add</b> on a card or drag it onto the timeline.',
          '若目标位置已有同轨动作，检查插入后的起点。Studio 会向后寻找空位，多部位动作的片段会一起移动。|Check the start time if a required track was occupied. Studio moves the insertion forward to a free slot and keeps linked parts together.',
          '单击片段，在底栏输入 <b>Start</b> 或拖动片段。调整 <b>Step</b> 和 <b>Gap</b>，用 <b>Total</b> 核对总时长。|Select a block. Enter <b>Start</b> below the timeline or drag the block. Adjust <b>Step</b> and <b>Gap</b> and check <b>Total</b>.')
    note('读懂时长|Reading time', 'Start 从项目起点计时。Total 只累加各步和间隔。上图首步在 300 ms 结束，等待 850 ms 后，第 2 步从 1150 ms 开始。|Start is measured from project zero. Total adds the steps and gaps. Here Step 1 ends at 300 ms. An 850 ms gap puts Step 2 at 1,150 ms.')

    page('动作库|Action library', '修改已使用的动作|Revise a saved action',
         '动作卡片的黄框表示当前项目中有未保存的修改。切换卡片后再回来，编辑器会恢复该动作最近的草稿。|A yellow border marks an unsaved draft. Return to a card to reopen its latest edits in the current session.')
    fig('action-drafts', 'Startled 和 Laugh 都有草稿。当前编辑的是 Laugh。|Startled and Laugh have drafts. Laugh is being edited.', (902, 54, 598, 541), 62)
    h('决定这次修改影响哪些片段|Choose which occurrences change')
    table(('操作|Control', '影响范围|Effect'),
          ('Update', '更新动作库中的原动作。引用它的时间轴片段随之更新。|Replace the saved action and update the placements that reference it.'),
          ('Save As', '保存成独立动作，保留原动作和既有编排。将新卡片添加到需要的位置。|Create a separate action. Existing placements keep the original. Add the new card where needed.'),
          ('Reset', '把当前步骤选中的部位恢复到自然姿态。此操作仍可产生草稿。|Return enabled parts in this step to their natural pose. This edit may create a draft.'),
          ('Discard', '仅在有修改时显示。放弃该动作草稿，恢复已保存版本。新动作会回到初始状态。|Appears only with edits. Restore the saved action, or clear a new draft. Other drafts stay intact.'))
    note('保存项目之前|Before saving', '卡片预览可看草稿。时间轴、导出和 <b>File → Save</b> 只使用已保存动作。先保存要保留的动作，再保存项目。关闭项目后草稿无法恢复。|Card previews can show drafts. The timeline, exports and <b>File → Save</b> use saved actions only. Save your actions first, then the project. Closing it loses drafts.', True)


    page('排练|Rehearsal', '对齐音乐并检查动作|Sync actions to music',
         '从一个清晰的节拍开始。先对齐动作到达目标的时刻，再检查整个片段的速度和活动空间。|Start with a clear beat. Align the moment a part reaches its target, then check the surrounding motion.')
    fig('music-timeline', '示例项目中的音频波形和七条动作轨道|Audio waveform and seven motion tracks in The Entertainer')
    h('让动作落在节拍上|Land a pose on the beat')
    steps('关闭 <b>Sync to Robot</b>。选择 <b>Import Audio</b> 导入音乐。在时间轴右上角放大波形。|Turn off <b>Sync to Robot</b>. Select <b>Import Audio</b> and zoom in with the control above the timeline.',
          '沿标尺拖动播放头，找出重拍。若目标时刻为 2000 ms、首步为 400 ms，把 <b>Start</b> 设为 1600 ms。|Scrub the ruler to find the beat. To land on 2,000 ms with a 400 ms first step, set <b>Start</b> to 1,600 ms.',
          '从重拍前约一秒开始播放，查看动作是否提前或滞后。只移动这一次出现的片段，直到目视和听感一致。|Play from roughly a second before the beat. Move this placement earlier or later until the movement matches what you hear.')
    h('核对播放结果|Check the rehearsal')
    table(('现象|Observation', '处理方法|What to check'),
          ('红色干涉标记|Red contact marker', '单击干涉提示，离线查看相关姿态。软件提供机械干涉检测，实际间隙仍需检查。|Select the interference warning to inspect the pose offline. Studio checks for mechanical contact. Verify physical clearance separately.'),
          ('动作过快|Timing warning', '有配乐时，<b>Fix Timing</b> 会提前起步，保留每步到达时间。空隙不够时，请缩小动作幅度或提前留出时间。|With audio, <b>Fix Timing</b> starts steps earlier to keep each landing on beat. If space is tight, reduce travel or allow more lead time.'),
          ('动作结束后保持姿态|Held pose', '轨道保持上一个目标。需要复位时，添加一个明确回到自然姿态的步骤。|An axis holds its last target. Add an explicit return step to bring it back to neutral.'))
    note('移动项目|Move a project', '项目文件引用外部音频。将音频与 JSON 一同复制，在新位置打开后检查波形。|The project links to an external audio file. Copy it with the JSON and check that the waveform reappears when you reopen the project.')

    page('硬件准备|Hardware setup', '连接 Nano 和两块驱动板|Wire the Nano and drivers',
         '以下配置用于经典 5 V Arduino Nano 和两块 PCA9685。先核对板上的引脚标记，再接线。|This setup uses a classic 5 V Arduino Nano and two PCA9685 boards. Check the pin labels on your boards before wiring.')
    note('断电接线|Power off', '断开 USB 和舵机电源。舵机 V+ 使用与舵机及负载匹配的独立电源，与 Nano 共地。不要从 Nano 的 5 V 脚给舵机供电。|Disconnect USB and servo power. Use a separate V+ supply rated for the servos and load. Share ground with the Nano. Never power servos from its 5 V pin.', True)
    h('共用 I²C 总线|Share the I²C bus')
    add("""<svg class="diagram" viewBox="0 0 660 144">
    <path d="M142 68 H224 M370 68 H427 V31 H503 M427 68 V113 H503" stroke="#007972" stroke-width="2" fill="none"/>
    <rect x="1" y="39" width="141" height="58"/><rect x="224" y="39" width="146" height="58"/>
    <rect x="503" y="3" width="156" height="56"/><rect x="503" y="85" width="156" height="56"/>
    <text x="72" y="73">Studio</text><text x="297" y="73">Arduino Nano</text>
    <text x="581" y="36">B0　0x40</text><text x="581" y="119">B1　0x41</text>
    <text x="184" y="58">USB</text><text x="401" y="57">I²C</text></svg>""")
    table(('Nano', '外设端|Peripheral', '用途|Function'),
          ('A4 / A5', '两板 SDA / SCL|Both boards · SDA / SCL', '数据与时钟|Data and clock'),
          ('5 V / GND', '两板 VCC / GND|Both boards · VCC / GND', '逻辑供电与公共地|Logic power and shared ground'),
          ('D2 / GND', '外接常开按钮|Optional momentary switch', '独立播放触发，见第 11 页|Trigger, page 11'))
    p('B0 保持默认地址。B1 短接驱动板上的 <b>A0</b> 地址焊盘，得到 0x41。该焊盘与 Nano 的 A0 引脚无关。|Leave B0 at its default address. Bridge the <b>A0</b> address pads on the second driver for 0x41. Leave the Nano’s analog A0 pin out of this connection.')
    h('出厂通道分配|Factory channel map')
    table(('板|Board', 'CH', '按通道升序排列|In ascending channel order'),
          ('B0', '0–3', '左上、左下、右上、右下眼睑|Lids, upper left, lower left, upper right, lower right'),
          ('B0', '4–5 / 6–9', '眼球俯仰、水平 / 左右眉头、左右眉尾|Eye tilt, pan / inner brows L, R, outer brows L, R'),
          ('B1', '0–1 / 2–5', '下颌 JL、JR / 上唇左右、下唇左右|Jaw JL, JR / upper lips L, R, lower lips L, R'),
          ('B1', '6–9 / 10', '上颊左右、下颊左右 / 舌头|Upper cheeks L, R, lower cheeks L, R / tongue'))
    add('<div class="refs"><a href="https://docs.arduino.cc/resources/pinouts/A000005-full-pinout.pdf">Arduino Nano · Pinout</a>　 <a href="https://learn.adafruit.com/16-channel-pwm-servo-driver/hooking-it-up">Adafruit · PCA9685</a></div>')

    page('联机|USB control', '烧录联机固件并检查应答|Connect and verify replies',
         'Live Firmware 让 Nano 接收电脑的命令。修改时间轴后无需重新烧录，电脑负责播放音乐和计算动作。|Live Firmware lets the Nano act on commands from Studio. Edit the timeline without reflashing. The computer runs the show and plays audio.')
    h('首次使用或从独立播放切换回来|First use or returning from Standalone Firmware')
    steps('保持舵机 V+ 断开，用 USB 数据线连接 Nano。在任一工作区展开顶栏 <b>Nano</b>，直接编辑 B0、B1 地址。<b>Apply</b> 仅保存地址，<b>Discard</b> 放弃修改。|Keep V+ off and connect USB. Open <b>Nano</b> in either workspace and edit B0 and B1. <b>Apply</b> saves only the addresses. <b>Discard</b> cancels the edits.',
          '如已连接，先选 <b>Disconnect</b>。在 <b>Export Arduino → Live Firmware</b> 中选择 <b>Export .ino</b>。|Select <b>Disconnect</b> if connected. Choose <b>Export Arduino → Live Firmware → Export .ino</b>.',
          '在 Arduino IDE 打开导出的草图，选择对应的 Nano 型号、处理器和端口，上传后关闭串口监视器。|Open the sketch in Arduino IDE. Select the matching Nano, processor and port. Upload the sketch and close Serial Monitor.')
    h('检查连接|Verify the connection')
    pair()
    fig('connected-devices', '模拟串口示例。实际端口由系统分配。|Simulated connection. Port names vary.')
    nextcol()
    p('展开 <b>Nano</b>，选择串口并单击 <b>Connect</b>。检查 Nano、B0、B1 三个状态灯。单击 <b>PING</b>，再打开 <b>Log</b> 查看最近的应答。|Open <b>Nano</b>, choose a port and select <b>Connect</b>. Check all three indicators. Click <b>PING</b> and open <b>Log</b> for the latest reply.')
    endpair()
    add('<pre>PONG,B0:1,B1:1,STOP:1,PWM:500-2500,CAL:2</pre>')
    table(('字段|Field', '如何判断|What it tells you'),
          ('PONG', 'Nano 已通过 115200 波特串口回应。|The Nano replied over the 115200 baud serial link.'),
          ('B0:1,B1:1', '两个配置地址都有应答。灰色表示未检查，红色表示该板未响应。|Both addresses replied. Gray means unchecked. Red marks a missing board.'),
          ('STOP:1', '整机运动锁定。可按第 8 页单独定位。PING 不会解锁。|Whole-head motion is locked. See page 8 for single-motor positioning. PING keeps the lock.'),
          ('PWM / CAL', '固件使用的脉宽范围（µs）和校准协议版本。先核对舵机规格。|Pulse range in µs and calibration protocol version. Check servo compatibility.'))

    page('电机校准|Motor calibration', '直接测试单个电机|Test one motor directly',
         '在 Hardware 中保持整机 Locked 也能直接按物理板卡和通道测试任意舵机。Go Home 会同时驱动整机。|In Hardware you can test any servo directly by board and channel while the head stays Locked. Go Home moves the whole head.')
    note('注意活动空间|Check clearance', '断电后脱开待测连杆，核对舵机型号、脉宽范围、方向和活动空间。确保可以立即切断 V+，再为待测舵机供电。|With power off, detach the linkage. Verify the servo, pulse range, direction and clearance. Keep a V+ cutoff within reach before powering the test motor.', True)
    h('在 Motor Test 选择板卡与通道|Choose a board and channel in Motor Test')
    steps('打开 <b>Hardware</b>。在左下角 <b>Motor Test</b> 直接选择目标板卡（<b>B0 / B1</b>）与通道（<b>CH0–CH15</b>），无需先 Apply 接线修改即可测试。|Open <b>Hardware</b>. In <b>Motor Test</b>, select any target board (<b>B0 / B1</b>) and channel (<b>CH0–CH15</b>) directly without applying wiring edits first.',
          '面板会显示该通道当前映射的电机（或 <b>Unassigned</b>）。如果测出它对应右侧选中的另一电机，单击 <b>Assign →</b> 即可一键填入其 Board/CH。|The panel shows the mapped motor (or <b>Unassigned</b>). If it belongs to the row selected in <b>Motor Map</b>, click <b>Assign →</b> to update that route.',
          '拖动 <b>0–180°</b> 滑块、单击 <b>−10 / +10</b>、长按 <b>− / +</b> 连续转动，或在角度框输入整数后单击 <b>Go</b> 直接到达目标角度。|Drag the <b>0–180°</b> slider, click <b>−10 / +10</b>, hold <b>− / +</b> for continuous motion, or enter an angle and select <b>Go</b>.')
    fig('hardware-direct-test', '左侧 Motor Test 支持直接切换板卡和通道，连续拖动滑块或输入角度测试。|Motor Test lets you pick any board and channel directly and move continuously via slider or angle input.', width=96)
    note('如何读数与安全|Readout and safety', '角度框显示最后发送并确认的指令角度（普通舵机无轴角反馈）。下颌 JL 与 JR 在硬件调试中始终独立单控，无联动开关。|The angle field reflects the last acknowledged command (no shaft feedback). JL and JR are always controlled independently in Hardware with no linkage toggle.')

    page('电机校准|Motor calibration', '设置限位与 3D 姿态预览|Set limits and preview 3D poses',
         '在右侧 Motor Map 直接编辑各电机的 Min°、Home° 与 Max°，并通过 3D 视口实时预览姿态。预览仅作用于 3D 模型，不会移动真机。|Edit Min°, Home° and Max° directly in Motor Map and preview each pose in 3D. Previewing moves only the 3D model, never hardware.')
    fig('hardware-pose-preview', '3D 视口右上角胶囊和右侧表格聚焦均可实时预览 Min、Home、Max 姿态（纯 3D 演示，不动真机）。|Both the top-right 3D pill and focusing table inputs preview Min, Home and Max in 3D without moving hardware.', (0, 54, 1500, 680), 70)
    h('直接修改并核对姿态|Edit values and inspect poses')
    steps('在右侧 <b>Motor Map</b> 点击或用 Tab 切到任意电机的 <b>Min°</b>、<b>Home°</b> 或 <b>Max°</b> 输入框，直接输入新角度（出厂 21 个电机默认 Home° 均为 <b>90°</b>）。|In <b>Motor Map</b>, click or Tab into any <b>Min°</b>, <b>Home°</b> or <b>Max°</b> cell and type a new angle (all 21 factory motors default to <b>90°</b> Home).',
          '聚焦输入框时，3D 模型自动摆到对应姿态；也可以在 3D 视口右上角胶囊点击 <b>Min / Home / Max</b> 锁定查看，或点 <b>▶</b> 循环演示完整行程。按 <b>Esc</b> 返回 Home。|Focusing a cell previews its 3D pose automatically. You can also pin <b>Min / Home / Max</b> or press <b>▶</b> in the top-right pill to sweep full travel. Press <b>Esc</b> to return to Home.',
          '核对无误后单击底栏 <b>Apply</b> 应用并保存。用 <b>Export</b> 备份配置，<b>Import</b> 载入后检查再应用。|Select <b>Apply</b> to save and activate the profile. Use <b>Export</b> for a backup and review an imported profile before applying.')
    h('方向与下颌说明|Direction and jaw notes')
    table(('选项|Control', '作用|Purpose'),
          ('Reverse', '调整逻辑运动与舵机角度的对应方向。切换后 3D 预览方向会立即反转，请重新核对两端。|Reverse logical travel relative to servo angle. The 3D preview flips immediately—recheck both endpoints.'),
          ('JL / JR', '下颌两台舵机在 Hardware 中始终独立调试，Home° 可单独修改。Go Home 前请确认两侧对齐且行程安全。|Both jaw motors are always tested independently in Hardware with editable Home°. Align both sides before Go Home.'))
    note('配置文件|Profile', '硬件配置独立于动作项目。更换电脑时，分别迁移配置、项目和音频。|Hardware settings live outside the motion project. Transfer the profile, project and audio together.')


    page('实机排练|Live playback', '回零并同步到实机|Go Home and sync playback',
         '连接、解除整机锁定、同步播放是三个独立状态。每次联机后都要检查它们。|Connection, motion lock and live sync are separate states. Check each one after connecting.')
    fig('unlocked-studio', '三块板均已应答。Unlocked 表示整机已解锁。|All three indicators are green. Unlocked confirms that whole-head motion is enabled.', (884, 0, 616, 54))
    fig('unlocked-studio', '模型下方的 Sync to Robot 仍未勾选。|Sync to Robot below the model is still off.', (6, 546, 493, 46), 83)
    h('从静止姿态开始|Start from rest')
    steps('完成校准并 <b>Apply</b>。确认连杆已正确安装，所有部位都能安全回到 Home。清空活动区域。|Apply the calibration. Verify the installed linkages and that all parts can reach Home safely. Clear the work area.',
          '单击 <b>Show Motors</b> 右侧的 <b>Go Home</b>。观察电机回零，等待 <b>Unlocked</b>。可在 <b>Log</b> 中核对 <b>OK:READY</b>。|Select <b>Go Home</b> beside <b>Show Motors</b>. Observe the motors and wait for <b>Unlocked</b>. Look for <b>OK:READY</b> in <b>Log</b>.',
          '返回编辑工作区，核对当前模型姿态。勾选 <b>Sync to Robot</b> 时，当前姿态就可能发送。确认安全后再按 <b>Play</b>。|Return to the editor and check the current pose. Enabling <b>Sync to Robot</b> can send that pose immediately. Select <b>Play</b> when ready.')
    h('暂停、退出与停止|Pause, leave or stop')
    table(('操作|Action', '结果|Result'),
          ('Pause', '暂停时间轴。继续编辑前，如需仅预览，请先取消同步。|Pause the timeline. Clear Sync before continuing with offline edits.'),
          ('Hardware', '自动关闭同步并停止播放。返回编辑器后需要手动开启同步。|Playback stops and Sync is disabled. Enable it manually after leaving Hardware.'),
          ('STOP', '顶栏常驻，离线时置灰。联机后单击可中止运动并锁定。排查原因并确认安全后再回零。|Always visible in the toolbar. Disabled offline. When connected, click to stop and lock motion. Resolve the cause before homing again.'))
    note('断电保护|Power cutoff', '软件 STOP 会保留当前 PWM，舵机仍可能出力。失控、卡滞或需要触碰机构时，请切断舵机电源。|Software STOP holds the current PWM. Servos may stay under load. Cut servo power if control is lost, a linkage binds or you need to touch the mechanism.', True)

    page('导出|Export', '让 Nano 独立播放|Run a show on the Nano',
         'Standalone Firmware 将时间轴动作和已应用的校准编译到草图中。音频由电脑播放。改动动作或配置后需要重新导出和上传。|Standalone Firmware embeds the saved timeline and applied calibration in a sketch. Audio stays on the computer. Export and upload again after edits.')
    pair()
    fig('standalone-export', '1.6 秒视线动作的导出示例|Exporting a 1.6-second gaze loop')
    nextcol()
    h('导出前|Before exporting')
    steps('保存动作，检查时间轴，应用硬件配置。|Save the actions, check the timeline and apply the hardware profile.',
          '选择 <b>Export Arduino → Standalone Firmware</b>，核对项目名、板卡地址和总时长。|Select <b>Export Arduino → Standalone Firmware</b>. Verify the project, addresses and total duration.')
    endpair()
    table(('设置|Option', '如何选择|How to choose'),
          ('Sample interval', '先用 50 ms。间隔越短通常越平滑，也可能占用更多 Flash。|Start with 50 ms. Shorter intervals can smooth motion and use more flash.'),
          ('Power on', '自动播放。用 Delay (ms) 指定开始前的等待时间。|Start automatically after the specified Delay (ms).'),
          ('D2 button or GO', '按下 D2 与 GND 间的外接常开按钮，或用 115200 波特串口发送 GO 并换行。板载 RESET 会重启 Nano。|Press an external switch between D2 and GND, or send GO with a newline at 115200 baud. The onboard RESET restarts the Nano.'),
          ('Loop', '播放结束后从归位基准重新开始。|Repeat the show from its Home baseline.'))
    h('检查容量并上传|Check capacity and upload')
    p('图中 98 writes 表示 98 次通道写入，60 groups 表示按时刻合并为 60 组。检查 Flash 估算，超限时缩短编排或增大采样间隔。选择 <b>Export .ino</b>，断开 Studio 串口后用 Arduino IDE 编译并上传。|In this example, 98 channel writes are grouped into 60 timed batches. Check the flash estimate. If needed, shorten the show or increase the interval. Select <b>Export .ino</b>, disconnect Studio and upload from Arduino IDE.')
    note('上电即回零|Home at startup', '触发模式也会先回零，再等待按钮或 GO。上电和复位前确认活动空间。恢复 Studio 联机控制时，重新烧录 Live Firmware。|Even in trigger mode the sketch homes before waiting. Check clearance before power-up or reset. Reinstall Live Firmware for USB control.', True)

    page('故障排查|Troubleshooting', '根据状态定位问题|Diagnose by status',
         '出现异常时先停止运动。按 Nano、驱动板、运动锁、同步的顺序检查。|Stop motion first. Check the Nano, the two drivers, the motion lock and then Sync.')
    fig('board-offline', '模拟 B1 故障。Nano 仍在线，B1 状态灯变红。|Simulated B1 fault. The Nano stays connected and B1 turns red.', (0, 0, 1500, 54))
    h('连接和应答|Connection and replies')
    table(('现象|Symptom', '检查与恢复|Check and recover'),
          ('找不到端口|No port', '确认 USB 线支持数据，关闭占用串口的软件。在 Nano 菜单中刷新端口列表。|Use a USB data cable, close other serial applications and refresh the list under Nano.'),
          ('没有 PONG|No PONG', '确认选对端口，Nano 已烧录 Live Firmware。断开串口监视器，重新连接。|Check the port and Live Firmware. Close Serial Monitor before reconnecting.'),
          ('B0:0,B1:0', 'Nano 已回应。断电核对两块板的逻辑供电、共地和 SDA / SCL。只恢复逻辑电源后用 PING 复查。|The Nano replied. With power off, check logic power, shared ground, SDA and SCL. Restore logic power only and repeat PING.'),
          ('B0:1,B1:0', '仅第一个地址有应答。断电检查 B1 接线、A0 焊盘与软件地址。两板同为 0x40 也可能出现此结果。|Only the first address replied. Power off and check B1 wiring, A0 and the configured address. Two boards at 0x40 can produce this result.'))
    h('动作与校准|Motion and calibration')
    table(('现象|Symptom', '检查与恢复|Check and recover'),
          ('Motor Test 不可用|Motor Test disabled', '确认已连接串口、B0/B1 指示灯为绿色且无待应用的地址修改。急停后先单击 PING 复查。|Verify the port is connected, B0 and B1 are green and no board address edit is pending. After STOP, click PING first.'),
          ('无法同步|Sync unavailable', '退出 Hardware，检查三个指示灯和锁状态。悬停查看限位或下颌对齐提示。|Leave Hardware. Check all indicators and the lock. Hover over Sync for a limit or jaw alignment warning.'),
          ('修改未播放|Edits missing', '黄框表示仍是草稿。选择 Update 后再播放时间轴，并保存项目。|A yellow outline means a draft. Select Update, replay the timeline and save the project.'))
    add('<div class="refs">')
    add(f'<a href="{LINK}">{tr("版本与下载|Releases")}</a>　 ')
    add('RobotHead Studio · CUI Chuhan　 /　 <a href="https://github.com/will-cogley/RobotHead">3D design · Will Cogley</a></div>')

    title = tr('用户指南|User Guide')
    parts = [f'<!doctype html><html lang="{lang}"><meta charset="utf-8"><title>RobotHead Studio {VERSION} · {title}</title><style>{STYLE}</style><body>']
    for n, content in enumerate(pages, 1):
        parts.append(content + f'<footer>RobotHead Studio　 /　 {title}<b>{n:02}</b></footer></section>')
    return ''.join(parts) + '</body></html>', titles


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--captures', type=Path, default=ROOT / '.cache/studio-smoke')
    parser.add_argument('--out', type=Path, default=ROOT / 'app/release')
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    chrome = os.environ.get('CHROME') or shutil.which('chromium') or '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    with tempfile.TemporaryDirectory() as tmp:
        for lang in ['zh-CN', 'en']:
            html = Path(tmp) / (lang + '.html')
            body, titles = render(args.captures, lang)
            html.write_text(body, encoding='utf-8')
            pdf = Path(tmp) / f'RobotHead-Studio-Guide-{lang}.pdf'
            subprocess.run([chrome, '--headless', '--disable-gpu', '--disable-background-networking',
                            f'--user-data-dir={tmp}/profile', '--no-pdf-header-footer',
                            f'--print-to-pdf={pdf}', html.as_uri()], check=True)

            writer = PdfWriter(clone_from=pdf)
            if len(writer.pages) != len(titles):
                raise RuntimeError('Unexpected page count. Review print layout and local fonts.')
            for index, heading in enumerate(titles):
                writer.add_outline_item(heading, index)
            writer.write(args.out / pdf.name)
