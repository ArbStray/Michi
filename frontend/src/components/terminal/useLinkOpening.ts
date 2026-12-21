import { useEffect, useRef } from 'react';
import { useChatActions, useChatProjects, useChatNodeReader } from '../../state/chatStore';
import type { UiCommandRequest, UiCommandAck } from 'michi-shared';
import { executeThreadCommand } from '../../state/executeThreadCommand';
import { usePrefs } from '../../state/prefs';
import { getElectron } from '../../lib/electronBridge';
import { webUrl, openExternalUrl, outlookMessageId } from '../../services/openUrl';
import { workspaceBackendApiBase } from '../../config/backendConnections';
import { backendFetch } from '../../services/api/backendRequest';
import { connectionIdFromApiUrl } from '../../config/backendIdentity';
import { remoteFirstPainted, whenRemoteFirstPaint } from '../../state/remoteFirstPaint';

export function useLinkOpening() {
  const { activeProject } = useChatProjects();
  const actions = useChatActions();
  const { openBrowserPane } = actions;
  const getNode = useChatNodeReader();
  const { prefs } = usePrefs();
  const current = useRef({ activeProject, openBrowserPane, actions, getNode, target: prefs.linkOpenTarget });
  current.current = { activeProject, openBrowserPane, actions, getNode, target: prefs.linkOpenTarget };

  useEffect(() => {
    const open = async (value: unknown) => {
      const url = webUrl(value);
      if (!url) return;
      const state = current.current;
      const electron = getElectron();
      if (electron?.openOutlookMessage) {
        const itemId = outlookMessageId(url);
        if (itemId) {
          try {
            if (await electron.openOutlookMessage(itemId)) return;
          } catch { /* An unavailable desktop handler falls back to the original message link. */ }
          if (current.current.activeProject?.id !== state.activeProject?.id
            || current.current.activeProject?.activeTreeId !== state.activeProject?.activeTreeId) return;
        }
      }
      if (state.target !== 'external' && state.activeProject && electron?.browserCreate) state.openBrowserPane(url);
      else openExternalUrl(url);
    };
    const onRequest = (event: Event) => {
      event.preventDefault();
      open((event as CustomEvent<{ url: string }>).detail?.url);
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || (event.type === 'click' ? event.button !== 0 : event.button !== 1)) return;
      const anchor = (event.target as Element)?.closest?.('a[href]') as HTMLAnchorElement | null;
      // A surface marked data-handles-links opens its own (the composer: Cmd/Ctrl+click only).
      if (!anchor || anchor.hasAttribute('download') || anchor.closest('[data-handles-links]')) return;
      const raw = anchor.getAttribute('href') ?? '';
      // Relative links, fragments and application navigation keep their existing handlers.
      if (!/^https?:\/\//i.test(raw)) return;
      const url = webUrl(anchor.href);
      if (!url) return;
      event.preventDefault();
      event.stopPropagation();
      if (anchor.dataset.openExternal === 'true') openExternalUrl(url); else open(url);
    };
    window.addEventListener('michi:open-url', onRequest);
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    const off = getElectron()?.onOpenUrl?.(value => { void open(value); });
    return () => {
      off?.();
      window.removeEventListener('michi:open-url', onRequest);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
    };
  }, []);

  const projectId = activeProject?.id;
  const treeId = activeProject?.activeTreeId;
  const connectionId = activeProject?.backendConnectionId;
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const id = projectId;
    // A backend from before UI commands (another machine not updated yet) has only open-url/claim.
    let urlsOnly = false;
    const poll = async () => {
      try {
        if (document.visibilityState === 'visible') {
          const workspace = `${workspaceBackendApiBase(id)}/workspaces/${encodeURIComponent(id)}`;
          const base = `${workspace}/ui-commands`;
          const claim = (url: string) => backendFetch(url, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ treeId: treeId ?? null }), signal: controller.signal,
          });
          let res = await claim(urlsOnly ? `${workspace}/open-url/claim` : `${base}/claim`);
          if (res.status === 404 && !urlsOnly) {
            const older = await claim(`${workspace}/open-url/claim`);
            if (older.ok) { urlsOnly = true; res = older; }
          }
          if (res.ok) {
            const body = await res.json() as { request: UiCommandRequest | Omit<Extract<UiCommandRequest, { kind: 'open_url' }>, 'kind'> | null };
            const request: UiCommandRequest | null = body.request && !('kind' in body.request) ? { ...body.request, kind: 'open_url' } : body.request;
            const visibleProject = current.current.activeProject;
            const visible = !controller.signal.aborted && document.visibilityState === 'visible'
              && visibleProject?.id === id && (visibleProject.activeTreeId ?? null) === (treeId ?? null)
              && (!request || request.expiresAt > Date.now());
            if (request?.kind === 'open_url' && visible) {
              window.dispatchEvent(new CustomEvent('michi:open-url', { detail: { url: request.url } }));
            } else if (request?.kind === 'manage_threads') {
              let result: UiCommandAck = { status: 'failed', reason: 'The window changed workspace, became hidden or the command expired.' };
              if (visible) {
                try { result = executeThreadCommand(request, visibleProject, current.current.getNode, current.current.actions); }
                catch (error) { result = { status: 'failed', reason: (error as Error).message.slice(0, 1000) || 'Couldn’t apply the command in this window.' }; }
              }
              // A claimed command is never replayed, even if its acknowledgement is lost.
              await backendFetch(`${base}/${encodeURIComponent(request.id)}/ack`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ treeId: treeId ?? null, ...result }),
              });
            }
          }
        }
      } catch { /* A disconnected backend must not trigger an external launch or retry a consumed request. */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
    };
    // A remote's claim poll starts once its conversation has painted; the barrier is bounded.
    const claimConnection = connectionIdFromApiUrl(workspaceBackendApiBase(id));
    if (remoteFirstPainted(claimConnection)) void poll();
    else void whenRemoteFirstPaint(claimConnection).then(() => { if (!controller.signal.aborted) void poll(); });
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId, treeId, connectionId]);
}
