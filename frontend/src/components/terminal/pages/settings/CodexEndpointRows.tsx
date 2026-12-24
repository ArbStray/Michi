import { useEffect, useId, useState } from 'react';
import { fetchCodexProviderEndpoint, saveCodexProviderEndpoint, type CodexProviderEndpointSettings } from '../../../../services/api';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Button } from '../../../ui/controls';
import { SettingsNote } from './SettingsMotion';
import { SettingsRow, SettingsSection } from './SettingsSection';

export function CodexEndpointRows({ onChanged }: { onChanged: () => void }) {
  const [settings, setSettings] = useState<CodexProviderEndpointSettings | null>(null);
  const [name, setName] = useState('Custom API');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const id = useId();

  useEffect(() => {
    let alive = true;
    void fetchCodexProviderEndpoint().then((value) => {
      if (!alive) return;
      setSettings(value);
      setName(value.name);
      setBaseUrl(value.baseUrl);
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : 'Could not load Codex provider settings.');
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const submit = async (clearKey = false) => {
    if (saving || loading || !name.trim() || !baseUrl.trim()) return;
    if (clearKey && !await confirmDialog({
      title: 'Clear saved Codex API key',
      message: 'Clear the key saved by Michi? A key supplied by the backend environment will still be used.',
      confirmLabel: 'Clear key',
    })) return;
    setSaving(true);
    setError('');
    try {
      const result = await saveCodexProviderEndpoint({
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        ...(clearKey ? { apiKey: null } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (!result.ok) { setError(result.error); return; }
      setSettings(result.settings);
      setApiKey('');
      setNotice(result.keyRestartPending ? 'The new API key will apply after current Codex work finishes.' : 'API settings saved.');
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save Codex provider settings.');
    } finally { setSaving(false); }
  };

  const hasSavedKey = !!settings?.hasSavedApiKey;
  const keyDescription = settings?.keyFromEnvironment
    ? `Currently provided by the backend environment variable ${settings.envKey}. Enter a key here and save to use a Michi-saved key instead.`
    : hasSavedKey ? 'A key is saved on this backend. Leave blank to keep it.'
      : `Optional. Codex can use ${settings?.envKey || 'OPENAI_API_KEY'} from the backend environment.`;
  return <SettingsSection title="Codex API" intro="Codex custom providers use a Responses API-compatible endpoint. Chat Completions-only services may not work.">
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <SettingsRow label="Provider name" labelFor={`${id}-name`}>
        <input id={`${id}-name`} className="ui-input" autoComplete="off" spellCheck={false} value={name}
          disabled={loading || saving} onChange={(event) => setName(event.target.value)} />
      </SettingsRow>
      <SettingsRow label="API address" labelFor={`${id}-url`} description="Include the API root, for example /v1.">
        <input id={`${id}-url`} className="ui-input" type="url" inputMode="url" autoComplete="off" spellCheck={false}
          value={baseUrl} disabled={loading || saving} placeholder="https://api.example.com/v1"
          onChange={(event) => setBaseUrl(event.target.value)} />
      </SettingsRow>
      <SettingsRow label="API key" labelFor={`${id}-key`} description={keyDescription}
        control={<>
          {hasSavedKey && <Button variant="ghost" disabled={saving || loading} onClick={() => void submit(true)}>Clear key</Button>}
          <Button type="submit" variant="primary" disabled={loading || saving || !name.trim() || !baseUrl.trim()} busy={saving} busyLabel="Saving…">Save API</Button>
        </>}>
        <input id={`${id}-key`} className="ui-input" type="password" value={apiKey}
          autoComplete="new-password" spellCheck={false} disabled={loading || saving}
          placeholder={settings?.keyFromEnvironment ? `Enter a key to replace ${settings.envKey}` : hasSavedKey ? 'Leave blank to keep saved key' : ''}
          onChange={(event) => setApiKey(event.target.value)} />
        <SettingsNote failed>{error && <p role="alert" className="settings-row__note">{error}</p>}</SettingsNote>
        {notice && <p role="status" className="settings-row__note">{notice}</p>}
      </SettingsRow>
    </form>
  </SettingsSection>;
}
