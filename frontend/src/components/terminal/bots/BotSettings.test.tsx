import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BotDto, BotUpdateInput } from 'michi-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotSettings, type BotSettingsProps } from './BotSettings';
import { botDto, BOT_AGENT_STATUS, MICHI, RUNTIME_PROFILES, REVIEWER, SCOUT, WORKSPACES } from './botTestFixtures';
import { useRuntimeCatalog } from '../../../hooks/useRuntimeCatalog';
import type { AgentModelInfo, AgentStatus } from '../../../services/api';
import { pickModel } from '../modelPickerTestUtils';

const projects = vi.hoisted(() => ({ status: null as AgentStatus | null, connectionId: 'local' }));
const catalogState = vi.hoisted(() => ({ loading: false, models: null as AgentModelInfo[] | null }));
vi.mock('../../../state/chatStore', async (original) => ({
  ...(await original<object>()),
  useOptionalChatProjects: () => ({ agentStatus: projects.status, agentStatusConnectionId: projects.connectionId }),
}));
vi.mock('../../../hooks/useRuntimeCatalog', async () => {
  const { botCatalog } = await import('./botTestFixtures');
  return { useRuntimeCatalog: vi.fn((opts: { runtime?: string | null; provider?: string | null }) => {
    const value = botCatalog(opts.runtime, opts.provider);
    return { ...value, models: catalogState.models ?? value.models, loading: catalogState.loading, waiting: false, error: null, retry: vi.fn() };
  }) };
});
vi.mock('../../../services/api/agentRuntime', async (original) => {
  const { botCatalog } = await import('./botTestFixtures');
  return { ...(await original<object>()), fetchRuntimeCatalog: vi.fn(async (runtime: string, provider?: string) => botCatalog(runtime, provider)) };
});
vi.mock('../../../services/api/modelPicker', async () => (await import('../modelPickerTestUtils')).modelPickerApiMock());

beforeEach(() => {
  projects.status = BOT_AGENT_STATUS;
  projects.connectionId = 'local';
  catalogState.loading = false;
  catalogState.models = null;
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const openPicker = () => {
  fireEvent.click(screen.getByRole('button', { name: /^Model / }));
  return screen.getByRole('dialog', { name: 'Model settings' });
};

function settings(patch: Partial<BotSettingsProps> = {}) {
  const props: BotSettingsProps = {
    bot: botDto(),
    otherBots: [MICHI, REVIEWER, SCOUT],
    workspaces: WORKSPACES,
    onSave: vi.fn<(input: BotUpdateInput) => Promise<BotDto | void>>(async () => {}),
    onClose: vi.fn(),
    onOpenLedger: vi.fn(),
    ...patch,
  };
  return { props, ...render(<BotSettings {...props} />) };
}
const dialog = () => screen.getByRole('dialog', { name: 'Bot settings' });
const name = () => screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
const role = () => screen.getByRole('textbox', { name: 'Role' }) as HTMLTextAreaElement;
const save = () => screen.getByRole('button', { name: /^Save$|^Saving…$/ });
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const setWidth = (width: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: width }); };

afterEach(() => { setWidth(1024); });

