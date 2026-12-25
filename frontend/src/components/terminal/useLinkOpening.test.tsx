import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinkOpening } from './useLinkOpening';
import { openPreferredUrl } from '../../services/openUrl';
import { backendEntityId } from '../../config/backendIdentity';
import { markRemoteFirstPaint, resetRemoteFirstPaint } from '../../state/remoteFirstPaint';
import { openUiCommandFeed } from '../../state/uiCommandFeed';

const mocks = vi.hoisted(() => ({
  openBrowserPane: vi.fn(), openExternal: vi.fn(), browserCreate: vi.fn(),
  openOutlookMessage: vi.fn<(id: string) => Promise<boolean>>(),
  onOpenUrl: vi.fn((_handler: (url: string) => void) => vi.fn()),
  prefs: { linkOpenTarget: 'internal' },
  project: { id: 'p', activeTreeId: 'tree', backendConnectionId: 'local' },
  executeThreadCommand: vi.fn(),
}));
vi.mock('../../state/executeThreadCommand', () => ({ executeThreadCommand: mocks.executeThreadCommand }));
vi.mock('../../state/chatStore', () => ({
  useChatProjects: () => ({ activeProject: mocks.project }),
  useChatActions: () => ({ openBrowserPane: mocks.openBrowserPane }),
  useChatNodeReader: () => () => undefined,
}));
vi.mock('../../state/prefs', () => ({ usePrefs: () => ({ prefs: mocks.prefs }) }));
vi.mock('../../lib/electronBridge', () => ({ getElectron: () => mocks }));
// Stands in for the composer, which prevents navigation and opens on Cmd/Ctrl+click itself.
const surfaceClick = vi.fn((event: React.MouseEvent) => event.preventDefault());
function Harness() {
  useLinkOpening();
  return <><a href="https://example.com/a">Link</a><a href="#section">Anchor</a>
    <a href="https://outlook.office365.com/mail/deeplink/read/A%2B%2FB%3D">Message</a>
    <div data-handles-links="" onClick={surfaceClick}><a href="https://example.com/c">Composer link</a></div></>;
}

