import React from 'react';
import './Menu.css';

/** The keys to press, each in its own cap, and the verb for what they do. */
export type KeyHint = [keys: string[], verb: string];

/**
 * The row of key hints that ends a keyboard-driven list: the command palette,
 * the New pane chooser and the New workspace dialog. Boxed key caps, each
 * group followed by its verb. The phone layout has no keys to press, so
 * Menu.css hides the row there; the caller places it (padding, margin, rule).
 */
export function KeyHints({ hints, className, ...rest }: { hints: readonly KeyHint[] } & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>) {
  return (
    <div {...rest} className={className ? `ui-key-hints ${className}` : 'ui-key-hints'}>
      {hints.map(([keys, verb]) => (
        <span key={verb}>
          {keys.map((key) => <kbd key={key}>{key}</kbd>)}
          {verb}
        </span>
      ))}
    </div>
  );
}
