import { describe, expect, it } from 'vitest';
import { favoriteSlots, nearestModelEffort, splitModelLabel } from './modelPickerState';
import { modelPickerKey, type ModelPickerIdentity } from 'michi-shared';
const m = (model: string, provider?: string): ModelPickerIdentity => ({ runtime: 'pi', provider, model });
const available = (...models: ModelPickerIdentity[]) => new Set(models.map(modelPickerKey));
describe('model picker choices', () => {
  it('maps effort by semantic distance, not the old slider index', () => {
    expect(nearestModelEffort(['low', 'high', 'xhigh'], 'max')).toBe('xhigh');
    expect(nearestModelEffort(['minimal', 'medium', 'high'], 'low')).toBe('minimal');
    expect(nearestModelEffort([], 'high')).toBeUndefined();
  });
  it('preserves every surviving auto shortcut when rankings change', () => {
    const models = ['a', 'b', 'c', 'd', 'e'].map(id => m(id));
    expect(favoriteSlots([], [...models].reverse(), models, available(...models))).toEqual(models);
  });
  it('gives a newcomer the vacated slot, including holes in a small catalog', () => {
    const [a, b, c, d, e, f] = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => m(id));
    expect(favoriteSlots([], [f, a, e, c, d], [a, b, c, d, e], available(a, b, c, d, e, f))).toEqual([a, f, c, d, e]);
    expect(favoriteSlots([], [e, a], [a, null, null, null, e], available(a, e))).toEqual([a, null, null, null, e]);
  });
  it('puts pins first in pin order and distinguishes equal ids across providers', () => {
    const a = m('same', 'google'), b = m('same', 'deepseek'), c = m('c');
    expect(favoriteSlots([b, a, b], [c, a, b], [c, a, b], available(a, b, c))).toEqual([b, a, c, null, null]);
  });
  it('leaves unconfigured or removed models out without assigning their slot twice', () => {
    const a = m('a'), gone = m('gone'), b = m('b');
    expect(favoriteSlots([gone], [gone, b, a], [a, gone], available(a, b))).toEqual([a, b, null, null, null]);
  });
  it.each([
    ['GPT-6.2 Sol (US cross-region)', 'GPT-6.2 Sol', 'US'],
    ['Claude Opus 5.6 (Global)', 'Claude Opus 5.6', 'Global'],
    ['Claude Sonnet 5.6 (1M context)', 'Claude Sonnet 5.6', '1M'],
    ['Claude Fable 5.2', 'Claude Fable 5.2', undefined],
    ['(preview)', '(preview)', undefined],
  ])('sets the region or context size of %s apart from its name', (label, name, note) => {
    expect(splitModelLabel(label)).toEqual(note ? { name, note } : { name });
  });
});