describe('BotSettings', () => {
  it('opens the app-wide model picker without changing the stored Bot', () => {
    const { props } = settings();
    fireEvent.click(screen.getByRole('button', { name: /^Model / }));
    expect(screen.getByRole('dialog', { name: 'Model settings' })).toBeTruthy();
    expect(useRuntimeCatalog).toHaveBeenLastCalledWith(expect.objectContaining({
      connectionId: 'local', runtime: 'claude', provider: undefined, pickerOpen: true,
    }));
    expect(props.onSave).not.toHaveBeenCalled();
    expect(save().hasAttribute('disabled')).toBe(true);
  });

  it('shows the Bot’s settings in a dialog, with nothing to save yet', () => {
    settings();
    expect(within(dialog()).getByText('Builder · Settings')).toBeTruthy();
    expect(name().value).toBe('Builder');
    expect(role().value).toBe('Builds what was agreed.');
    expect((screen.getByRole('radio', { name: 'Hexagon' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: 'Color 2' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('button', { name: 'Model Claude Opus 5.5 · High' })).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Workspace' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('Michi-Remote');
    expect(save().hasAttribute('disabled')).toBe(true);
  });

  it('has no permission or memory setting, and a save leaves the stored ones as they are', async () => {
    const { props } = settings({ bot: botDto({ permissionTier: 'approve_for_me', memoryMode: 'shared', readExclusions: ['scout'] }) });
    expect(screen.queryByRole('radiogroup', { name: 'Permissions' })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Memory' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Can read' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Own memory' })).toBeNull();
    expect(within(dialog()).queryByText('Memory')).toBeNull();
    type(role(), 'Builds and tests.');
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledWith({ expectRevision: 7, role: 'Builds and tests.' }));
  });

  it('edits a draft: nothing is stored until Save, which sends what changed with the revision it started from', async () => {
    const { props } = settings();
    type(name(), ' Builder 2 ');
    fireEvent.click(screen.getByRole('radio', { name: 'Diamond' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Color 4' }));
    type(role(), 'Builds and tests.');
    openPicker();
    await pickModel('Codex', 'GPT 6.1 Sol');
    await screen.findByRole('button', { name: /^Model Codex GPT 6\.1 Sol/ });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: 'ws-notes' } });
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledTimes(1));
    expect(props.onSave).toHaveBeenCalledWith({
      expectRevision: 7,
      name: 'Builder 2',
      shape: 'diamond',
      color: 'c4',
      role: 'Builds and tests.',
      runtime: { ...RUNTIME_PROFILES[1], reasoning: 'high' },
      defaultWorkspaceId: 'ws-notes',
    });
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it.each([true, false])('refuses Save without a model until the runtime catalog arrives (marked default: %s)', async (markedDefault) => {
    catalogState.loading = true;
    catalogState.models = [];
    const { props, rerender } = settings({ bot: botDto({ runtime: { runtimeId: 'pi', providerId: null, modelId: '', reasoning: null } }) });
    type(role(), 'Plans.');
    fireEvent.click(save());
    expect(screen.getByRole('alert').textContent).toBe('Pick a model');
    const chip = screen.getByRole('button', { name: /^Model / });
    expect(document.activeElement).toBe(chip);
    expect(chip.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(chip.getAttribute('aria-describedby')!)?.textContent).toBe('Pick a model');
    expect(props.onSave).not.toHaveBeenCalled();

    catalogState.loading = false;
    catalogState.models = [
      { id: 'first', label: 'First' },
      { id: 'preferred', label: 'Preferred', isDefault: markedDefault },
    ];
    rerender(<BotSettings {...props} />);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledExactlyOnceWith({
      expectRevision: 7, role: 'Plans.',
      runtime: { runtimeId: 'pi', providerId: null, modelId: markedDefault ? 'preferred' : 'first', reasoning: null },
    }));
  });

  it('switches provider to its own default and edits reasoning only in the draft', async () => {
    const { props } = settings({ bot: botDto({
      runtime: { runtimeId: 'pi', providerId: 'openai', modelId: 'openai-default', reasoning: 'high' },
    }) });
    const picker = openPicker();
    await pickModel('Anthropic · Pi', 'Default model');
    await waitFor(() => expect(within(picker).getByRole('menuitemradio', { name: 'Default model' }).getAttribute('aria-checked')).toBe('true'));
    expect(useRuntimeCatalog).toHaveBeenLastCalledWith(expect.objectContaining({
      connectionId: 'local', runtime: 'pi', provider: 'anthropic', pickerOpen: true,
    }));
    expect(within(picker).getByRole('menuitemradio', { name: 'High' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(picker).getByRole('menuitemradio', { name: 'Low' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Model settings' })).toBeNull());
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledExactlyOnceWith({
      expectRevision: 7,
      runtime: { runtimeId: 'pi', providerId: 'anthropic', modelId: 'anthropic-default', reasoning: 'low' },
    }));
  });

  it.each([
    { levels: ['low', 'high'] as const, reasoning: 'high' },
    { levels: ['low', 'medium'] as const, reasoning: 'medium' },
  ])('keeps the current reasoning, or the nearest the selected model offers ($reasoning)', async ({ levels, reasoning }) => {
    catalogState.models = [
      { id: 'opus-5.5', label: 'Opus 5.5', supportsReasoning: true, supportedReasoningLevels: ['low', 'high'] },
      { id: 'next', label: 'Next model', supportsReasoning: true, supportedReasoningLevels: [...levels] },
    ];
    const { props } = settings();
    const picker = openPicker();
    fireEvent.click(within(picker).getByRole('menuitemradio', { name: 'Next model' }));
    await screen.findByRole('button', { name: /^Model Claude Next model/ });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledExactlyOnceWith({
      expectRevision: 7, runtime: { runtimeId: 'claude', modelId: 'next', reasoning },
    }));
  });

  it('clears reasoning when the selected model does not support it', async () => {
    const { props } = settings();
    const picker = openPicker();
    fireEvent.click(within(picker).getByRole('menuitemradio', { name: 'Haiku' }));
    await screen.findByRole('button', { name: /^Model Claude Haiku/ });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledExactlyOnceWith({
      expectRevision: 7, runtime: { runtimeId: 'claude', modelId: 'haiku', reasoning: null },
    }));
  });

  it('Cancel and Esc discard the draft', () => {
    const { props } = settings();
    type(name(), 'Other');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(2);
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('starts from the Bot again each time it opens', () => {
    const first = settings();
    type(name(), 'Other');
    first.unmount();
    settings();
    expect(name().value).toBe('Builder');
  });

  it('refuses a blank name under the field and keeps the form', () => {
    const { props } = settings();
    type(name(), '   ');
    type(role(), 'Kept');
    fireEvent.click(save());
    expect(screen.getByRole('alert').textContent).toBe('Name it first');
    expect(name().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(name());
    expect(props.onSave).not.toHaveBeenCalled();
    expect(role().value).toBe('Kept');
    // The error leaves once the name is there.
    type(name(), 'Builder 2');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('counts the name in code points: 40 CJK characters or emoji save, 41 are refused while typing', async () => {
    const { props } = settings();
    type(name(), '统'.repeat(41));
    expect(screen.getByRole('alert').textContent).toBe('40 characters at most');
    fireEvent.click(save());
    expect(props.onSave).not.toHaveBeenCalled();
    type(name(), '🤖'.repeat(40));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledWith({ expectRevision: 7, name: '🤖'.repeat(40) }));
  });

  it('refuses another Bot’s name', () => {
    const { props } = settings();
    type(name(), 'reviewer');
    fireEvent.click(save());
    expect(screen.getByRole('alert').textContent).toBe('Another Bot has this name');
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('leaves out name, shape and color for the built-in Bot', async () => {
    const { props } = settings({ bot: botDto({ id: 'michi', name: 'Michi', shape: 'michi', color: null, builtin: true }), otherBots: [REVIEWER] });
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Shape' })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Color' })).toBeNull();
    expect(dialog().querySelector('[data-companion-glyph]')).not.toBeNull();
    type(role(), 'Keeps the whole picture.');
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledWith({ expectRevision: 7, role: 'Keeps the whole picture.' }));
  });

  it('links to the Bot’s ledger', () => {
    const { props } = settings();
    fireEvent.click(screen.getByRole('button', { name: 'See Builder’s ledger ›' }));
    expect(props.onOpenLedger).toHaveBeenCalledTimes(1);
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('keeps a model that is no longer on offer until another is picked', () => {
    settings({ bot: botDto({ runtime: { runtimeId: 'pi', providerId: 'openai', modelId: 'gpt-old' } }) });
    const picker = openPicker();
    expect(within(picker).getByRole('menuitemradio', { name: 'gpt-old' }).getAttribute('aria-checked')).toBe('true');
    expect(save().hasAttribute('disabled')).toBe(true);
  });

  it('is busy while the save runs, then says Saved and follows the stored Bot', async () => {
    let finish!: (bot: BotDto) => void;
    const onSave = vi.fn(() => new Promise<BotDto>((resolve) => { finish = resolve; }));
    const { props } = settings({ onSave });
    type(role(), 'Builds and tests.');
    fireEvent.click(save());
    await waitFor(() => expect(save().getAttribute('aria-busy')).toBe('true'));
    expect(role().closest('fieldset')!.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^Model / }));
    expect(screen.queryByRole('dialog', { name: 'Model settings' })).toBeNull();
    // A second press and a dismissal wait for the save.
    fireEvent.click(save());
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
    await act(async () => { finish(botDto({ role: 'Builds and tests.', revision: 8 })); });
    expect(screen.getByRole('status').textContent).toBe('Saved');
    expect(save().hasAttribute('disabled')).toBe(true);
    // The next save goes out on the stored revision.
    onSave.mockImplementation(async () => botDto({ role: 'Builds, tests and ships.', revision: 9 }));
    type(role(), 'Builds, tests and ships.');
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(save());
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ expectRevision: 8, role: 'Builds, tests and ships.' }));
  });

  it('says why a save failed and keeps the draft', async () => {
    const onSave = vi.fn(async () => { throw new Error('Builder changed elsewhere. Reopen to edit.'); });
    const { props } = settings({ onSave });
    type(role(), 'Builds and tests.');
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Builder changed elsewhere. Reopen to edit.'));
    expect(role().value).toBe('Builds and tests.');
    expect(save().hasAttribute('disabled')).toBe(false);
    expect(props.onClose).not.toHaveBeenCalled();
    // The next edit clears the failure.
    type(role(), 'Builds, tests.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('follows a Bot that changed elsewhere while untouched, and keeps an edited draft on its old revision', async () => {
    const { props, rerender } = settings();
    rerender(<BotSettings {...props} bot={botDto({ role: 'Changed on the laptop.', revision: 8 })} />);
    expect(role().value).toBe('Changed on the laptop.');
    type(role(), 'Mine');
    rerender(<BotSettings {...props} bot={botDto({ role: 'Changed again.', revision: 9 })} />);
    expect(role().value).toBe('Mine');
    fireEvent.click(save());
    await waitFor(() => expect(props.onSave).toHaveBeenCalledWith({ expectRevision: 8, role: 'Mine' }));
  });

  it('is a full-screen drawer with Back on a phone', () => {
    setWidth(390);
    const { props } = settings();
    const drawer = screen.getByRole('dialog', { name: 'Builder · Settings' });
    expect(drawer.classList.contains('drawer-shell-panel')).toBe(true);
    expect(within(drawer).getByRole('textbox', { name: 'Name' })).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Back' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
