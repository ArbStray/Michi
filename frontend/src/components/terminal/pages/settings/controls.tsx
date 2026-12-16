import React from 'react';
import '../Settings.css';

export interface RadioOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  /** Drawn between the radio and its words. */
  figure?: React.ReactNode;
  /** Cannot run here: the row stays in place, greyed, and its description says why. */
  unavailable?: boolean;
  /** Cannot be picked; a row that is the value stays checked. */
  disabled?: boolean;
  /** Shown under the row while it is the value: what only this choice asks for. */
  detail?: React.ReactNode;
}

const option = <T extends string>(item: T | RadioOption<T>): RadioOption<T> => typeof item === 'string' ? { value: item, label: item } : item;

/** Native inputs supply Tab, Space and arrow-key behavior; labels keep the full row clickable. */
export function Radio<T extends string>({
  opts,
  value,
  busy,
  onChange,
  label,
  labelledBy,
  className,
}: {
  opts: ReadonlyArray<T | RadioOption<T>>;
  value: T;
  busy?: T;
  onChange: (v: T) => void;
  label?: string;
  /** The id of a visible name, in place of `label`. */
  labelledBy?: string;
  className?: string;
}) {
  const name = React.useId();
  return (
    <div role="radiogroup" aria-label={labelledBy ? undefined : label} aria-labelledby={labelledBy} className={className ? `settings-radio ${className}` : 'settings-radio'}
      aria-disabled={busy !== undefined || undefined}>
      {opts.map((item, i) => {
        const o = option(item);
        const sel = o.value === value;
        return (
          <React.Fragment key={o.value}>
            <label aria-busy={busy === o.value || undefined} data-unavailable={o.unavailable ? '' : undefined}
              className={`settings-radio__option t-row-hover${sel ? ' is-active' : ''}`}>
              <input type="radio" aria-label={o.label} name={name} value={o.value} checked={sel} disabled={busy !== undefined || o.disabled} onChange={() => onChange(o.value)}
                className="settings-radio__input"
                aria-describedby={o.description ? `${name}-${i}-description` : undefined} />
              {o.figure}
              <span>
                <span className="settings-radio__label">{o.label}</span>
                {o.description && <span id={`${name}-${i}-description`} className="settings-radio__description">{o.description}</span>}
              </span>
            </label>
            {sel && o.detail && <div className="settings-radio__detail">{o.detail}</div>}
          </React.Fragment>
        );
      })}
    </div>
  );
}
