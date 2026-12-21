import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyModelPickerPreferences, modelPickerKey, type ModelPickerPreferences } from 'michi-shared';
import { ComposerModelPicker, type ComposerModelPickerProps } from './ComposerModelPicker';
import { fetchModelPickerData, saveModelPickerPreferences } from '../../services/api/modelPicker';
import { backTarget } from '../../lib/backStack';

vi.mock('../../services/api/modelPicker', () => ({ fetchModelPickerData: vi.fn(), saveModelPickerPreferences: vi.fn() }));
vi.mock('./useModelPickerCatalogs', () => ({ useModelPickerCatalogs: (p: ComposerModelPickerProps) => ({
  scope: { base: '/api', key: 'local' }, ownerScope: 'local', groups: [{ id: 'codex', runtime: p.resolvedBinding.runtime,
    provider: p.resolvedBinding.provider, label: 'Codex', models: p.providerModels,
    capabilities: p.catalogCapabilities ?? p.agentStatus?.capabilities ?? null,
    providerInfo: p.providers?.[0], loading: p.modelsLoading, error: p.modelsError, waiting: p.modelsWaiting, retry: p.onRetryModels }],
}) }));
const caps = { modes: true, permissions: true, models: true, providerModels: false, reasoning: true,
  supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'] as const,
  apiKeys: false, nativeResume: false, warmSessions: true, saveContext: true, spawnBranches: true };
