import { isModelPickerIdentity, isModelPickerPreferences, type ModelPickerData, type ModelPickerPreferences, type ModelPickerPreferencePatch } from 'michi-shared';
import { backendFetch } from './backendRequest';

export async function fetchModelPickerData(base: string): Promise<ModelPickerData> {
  const response = await backendFetch(`${base}/agent/model-picker`);
  if (!response.ok) throw new Error('Couldn’t load favorites');
  const data = await response.json() as ModelPickerData;
  if (!isModelPickerPreferences(data?.preferences) || !Array.isArray(data?.usage)
    || !data.usage.every(m => isModelPickerIdentity(m) && Number.isFinite(m.count))) throw new Error('Couldn’t load favorites');
  return data;
}
export async function saveModelPickerPreferences(base: string, patch: ModelPickerPreferencePatch): Promise<ModelPickerPreferences> {
  const response = await backendFetch(`${base}/agent/model-picker`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  });
  if (!response.ok) throw new Error('Couldn’t save model preferences');
  const preferences: unknown = await response.json();
  if (!isModelPickerPreferences(preferences)) throw new Error('Couldn’t save model preferences');
  return preferences;
}
