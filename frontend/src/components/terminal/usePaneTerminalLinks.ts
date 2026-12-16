import { useCallback, useRef } from 'react';
import type { Terminal } from '@xterm/xterm';
import { toast } from 'sonner';
import type { TerminalPaneItem } from '../../state/paneItems';
import { useChatActions } from '../../state/chatStore';
import { fetchArtifactHead } from '../../services/api/artifacts';
import { openPreferredUrl } from '../../services/openUrl';
import { attachTerminalLinks, touchScreen } from './terminalLinks';

/**
 * A terminal pane's links (terminalLinks.ts): addresses open as links open
 * anywhere in Michi (Settings › Links), and `path:line` opens the file
 * preview at that line. A path is a link once the pane's workspace has the
 * file. Returns the function a pane calls with its xterm, once it is open.
 */
export function usePaneTerminalLinks(item: Pick<TerminalPaneItem, 'projectId' | 'cwd'>): (terminal: Terminal) => { dispose: () => void } {
  const { openFilePane } = useChatActions();
  const latest = useRef({ item, openFilePane });
  latest.current = { item, openFilePane };
  return useCallback((terminal: Terminal) => attachTerminalLinks(terminal, {
    root: latest.current.item.cwd,
    openUrl: openPreferredUrl,
    openFile: (reference) => {
      try {
        latest.current.openFilePane(reference, { parseSourceLocation: true });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Couldn’t open the file');
      }
    },
    fileExists: async (path) => (await fetchArtifactHead(latest.current.item.projectId, path, 1)).status === 'ok',
    lookAhead: touchScreen(),
  }), []);
}
