import React, { useLayoutEffect, useRef, useState } from 'react';
import { isImeComposing } from '../../../lib/ime';
import { EditIcon } from '../icons';
import type { ChatBlockStrings } from './chatBlockLocale';
import { areShortOptions, optionView, stripParts } from './questionText';

/**
 * How options are laid out: short ones side by side, each as wide as its
 * words; days as one strip; anything longer, described or recommended one a
 * row, with its radio or box.
 */
export type OptionLayout = 'rows' | 'chips' | 'strip';

export function optionLayout(options: readonly string[]): OptionLayout {
  if (stripParts(options)) return 'strip';
  const views = options.map(optionView);
  return areShortOptions(views) && !views.some((view) => view.recommended) ? 'chips' : 'rows';
}

/** Past this many options the list folds to its first ones and a control that shows the rest. */
const FOLD = { over: 10, to: 8 };

/**
 * The options of a poll, a choice, or a form's select or multiselect, and
 * last the person's own answer, which each of them takes (the owner's
 * decision, 2026-11-20). Native radios or checkboxes underneath, so Tab and
 * the arrow keys work (ST-28). Nothing in a reply is required, so pressing a
 * picked radio again takes the pick back. What is shown is read from the
 * option (questionText.optionView); what is sent is the option as written.
 */
export function OptionList({ id, options, layout, multi, picked, onPick, own, ownOn, onOwn, onOwnFocus, ownLabel, labelledBy, describedBy, busy, onEnter, s }: {
  id: string;
  options: readonly string[];
  layout: OptionLayout;
  multi: boolean;
  picked: (i: number) => boolean;
  onPick: (i: number, on: boolean) => void;
  own: string;
  /** The person's own words are the answer, or part of it. */
  ownOn: boolean;
  onOwn: (text: string) => void;
  onOwnFocus?: () => void;
  ownLabel: string;
  labelledBy: string;
  describedBy?: string;
  busy?: boolean;
  onEnter: () => void;
  s: ChatBlockStrings;
}) {
  const [all, setAll] = useState(() => options.length <= FOLD.over || options.some((_, i) => i >= FOLD.to && picked(i)));
  const listRef = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  // The control that showed the rest is gone: the first option it showed takes its focus.
  useLayoutEffect(() => {
    if (!all || !opened.current) return;
    opened.current = false;
    listRef.current?.querySelectorAll<HTMLInputElement>('.t-cb-opt__input')[FOLD.to]?.focus();
  }, [all]);
  const days = layout === 'strip' ? stripParts(options) : null;
  const shown = all ? options : options.slice(0, FOLD.to);
  const items = shown.map((option, i) => {
    const on = picked(i);
    const optionId = `${id}-o${i}`;
    const view = optionView(option);
    const input = {
      type: multi ? 'checkbox' : 'radio', name: multi ? undefined : `${id}-pick`, className: 't-cb-opt__input', checked: on, disabled: !!busy,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => onPick(i, event.currentTarget.checked),
      onClick: multi || !on ? undefined : () => onPick(i, false),
    };
    if (layout !== 'rows') {
      return (
        <label key={i} className="t-cb-chip" data-from={days && on && !picked(i - 1) ? '' : undefined} data-to={days && on && !picked(i + 1) ? '' : undefined}>
          <input {...input} />
          {days ? <><span>{days[i][0]}</span>{' '}<small>{days[i][1]}</small></> : <span>{view.label}</span>}
        </label>
      );
    }
    const described = [view.recommended && `${optionId}-rec`, view.description && `${optionId}-desc`].filter(Boolean).join(' ') || undefined;
    return (
      <label key={i} className="t-cb-opt">
        <input {...input} aria-labelledby={optionId} aria-describedby={described} />
        <span className="t-cb-ind" data-kind={multi ? 'checkbox' : 'radio'} aria-hidden="true" />
        <span className="t-cb-opt__text">
          <span className="t-cb-opt__label">
            <span id={optionId}>{view.label}</span>
            {view.recommended && <span className="t-cb-rec" id={`${optionId}-rec`}>{s.recommended}</span>}
          </span>
          {view.description && <span className="t-cb-opt__desc" id={`${optionId}-desc`}>{view.description}</span>}
        </span>
      </label>
    );
  });
  return (
    <div ref={listRef} className="t-cb-opts" data-layout={layout}
      style={days ? { '--cb-days': String(options.length) } as React.CSSProperties : undefined}
      role={multi ? 'group' : 'radiogroup'} aria-labelledby={labelledBy} aria-describedby={describedBy}>
      {days ? <div className="t-cb-days">{items}</div> : items}
      {!all && (
        <button type="button" className={layout === 'rows' ? 't-cb-more' : 't-cb-chip t-cb-more'} aria-label={s.showMore(options.length - FOLD.to)}
          onClick={() => { opened.current = true; setAll(true); }}>
          +{options.length - FOLD.to}
        </button>
      )}
      <label className="t-cb-own" data-on={ownOn ? '' : undefined}>
        <EditIcon size="md" className="t-cb-own__mark" />
        <input type="text" className="t-cb-own__input" aria-label={ownLabel} placeholder={s.ownPlaceholder} autoComplete="off"
          value={own} readOnly={busy || undefined} onFocus={onOwnFocus} onChange={(event) => { if (!busy) onOwn(event.currentTarget.value); }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) return;
            event.preventDefault();
            onEnter();
          }} />
      </label>
    </div>
  );
}
