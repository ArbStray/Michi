import { fireEvent, screen, within } from '@testing-library/react';
import { emptyModelPickerPreferences } from 'michi-shared';
import { vi } from 'vitest';

/** services/api/modelPicker with no favorites stored. */
export const modelPickerApiMock = () => ({
  fetchModelPickerData: vi.fn(async () => ({ preferences: emptyModelPickerPreferences(), usage: [] })),
  saveModelPickerPreferences: vi.fn(async () => emptyModelPickerPreferences()),
});

/** In the open model picker: a runtime's (or Pi provider's) icon, then one of its models. */
export async function pickModel(group: string, model: string) {
  const picker = within(screen.getByRole('dialog', { name: 'Model settings' }));
  fireEvent.click(picker.getByRole('button', { name: group }));
  fireEvent.click(await picker.findByRole('menuitemradio', { name: model }));
}

/** The runtimes and Pi providers the open picker offers, in order. */
export const pickerGroups = () => within(screen.getByRole('group', { name: 'Model groups' })).getAllByRole('button')
  .map((button) => button.getAttribute('aria-label')).filter((name) => name !== 'Favorites');