beforeEach(() => {
  vi.clearAllMocks(); mocks.prefs.linkOpenTarget = 'internal';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ request: null }) }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('preferred link opening', () => {
  it('routes anchors, programmatic links and native window opens to internal Browser by default', () => {
    const { getByText } = render(<Harness />);
    fireEvent.click(getByText('Link'));
    act(() => openPreferredUrl('https://example.com/b'));
    const handler = mocks.onOpenUrl.mock.calls[0]?.[0] as unknown as (url: string) => void;
    act(() => handler('http://localhost:8080/'));
    expect(mocks.openBrowserPane.mock.calls).toEqual([['https://example.com/a'], ['https://example.com/b'], ['http://localhost:8080/']]);
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });
  it('ignores non-web requests and fragment navigation', () => {
    const { getByText } = render(<Harness />);
    fireEvent.click(getByText('Anchor'));
    act(() => openPreferredUrl('javascript:alert(1)'));
    expect(mocks.openBrowserPane).not.toHaveBeenCalled();
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });
  const mail = 'https://outlook.office.com/owa/?ItemID=A%2B%2FB%3D&exvsurl=1&viewmodel=ReadMessageItem';
  it('hands the message on an existing email card to Outlook once', async () => {
    mocks.openOutlookMessage.mockResolvedValueOnce(true);
    render(<Harness />);
    await act(async () => openPreferredUrl(mail));
    expect(mocks.openOutlookMessage.mock.calls).toEqual([['A+/B=']]);
    expect(mocks.openBrowserPane).not.toHaveBeenCalled();
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });
  it('opens a message linked from chat through the same desktop handler', async () => {
    mocks.openOutlookMessage.mockResolvedValueOnce(true);
    const { getByText } = render(<Harness />);
    await act(async () => { fireEvent.click(getByText('Message')); });
    expect(mocks.openOutlookMessage.mock.calls).toEqual([['A+/B=']]);
    expect(mocks.openBrowserPane).not.toHaveBeenCalled();
  });
  it('falls back to the chosen browser when native opening is unavailable', async () => {
    mocks.openOutlookMessage.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('IPC unavailable'));
    const view = render(<Harness />);
    await act(async () => openPreferredUrl(mail));
    expect(mocks.openBrowserPane.mock.calls).toEqual([[mail]]);
    mocks.prefs.linkOpenTarget = 'external';
    view.rerender(<Harness />);
    await act(async () => openPreferredUrl(mail));
    expect(mocks.openExternal.mock.calls).toEqual([[mail]]);
  });
  it('keeps Outlook calendar, compose and lookalike links in the browser', () => {
    render(<Harness />);
    const links = [
      'https://outlook.office.com/calendar/view/day', mail.replace('ReadMessageItem', 'Compose'),
      mail.replace('outlook.office.com', 'outlook.office.com.example.org'),
    ];
    act(() => links.forEach(openPreferredUrl));
    expect(mocks.openBrowserPane.mock.calls).toEqual(links.map(url => [url]));
    expect(mocks.openOutlookMessage).not.toHaveBeenCalled();
  });
  it('leaves links inside a data-handles-links surface to that surface', () => {
    const { getByText } = render(<Harness />);
    const link = getByText('Composer link');
    fireEvent.click(link);
    fireEvent.click(link, { metaKey: true });
    expect(surfaceClick).toHaveBeenCalledTimes(2);
    fireEvent(link, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(mocks.openBrowserPane).not.toHaveBeenCalled();
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });
  it('delivers an agent URL through the same preference', async () => {
    mocks.prefs.linkOpenTarget = 'external';
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ request: { kind: 'open_url', id: 'request', url: 'https://example.com/agent', expiresAt: Date.now() + 30000 } }) } as Response);
    await act(async () => { render(<Harness />); });
    expect(mocks.openExternal).toHaveBeenCalledWith('https://example.com/agent');
    expect(mocks.openBrowserPane).not.toHaveBeenCalled();
  });
  const respond = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;
  const acks = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/ack'))
    .map(([url, init]) => [String(url).replace(/^.*\/ui-commands\//, ''), JSON.parse(String((init as RequestInit).body))]);
  const command = { kind: 'manage_threads', callerNodeId: 'n', target: 'thread', operation: 'pin', treeId: 't2', rootNodeId: 'r2' };
  it('runs a claimed thread command with the window\'s own actions and acknowledges what came of it', async () => {
    mocks.executeThreadCommand.mockReturnValueOnce({ status: 'applied' });
    vi.mocked(fetch).mockImplementation(async (url) => String(url).endsWith('/claim')
      ? respond({ request: { ...command, id: 'cmd-1', expiresAt: Date.now() + 30000 } }) : respond({ accepted: true }));
    await act(async () => { render(<Harness />); });
    expect(mocks.executeThreadCommand).toHaveBeenCalledTimes(1);
    expect(mocks.executeThreadCommand.mock.calls[0]![0]).toMatchObject({ operation: 'pin', treeId: 't2' });
    expect(acks()).toEqual([['cmd-1/ack', { treeId: 'tree', status: 'applied' }]]);
  });
  it('acknowledges an expired command as failed without running it', async () => {
    vi.mocked(fetch).mockImplementation(async (url) => String(url).endsWith('/claim')
      ? respond({ request: { ...command, id: 'cmd-2', expiresAt: Date.now() - 1 } }) : respond({ accepted: true }));
    await act(async () => { render(<Harness />); });
    expect(mocks.executeThreadCommand).not.toHaveBeenCalled();
    expect(acks()).toMatchObject([['cmd-2/ack', { treeId: 'tree', status: 'failed' }]]);
  });
  it('opens agent URLs from a backend that has only open-url/claim', async () => {
    mocks.prefs.linkOpenTarget = 'external';
    vi.mocked(fetch).mockImplementation(async (url) => String(url).endsWith('/ui-commands/claim')
      ? respond('Cannot POST', 404) : respond({ request: { id: 'old', url: 'https://example.com/older', expiresAt: Date.now() + 30000 } }));
    await act(async () => { render(<Harness />); });
    expect(mocks.openExternal).toHaveBeenCalledWith('https://example.com/older');
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url).replace(/^.*\/workspaces\/p\//, ''))).toEqual(['ui-commands/claim', 'open-url/claim']);
  });
  it('starts a remote claim poll only after the remote paints', async () => {
    vi.useFakeTimers();
    const original = { ...mocks.project };
    try {
      mocks.project.id = backendEntityId('remote-claim', 'ws');
      mocks.project.backendConnectionId = 'remote-claim';
      await act(async () => { render(<Harness />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(fetch).not.toHaveBeenCalled();
      await act(async () => { markRemoteFirstPaint('remote-claim'); });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain('/ui-commands/claim');
    } finally {
      Object.assign(mocks.project, original);
      resetRemoteFirstPaint();
      vi.useRealTimers();
    }
  });
  describe('while the background feed says when a command waits', () => {
    const claims = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/ui-commands/claim')).length;
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    let feed: ReturnType<typeof openUiCommandFeed>;
    beforeEach(() => { vi.useFakeTimers(); feed = openUiCommandFeed('local'); });
    afterEach(() => { feed.close(); vi.useRealTimers(); });

    it('claims at once for each frame and otherwise asks four times a minute, not thirty', async () => {
      await act(async () => { render(<Harness />); });
      await act(async () => { feed.waiting(); });
      const opened = claims();
      await wait(60_000);
      expect(claims() - opened).toBeLessThanOrEqual(4);
      const before = claims();
      await act(async () => { feed.waiting(); });
      expect(claims()).toBe(before + 1);
      // Another connection's command is not this workspace's.
      const other = openUiCommandFeed('conn-r');
      await act(async () => { other.waiting(); });
      other.close();
      expect(claims()).toBe(before + 1);
    });

    it('takes every waiting command without a pause between them', async () => {
      mocks.prefs.linkOpenTarget = 'external';
      await act(async () => { render(<Harness />); });
      await act(async () => { feed.waiting(); });
      const queue = ['a', 'b', 'c'].map((name) => ({ kind: 'open_url', id: name, url: `https://example.com/${name}`, expiresAt: Date.now() + 30_000 }));
      vi.mocked(fetch).mockImplementation(async () => respond({ request: queue.shift() ?? null }));
      await act(async () => { feed.waiting(); feed.waiting(); feed.waiting(); });
      await wait(100);
      expect(mocks.openExternal.mock.calls.map(([url]) => url)).toEqual(['a', 'b', 'c'].map((name) => `https://example.com/${name}`));
    });

    it('goes back to the two-second poll when the feed ends or a claim fails', async () => {
      await act(async () => { render(<Harness />); });
      await act(async () => { feed.waiting(); });
      vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
      await act(async () => { feed.waiting(); });
      let before = claims();
      await wait(2_000);
      expect(claims(), 'a failed claim is tried again soon').toBe(before + 1);
      before = claims();
      await act(async () => { feed.close(); });
      expect(claims(), 'claims at once: a frame may have been lost with the feed').toBe(before + 1);
      await wait(10_000);
      expect(claims()).toBe(before + 6);
    });

    it('claims as a hidden window comes back into view', async () => {
      await act(async () => { render(<Harness />); });
      await act(async () => { feed.waiting(); });
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      try {
        let before = claims();
        await act(async () => { feed.waiting(); });
        await wait(30_000);
        expect(claims(), 'a hidden window claims nothing').toBe(before);
        before = claims();
        visibility.mockReturnValue('visible');
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(claims()).toBe(before + 1);
      } finally {
        visibility.mockRestore();
      }
    });
  });
});
