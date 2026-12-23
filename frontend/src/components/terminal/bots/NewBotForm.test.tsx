import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BotCreateInput } from 'michi-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewBotForm, type NewBotFormProps } from './NewBotForm';
import { BOT_AGENT_STATUS, BUILDER, MICHI, NEW_BOT_RUNTIME, REVIEWER, WORKSPACES } from './botTestFixtures';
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

function form(patch: Partial<NewBotFormProps> = {}) {
  const props: NewBotFormProps = {
    bots: [MICHI, BUILDER, REVIEWER],
    workspaces: WORKSPACES,
    currentWorkspaceId: 'ws-notes',
    onCreate: vi.fn<(input: BotCreateInput) => Promise<void>>(async () => {}),
    onClose: vi.fn(),
    ...patch,
  };
  return { props, ...render(<NewBotForm {...props} />) };
}
const name = () => screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
const role = () => screen.getByRole('textbox', { name: 'Role' }) as HTMLTextAreaElement;
const create = () => screen.getByRole('button', { name: /^Create$|^Creating…$/ });
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const checked = (label: string) => (screen.getByRole('radio', { name: label }) as HTMLInputElement).checked;

describe('NewBotForm', () => {
  it('starts as a circle in c5 on the default runtime and the workspace in view, and creates it with Trust, Michi Memory and every ledger', async () => {
    const { props } = form();
    expect(screen.getByRole('dialog', { name: 'New Bot' })).toBeTruthy();
    expect(name().value).toBe('');
    expect(checked('Circle')).toBe(true);
    expect(checked('Color 5')).toBe(true);
    expect(screen.getByRole('button', { name: /^Model Claude Opus 5.5/ })).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Workspace' }) as HTMLSelectElement).value).toBe('ws-notes');
    type(name(), ' Planner ');
    fireEvent.click(create());
    await waitFor(() => expect(props.onCreate).toHaveBeenCalledExactlyOnceWith({
      name: 'Planner', role: '', shape: 'circle', color: 'c5', runtime: NEW_BOT_RUNTIME, permissionTier: 'trust',
      memoryMode: 'shared', defaultWorkspaceId: 'ws-notes', readExclusions: [],
    }));
  });

  it('has no permission or memory setting', () => {
    form();
    expect(screen.queryByRole('radiogroup', { name: 'Permissions' })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Memory' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Can read' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Own memory' })).toBeNull();
    expect(screen.queryByText('Memory')).toBeNull();
  });

  it('has no ledger link yet', () => {
    form();
    expect(screen.queryByRole('button', { name: /ledger/ })).toBeNull();
    expect(screen.queryByText('Ledger')).toBeNull();
  });

  it('needs a name: a blank Create says so under the field and keeps the form', () => {
    const { props } = form();
    type(name(), '   ');
    type(role(), 'Plans the week.');
    fireEvent.click(screen.getByRole('radio', { name: 'Triangle' }));
    fireEvent.click(create());
    expect(screen.getByRole('alert').textContent).toBe('Name it first');
    // The field in error takes focus, which brings it into view in a scrolled form.
    expect(document.activeElement).toBe(name());
    expect(props.onCreate).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(role().value).toBe('Plans the week.');
    expect(checked('Triangle')).toBe(true);
  });

  it('counts the name in code points and refuses a name in use', async () => {
    const { props } = form();
    type(name(), '筹'.repeat(41));
    expect(screen.getByRole('alert').textContent).toBe('40 characters at most');
    type(name(), 'BUILDER');
    fireEvent.click(create());
    expect(screen.getByRole('alert').textContent).toBe('Another Bot has this name');
    expect(props.onCreate).not.toHaveBeenCalled();
    type(name(), '🧭'.repeat(40));
    fireEvent.click(create());
    await waitFor(() => expect(props.onCreate).toHaveBeenCalledTimes(1));
    expect(vi.mocked(props.onCreate).mock.calls[0][0].name).toBe('🧭'.repeat(40));
  });

  it('creates the Bot with the profile and workspace picked', async () => {
    const { props } = form();
    type(name(), 'Planner');
    type(role(), ' Plans the week. ');
    fireEvent.click(screen.getByRole('radio', { name: 'Hexagon' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Color 1' }));
    openPicker();
    await pickModel('Codex', 'GPT 6.1 Sol');
    await screen.findByRole('button', { name: /^Model Codex GPT 6\.1 Sol/ });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: 'ws-remote' } });
    fireEvent.click(create());
    await waitFor(() => expect(props.onCreate).toHaveBeenCalledExactlyOnceWith({
      name: 'Planner', role: 'Plans the week.', shape: 'hex', color: 'c1',
      runtime: { runtimeId: 'codex', providerId: 'openai', modelId: 'gpt-6.1-sol', reasoning: 'medium' }, permissionTier: 'trust',
      memoryMode: 'shared', defaultWorkspaceId: 'ws-remote', readExclusions: [],
    }));
  });

  it('starts from the local status runtime, provider and remembered model', async () => {
    projects.status = { ...BOT_AGENT_STATUS, runtime: 'codex' };
    const { props } = form();
    expect(useRuntimeCatalog).toHaveBeenLastCalledWith(expect.objectContaining({
      connectionId: 'local', runtime: 'codex', provider: 'openai', pickerOpen: false,
    }));
    type(name(), 'Planner');
    fireEvent.click(create());
    await waitFor(() => expect(props.onCreate).toHaveBeenCalledWith(expect.objectContaining({
      runtime: { runtimeId: 'codex', providerId: 'openai', modelId: 'gpt-6.1-sol', reasoning: null },
    })));
  });

  it('waits for local status when it opens before status arrives', async () => {
    projects.status = null;
    const { props, rerender } = form();
    type(name(), 'Planner');
    fireEvent.click(create());
    expect(screen.getByRole('alert').textContent).toBe('Pick a model');
    projects.status = BOT_AGENT_STATUS;
    rerender(<NewBotForm {...props} />);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    fireEvent.click(create());
    await waitFor(() => expect(props.onCreate).toHaveBeenCalledWith(expect.objectContaining({ runtime: NEW_BOT_RUNTIME })));
  });

  it('does not take the remote workspace’s status as the Bot default', () => {
    projects.connectionId = 'remote';
    const { props } = form();
    type(name(), 'Planner');
    fireEvent.click(create());
    expect(screen.getByRole('alert').textContent).toBe('Pick a model');
    expect(props.onCreate).not.toHaveBeenCalled();
    expect(useRuntimeCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ connectionId: 'local', runtime: '' }));
  });

  it('cannot create without a model on offer', () => {
    catalogState.loading = true;
    catalogState.models = [];
    projects.status = { ...BOT_AGENT_STATUS, model: undefined, modelByRuntime: {} };
    const { props } = form();
    type(name(), 'Planner');
    fireEvent.click(create());
    expect(screen.getByRole('alert').textContent).toBe('Pick a model');
    expect(props.onCreate).not.toHaveBeenCalled();
    const chip = screen.getByRole('button', { name: /^Model / });
    expect(chip.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(chip.getAttribute('aria-describedby')!)?.textContent).toBe('Pick a model');
    expect(document.activeElement).toBe(chip);
  });

  it('says why a create failed and keeps the form', async () => {
    const onCreate = vi.fn(async () => { throw new Error('Another Bot took this name.'); });
    form({ onCreate });
    type(name(), 'Planner');
    fireEvent.click(create());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Another Bot took this name.'));
    expect(name().value).toBe('Planner');
  });

  it('Cancel discards the draft', () => {
    const { props } = form();
    type(name(), 'Planner');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onCreate).not.toHaveBeenCalled();
  });
});
