import { useEffect, useRef, useState } from "react";
import {
  boardWarning, defaults, frameInterlock, frames, mappingChanged, onlineMask, profileWarning,
  type BoardStatus, type Profile,
} from "../../core/hardware";
import type { Pose } from "../../core/model";
import type { CalibrationStatus } from "../../electron/bridge";
import { frameThrottle } from "../transport";

// Serial callbacks outlive renders. Recheck the live lock and mapping at dispatch,
// even for a scrub frame that was queued while transmission was still enabled.
export function useRobot(notify: (message: string) => void, isPlaying: () => boolean) {
  const [profile, setProfile] = useState<Profile>(defaults);
  const [emergency, setEmergency] = useState(true), emergencyLock = useRef(true);
  const [calibration, setCalibration] = useState<CalibrationStatus>({ mode: "locked", revision: 0, angles: {} });
  const [boardStatus, setBoardStatus] = useState<BoardStatus>({ boards: [false, false], bench: false });
  const boardRef = useRef(boardStatus);
  const lastAngles = useRef<Record<string, number>>({});
  const [, refreshAngles] = useState(0);
  const profileRef = useRef(profile);
  const [port, setPort] = useState(""),
    [sync, setSync] = useState(false),
    sendEnabled = useRef(false);
  const [logs, setLogs] = useState<string[]>([]);
  const missingBoard = !!port && onlineMask(boardStatus.boards) !== 3;

  const [frameOutput] = useState(() => {
    const queue = frameThrottle<Pose>(async next => {
      if (!sendEnabled.current || emergencyLock.current) return;
      try {
        const reason = frameInterlock(profileRef.current, lastAngles.current);
        if (reason) throw Error(reason);
        await window.studio.send(frames(profileRef.current, next, boardRef.current));
      } catch (error) {
        enable(false);
        notify(String(error));
      }
    });
    return { ...queue, get enabled() { return sendEnabled.current; } };
  });
  function enable(v: boolean) {
    sendEnabled.current = v;
    if (!v) frameOutput.cancel();
    setSync(v);
  }

  function applyProfile(next: Profile) {
    if (mappingChanged(profileRef.current, next)) {
      lastAngles.current = {};
    }
    profileRef.current = next;
    setProfile(next);
  }

  function toggleSync(confirmed: boolean) {
    if (!port) {
      notify("Select Nano to connect a USB port.");
      return;
    }
    if (!confirmed) { notify(profileWarning); return; }
    if (missingBoard) { notify(boardWarning); return; }
    if (emergencyLock.current) {
      notify("Motion is locked. Check the mechanism, then select Go Home.");
      return;
    }
    const reason = frameInterlock(profileRef.current, lastAngles.current);
    if (reason) { notify(reason); return; }
    enable(!sync);
  }

  async function emergencyStop() {
    enable(false);
    emergencyLock.current = true;
    setEmergency(true);
    setCalibration({ mode: "stopping", revision: 0, angles: {} });
    try {
      await window.studio.send(["STOP"]);
      notify("Stop confirmed.");
    } catch {
      notify("Stop unconfirmed. Check the port.");
    }
  }

  useEffect(() => {
    const offPort = window.studio.portStatus((name) => {
      setPort(name);
      if (!name) { enable(false); lastAngles.current = {}; }
    });
    const offBoards = window.studio.boards(status => {
      boardRef.current = status;
      setBoardStatus(status);
      enable(false);
      lastAngles.current = {};
    });
    const offCalibration = window.studio.calibration(setCalibration);
    const offAngles = window.studio.commanded(angles => {
      lastAngles.current = { ...lastAngles.current, ...angles };
      if (!isPlaying()) refreshAngles(v => v + 1);
    });
    const offEmergency = window.studio.emergency((locked) => {
      emergencyLock.current = locked;
      setEmergency(locked);
      if (locked) { enable(false); lastAngles.current = {}; }
    });
    const offLog = window.studio.log((s) =>
      setLogs((old) => [
        ...old.slice(-119),
        new Date().toLocaleTimeString("en-GB") + "  " + s,
      ]),
    );
    return () => {
      offPort();
      offEmergency();
      offBoards();
      offCalibration();
      offAngles();
      offLog();
      sendEnabled.current = false;
      frameOutput.cancel();
    };
  }, []);

  return {
    profile, applyProfile, port, boardStatus, missingBoard, calibration, emergency, logs, sync,
    angles: !port ? noCommands : emergency ? calibration.angles : lastAngles.current,
    frameOutput, toggleSync, disableSync: () => enable(false), emergencyStop,
  };
}

const noCommands: Record<string, number> = {};
