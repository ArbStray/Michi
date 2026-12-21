import React from 'react';
import type { BotCreateInput } from 'michi-shared';
import { BotAvatar } from './BotAvatar';
import {
  createInputFromDraft, liveErrors, newBotDraft, validateBotDraft,
  type BotDraft, type BotDraftErrors, type BotReadable, type BotWorkspaceOption,
} from './botDraft';
import { BotFormFields } from './BotFormFields';
import { BotFormShell, useBotSubmit } from './BotFormShell';
import { useBotRuntime } from './useBotRuntime';

export interface NewBotFormProps {
  /** Every Bot there is: the new name must differ from theirs. */
  bots: readonly BotReadable[];
  workspaces: readonly BotWorkspaceOption[];
  /** The workspace in view: the new Bot's default. */
  currentWorkspaceId: string | null;
  /** Creates the Bot. Rejects with an Error whose message says why it was not created. */
  onCreate: (input: BotCreateInput) => Promise<void> | void;
  /** Cancel, Esc, Back or a press outside: the draft is dropped. */
  onClose: () => void;
}

/**
 * New Bot (UI11): the settings form without the ledger link, starting from a
 * circle in c5, the default runtime and the workspace in view. Create needs a
 * name; a blank one keeps the form and says so under the field.
 */
export function NewBotForm({ bots, workspaces, currentWorkspaceId, onCreate, onClose }: NewBotFormProps) {
  const { defaultRuntime } = useBotRuntime();
  const [draft, setDraft] = React.useState<BotDraft>(() => newBotDraft(defaultRuntime, workspaces, currentWorkspaceId));
  const [submitted, setSubmitted] = React.useState<BotDraftErrors | null>(null);
  const [refusals, setRefusals] = React.useState(0);
  const { state, submit, touch } = useBotSubmit(onCreate, 'Couldn’t create the Bot.');

  const check = (next: BotDraft) => validateBotDraft(next, { takenNames: bots.map((bot) => bot.name) });
  const errors = submitted ?? liveErrors(check(draft), draft);

  const change = (patch: Partial<BotDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    // After a refused Create the errors follow the typing until none is left.
    if (submitted) {
      const found = check(next);
      setSubmitted(Object.keys(found).length > 0 ? found : null);
    }
    touch();
  };

  const create = () => {
    const found = check(draft);
    if (Object.keys(found).length > 0) {
      setSubmitted(found);
      setRefusals((count) => count + 1);
      return;
    }
    setSubmitted(null);
    const input = createInputFromDraft(draft);
    if (input) void submit(input);
  };

  return (
    <BotFormShell title="New Bot" label="New Bot" state={state} submitLabel="Create" busyLabel="Creating…" doneLabel="Created"
      onSubmit={create} onClose={onClose} avatar={<BotAvatar shape={draft.shape} color={draft.color} size="sm" />}>
      <BotFormFields draft={draft} onChange={change} errors={errors} workspaces={workspaces}
        disabled={state.status === 'saving'} refusals={refusals} />
    </BotFormShell>
  );
}
