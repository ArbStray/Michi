import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyModelPickerPreferences, modelPickerKey, type ModelPickerPreferences } from 'michi-shared';
import { ComposerModelPicker, resetPickerMemoryForTests, type ComposerModelPickerProps } from './ComposerModelPicker';
import { fetchModelPickerData, saveModelPickerPreferences } from '../../services/api/modelPicker';
import type { PickerGroup } from './useModelPickerCatalogs';

vi.mock('../../services/api/modelPicker', () => ({ fetchModelPickerData: vi.fn(), saveModelPickerPreferences: vi.fn() }));
const more = vi.hoisted(() => ({ groups: [] as PickerGroup[] }));
vi.mock('./useModelPickerCatalogs', () => ({ useModelPickerCatalogs: (p: ComposerModelPickerProps) => ({
  scope: { base: '/api', key: 'local' }, ownerScope: 'local', groups: [{ id: 'codex', runtime: p.resolvedBinding.runtime,
    provider: p.resolvedBinding.provider, label: 'Codex', models: p.providerModels,
    capabilities: p.catalogCapabilities ?? p.agentStatus?.capabilities ?? null,
    providerInfo: p.providers?.[0], loading: p.modelsLoading, error: p.modelsError, waiting: p.modelsWaiting, retry: p.onRetryModels }, ...more.groups],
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
/** The rail tab whose models are shown. */
const lit = () => screen.queryAllByRole('button', { pressed: true }).find(b => b.classList.contains('composer-picker-rail-button'))?.getAttribute('aria-label');
const id = (model: string) => ({ runtime: 'codex', model });
class TestPointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerType = init.pointerType ?? ''; }
}
let preferences: ModelPickerPreferences;
beforeEach(() => {
  resetPickerMemoryForTests();
  more.groups = [];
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
  it('picking the model a default resolves to saves its name; an effort alone does not', async () => {
    const p = props(); p.resolvedBinding = { ...p.resolvedBinding, model: undefined };
    render(<ComposerModelPicker {...p} />);
    expect(model('Fast').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenCalledExactlyOnceWith('high'));
    expect(p.onSaveModel).not.toHaveBeenCalled();
    fireEvent.click(model('Fast'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('fast'));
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
    await waitFor(() => expect(screen.getAllByText('⌘1')).toHaveLength(1));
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
  it('a phone gets the summary picker of before 2026-12-21, not the rail', () => {
    vi.stubGlobal('innerWidth', 390); render(<ComposerModelPicker {...props()} />);
    expect(screen.getByRole('button', { name: 'Select model: Fast' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Thinking effort' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Model groups' })).toBeNull();
  });
  it('only shows switches for runtime extras, retaining Ultracode unavailable status', async () => {
    const p = props(); const view = render(<ComposerModelPicker {...p} />);
    expect(document.querySelector('.composer-picker-extras')).toBeNull();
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

it('arrows run past the end of Favorites into the runtimes\' own tabs', async () => {
  preferences.slots = [id('fast'), id('deep')];
  vi.mocked(fetchModelPickerData).mockImplementation(async () => ({ preferences, usage: [id('fast'), id('deep')].map(m => ({ ...m, count: 1 })) }));
  const p = props(); p.providerModels = [...p.providerModels, { id: 'third', label: 'Third' }];
  render(<ComposerModelPicker {...p} />);
  await waitFor(() => expect(lit()).toBe('Favorites'));
  await screen.findByText('⌘2');
  fireEvent.keyDown(search(), { key: 'ArrowDown' }); expect(lit()).toBe('Favorites');
  fireEvent.keyDown(search(), { key: 'ArrowDown' }); expect(lit()).toBe('Codex');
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
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pin Deep' }));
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

it('lists a whole provider, with a current model its catalog no longer has', () => {
  const p = props(); p.resolvedBinding = { ...p.resolvedBinding, runtime: 'pi', provider: 'openrouter', model: 'missing' };
  p.providerModels = Array.from({ length: 8 }, (_, i) => ({ id: `model-${i}`, label: `Model ${i}` }));
  render(<ComposerModelPicker {...p} />);
  expect(screen.getByRole('menu', { name: 'Models' }).querySelectorAll('[role="menuitemradio"]')).toHaveLength(9);
  expect(model('missing').getAttribute('aria-checked')).toBe('true');
});

it('draws a long provider in steps, and as far as the arrows go', () => {
  const p = props(); p.providerModels = Array.from({ length: 300 }, (_, i) => ({ id: i ? `model-${i}` : 'fast', label: `Model ${i}` }));
  render(<ComposerModelPicker {...p} />);
  const drawn = () => screen.getByRole('menu', { name: 'Models' }).querySelectorAll('.composer-picker-model').length;
  expect(drawn()).toBe(60);
  fireEvent.keyDown(search(), { key: 'ArrowUp' });
  expect(search().getAttribute('aria-activedescendant')).toBe(model('Model 299').id);
  fireEvent.change(search(), { target: { value: 'model 1' } }); expect(drawn()).toBe(60);
  fireEvent.scroll(screen.getByRole('menu', { name: 'Models' }), { target: { scrollTop: 1 } }); expect(drawn()).toBe(111);
});

it('typing keeps the first hit highlighted when a row lands under a resting pointer', () => {
  render(<ComposerModelPicker {...props()} />);
  const rowOf = (name: string) => model(name).closest('.composer-picker-model')!;
  fireEvent.pointerMove(rowOf('Fast'), { clientX: 50, clientY: 90, pointerType: 'mouse' });
  fireEvent.keyDown(search(), { key: 'a' }); fireEvent.change(search(), { target: { value: 'codex' } });
  fireEvent.pointerEnter(rowOf('Deep'), { clientX: 50, clientY: 90, pointerType: 'mouse' });
  expect(rowOf('Fast').hasAttribute('data-highlighted')).toBe(true);
  fireEvent.pointerMove(rowOf('Deep'), { clientX: 50, clientY: 95, pointerType: 'mouse' });
  fireEvent.pointerEnter(rowOf('Deep'), { clientX: 49, clientY: 96, pointerType: 'mouse' });
  expect(rowOf('Deep').hasAttribute('data-highlighted')).toBe(true);
});

it('announces the highlighted model while keyboard focus stays in search', () => {
  render(<ComposerModelPicker {...props()} />);
  fireEvent.keyDown(search(), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(search());
  expect(search().getAttribute('aria-activedescendant')).toBe(model('Deep').id);
});

describe('the rail', () => {
  const claude = (over: Partial<PickerGroup> = {}): PickerGroup => ({ id: 'claude', runtime: 'claude', label: 'Claude', models: [{ id: 'opus', label: 'Opus 5.5' }],
    capabilities: { ...caps, supportedReasoningLevels: ['low', 'max'] }, loading: false, error: null, waiting: false, retry: vi.fn(), ...over } as PickerGroup);

  it('one click shows another runtime, and only its models', async () => {
    more.groups = [claude()]; render(<ComposerModelPicker {...props()} />); await act(async () => {});
    expect(lit()).toBe('Codex'); expect(screen.queryByRole('menuitemradio', { name: 'Opus 5.5' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Claude' }));
    expect(lit()).toBe('Claude'); expect(model('Opus 5.5')).toBeTruthy(); expect(screen.queryByRole('menuitemradio', { name: 'Fast' })).toBeNull();
    expect(document.querySelector('.composer-picker-effort-model')?.textContent).toBe('Opus 5.5');
  });

  it('opens on Favorites when the model in use is one, at once from the second opening on', async () => {
    preferences.pins = [id('fast')];
    const first = render(<ComposerModelPicker {...props()} />);
    expect(lit()).toBe('Codex');
    await waitFor(() => expect(lit()).toBe('Favorites'));
    first.unmount();
    vi.mocked(fetchModelPickerData).mockReturnValue(new Promise(() => {}));
    render(<ComposerModelPicker {...props()} />);
    expect(lit()).toBe('Favorites'); expect(model('Fast').getAttribute('aria-checked')).toBe('true');
  });

  it('reopens with a model pinned the last time, before the favorites are read again', async () => {
    preferences.pins = [id('fast')];
    const first = render(<ComposerModelPicker {...props()} />);
    await waitFor(() => expect(lit()).toBe('Favorites'));
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pin Deep' }));
    await screen.findByRole('button', { name: 'Unpin Deep' });
    first.unmount();
    vi.mocked(fetchModelPickerData).mockReturnValue(new Promise(() => {}));
    render(<ComposerModelPicker {...props()} />);
    expect(model('Deep').closest('.composer-picker-model')?.textContent).toContain('⌘2');
  });

  it('stays on the runtime a row was aimed at while the favorites were on their way', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof fetchModelPickerData>>) => void;
    vi.mocked(fetchModelPickerData).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    render(<ComposerModelPicker {...props()} />);
    fireEvent.keyDown(search(), { key: 'ArrowDown' });
    await act(async () => resolve({ preferences: { ...emptyModelPickerPreferences(), pins: [id('fast')] }, usage: [] }));
    expect(lit()).toBe('Codex');
  });

  it('search finds models of every runtime, whichever tab is open', async () => {
    more.groups = [claude()]; const p = props(); render(<ComposerModelPicker {...p} />); await act(async () => {});
    fireEvent.change(search(), { target: { value: 'opus' } });
    expect(lit()).toBeUndefined();
    fireEvent.keyDown(search(), { key: 'Enter' });
    await waitFor(() => expect(p.onSwitchRuntime).toHaveBeenCalledWith('claude'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('opus'));
  });

  it('a switch beside another model picks that model first', async () => {
    const order: string[] = [];
    more.groups = [claude({ capabilities: { ...caps, supportedReasoningLevels: ['low', 'max'], ultracode: true } })];
    const p = props();
    vi.mocked(p.onSwitchRuntime).mockImplementation(runtime => { order.push(runtime); });
    vi.mocked(p.onSaveModel).mockImplementation(name => { order.push(name); });
    render(<ComposerModelPicker {...p} ultracode={{ enabled: false }} onSaveUltracode={on => { order.push(`ultracode ${on}`); }} />); await act(async () => {});
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Claude' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    await waitFor(() => expect(order).toEqual(['claude', 'opus', 'ultracode true']));
  });

  it('the effort column follows a model changed elsewhere while the picker is open', async () => {
    const p = props(); const view = render(<ComposerModelPicker {...p} />); await act(async () => {});
    view.rerender(<ComposerModelPicker {...p} resolvedBinding={{ ...p.resolvedBinding, model: 'deep' }} />);
    expect(document.querySelector('.composer-picker-effort-model')?.textContent).toBe('Deep');
  });

  it('makers without a drawn mark show their initials', async () => {
    more.groups = [['cerebras', 'Cerebras · Pi'], ['groq', 'Groq · Pi'], ['google', 'Google · Pi']].map(([provider, label]) =>
      claude({ id: `pi:${provider}`, runtime: 'pi', provider, label }));
    render(<ComposerModelPicker {...props()} />); await act(async () => {});
    expect(screen.getByRole('button', { name: 'Cerebras · Pi' }).textContent).toBe('C');
    expect(screen.getByRole('button', { name: 'Groq · Pi' }).textContent).toBe('G');
    expect(screen.getByRole('button', { name: 'Google · Pi' }).textContent).toBe('');
  });

});
