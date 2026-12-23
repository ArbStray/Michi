import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentProviderInfo } from 'michi-shared';
import type { AgentCapabilities } from '../../../services/api/agentRuntime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeFieldCatalog } from '../agents/AgentRuntimeProfileFields';
import { catalogKey } from '../agents/AgentRuntimeProfileFields';
import { createScheduledJob } from '../../../services/api/scheduledJobs';
import { pickModel } from '../modelPickerTestUtils';
import { ScheduledJobEditor, formValueFromJob, type JobFormValue } from './ScheduledJobEditor';

const state = vi.hoisted(() => ({ catalog: null as RuntimeFieldCatalog | null }));
vi.mock('../agents/useRuntimeFieldCatalog', () => ({ useRuntimeFieldCatalog: () => state.catalog }));
vi.mock('../../../services/api/agentRuntime', async (original) => ({ ...(await original<object>()),
  fetchRuntimeCatalog: vi.fn(async () => ({ models: [{ id: 'sonnet', label: 'Sonnet' }], providers: [], capabilities: { models: true } })) }));
vi.mock('../../../services/api/scheduledJobs', () => ({
  previewScheduledJobSchedule: vi.fn(() => new Promise(() => {})),
  createScheduledJob: vi.fn(),
  updateScheduledJob: vi.fn(),
}));

const provider = (id: string, label: string): AgentProviderInfo => ({ id, label, keyLabel: label, envVars: [], defaultModel: '', supportsReasoning: false });
const RUNTIMES = [{ id: 'claude', label: 'Claude Code', available: true }, { id: 'pi', label: 'Pi', available: true }];
const catalog = (): RuntimeFieldCatalog => ({
  // The machine's Settings: what Default from Settings runs on, and where Custom starts.
  status: { runtime: 'claude', label: 'Claude Code', model: 'sonnet', reasoning: 'high', capabilities: { models: true }, availableRuntimes: RUNTIMES } as unknown as RuntimeFieldCatalog['status'],
  runtimes: RUNTIMES,
  providersFor: { pi: [provider('anthropic', 'Anthropic'), provider('openai', 'OpenAI')] },
  modelsFor: { [catalogKey('pi', 'anthropic')]: [{ id: 'opus', label: 'Opus' }] } as RuntimeFieldCatalog['modelsFor'],
  capabilitiesFor: { pi: { models: true, providerModels: true } as AgentCapabilities },
  request: vi.fn(),
});

function editor(patch: Partial<JobFormValue>) {
  const initial = { ...formValueFromJob(null, { workspaceId: 'ws' }), name: 'Digest', prompt: 'Summarize', ...patch };
  render(<ScheduledJobEditor job={null} initial={initial} projects={[]} defaultWorkspaceId="ws" onClose={vi.fn()} onSaved={vi.fn()} />);
}
const agent = () => document.getElementById('sched-runtime') as HTMLSelectElement;
const runsOn = () => screen.queryByRole('button', { name: /^Runs on/ });
/** The job's own runtime is the chip New chats uses, which opens the composer's model picker. */
const openPicker = () => {
  // Reduced motion confirms menu picks without the blink delay.
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  fireEvent.click(runsOn()!);
  return screen.getByRole('dialog', { name: 'Model settings' });
};
/** What Create job sends for the agent. */
const savedAgent = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
  await waitFor(() => expect(createScheduledJob).toHaveBeenCalled());
  const { runtimeId, providerId, modelId, reasoning } = vi.mocked(createScheduledJob).mock.calls.at(-1)![0];
  return { runtimeId, providerId, modelId, reasoning };
};

beforeEach(() => { state.catalog = catalog(); vi.mocked(createScheduledJob).mockReset().mockResolvedValue({} as never); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Scheduled job agent fields', () => {
  it('runs a new job on Default from Settings: no runtime of its own', async () => {
    editor({});
    expect(agent().value).toBe('default');
    expect(Array.from(agent().options).map((option) => option.textContent)).toEqual(['Default from Settings', 'Custom']);
    expect(runsOn()).toBeNull();
    expect(await savedAgent()).toEqual({ runtimeId: null, providerId: null, modelId: null, reasoning: null });
  });

  it('starts Custom from what Settings runs on that machine, in the New chats chip', async () => {
    editor({});
    fireEvent.change(agent(), { target: { value: 'custom' } });
    expect(runsOn()!.textContent).toContain('Claude');
    expect(screen.queryByRole('combobox', { name: /Model|Reasoning|Provider/ })).toBeNull();
    expect(await savedAgent()).toEqual({ runtimeId: 'claude', providerId: null, modelId: 'sonnet', reasoning: 'high' });
  });

  it('goes back to Default from Settings with nothing of its own', async () => {
    editor({ runtimeId: 'pi', providerId: 'anthropic', modelId: 'opus', reasoning: 'high' });
    expect(agent().value).toBe('custom');
    fireEvent.change(agent(), { target: { value: 'default' } });
    expect(runsOn()).toBeNull();
    expect(await savedAgent()).toEqual({ runtimeId: null, providerId: null, modelId: null, reasoning: null });
  });

  it('shows a saved provider the runtime no longer lists, rather than Runtime default', () => {
    editor({ runtimeId: 'pi', providerId: 'retired' });
    expect(within(openPicker()).getByRole('button', { name: 'retired · Pi' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the saved agent while the runtime list is unavailable', () => {
    state.catalog = null;
    editor({ runtimeId: 'claude' });
    expect(agent().value).toBe('custom');
    expect(runsOn()!.textContent).toContain('Claude');
  });

  it('drops the old agent\'s provider and reasoning when a model of another agent is picked', async () => {
    editor({ runtimeId: 'pi', providerId: 'anthropic', modelId: 'opus', reasoning: 'high' });
    openPicker();
    await pickModel('Claude Code', 'Sonnet');
    await waitFor(() => expect(runsOn()!.textContent).toContain('Sonnet'));
    expect(await savedAgent()).toEqual({ runtimeId: 'claude', providerId: null, modelId: 'sonnet', reasoning: null });
  });

  it('keeps a model picked in the picker', async () => {
    editor({ runtimeId: 'pi', providerId: 'anthropic' });
    const picker = openPicker();
    fireEvent.click(within(picker).getByRole('menuitemradio', { name: 'Opus' }));
    await waitFor(() => expect(runsOn()!.textContent).toContain('Opus'));
    expect(await savedAgent()).toEqual({ runtimeId: 'pi', providerId: 'anthropic', modelId: 'opus', reasoning: null });
  });
});

describe('Scheduled job notifications', () => {
  it('is a box the form saves: ticking it saves nothing until Create job', async () => {
    editor({ notify: true });
    // A switch reads as already applied; this choice waits for the form.
    expect(screen.queryByRole('switch')).toBeNull();
    const notify = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Notify me when a run finishes' });
    expect(notify.checked).toBe(true);
    fireEvent.click(screen.getByText('Notify me when a run finishes'));
    expect(notify.checked).toBe(false);
    expect(createScheduledJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createScheduledJob).toHaveBeenCalledWith(expect.objectContaining({ notify: false })));
  });
});