const props = (): ComposerModelPickerProps => ({
  anchor: { x: 100, y: 650, anchorBottom: 610 },
  agentStatus: { runtime: 'codex', label: 'Codex', model: 'fast', reasoning: 'medium', hasRequiredKey: true,
    availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }], capabilities: { ...caps, supportedReasoningLevels: [...caps.supportedReasoningLevels] } },
  resolvedBinding: { runtime: 'codex', model: 'fast', reasoning: 'medium', provider: undefined, source: 'global' },
  catalogCapabilities: null, providerModels: [{ id: 'fast', label: 'Fast' }, { id: 'deep', label: 'Deep' }],
  modelsLoading: false, modelsError: null, onSwitchRuntime: vi.fn(), onSaveModel: vi.fn(),
  onSaveReasoning: vi.fn(), onRetryModels: vi.fn(), onClose: vi.fn(),
});
const model = (name: string) => screen.getAllByRole('menuitemradio', { name }).at(-1)!;
const search = () => screen.getByRole('searchbox', { name: 'Search models' });
const id = (model: string) => ({ runtime: 'codex', model });
class TestPointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerType = init.pointerType ?? ''; }
}
let preferences: ModelPickerPreferences;
beforeEach(() => {
  preferences = emptyModelPickerPreferences();
  vi.stubGlobal('innerWidth', 1024);
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  vi.mocked(fetchModelPickerData).mockImplementation(async () => ({ preferences, usage: [] }));
  vi.mocked(saveModelPickerPreferences).mockImplementation(async (_base, patch) => {
    preferences = { ...preferences, ...patch, efforts: patch.effort
      ? { ...preferences.efforts, [modelPickerKey(patch.effort.model)]: patch.effort.level } : preferences.efforts };
    return preferences;
  });
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('ComposerModelPicker commit rules', () => {
  it('selects a row immediately and keeps the menu until an effort is chosen', async () => {
    const p = props(); render(<ComposerModelPicker {...p} />);
    fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('deep'));
    expect(p.onClose).not.toHaveBeenCalled();
    expect(model('Deep').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    await waitFor(() => expect(p.onClose).toHaveBeenCalledOnce());
    expect(p.onSaveModel).toHaveBeenCalledTimes(1);
    expect(p.onSaveReasoning).toHaveBeenLastCalledWith('high');
  });
  it('picking the chat\'s own model over a queued change keeps its running effort (05A)', async () => {
    const p = { ...props(), resolvedBinding: { runtime: 'codex', model: 'deep', reasoning: 'high', provider: undefined, source: 'node' } as const,
      savedBinding: { runtime: 'codex', model: 'fast', reasoning: 'medium', provider: undefined, source: 'node' } as const };
    render(<ComposerModelPicker {...p} />);
    fireEvent.click(model('Fast'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('fast'));
    await waitFor(() => expect(saveModelPickerPreferences).toHaveBeenCalled());
    expect(p.onSaveReasoning).not.toHaveBeenCalled();
    expect(screen.getByRole('menuitemradio', { name: 'Medium' }).getAttribute('aria-checked')).toBe('true');
  });
  it('plain Enter applies the highlighted model; arrows then Enter applies effort and closes', async () => {
    const p = props(); render(<ComposerModelPicker {...p} />);
    fireEvent.keyDown(search(), { key: 'ArrowDown' });
    fireEvent.keyDown(search(), { key: 'Enter' });
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('deep'));
    expect(p.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(search(), { key: 'ArrowRight' });
    fireEvent.keyDown(search(), { key: 'Enter' });
    await waitFor(() => expect(p.onClose).toHaveBeenCalledOnce());
    expect(p.onSaveReasoning).toHaveBeenLastCalledWith('high');
  });
  it('maps Max to Extra high when a new model has fewer levels, and remembers a later choice', async () => {
    const p = props(); p.resolvedBinding.reasoning = 'max';
    p.providerModels = [{ id: 'fast', label: 'Fast', supportedReasoningLevels: ['low', 'high', 'max'] },
      { id: 'deep', label: 'Deep', supportedReasoningLevels: ['low', 'medium', 'xhigh'] }];
    render(<ComposerModelPicker {...p} />);
    fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenCalledWith('xhigh'));
    expect(screen.getByRole('menuitemradio', { name: 'Extra high' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(model('Fast'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenLastCalledWith('fast'));
    fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenLastCalledWith('xhigh'));
  });
  it('keeps a failed selection open and reports the failure', async () => {
    const p = props(); vi.mocked(p.onSaveModel).mockRejectedValueOnce(new Error('Refused'));
    render(<ComposerModelPicker {...p} />); fireEvent.click(model('Deep'));
    expect((await screen.findByRole('alert')).textContent).toContain('Refused');
    expect(p.onClose).not.toHaveBeenCalled();
    expect(model('Fast').getAttribute('aria-checked')).toBe('true');
  });
  it('serializes a rapid model selection and effort commit', async () => {
    let release!: () => void;
    const p = props(); vi.mocked(p.onSaveModel).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    render(<ComposerModelPicker {...p} />); fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    expect(p.onClose).not.toHaveBeenCalled();
    await act(async () => release());
    await waitFor(() => expect(p.onClose).toHaveBeenCalledOnce());
    expect(p.onSaveModel).toHaveBeenCalledTimes(1);
    expect(p.onSaveReasoning).toHaveBeenLastCalledWith('high');
  });
  it('Esc and outside dismiss and restore the composer', async () => {
    const composer = document.createElement('div'); composer.className = 'terminal-composer';
    const field = document.createElement('textarea'), trigger = document.createElement('button');
    composer.append(field, trigger); document.body.append(composer);
    try {
      const p = props(); p.anchor.trigger = trigger;
      const view = render(<ComposerModelPicker {...p} />);
      fireEvent.keyDown(window, { key: 'Escape' }); expect(p.onClose).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(field);
      view.unmount(); vi.mocked(p.onClose).mockClear();
      render(<ComposerModelPicker {...p} />); fireEvent.pointerDown(document.body);
      expect(p.onClose).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(field);
    } finally { composer.remove(); }
  });
  it('does not intercept IME confirmation', () => {
    const p = props(); render(<ComposerModelPicker {...p} />);
    fireEvent.keyDown(search(), { key: 'Enter', isComposing: true }); expect(p.onSaveModel).not.toHaveBeenCalled();
  });
});

describe('favorites and list states', () => {
  it('freezes shortcuts across pinning and rerenders, and Cmd+N applies the favorite and closes (mock 00)', async () => {
    preferences.slots = [id('deep'), id('fast')];
    vi.mocked(fetchModelPickerData).mockImplementation(async () => ({ preferences, usage: [{ ...id('fast'), count: 5 }, { ...id('deep'), count: 2 }] }));
    const p = props(); const view = render(<ComposerModelPicker {...p} />);
    await waitFor(() => expect(screen.getAllByText('⌘1')).toHaveLength(2));
    expect(screen.getAllByText('⌘1')[0].closest('.composer-picker-model')?.textContent).toContain('Deep');
    fireEvent.click(screen.getAllByRole('button', { name: 'Pin Fast' })[0]);
    await waitFor(() => expect(preferences.pins).toEqual([id('fast')]));
    view.rerender(<ComposerModelPicker {...p} />);
    expect(screen.getAllByText('⌘1')[0].closest('.composer-picker-model')?.textContent).toContain('Deep');
    fireEvent.keyDown(search(), { key: '1', metaKey: true });
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('deep'));
    await waitFor(() => expect(p.onClose).toHaveBeenCalled());
  });
  it('filters labels, IDs and descriptions; keeps an off-catalog current model checked', async () => {
    const p = props(); p.resolvedBinding.model = 'legacy'; p.providerModels = [{ id: 'deep', label: 'Deep', description: 'Vision' }];
    render(<ComposerModelPicker {...p} />);
    expect(model('legacy').getAttribute('aria-checked')).toBe('true');
    fireEvent.change(search(), { target: { value: 'vision' } }); expect(model('Deep')).toBeTruthy();
    expect(screen.queryByRole('menuitemradio', { name: 'legacy' })).toBeNull();
    fireEvent.change(search(), { target: { value: 'absent' } }); expect(screen.getByText('No matching models')).toBeTruthy();
  });
  it('shows per-group loading skeletons, retry and no-images state', () => {
    const p = props(); p.modelsLoading = true; p.modelsError = 'Unavailable'; p.providerModels = [{ id: 'fast', label: 'Fast', imageInput: false }];
    render(<ComposerModelPicker {...p} />);
    expect(screen.getByText('Loading', { exact: true })).toBeTruthy();
    expect(document.querySelectorAll('.composer-picker-skeletons > span')).toHaveLength(2);
    expect(screen.getByLabelText('No images')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry Codex' })); expect(p.onRetryModels).toHaveBeenCalledOnce();
  });
  it('dims and disables the current provider after it loses its key', () => {
    const p = props(); p.providers = [{ id: 'google', label: 'Google', hasKey: false, keyLabel: 'Key', envVars: [], defaultModel: 'fast', supportsReasoning: true }];
    render(<ComposerModelPicker {...p} />);
    expect(screen.getByText('No API key')).toBeTruthy(); expect((model('Deep') as HTMLButtonElement).disabled).toBe(true);
  });
  it('keeps the running dot on the old model after choosing the next model', async () => {
    const p = props(); render(<ComposerModelPicker {...p} runningModel={id('fast')} />);
    fireEvent.click(model('Deep')); await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('deep'));
    expect(screen.getByLabelText('Replying with this model').closest('.composer-picker-model')?.textContent).toContain('Fast');
    expect(model('Deep').getAttribute('aria-checked')).toBe('true');
  });
  it('updates effort on hover but gives a rightward pointer 200ms to enter the effort column', async () => {
    render(<ComposerModelPicker {...props()} />); await act(async () => {}); vi.useFakeTimers();
    const deep = model('Deep').closest('.composer-picker-model')!;
    fireEvent.pointerMove(search(), { clientX: 5 }); fireEvent.pointerEnter(deep, { clientX: 100, pointerType: 'mouse' });
    expect(document.querySelector('.composer-picker-effort-model')?.textContent).toContain('Fast');
    fireEvent.pointerEnter(screen.getByLabelText('Thinking effort'));
    act(() => { vi.advanceTimersByTime(250); });
    expect(document.querySelector('.composer-picker-effort-model')?.textContent).toContain('Fast');
    fireEvent.pointerEnter(deep, { clientX: 2, pointerType: 'mouse' });
    expect(document.querySelector('.composer-picker-effort-model')?.textContent).toContain('Deep');
  });
});

describe('phone and extra controls', () => {
  it('uses BottomSheet without search; row selects, its effort page commits and closes', async () => {
    vi.stubGlobal('innerWidth', 390); const p = props(); render(<ComposerModelPicker {...p} />);
    expect(screen.getByRole('dialog', { name: 'Model settings' }).classList.contains('ui-sheet')).toBe(true);
    expect(screen.queryByRole('searchbox')).toBeNull(); fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('deep')); expect(p.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Effort for Deep' }));
    expect(screen.queryByRole('button', { name: 'Favorites' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    await waitFor(() => expect(p.onClose).toHaveBeenCalledOnce());
  });
  it('the phone Back closes the sheet from the effort page', async () => {
    vi.stubGlobal('innerWidth', 390); const p = props(); render(<ComposerModelPicker {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Effort for Deep' }));
    act(() => { backTarget()?.back(); }); expect(p.onClose).toHaveBeenCalledOnce();
  });
  it('only shows a footer for runtime extras, retaining Ultracode unavailable status', async () => {
    const p = props(); const view = render(<ComposerModelPicker {...p} />);
    expect(document.querySelector('.composer-picker-footer')).toBeNull();
    view.rerender(<ComposerModelPicker {...p} catalogCapabilities={{ ...p.agentStatus!.capabilities, ultracode: true }}
      ultracode={{ enabled: true, available: false }} onSaveUltracode={vi.fn()} />);
    const toggle = screen.getByRole('switch', { name: 'Ultracode' });
    expect(toggle.getAttribute('data-unavailable')).toBe('true'); expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle); await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(document.querySelector('.ui-switch')).toBeTruthy();
  });
  it('saves speed using the shared switch without closing', async () => {
    const p = props(); const onSaveServiceTier = vi.fn(); p.providerModels = [{ id: 'fast', label: 'Fast', serviceTiers: [{ id: 'fast', name: 'Fast mode' }] }];
    render(<ComposerModelPicker {...p} serviceTier={null} onSaveServiceTier={onSaveServiceTier} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Fast mode' }));
    await waitFor(() => expect(onSaveServiceTier).toHaveBeenCalledWith('fast'));
    expect(p.onClose).not.toHaveBeenCalled();
  });
});

it('does not let duplicate favorites trap arrow navigation before the remaining models', async () => {
  preferences.slots = [id('fast'), id('deep')];
  vi.mocked(fetchModelPickerData).mockImplementation(async () => ({ preferences, usage: [id('fast'), id('deep')].map(m => ({ ...m, count: 1 })) }));
  const p = props(); p.providerModels = [...p.providerModels, { id: 'third', label: 'Third' }];
  render(<ComposerModelPicker {...p} />);
  await waitFor(() => expect(screen.getAllByText('⌘1')).toHaveLength(2));
  fireEvent.keyDown(search(), { key: 'ArrowDown' }); fireEvent.keyDown(search(), { key: 'ArrowDown' });
  fireEvent.keyDown(search(), { key: 'Enter' });
  await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('third'));
});

it('search Enter selects the visible match and never an invisible previous highlight', async () => {
  const p = props(); render(<ComposerModelPicker {...p} />);
  fireEvent.change(search(), { target: { value: 'Deep' } }); fireEvent.keyDown(search(), { key: 'Enter' });
  await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('deep'));
  fireEvent.change(search(), { target: { value: 'nothing matches' } }); fireEvent.keyDown(search(), { key: 'Enter' });
  await act(async () => {}); expect(p.onSaveModel).toHaveBeenCalledTimes(1);
});

it('waits for stored pins before enabling pin writes', async () => {
  let resolve!: (value: Awaited<ReturnType<typeof fetchModelPickerData>>) => void;
  vi.mocked(fetchModelPickerData).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  render(<ComposerModelPicker {...props()} />);
  const pin = screen.getByRole<HTMLButtonElement>('button', { name: 'Pin Deep' });
  expect(pin.disabled).toBe(true);
  await act(async () => resolve({ preferences: { ...emptyModelPickerPreferences(), pins: [id('fast')] }, usage: [] }));
  fireEvent.click(pin);
  await waitFor(() => expect(preferences.pins.map(m => m.model)).toEqual(['fast', 'deep']));
});

it('a model already saved remains checked if saving its effort then fails', async () => {
  const p = props(); p.onSaveReasoning = vi.fn().mockRejectedValueOnce(new Error('Effort refused'));
  const view = render(<ComposerModelPicker {...p} />);
  p.onSaveModel = vi.fn(() => { p.resolvedBinding = { ...p.resolvedBinding, model: 'deep' }; view.rerender(<ComposerModelPicker {...p} />); });
  view.rerender(<ComposerModelPicker {...p} />);
  fireEvent.click(model('Deep'));
  expect((await screen.findByRole('alert')).textContent).toBe('Effort refused');
  expect(model('Deep').getAttribute('aria-checked')).toBe('true');
  expect(p.onClose).not.toHaveBeenCalled();
});

it('keeps the current OpenRouter model visible even outside its first five or missing from the catalog', () => {
  const p = props(); p.resolvedBinding = { ...p.resolvedBinding, runtime: 'pi', provider: 'openrouter', model: 'missing' };
  p.providerModels = Array.from({ length: 8 }, (_, i) => ({ id: `model-${i}`, label: `Model ${i}` }));
  const view = render(<ComposerModelPicker {...p} />);
  expect(model('missing').getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('menuitemradio', { name: 'Model 4' })).toBeNull();
  p.resolvedBinding = { ...p.resolvedBinding, model: 'model-7' };
  view.rerender(<ComposerModelPicker {...p} />);
  expect(model('Model 7').getAttribute('aria-checked')).toBe('true');
});

it('announces the highlighted model while keyboard focus stays in search', () => {
  render(<ComposerModelPicker {...props()} />);
  fireEvent.keyDown(search(), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(search());
  expect(search().getAttribute('aria-activedescendant')).toBe(model('Deep').id);
});
