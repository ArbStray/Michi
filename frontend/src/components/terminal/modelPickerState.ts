import { REASONING_LEVELS, modelPickerKey, type ModelPickerIdentity, type AgentReasoning } from 'michi-shared';

/** Semantic distance, including levels missing from this model's catalog. */
export function nearestModelEffort(levels: readonly AgentReasoning[], previous?: AgentReasoning): AgentReasoning | undefined {
  if (!levels.length) return undefined;
  const target = REASONING_LEVELS.indexOf(previous ?? 'medium');
  return levels.reduce((best, level) => Math.abs(REASONING_LEVELS.indexOf(level) - target)
    < Math.abs(REASONING_LEVELS.indexOf(best) - target) ? level : best);
}

/** Keep surviving auto favorites in their numbered slots; newcomers take gaps. */
export function favoriteSlots(pins: readonly ModelPickerIdentity[], ranked: readonly ModelPickerIdentity[],
  previous: readonly (ModelPickerIdentity | null)[], available: ReadonlySet<string>): Array<ModelPickerIdentity | null> {
  const unique = new Set<string>();
  const wanted = [...pins, ...ranked].filter(m => {
    const key = modelPickerKey(m);
    if (!available.has(key) || unique.has(key)) return false;
    unique.add(key); return true;
  }).slice(0, 5);
  const result: Array<ModelPickerIdentity | null> = Array(5).fill(null);
  const pinnedKeys = new Set(pins.map(modelPickerKey));
  const pinned = wanted.filter(m => pinnedKeys.has(modelPickerKey(m)));
  pinned.forEach((m, index) => { result[index] = m; });
  const autos = wanted.filter(m => !pinnedKeys.has(modelPickerKey(m)));
  for (const m of autos) {
    const slot = previous.findIndex(p => p && modelPickerKey(p) === modelPickerKey(m));
    if (slot >= pinned.length && slot < 5 && !result[slot]) result[slot] = m;
  }
  for (const m of autos) {
    if (result.some(p => p && modelPickerKey(p) === modelPickerKey(m))) continue;
    result[result.indexOf(null)] = m;
  }
  return result.map(m => m ? { runtime: m.runtime, ...(m.provider ? { provider: m.provider } : {}), model: m.model } : null);
}

/**
 * A label's last parentheses, apart from the name: the region or context size
 * that tells two rows of one model apart ("GPT-6.2 Sol (US cross-region)").
 */
export function splitModelLabel(label: string): { name: string; note?: string } {
  const match = /^(.*\S)\s*\(([^()]+)\)$/.exec(label);
  if (!match) return { name: label };
  return { name: match[1], note: match[2].replace(/ (?:cross-region|context)$/i, '') };
}
