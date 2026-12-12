import { useId, useLayoutEffect, useRef } from "react";
import { Link2, Link2Off } from "lucide-react";
import { calibrationFields, calibrationValue, conflicts, naturalAnchor, servoName, type Profile } from "../shared/hardware";
import { groupIds, groupNames, trackOf } from "../shared/model";
import { motorDraftErrors } from "./hardwareDraft";
import { shortName, type ServoPatch, type ShaftInfo } from "./servoLayout";

interface Props {
  profile: Profile;
  applied: Profile;
  selectedId: string;
  busy: boolean;
  conflictIds?: ReadonlySet<string>;
  errors?: ReadonlyMap<string, string>;
  canSwap?: (id: string) => boolean;
  jawMode?: "linked" | "single" | "calibration";
  shaftInfo?: Record<string, ShaftInfo>;
  onSelect: (id: string) => void;
  onChange: (id: string, patch: ServoPatch) => void;
  onSwap?: (id: string) => void;
}

const channels = Array.from({ length: 16 }, (_, ch) => ch);
const jawLabels = {
  linked: "Jaw motors linked",
  single: "Jaw motors independent",
  calibration: "Jaw calibration · one motor at a time",
};

export default function MotorTable({
  profile, applied, selectedId, busy, conflictIds = new Set(conflicts(profile)),
  errors = motorDraftErrors(profile, applied, conflictIds), canSwap, jawMode = "linked", shaftInfo, onSelect, onChange, onSwap,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLTableSectionElement>(null);
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const errorPrefix = useId();
  const appliedById = new Map(applied.servos.map(servo => [servo.id, servo]));
  const JawIcon = jawMode === "linked" ? Link2 : Link2Off;

  useLayoutEffect(() => {
    const container = scroll.current;
    const row = selectedRow.current;
    if (!container || !row) return;
    const viewport = container.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    const visibleTop = viewport.top + (head.current?.offsetHeight ?? 0);
    if (bounds.top < visibleTop) container.scrollTop += bounds.top - visibleTop;
    else if (bounds.bottom > viewport.bottom) container.scrollTop += bounds.bottom - viewport.bottom;
  }, [selectedId, shaftInfo]);

  return (
    <section className="rh-motors" aria-label="Motor Map">
      <header className="rh-motors-heading">
        <h3>Motor Map</h3>
      </header>
      <div ref={scroll} className="rh-motors-scroll scroll">
        <table aria-label="Motor channels and calibration">
          <thead ref={head}>
            <tr>
              <th scope="col">Group</th>
              <th scope="col">Motor</th>
              <th scope="col">Board</th>
              <th scope="col">CH</th>
              <th scope="col">Reverse</th>
              {calibrationFields.map(([key, label]) => <th scope="col" key={key}>{label}°</th>)}
            </tr>
          </thead>
          {groupIds.map(group => {
            const servos = profile.servos.filter(servo => trackOf(servo.dof) === group);
            if (!servos.length) return null;
            const isJaw = group === "jaw";
            const pairSelected = isJaw && jawMode === "linked" && servos.some(servo => servo.id === selectedId);
            return (
              <tbody key={group}>
                {servos.map((servo, index) => {
                  const { id } = servo;
                  const name = servo.dof === "jaw_open" ? servoName(servo) : shortName(servo);
                  const selected = selectedId === id;
                  const conflicted = conflictIds.has(id);
                  const error = errors.get(id);
                  const errorId = error ? errorPrefix + "-" + id : undefined;
                  const saved = appliedById.get(id);
                  const spec = shaftInfo?.[id]?.modelType;
                  const select = () => { if (!busy && !selected) onSelect(id); };
                  const changed = saved && (servo.board !== saved.board || servo.ch !== saved.ch || servo.reverse !== saved.reverse);
                  const patch = (fields: ServoPatch) => {
                    if (busy) return;
                    select();
                    onChange(id, fields);
                  };
                  return (
                    <tr key={id} ref={selected ? selectedRow : undefined} className="motor rh-motors-row"
                      data-servo-id={id} data-board={servo.board} data-focused={selected} data-conflict={conflicted} data-route-dirty={!!changed}
                      data-linked={pairSelected && !selected ? true : undefined}
                      aria-invalid={error ? true : undefined} aria-describedby={errorId}
                      onClick={select} onFocus={select}>
                      {index === 0 && <th scope="rowgroup" rowSpan={servos.length}>
                        {isJaw ? <span className="rh-motors-jaw">
                          {groupNames[group]}
                          <span role="img" data-jaw-link={jawMode} aria-label={jawLabels[jawMode]} title={jawLabels[jawMode]}>
                            <JawIcon size={14} aria-hidden="true" />
                          </span>
                        </span> : groupNames[group]}
                      </th>}
                      <th scope="row" title={spec || undefined}>
                        <button type="button" className="rh-motors-select" aria-pressed={selected}
                          aria-describedby={errorId}>{name}</button>
                        {spec && <small className="rh-motors-note" title={spec}>{spec}</small>}
                        {error && <span id={errorId} className="rh-motors-error">{error}</span>}
                      </th>
                      <td>
                        <select aria-label={name + " Board"} title={Number.isFinite(profile.addresses[servo.board])
                          ? "0x" + profile.addresses[servo.board].toString(16).toUpperCase() : "Invalid address"} aria-invalid={conflicted || undefined}
                          aria-describedby={errorId}
                          value={servo.board} disabled={busy} onChange={e => patch({ board: +e.target.value })}>
                          <option value={0}>B0</option>
                          <option value={1}>B1</option>
                        </select>
                      </td>
                      <td>
                        <select aria-label={name + " CH"} aria-invalid={conflicted || undefined} aria-describedby={errorId}
                          value={servo.ch} disabled={busy} onChange={e => {
                            if (e.target.value === "swap") onSwap?.(id);
                            else patch({ ch: +e.target.value });
                          }}>
                          {channels.map(ch => <option key={ch} value={ch}>CH{ch}</option>)}
                          {onSwap && canSwap?.(id) && <optgroup label="Channel"><option value="swap">Swap</option></optgroup>}
                        </select>
                      </td>
                      <td>
                        <input type="checkbox" aria-label={name + " Reverse"} checked={servo.reverse}
                          aria-describedby={errorId}
                          disabled={busy} onChange={e => patch({ reverse: e.target.checked })} />
                      </td>
                      {calibrationFields.map(([key, label]) => {
                        const value = calibrationValue(servo, key);
                        const anchor = naturalAnchor(servo);
                        const alias = key === "home" && anchor !== "home" ? anchor === "min" ? "= Min" : "= Max" : "";
                        return <td key={key} className="rh-motors-angle"
                          data-anchor={key} title={alias && Number.isFinite(value) ? alias + " · " + value + "°" : undefined}
                          data-changed={saved ? calibrationValue(saved, key) !== value : false}>
                          {alias ? <span className="same-stop">{Number.isFinite(value) ? alias : "—"}</span> :
                            <input type="number" aria-label={name + " " + label + " angle"}
                              aria-describedby={errorId} min={0} max={180} step={1} placeholder="—"
                              value={Number.isFinite(value) ? value : ""} disabled={busy}
                              onChange={e => patch({ [key]: e.currentTarget.valueAsNumber })} />}
                        </td>;
                      })}
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      </div>
    </section>
  );
}
