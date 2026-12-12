import { useLayoutEffect, useRef } from "react";
import { calibrationFields, calibrationValue, conflicts, naturalAnchor, servoName, type Profile } from "../shared/hardware";
import { groupIds, groupNames, trackOf } from "../shared/model";
import { shortName, type ServoPatch, type ShaftInfo } from "./servoLayout";

interface Props {
  profile: Profile;
  applied: Profile;
  selectedId: string;
  busy: boolean;
  shaftInfo?: Record<string, ShaftInfo>;
  onSelect: (id: string) => void;
  onChange: (id: string, patch: ServoPatch) => void;
}

const channels = Array.from({ length: 16 }, (_, ch) => ch);

export default function MotorTable({ profile, applied, selectedId, busy, shaftInfo, onSelect, onChange }: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLTableSectionElement>(null);
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const conflictIds = new Set(conflicts(profile));
  const appliedById = new Map(applied.servos.map(servo => [servo.id, servo]));

  useLayoutEffect(() => {
    const container = scroll.current;
    const row = selectedRow.current;
    if (!container || !row) return;
    const viewport = container.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    const visibleTop = viewport.top + (head.current?.offsetHeight ?? 0);
    if (bounds.top < visibleTop) container.scrollTop += bounds.top - visibleTop;
    else if (bounds.bottom > viewport.bottom) container.scrollTop += bounds.bottom - viewport.bottom;
  }, [selectedId]);

  return (
    <section className="rh-motors" aria-label="电机映射">
      <header className="rh-motors-heading">
        <h3>电机映射</h3>
        <small>{profile.servos.length} 路实体电机</small>
      </header>
      <div ref={scroll} className="rh-motors-scroll scroll">
        <table aria-label="实体电机通道及校准角度">
          <thead ref={head}>
            <tr>
              <th scope="col">部位</th>
              <th scope="col">实体电机</th>
              <th scope="col">驱动板</th>
              <th scope="col">通道</th>
              <th scope="col">反向</th>
              {calibrationFields.map(([key, label]) => <th scope="col" key={key}>{label}°</th>)}
            </tr>
          </thead>
          {groupIds.map(group => {
            const servos = profile.servos.filter(servo => trackOf(servo.dof) === group);
            if (!servos.length) return null;
            return (
              <tbody key={group}>
                {servos.map((servo, index) => {
                  const { id } = servo;
                  const name = servo.dof === "jaw_open" ? servoName(servo) : shortName(servo);
                  const selected = selectedId === id;
                  const conflicted = conflictIds.has(id);
                  const saved = appliedById.get(id);
                  const spec = [shaftInfo?.[id]?.modelType, shaftInfo?.[id]?.cadAxis].filter(Boolean).join(" · ");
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
                      onClick={select} onFocus={select}>
                      {index === 0 && <th scope="rowgroup" rowSpan={servos.length}>{groupNames[group]}</th>}
                      <th scope="row" title={spec || undefined}>
                        <button type="button" className="rh-motors-select" aria-pressed={selected}>{name}</button>
                        {(conflicted || spec) && <small className="rh-motors-note" title={spec || undefined}>
                          {conflicted ? "通道冲突" : spec}
                        </small>}
                      </th>
                      <td>
                        <select aria-label={name + " 驱动板"} title={Number.isFinite(profile.addresses[servo.board])
                          ? "0x" + profile.addresses[servo.board].toString(16).toUpperCase() : "地址无效"} aria-invalid={conflicted || undefined}
                          value={servo.board} disabled={busy} onChange={e => patch({ board: +e.target.value })}>
                          <option value={0}>B0</option>
                          <option value={1}>B1</option>
                        </select>
                      </td>
                      <td>
                        <select aria-label={name + " 通道"} aria-invalid={conflicted || undefined}
                          value={servo.ch} disabled={busy} onChange={e => patch({ ch: +e.target.value })}>
                          {channels.map(ch => <option key={ch} value={ch}>CH{ch}</option>)}
                        </select>
                      </td>
                      <td>
                        <input type="checkbox" aria-label={name + " 反向"} checked={servo.reverse}
                          disabled={busy} onChange={e => patch({ reverse: e.target.checked })} />
                      </td>
                      {calibrationFields.map(([key]) => {
                        const value = calibrationValue(servo, key);
                        const anchor = naturalAnchor(servo);
                        const alias = key === "home" && anchor !== "home" ? anchor === "min" ? "同最小" : "同最大" : "";
                        return <td key={key} className="rh-motors-angle"
                          data-anchor={key} title={alias && Number.isFinite(value) ? alias + " · " + value + "°" : undefined}
                          data-changed={saved ? calibrationValue(saved, key) !== value : false}>
                          {Number.isFinite(value) ? alias ? <span className="same-stop">{alias}</span> : value : "—"}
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
