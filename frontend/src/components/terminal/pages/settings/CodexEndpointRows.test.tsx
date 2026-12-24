import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexEndpointRows } from './CodexEndpointRows';

const fetchEndpoint = vi.hoisted(() => vi.fn());
const saveEndpoint = vi.hoisted(() => vi.fn());
const confirmDialog = vi.hoisted(() => vi.fn());

vi.mock('../../../../services/api', () => ({
  fetchCodexProviderEndpoint: fetchEndpoint,
  saveCodexProviderEndpoint: saveEndpoint,
}));
vi.mock('../../../ui/ConfirmDialog', () => ({ confirmDialog }));

function endpoint(overrides: Record<string, unknown> = {}) {
  return { providerId: null, name: 'Custom API', baseUrl: '', envKey: 'OPENAI_API_KEY', hasApiKey: false,
    keyFromEnvironment: false, ...overrides };
}

describe('CodexEndpointRows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchEndpoint.mockResolvedValue(endpoint());
    confirmDialog.mockResolvedValue(true);
  });

  it('saves a custom API address and key through the Codex settings endpoint', async () => {
    saveEndpoint.mockResolvedValue({ ok: true, settings: endpoint({
      providerId: 'custom', name: 'Home gateway', baseUrl: 'https://models.example/v1', hasApiKey: true,
    }), keyRestartPending: true });
    const onChanged = vi.fn();
    render(<CodexEndpointRows onChanged={onChanged} />);
    await screen.findByLabelText('API address');
    fireEvent.change(screen.getByLabelText('Provider name'), { target: { value: 'Home gateway' } });
    fireEvent.change(screen.getByLabelText('API address'), { target: { value: 'https://models.example/v1' } });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'synthetic-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save API' }));
    await waitFor(() => expect(saveEndpoint).toHaveBeenCalledExactlyOnceWith({
      name: 'Home gateway', baseUrl: 'https://models.example/v1', apiKey: 'synthetic-secret',
    }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(screen.getByRole('status').textContent).toBe('The new API key will apply after current Codex work finishes.');
    expect(screen.getByText('A key is saved on this backend.')).toBeTruthy();
  });

  it('clears a locally saved key after confirmation while preserving environment supplied keys', async () => {
    fetchEndpoint.mockResolvedValue(endpoint({ baseUrl: 'https://models.example/v1', hasApiKey: true }));
    saveEndpoint.mockResolvedValue({ ok: true, settings: endpoint({ baseUrl: 'https://models.example/v1' }) });
    const view = render(<CodexEndpointRows onChanged={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Clear key' }));
    await waitFor(() => expect(saveEndpoint).toHaveBeenCalledWith({
      name: 'Custom API', baseUrl: 'https://models.example/v1', apiKey: null,
    }));
    expect(confirmDialog).toHaveBeenCalledOnce();
    view.unmount();

    fetchEndpoint.mockResolvedValue(endpoint({ baseUrl: 'https://models.example/v1', hasApiKey: true, keyFromEnvironment: true }));
    const environmentView = render(<CodexEndpointRows onChanged={() => {}} />);
    await screen.findByText('Provided by the backend environment variable OPENAI_API_KEY.');
    expect(environmentView.queryByRole('button', { name: 'Clear key' })).toBeNull();
    expect(environmentView.queryByLabelText('API key')).toBeNull();
  });
});
