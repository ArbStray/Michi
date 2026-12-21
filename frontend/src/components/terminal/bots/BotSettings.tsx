import React from 'react';
import type { BotDto, BotUpdateInput } from 'michi-shared';
import { Button } from '../../ui/controls';
import { BotAvatar } from './BotAvatar';
import {
  draftFromBot, liveErrors, updateInputFromDraft, validateBotDraft, workspaceOptionsFor,
  type BotDraft, type BotDraftErrors, type BotReadable, type BotWorkspaceOption,
} from './botDraft';
import { BotFormFields } from './BotFormFields';
import { BotFormShell, useBotSubmit } from './BotFormShell';

export interface BotSettingsProps {
  bot: BotDto;
  /** The other Bots: a name must differ from theirs. */
  otherBots: readonly BotReadable[];
  workspaces: readonly BotWorkspaceOption[];
  /**
   * Stores the changed fields, with the revision the draft started from.
   * May resolve with the stored Bot, which the form then edits on. Rejects
   * with an Error whose message says why it did not save.
   */
  onSave: (input: BotUpdateInput) => Promise<BotDto | void> | BotDto | void;
  /** Cancel, Esc, Back or a press outside: the draft is dropped. */
  onClose: () => void;
  onOpenLedger: () => void;
  /** Archives the Bot after the user confirms; absent for the built-in Michi. Rejects with an Error that says why. */
  onArchive?: () => Promise<void>;
}

/**
 * Bot settings (UI10): the only place a Bot's model changes (D1). Mounted
 * while open; it edits a draft that Save commits and closing discards. A Bot that changes elsewhere while the draft
 * is untouched is shown as it now is; an edited draft keeps the revision it
 * started from, so its Save is refused instead of overwriting the change.
 */
export function BotSettings({ bot, otherBots, workspaces, onSave, onClose, onOpenLedger, onArchive }: BotSettingsProps) {
  const [base, setBase] = React.useState(bot);
  const [draft, setDraft] = React.useState<BotDraft>(() => draftFromBot(bot));
  const [submitted, setSubmitted] = React.useState<BotDraftErrors | null>(null);
  const [refusals, setRefusals] = React.useState(0);
  const { state, submit, touch } = useBotSubmit(onSave, 'Couldn’t save.');
  const archive = useBotSubmit(() => onArchive?.(), 'Couldn’t archive.');

  const workspaceOptions = React.useMemo(() => workspaceOptionsFor(workspaces, base.defaultWorkspaceId), [workspaces, base.defaultWorkspaceId]);
  const input = updateInputFromDraft(base, draft);

  // The Bot as stored moved on (this form's own save, or a change elsewhere):
  // an untouched draft follows it.
  if (bot !== base && (bot.id !== base.id || bot.revision > base.revision) && input === null) {
    setBase(bot);
    setDraft(draftFromBot(bot));
  }

  const check = (next: BotDraft) => validateBotDraft(next, {
    takenNames: otherBots.map((other) => other.name), builtin: base.builtin,
  });
  const errors = submitted ?? liveErrors(check(draft), draft);

  const change = (patch: Partial<BotDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    // After a refused Save the errors follow the typing until none is left.
    if (submitted) {
      const found = check(next);
      setSubmitted(Object.keys(found).length > 0 ? found : null);
    }
    touch();
  };

  const save = async () => {
    const found = check(draft);
    if (Object.keys(found).length > 0) {
      setSubmitted(found);
      setRefusals((count) => count + 1);
      return;
    }
    setSubmitted(null);
    if (!input) return;
    const result = await submit(input);
    if (!result.ok) return;
    if (result.value) {
      setBase(result.value);
      setDraft(draftFromBot(result.value));
    } else {
      // Until the stored Bot arrives with its new revision, what was sent is the base.
      const { expectRevision: _sent, ...fields } = input;
      setBase((current) => ({ ...current, ...fields }));
    }
  };

  const shown = base.builtin ? base.shape : draft.shape;
  return (
    <BotFormShell title={`${base.name} · Settings`} label="Bot settings" state={archive.state.status === 'error' ? archive.state : state}
      submitLabel="Save" busyLabel="Saving…" doneLabel="Saved"
      canSubmit={input !== null} onSubmit={() => { void save(); }} onClose={onClose}
      aside={onArchive && !base.builtin ? (
        <Button variant="ghost" size="sm" disabled={state.status === 'saving'} busy={archive.state.status === 'saving'} busyLabel="Archiving…"
          onClick={() => { void archive.submit(undefined); }}>Archive</Button>
      ) : undefined}
      avatar={<BotAvatar shape={shown} color={base.builtin ? base.color : draft.color} size="sm" />}>
      <BotFormFields draft={draft} onChange={change} errors={errors} builtin={base.builtin} workspaces={workspaceOptions}
        ledger={{ name: base.name, onOpen: onOpenLedger }} disabled={state.status === 'saving'} refusals={refusals} />
    </BotFormShell>
  );
}
