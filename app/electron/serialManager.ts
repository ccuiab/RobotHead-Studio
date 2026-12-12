import { ReadlineParser, SerialPort } from "serialport";
import { randomInt } from "node:crypto";
import {
  addressCommand, boardWarning, commandedAngles, defaultHomeSequence, endpoint, frameInterlock, motionMask, onlineMask, validAddress, validProfile,
  type Boards, type BoardStatus, type Profile,
} from "../shared/hardware";
import type { CalibrationRequest, CalibrationStatus } from "../shared/bridge";

const pong = /^PONG,B0:([01]),B1:([01]),STOP:([01]),PWM:500-2500(?:,CAL:([12]))?$/;
const updateFirmware = "Update the live control firmware to calibrate individual motors.";
// Never reuse a renderer grant after a STOP, a reconnect or an accepted step.
let nextRevision = 0;
let serialNumber = randomInt(1, 0x80000000);
function numbered(line: string) {
  const current = serialNumber;
  serialNumber = current === 0x7fffffff ? 1 : current + 1;
  return line + "," + current;
}
const firmwareWarning = "Nano PWM mismatch. Export and flash the latest 500–2500 µs live control firmware.";
const frame = /^[FH],[01]:\d{1,2}=\d{1,3}(,\d{1,2}=\d{1,3})*$/;
const jog = /^J,[01],\d{1,2},\d{1,3}$/;
function addressLine(line: string) {
  if (!/^ADDR,[\da-fA-F]{1,2},[\da-fA-F]{1,2}$/.test(line)) return false;
  const [, first, second] = line.split(",");
  const a = parseInt(first, 16), b = parseInt(second, 16);
  return validAddress(a) && validAddress(b) && a !== b;
}
const acknowledgements: Record<string, string> = {
  PING: "PONG",
  HOME: "OK:HOME",
  RESUME: "OK:READY",
  STOP: "OK:STOP",
  ADDR: "OK:ADDR",
};
type Kind = "frame" | "jog" | "home" | "stop" | "address" | "control" | "calibrate";

function validMotionLine(line: string) {
  if (jog.test(line)) {
    const [, , ch, a] = line.split(",");
    return Number(ch) < 16 && Number(a) <= 180;
  }
  if (!frame.test(line)) return false;
  const seen = new Set<number>();
  return line.slice(4).split(",").every(pair => {
    const [ch, a] = pair.split("=").map(Number);
    if (seen.has(ch) || ch >= 16 || a > 180) return false;
    seen.add(ch);
    return true;
  });
}

function commandKind(lines: string[]): Kind {
  if (
    Array.isArray(lines) &&
    lines.length &&
    lines.length <= 24 &&
    lines.every(
      (l) => typeof l === "string" && l.length <= 140 && !/[\r\n]/.test(l),
    )
  ) {
    if (lines.every((l) => l.startsWith("F,") && validMotionLine(l))) return "frame";
    if (lines.every((l) => l.startsWith("J,") && validMotionLine(l))) return "jog";
    if (lines.length === 1) {
      if (lines[0] === "STOP") return "stop";
      if (lines[0] === "PING") return "control";
      if (addressLine(lines[0])) return "address";
    }
    if (
      lines.length >= 3 &&
      /^HOME(,[123])?$/.test(lines[0]) &&
      lines.at(-1) === "RESUME" &&
      lines.slice(1, -1).every((l) => l.startsWith("H,") && validMotionLine(l))
    )
      return "home";
  }
  throw Error("Invalid serial command.");
}

function checkProfileMotion(profile: Profile, kind: Kind, lines: string[]) {
  if (kind !== "home" && kind !== "jog" && kind !== "frame") return;
  const angles = commandedAngles(lines);
  const mapped = new Map(profile.servos.map(servo => [endpoint(servo), servo]));
  for (const [route, degrees] of Object.entries(angles)) {
    const servo = mapped.get(route);
    if (!servo) throw Error("Command targets an unmapped channel.");
    if (kind !== "jog" && (degrees < servo.min || degrees > servo.max))
      throw Error("Command exceeds the applied motor limits.");
  }
  if (kind === "home") {
    const mask = Number(lines[0].split(",")[1] ?? 3);
    if (profile.servos.some(s => (mask & (1 << s.board)) && !(endpoint(s) in angles)))
      throw Error("Home command omits a mapped motor.");
  }
}

