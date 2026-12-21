import type { ReactNode } from 'react';
import { useShownInBotMode } from '../../../state/bots/botModeShown';
import TPane from '../TPane';
import { BOT_PANE_CAPABILITIES } from '../paneCapabilities';
import '../chatBubbles.css';

/**
 * A Bot's conversation in Bot mode, its main chat or a task's session: the
 * real pane, so sending, history, message actions and requests behave as in
 * any chat. The model, the permissions and the Bot are changed in the Bot's
 * settings, so their switchers are left out, and Branch is offered only from
 * selected text (paneCapabilities.ts). Its replies and the user's messages
 * sit in bubbles (chatBubbles.css, on Bot mode's root).
 *
 * While it is up on a page that is not hidden, the window counts its
 * conversation as shown (botModeShown.ts), as it does a Dashboard pane's: the
 * Needs you notice, toasts and unread marks leave it to the pane.
 */
export function BotConversation({ nodeId, header, permissionNote, contentMaxWidth }: {
  nodeId: string;
  /** Above the first message, scrolling with it: a task's source, goal and Steps. */
  header?: ReactNode;
  /** In the approval card, beside its command and folder: the Bot's reason (D16). The card's buttons stay its own (D10). */
  permissionNote?: ReactNode;
  contentMaxWidth?: number | null;
}) {
  useShownInBotMode(nodeId);
  return <TPane key={nodeId} nodeId={nodeId} embedded capabilities={BOT_PANE_CAPABILITIES} transcriptHeader={header}
    permissionNote={permissionNote} contentMaxWidth={contentMaxWidth} />;
}
