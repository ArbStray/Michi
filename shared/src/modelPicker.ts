import { isReasoningLevel, type RuntimeReasoning } from './reasoning';

export interface ModelPickerIdentity { runtime: string; provider?: string; model: string }
export interface ModelPickerUsage extends ModelPickerIdentity { count: number }
export interface ModelPickerPreferences {
  pins: ModelPickerIdentity[];
  slots: Array<ModelPickerIdentity | null>;
  efforts: Record<string, RuntimeReasoning>;
}
export interface ModelPickerData { preferences: ModelPickerPreferences; usage: ModelPickerUsage[] }
export interface ModelPickerPreferencePatch {
  pins?: ModelPickerIdentity[];
  slots?: Array<ModelPickerIdentity | null>;
  effort?: { model: ModelPickerIdentity; level: RuntimeReasoning };
}
export const modelPickerKey = (model: ModelPickerIdentity) => JSON.stringify([model.runtime, model.provider ?? '', model.model]);
export const emptyModelPickerPreferences = (): ModelPickerPreferences => ({ pins: [], slots: [], efforts: {} });
export function isModelPickerIdentity(value: unknown): value is ModelPickerIdentity {
  if (!value || typeof value !== 'object') return false;
  const m = value as Record<string, unknown>;
  return typeof m.runtime === 'string' && m.runtime.length > 0 && m.runtime.length <= 128
    && typeof m.model === 'string' && m.model.length > 0 && m.model.length <= 512
    && (m.provider === undefined || (typeof m.provider === 'string' && m.provider.length <= 128));
}
export function isModelPickerPatch(value: unknown): value is ModelPickerPreferencePatch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as ModelPickerPreferencePatch;
  return Object.keys(value).every(k => ['pins', 'slots', 'effort'].includes(k))
    && (p.pins === undefined || (Array.isArray(p.pins) && p.pins.length <= 50 && p.pins.every(isModelPickerIdentity)))
    && (p.slots === undefined || (Array.isArray(p.slots) && p.slots.length <= 5 && p.slots.every(m => m === null || isModelPickerIdentity(m))))
    && (p.effort === undefined || (isModelPickerIdentity(p.effort?.model) && isReasoningLevel(p.effort?.level)));
}

export function isModelPickerPreferences(value: unknown): value is ModelPickerPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as ModelPickerPreferences;
  return Array.isArray(p.pins) && p.pins.every(isModelPickerIdentity)
    && Array.isArray(p.slots) && p.slots.every(m => m === null || isModelPickerIdentity(m))
    && !!p.efforts && typeof p.efforts === 'object' && !Array.isArray(p.efforts)
    && Object.values(p.efforts).every(isReasoningLevel);
}