// An acknowledged jog can finish after a frame was submitted. Check at
// dispatch too, without resetting the last known positions on a refusal.
function checkOrigin(profile: Profile, kind: Kind, lines: string[], previous: Record<string, number>) {
  if (kind === "frame") {
    const reason = frameInterlock(profile, previous) ||
      frameInterlock(profile, { ...previous, ...commandedAngles(lines) });
    if (reason) throw Error(reason);
  } else if (kind === "jog") {
    if (lines.length !== 1) throw Error("Jog one motor at a time.");
    const [[route, target]] = Object.entries(commandedAngles(lines));
    const servo = profile.servos.find(s => endpoint(s) === route)!;
    const last = previous[route];
    if (!Number.isInteger(last)) throw Error("Position unknown. Use Go Home in Hardware.");
    if ((last < servo.min || last > servo.max || target < servo.min || target > servo.max) &&
        Math.abs(target - last) !== 1) throw Error("Jog in 1° steps outside limits.");
  }
}

function completion() {
  let resolve!: () => void, reject!: (reason: Error) => void;
  const promise = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
type Job = {
  kind: Kind;
  lines: string[];
  profile?: Profile;
  onPong?: (boards: Boards) => void;
  calibration?: CalibrationRequest;
  done: ReturnType<typeof completion>;
  cancelled?: Error;
};

// One scheduler per open port. Replaced motion requests share the latest write's completion.
export class SerialManager {
  private queue: Job[] = [];
  private active?: Job;
  private acknowledged: Record<string, number> = {};
  private nextJogAt = 0;
  private jogTimer?: ReturnType<typeof setTimeout>;
  private reply?: { expected: string[]; acknowledge: () => void; abort: (reason: Error) => void };
  private closed = false;
  private emergency = true;
  identified = false;
  incompatible = false;
  private status: BoardStatus = { boards: [false, false], bench: false };
  private addresses?: string;
  private rebooted = false;
  private supportsCalibration = false;
  private nanoLocked = false;
  private halted = false;
  private stopping = false;
  private transportFault = false;
  private needsCheck = false;
  private calibration: CalibrationStatus = { mode: "locked", revision: ++nextRevision, angles: {} };

  constructor(
    private write: (data: string) => Promise<void>,
    private log: (message: string) => void,
    private lockChanged: (locked: boolean) => void,
    private boardsChanged: (status: BoardStatus) => void = () => {},
    private commanded: (angles: Record<string, number>) => void = () => {},
    private calibrationChanged: (status: CalibrationStatus) => void = () => {},
  ) {}

  private calibrationMode(): CalibrationStatus["mode"] {
    if (this.stopping) return "stopping";
    if (this.transportFault) return "fault";
    if (this.rebooted) return "reconnect";
    if (!this.emergency || !this.identified || this.incompatible || !this.addresses ||
        this.status.bench || onlineMask(this.status.boards) !== 3) return "locked";
    if (this.halted) return "stopped";
    if (!this.supportsCalibration) return "unsupported";
    if (this.needsCheck || !this.nanoLocked) return "check";
    return "ready";
  }

  private publishCalibration(angles: Record<string, number> = {}) {
    this.calibration = { mode: this.calibrationMode(), revision: ++nextRevision, angles };
    this.calibrationChanged(this.calibration);
  }

  private lock(value: boolean) {
    if (this.closed) return;
    this.emergency = value;
    if (value) this.acknowledged = {};
    this.publishCalibration();
    this.lockChanged(value);
  }

  private updateBoards(boards: Boards) {
    if (onlineMask(this.status.boards) === onlineMask(boards)) return;
    this.status = { boards, bench: false };
    this.lock(true);
    this.boardsChanged(this.status);
  }

  async setBench(enabled: boolean) {
    if (this.closed || !this.identified) throw Error("Connect to a port first.");
    if (enabled === this.status.bench) return;
    if (enabled) motionMask({ ...this.status, bench: true });
    await this.send(["STOP"]);
    if (enabled) motionMask({ ...this.status, bench: true });
    this.status = { ...this.status, bench: enabled };
    this.boardsChanged(this.status);
  }

  receive(line: string) {
    if (this.closed) return;
    if (!line.startsWith("OK:F,")) this.log("← " + line);
    if (line === "BOOT") {
      // Reset also restores the Nano's factory I²C addresses. A new PONG by
      // itself cannot confirm the routes used before the restart.
      this.rebooted ||= !!this.addresses || this.active?.kind === "address";
      this.addresses = undefined;
      this.identified = this.supportsCalibration = this.nanoLocked = false;
      this.lock(true);
      this.updateBoards([false, false]);
      if (this.rebooted) this.cancelPending(Error("Nano restarted. Reconnect the port."));
      return;
    }
    const match = pong.exec(line);
    if (match) {
      this.identified = true;
      const boards: Boards = [match[1] === "1", match[2] === "1"];
      const changed = this.supportsCalibration !== (match[4] === "2") ||
        onlineMask(boards) !== onlineMask(this.status.boards);
      this.supportsCalibration = match[4] === "2";
      this.nanoLocked = match[3] === "1";
      // A healthy CAL session deliberately reports STOP:1 on every PING.
      const unexpected = this.nanoLocked ? !this.emergency || this.active?.kind === "home"
        : this.emergency;
      if (unexpected || changed) {
        this.interruptMotion(Error("Nano locked or board status changed. Use Go Home again."));
        this.lock(true);
      }
      this.updateBoards(boards);
    } else if (line.startsWith("PONG")) {
      this.identified = false;
      this.incompatible = true;
      this.interruptMotion(Error(firmwareWarning));
      this.lock(true);
      this.reply?.abort(Error(firmwareWarning));
      return;
    } else if (line.startsWith("ERR:") || /^OK:STOP(?:,[1-9]\d*)?$/.test(line)) {
      const stopped = line.startsWith("OK:STOP");
      if (stopped && this.active?.kind === "stop") {
        if (this.reply?.expected[0] !== line) return;
        // An old, unnumbered ACK is ambiguous after a failed exchange.
        if (line === "OK:STOP" && (this.transportFault || this.rebooted)) {
          this.reply.abort(Error("Emergency stop unconfirmed. Reconnect the port."));
          return;
        }
      }
      this.interruptMotion(Error(line));
      this.nanoLocked = stopped;
      this.needsCheck = !this.nanoLocked;
      if (this.nanoLocked && this.active?.kind !== "stop") this.halted = true;
      this.lock(true);
      const failure = /^ERR:I2C,B([01])$/.exec(line);
      if (failure) {
        const boards: Boards = [...this.status.boards];
        boards[Number(failure[1])] = false;
        this.updateBoards(boards);
      }
    }

    const reply = this.reply;
    if (!reply) return;
    const expected = reply.expected[0];
    const acknowledged = expected === "PONG:LOCKED" ? match?.[3] === "1"
      : expected === "PONG" ? !!match : line === expected;
    if (acknowledged) {
      if (expected === "PONG" && match)
        this.active?.onPong?.([match[1] === "1", match[2] === "1"]);
      reply.expected.shift();
      if (!reply.expected.length) reply.acknowledge();
    } else if (line.startsWith("OK:CAL") && this.active?.kind === "calibrate") {
      this.interruptMotion(Error("Calibration reply mismatch. Check the motor again."));
    } else if (line.startsWith("ERR:") && this.active?.kind !== "stop")
      reply.abort(Error(line));
  }

  private cancelPending(reason: Error) {
    for (const pending of this.queue.splice(0)) pending.done.reject(reason);
    if (this.active) {
      this.active.cancelled = reason;
      this.reply?.abort(reason);
    }
  }

  private interruptMotion(reason: Error) {
    if (this.active && ["home", "jog", "frame", "calibrate"].includes(this.active.kind)) {
      this.active.cancelled ??= reason;
      this.reply?.abort(reason);
    }
  }

  private hasBarrier() {
    return [this.active, ...this.queue].some(
      (j) => j?.kind === "home" || j?.kind === "stop" || j?.kind === "address" || j?.kind === "calibrate",
    );
  }

  private checkMotion(kind: Kind, lines: string[]) {
    if (this.transportFault) throw Error("Port error. Motion locked. Reconnect the port.");
    if (!this.identified || this.incompatible) throw Error(firmwareWarning);
    if (this.rebooted) throw Error("Nano restarted. Reconnect the port.");
    const mask = motionMask(this.status);
    if (kind === "home") {
      const boards = lines.slice(1, -1).map(l => 1 << Number(l[2]));
      if (Number(lines[0].split(",")[1] ?? 3) !== mask ||
          new Set(boards).size !== boards.length || boards.reduce((a, b) => a | b, 0) !== mask)
        throw Error("Home board mask does not match the current mode. " + boardWarning);
    } else {
      if (lines.some(line => !(mask & (1 << Number(line[2]))))) throw Error(boardWarning);
      if (this.emergency) throw Error("Motion locked. Check the mechanism before using Go Home.");
    }
  }

  async ping(): Promise<Boards> {
    // A fresh response belongs to this queued request, even if the board
    // status is unchanged and no boardsChanged event is emitted.
    if (this.hasBarrier()) throw Error("Port busy. Wait for the current command to finish.");
    let result: Boards | undefined;
    await this.send(["PING"], undefined, boards => { result = boards; });
    if (this.closed || !result) throw Error("Port disconnected.");
    if (!this.hasBarrier() && this.nanoLocked && onlineMask(result) === 3 && (this.halted || this.needsCheck)) {
      this.halted = this.needsCheck = false;
      this.publishCalibration();
    }
    return result;
  }

  stop() {
    this.halted = true;
    return this.send(["STOP"]);
  }

  private requireCurrentProfile(revision: number, profile: Profile) {
    if (this.closed) throw Error("Port disconnected.");
    if (this.transportFault) throw Error("Port error. Motion locked. Reconnect the port.");
    if (this.rebooted || !this.addresses || this.addresses !== addressCommand(validProfile(profile)))
      throw Error("Reconnect the port and verify board addresses.");
    if (revision !== this.calibration.revision) throw Error("Request expired. Confirm again.");
    if (this.active || this.queue.length) throw Error("Port busy. Wait for the current command to finish.");
    if (this.status.bench || onlineMask(this.status.boards) !== 3) throw Error(boardWarning);
  }

  async home(revision: number, profile: Profile) {
    this.requireCurrentProfile(revision, profile);
    await this.send(defaultHomeSequence(profile, this.status), profile);
  }

  async calibrate(request: CalibrationRequest, profile: Profile) {
    this.requireCurrentProfile(request?.revision, profile);
    if (!this.supportsCalibration) throw Error(updateFirmware);
    if (this.calibrationMode() !== "ready" || this.calibration.mode !== "ready")
      throw Error("Calibration locked. Check the motor again.");
    const servo = profile.servos.find(s => s.id === request.id);
    if (!servo || request.board !== servo.board || request.ch !== servo.ch ||
        request.reverse !== servo.reverse || request.address !== profile.addresses[servo.board])
      throw Error("Apply wiring changes first.");
    const { start, singleJaw, expanded, degrees } = request;
    if (typeof start !== "boolean" || typeof singleJaw !== "boolean" || typeof expanded !== "boolean")
      throw Error("Invalid calibration settings.");
    if (servo.dof === "jaw_open" && !singleJaw) throw Error("Disconnect the jaw linkage before testing one motor.");
    const within = (n: number) => Number.isInteger(n) && n >= (expanded ? 0 : servo.min) &&
      n <= (expanded ? 180 : servo.max);
    if (!within(degrees)) throw Error("Target exceeds the applied motor limits.");
    const previous = this.calibration.angles[endpoint(servo)];
    if (start ? previous !== undefined : !within(previous) || Math.abs(previous - degrees) !== 1)
      throw Error("Confirm the starting angle, then jog in 1° steps.");
    if (performance.now() < this.nextJogAt) throw Error("Wait before jogging again.");
    const target = ["CAL", servo.board, servo.ch, degrees].join(",");
    const job: Job = { kind: "calibrate", calibration: { ...request }, done: completion(),
      lines: start ? [numbered("CALBEGIN"), numbered(target)] : [numbered(target)] };
    // Never queue a step behind another movement or retry an absolute target.
    this.queue.push(job);
    void this.pump();
    await job.done.promise;
    // Keep the UI busy during the debounce interval, without delaying STOP.
    const accepted = this.calibration;
    const readyAt = this.nextJogAt;
    let remaining = readyAt - performance.now();
    while (remaining > 0) {
      await new Promise(resolve => setTimeout(resolve, Math.ceil(remaining)));
      remaining = readyAt - performance.now();
    }
    if (this.closed || this.calibration !== accepted || accepted.mode !== "ready" ||
        accepted.angles[endpoint(servo)] !== degrees)
      throw Error("Calibration session expired.");
  }

  async send(lines: string[], profile?: Profile, onPong?: Job["onPong"]) {
    if (this.closed) throw Error("Port disconnected.");
    const kind = commandKind(lines);
    if (this.incompatible && kind !== "stop") throw Error(firmwareWarning);
    if (profile) checkProfileMotion(profile, kind, lines);
    if (kind === "home" || kind === "frame" || kind === "jog") this.checkMotion(kind, lines);
    if (kind === "frame" || kind === "jog") {
      if (this.hasBarrier())
        throw Error("Motion locked. Use Go Home first.");
      if (profile) checkOrigin(profile, kind, lines, this.acknowledged);
      const i = this.queue.findIndex((j) => j.kind === kind);
      if (i >= 0) {
        const [latest] = this.queue.splice(i, 1);
        latest.lines = lines;
        latest.profile = profile;
        this.queue.push(latest);
        void this.pump();
        return latest.done.promise;
      }
    }
    if (kind === "stop") {
      if (this.active?.kind === "stop") return this.active.done.promise;
      if (this.supportsCalibration && this.identified && !this.incompatible) lines = [numbered("STOP")];
      const reason = Error("Emergency stop canceled pending commands.");
      this.stopping = true;
      this.nanoLocked = false;
      this.lock(true);
      this.cancelPending(reason);
    } else if (kind === "address") {
      if (!this.identified) throw Error(firmwareWarning);
      if (!this.emergency || this.hasBarrier() ||
          [this.active, ...this.queue].some(job => job?.kind === "frame" || job?.kind === "jog"))
        throw Error("Wait for the emergency stop before changing board addresses.");
      this.addresses = undefined;
      this.lock(true);
      if (this.status.bench) {
        this.status = { ...this.status, bench: false };
        this.boardsChanged(this.status);
      }
    } else if (kind === "home") {
      if (this.hasBarrier()) throw Error("Wait for the emergency stop or homing to finish.");
      this.nanoLocked = false;
      this.lock(true);
      this.queue = this.queue.filter((job) => {
        if (job.kind !== "frame" && job.kind !== "jog") return true;
        job.done.reject(Error("Homing canceled pending motion."));
        return false;
      });
    }
    const job: Job = { kind, lines, profile, onPong, done: completion() };
    this.queue.push(job);
    void this.pump();
    return job.done.promise;
  }

  private async pump() {
    if (this.active) return;
    clearTimeout(this.jogTimer);
    while (this.queue.length) {
      const delay = this.nextJogAt - performance.now();
      if (this.queue[0].kind === "jog" && delay > 0) {
        // STOP clears this slot and wakes the pump without waiting for the timer.
        this.jogTimer = setTimeout(() => void this.pump(), Math.ceil(delay));
        return;
      }
      const job = this.queue.shift()!;
      if (job.profile && (job.kind === "frame" || job.kind === "jog")) {
        try { checkOrigin(job.profile, job.kind, job.lines, this.acknowledged); }
        catch (error) {
          job.done.reject(error as Error);
          continue;
        }
      }
      this.active = job;
      try {
        if (job.kind === "jog" || job.kind === "frame") {
          this.checkMotion(job.kind, job.lines);
          if (job.kind === "jog") this.nextJogAt = performance.now() + 40;
          await this.exchange(job.lines, job.kind !== "frame");
        } else {
          for (const line of job.lines) {
            if (job.cancelled) throw job.cancelled;
            if (job.kind === "home") this.checkMotion("home", job.lines);
            if (job.calibration && (job.calibration.revision !== this.calibration.revision ||
                this.calibrationMode() !== "ready")) throw Error("Calibration session expired.");
            await this.exchange([line]);
          }
          if (job.cancelled) throw job.cancelled;
          if (job.kind === "stop") {
            this.stopping = this.needsCheck = false;
            this.publishCalibration();
          } else if (job.kind === "home") {
            this.halted = this.needsCheck = this.nanoLocked = false;
            this.lock(false);
          } else if (job.kind === "address") {
            this.addresses = "ADDR," + job.lines[0].slice(5).toLowerCase();
            this.rebooted = this.needsCheck = false;
            this.publishCalibration();
          } else if (job.calibration) {
            const { board, ch, degrees, expanded, revision } = job.calibration;
            if (revision !== this.calibration.revision || this.calibrationMode() !== "ready")
              throw Error("Calibration session expired.");
            this.nextJogAt = performance.now() + (expanded ? 80 : 40);
            this.publishCalibration({ ...this.calibration.angles, [board + ":" + ch]: degrees });
          }
        }
        if (job.cancelled) throw job.cancelled;
        if (job.kind === "jog" || job.kind === "frame" || job.kind === "home") {
          const confirmed = commandedAngles(job.lines);
          Object.assign(this.acknowledged, confirmed);
          this.commanded(confirmed);
        }
        job.done.resolve();
      } catch (error) {
        const message = error instanceof Error ? error : Error(String(error));
        if (job.kind === "stop") {
          this.stopping = false;
          this.transportFault = true;
        }
        this.needsCheck = true;
        this.lock(true);
        this.log(message.message);
        job.done.reject(message);
      } finally {
        this.active = undefined;
      }
    }
  }

  private async transmit(lines: string[], logged: boolean) {
    if (logged) this.log("→ " + lines.join("  "));
    await this.write(lines.join("\n") + "\n");
  }

  private async exchange(lines: string[], logged = true) {
    const expected = lines.flatMap(line => {
      const command = line.split(",", 1)[0];
      if (command === "CAL" || command === "CALBEGIN" || command === "STOP") return ["OK:" + line];
      if (command === "ADDR") return ["PONG:LOCKED", acknowledgements.ADDR];
      return ["H", "J", "F"].includes(command) ? "OK:" + command + ",B" + line[2] : acknowledgements[command];
    });
    const response = completion(), cancelled = completion();
    this.reply = { expected, acknowledge: response.resolve, abort: cancelled.reject };
    // Bound both OS write/drain and the ACK. STOP must be able to interrupt
    // even after ACK if a native write callback has not returned.
    let drained = false;
    const timer = setTimeout(() => {
      if (!drained) this.transportFault = true;
      cancelled.reject(Error((drained ? "Nano reply timed out" : "Port write timed out") + " · " + lines[0]));
    }, 1000);
    try {
      const writing = this.transmit(lines, logged).then(() => { drained = true; }, error => {
        if (this.reply?.abort === cancelled.reject) this.transportFault = true;
        throw error;
      });
      await Promise.race([Promise.all([writing, response.promise]), cancelled.promise]);
    } finally {
      clearTimeout(timer);
      this.reply = undefined;
    }
  }

  close() {
    if (this.closed) return;
    this.stopping = false;
    this.addresses = undefined;
    this.lock(true);
    this.status = { boards: [false, false], bench: false };
    this.boardsChanged(this.status);
    this.closed = true;
    clearTimeout(this.jogTimer);
    const error = Error("Port disconnected.");
    for (const job of this.queue.splice(0)) job.done.reject(error);
    if (this.active) {
      this.active.cancelled = error;
      this.active.done.reject(error);
    }
    this.reply?.abort(error);
  }
}

export class SerialConnection {
  private session?: { port: SerialPort; manager: SerialManager };
  private connecting = false;
  constructor(private emit: (event: string, value: unknown) => void) {}

  async ports() {
    return (await SerialPort.list()).map((p) => p.path);
  }

  async connect(device: string, addresses: string) {
    if (this.session || this.connecting) throw Error("Port already connected.");
    if (!addressLine(addresses)) throw Error("Invalid board address format.");
    const port = new SerialPort({
      path: device,
      baudRate: 115200,
      autoOpen: false,
    });
    const manager = new SerialManager(
      (data) =>
        new Promise<void>((ok, fail) =>
          port.write(data, (e) => {
            if (e) fail(e);
            else port.drain((err) => (err ? fail(err) : ok()));
          }),
        ),
      (message) => this.emit("log", message),
      (locked) => this.emit("emergency", locked ? "locked" : "ready"),
      (status) => this.emit("boards", status),
      (angles) => this.emit("commanded", angles),
      (status) => this.emit("calibration", status),
    );
    this.session = { port, manager };
    this.connecting = true;
    port.on("error", (e) => {
      this.emit("log", "Port error · " + e.message);
      manager.close();
      if (port.isOpen) port.close();
    });
    port.on("close", () => {
      manager.close();
      if (this.session?.port === port) {
        this.session = undefined;
        this.emit("port-status", "");
      }
    });
    port
      .pipe(new ReadlineParser({ delimiter: "\n" }))
      .on("data", (line) => manager.receive(String(line).trim()));
    try {
      await new Promise<void>((ok, fail) =>
        port.open((e) => (e ? fail(e) : ok())),
      );
      // DTR can reboot the Nano. Retry only the motionless discovery step.
      for (let attempt = 0; !manager.identified && attempt < 5; attempt++) {
        try {
          await manager.send(["PING"]);
        } catch (e) {
          if (!port.isOpen || manager.incompatible || attempt === 4) throw e;
        }
      }
      await manager.send([addresses]);
      this.emit("port-status", device);
    } catch (error) {
      manager.close();
      if (port.isOpen) await new Promise<void>((ok) => port.close(() => ok()));
      if (this.session?.port === port) this.session = undefined;
      throw error;
    } finally {
      this.connecting = false;
    }
  }

  async setBench(enabled: boolean) {
    if (!this.session?.port.isOpen || this.connecting) throw Error("Connect to a port first.");
    await this.session.manager.setBench(enabled);
  }

  get connected() { return !!this.session?.port.isOpen; }

  async stop() {
    const active = this.session;
    if (!active?.port.isOpen) throw Error("Connect to a port first.");
    await active.manager.stop();
    if (active !== this.session || !active.port.isOpen) throw Error("Port disconnected.");
  }

  async home(revision: number, profile: Profile) {
    if (!this.session?.port.isOpen || this.connecting) throw Error("Connect to a port first.");
    await this.session.manager.home(revision, profile);
  }

  async calibrate(request: CalibrationRequest, profile: Profile) {
    if (!this.session?.port.isOpen || this.connecting) throw Error("Connect to a port first.");
    await this.session.manager.calibrate(request, profile);
  }

  async ping() {
    const active = this.session;
    if (!active?.port.isOpen || this.connecting) throw Error("Connect to a port first.");
    const boards = await active.manager.ping();
    if (active !== this.session || !active.port.isOpen) throw Error("Port disconnected.");
    return boards;
  }

  async send(lines: string[], profile?: Profile) {
    if (!this.session?.port.isOpen || (this.connecting && lines[0] !== "STOP"))
      throw Error("Connect to a port first.");
    await this.session.manager.send(lines, profile);
  }

  async disconnect() {
    const session = this.session;
    if (!session?.port.isOpen) return;
    session.manager.close();
    await new Promise<void>((ok, fail) =>
      session.port.close((e) => (e ? fail(e) : ok())),
    );
  }
}
