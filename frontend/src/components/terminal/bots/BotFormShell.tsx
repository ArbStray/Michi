import React from 'react';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { Button } from '../../ui/controls';
import { DrawerShell } from '../../ui/DrawerShell';
import { ModalShell } from '../../ui/ModalShell';
import './botForm.css';

type BotSubmitState = { status: 'idle' } | { status: 'saving' } | { status: 'saved' } | { status: 'error'; message: string };

/**
 * Runs a form's Save or Create: `send` resolves when the Bot is stored and
 * rejects with an Error whose message says, in plain words, why it was not
 * (a name taken meanwhile, a Bot changed elsewhere). The form stays as typed
 * after a failure.
 */
export function useBotSubmit<T, R>(send: (input: T) => Promise<R> | R, failed: string) {
  const [state, setState] = React.useState<BotSubmitState>({ status: 'idle' });
  const mounted = React.useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const sendRef = React.useRef(send);
  sendRef.current = send;
  const submit = React.useCallback(async (input: T): Promise<{ ok: true; value: R } | { ok: false }> => {
    setState({ status: 'saving' });
    try {
      const value = await sendRef.current(input);
      if (mounted.current) setState({ status: 'saved' });
      return { ok: true, value };
    } catch (reason) {
      if (mounted.current) setState({ status: 'error', message: reason instanceof Error && reason.message ? reason.message : failed });
      return { ok: false };
    }
  }, [failed]);
  /** A new edit clears the done word and a shown failure. */
  const touch = React.useCallback(() => setState((current) => (current.status === 'saving' ? current : { status: 'idle' })), []);
  return { state, submit, touch };
}

/**
 * The frame of a Bot form: a centered modal in a window, a full-screen drawer
 * with Back on a phone. Cancel, Esc, Back and a press outside discard the
 * draft; while a save runs the form cannot be dismissed.
 */
export function BotFormShell({ title, label, avatar, state, submitLabel, busyLabel, doneLabel, canSubmit = true, onSubmit, onClose, aside, children }: {
  title: string;
  /** The dialog's accessible name ("Bot settings", "New Bot"). */
  label: string;
  /** The Bot's mark before the title, following the draft. */
  avatar?: React.ReactNode;
  state: BotSubmitState;
  submitLabel: string;
  busyLabel: string;
  /** Shown once it is stored: "Saved", "Created". */
  doneLabel: string;
  canSubmit?: boolean;
  onSubmit: () => void;
  onClose: () => void;
  /** A quieter action at the footer's start (Archive), shown while no status line is. */
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  const phone = usePhoneLayout();
  const saving = state.status === 'saving';
  const close = () => { if (!saving) onClose(); };
  const form = (
    <form className="bot-form" noValidate onSubmit={(event) => { event.preventDefault(); if (!saving) onSubmit(); }}>
      <div className="bot-form__scroll term-scrollbar">{children}</div>
      <footer className="bot-form__footer">
        {state.status === 'error' ? <p className="bot-form__status" data-state="failed" role="alert">{state.message}</p>
          : state.status === 'saved' ? <p className="bot-form__status" role="status">{doneLabel}</p>
          : aside ?? <span />}
        <div className="bot-form__actions">
          <Button variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={!canSubmit} busy={saving} busyLabel={busyLabel}>{submitLabel}</Button>
        </div>
      </footer>
    </form>
  );
  if (phone) {
    return <DrawerShell open onClose={close} title={title} aria-label={label}>{form}</DrawerShell>;
  }
  return (
    <ModalShell open onClose={close} title={title} titleGlyph={avatar} aria-label={label} width={520} maxHeight="min(88vh, 760px)" dismissible={!saving} layer="window">
      {form}
    </ModalShell>
  );
}
