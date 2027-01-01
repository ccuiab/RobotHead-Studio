import { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, ChevronsLeft, ChevronsRight, Minus, Plus } from "lucide-react";
import { clamp } from "../../core/model";
import type { Servo } from "../../core/hardware";
import { shortName } from "./servoLayout";

export interface ServoInspectorProps {
  board: number;
  ch: number;
  addresses: [number, number];
  onTargetChange: (board: number, ch: number) => void;
  mappedServos: Servo[];
  selectedServo: Servo;
  onAssignToSelected?: () => void;
  degrees: number | undefined;
  connected: boolean;
  canMove: boolean;
  busy: boolean;
  notice?: string;
  onMove: (degrees: number) => void;
}

const channels = Array.from({ length: 16 }, (_, i) => i);
const hex = (address: number) =>
  Number.isFinite(address) ? "0x" + address.toString(16).toUpperCase().padStart(2, "0") : "—";

export default function ServoInspector({
  board,
  ch,
  addresses,
  onTargetChange,
  mappedServos,
  selectedServo,
  onAssignToSelected,
  degrees,
  connected,
  canMove,
  busy,
  notice,
  onMove,
}: ServoInspectorProps) {
  const routeKey = board + ":" + ch;
  const [localAngle, setLocalAngle] = useState<number>(degrees ?? 90);
  const [inputText, setInputText] = useState<string>(degrees !== undefined ? String(degrees) : "");
  const [editing, setEditing] = useState(false);
  const latestAngle = useRef(localAngle);
  latestAngle.current = localAngle;

  const holdDelay = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const holdInterval = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const pointerHandled = useRef(false);

  function stopHold() {
    clearTimeout(holdDelay.current);
    clearInterval(holdInterval.current);
    holdDelay.current = undefined;
    holdInterval.current = undefined;
  }

  useEffect(() => stopHold, []);

  // Reset displayed angle when switching target channel or receiving an ACK while not typing.
  useEffect(() => {
    stopHold();
    if (degrees !== undefined) {
      setLocalAngle(degrees);
      if (!editing) setInputText(String(degrees));
    } else if (!editing) {
      setInputText("");
    }
  }, [routeKey, degrees, editing]);

  const disabled = busy || !canMove;
  const diffFromSelected = board !== selectedServo.board || ch !== selectedServo.ch;

  function moveTo(target: number) {
    if (disabled) return;
    const clamped = Math.round(clamp(target, 0, 180));
    latestAngle.current = clamped;
    setLocalAngle(clamped);
    setInputText(String(clamped));
    onMove(clamped);
  }

  function stepBy(delta: number) {
    moveTo(latestAngle.current + delta);
  }

  function startHold(delta: number) {
    if (disabled) return;
    stepBy(delta);
    stopHold();
    holdDelay.current = setTimeout(() => {
      holdInterval.current = setInterval(() => {
        stepBy(delta);
      }, 45);
    }, 260);
  }

  const parsedInput = inputText.trim() === "" ? NaN : Number(inputText);
  const inputValid = Number.isInteger(parsedInput) && parsedInput >= 0 && parsedInput <= 180;

  function commitInput() {
    setEditing(false);
    if (inputValid && !disabled) {
      moveTo(parsedInput);
    } else if (degrees !== undefined) {
      setInputText(String(degrees));
    }
  }

  const mappedLabel = mappedServos.length === 0
    ? "Unassigned"
    : mappedServos.length === 1
      ? shortName(mappedServos[0]) + " (" + mappedServos[0].id + ")"
      : "Conflict: " + mappedServos.map(s => s.id).join(" / ");

  return (
    <aside className="servo-inspector rh-calibration" aria-label="Direct motor control" aria-busy={busy}>
      <header className="rh-calibration-heading">
        <div className="rh-direct-id" role="group" aria-label="Target motor ID">
          <h3>Motor Test</h3>
          <select
            aria-label="Target Board"
            value={board}
            disabled={busy}
            data-board={board}
            onChange={e => onTargetChange(+e.target.value, ch)}
          >
            <option value={0}>B0 ({hex(addresses[0])})</option>
            <option value={1}>B1 ({hex(addresses[1])})</option>
          </select>
          <select
            aria-label="Target Channel"
            value={ch}
            disabled={busy}
            onChange={e => onTargetChange(board, +e.target.value)}
          >
            {channels.map(c => (
              <option key={c} value={c}>CH{c}</option>
            ))}
          </select>
        </div>

        <span
          className="rh-direct-mapped"
          data-conflict={mappedServos.length > 1 || undefined}
          data-empty={mappedServos.length === 0 || undefined}
          title="Mapped motor in right table"
        >
          {mappedLabel}
        </span>

        <div className="rh-calibration-modes">
          {diffFromSelected && onAssignToSelected && (
            <button
              type="button"
              className="rh-assign-btn"
              disabled={busy}
              title={`Assign B${board} CH${ch} to ${shortName(selectedServo)}`}
              onClick={onAssignToSelected}
            >
              <ArrowRightLeft size={13} aria-hidden="true" />
              Assign → {shortName(selectedServo)}
            </button>
          )}
        </div>
      </header>

      <div className="rh-position" role="group" aria-label="Motor angle control">
        <strong>Angle</strong>
        <button
          type="button"
          data-step="-10"
          disabled={disabled || (degrees !== undefined && localAngle <= 0)}
          aria-label="Decrease angle by 10 degrees"
          title="-10°"
          onClick={() => stepBy(-10)}
        >
          <ChevronsLeft size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          data-step="-1"
          disabled={disabled || (degrees !== undefined && localAngle <= 0)}
          aria-label="Decrease angle"
          title="Hold to rotate continuously (-1°)"
          onPointerDown={e => {
            if (e.button === 0) {
              pointerHandled.current = true;
              startHold(-1);
            }
          }}
          onPointerUp={stopHold}
          onPointerLeave={stopHold}
          onPointerCancel={stopHold}
          onClick={() => {
            if (pointerHandled.current) {
              pointerHandled.current = false;
              return;
            }
            stepBy(-1);
          }}
          onKeyDown={e => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              stepBy(-1);
            }
          }}
        >
          <Minus size={15} aria-hidden="true" />
        </button>

        <input
          type="range"
          aria-label="Motor angle slider"
          min={0}
          max={180}
          step={1}
          disabled={disabled}
          value={localAngle}
          data-known={degrees !== undefined}
          aria-valuetext={degrees === undefined ? "Unknown" : localAngle + "°"}
          onChange={e => moveTo(e.currentTarget.valueAsNumber)}
        />

        <button
          type="button"
          data-step="1"
          disabled={disabled || (degrees !== undefined && localAngle >= 180)}
          aria-label="Increase angle"
          title="Hold to rotate continuously (+1°)"
          onPointerDown={e => {
            if (e.button === 0) {
              pointerHandled.current = true;
              startHold(1);
            }
          }}
          onPointerUp={stopHold}
          onPointerLeave={stopHold}
          onPointerCancel={stopHold}
          onClick={() => {
            if (pointerHandled.current) {
              pointerHandled.current = false;
              return;
            }
            stepBy(1);
          }}
          onKeyDown={e => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              stepBy(1);
            }
          }}
        >
          <Plus size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          data-step="10"
          disabled={disabled || (degrees !== undefined && localAngle >= 180)}
          aria-label="Increase angle by 10 degrees"
          title="+10°"
          onClick={() => stepBy(10)}
        >
          <ChevronsRight size={15} aria-hidden="true" />
        </button>

        <div className="rh-direct-angle">
          <label>
            <input
              type="number"
              aria-label="Target angle"
              min={0}
              max={180}
              step={1}
              placeholder={connected ? "0–180" : "—"}
              disabled={disabled}
              value={inputText}
              onFocus={e => {
                setEditing(true);
                e.currentTarget.select();
              }}
              onBlur={commitInput}
              onKeyDown={e => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitInput();
                } else if (e.key === "Escape") {
                  setEditing(false);
                  setInputText(degrees !== undefined ? String(degrees) : "");
                  e.currentTarget.blur();
                }
              }}
              onChange={e => setInputText(e.currentTarget.value)}
            />
            °
          </label>
          <button
            type="button"
            disabled={disabled || !inputValid}
            onClick={() => moveTo(parsedInput)}
            title="Move motor to angle"
          >
            Go
          </button>
        </div>
      </div>

      {notice && (
        <div className="rh-direct-status" role="status">
          <span className="rh-calibration-notice">{notice}</span>
        </div>
      )}
    </aside>
  );
}
