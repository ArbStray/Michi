import type { BotTaskRef } from 'michi-shared';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { entityConnectionId } from '../../config/backendIdentity';
import { fetchBotNodeBinding } from '../../services/api/bots';
import { navPageEvent } from '../appEvents';
import { requestMessageJump } from '../sourceNav/sourceNav';
import { dispatchBotRoute } from './botRoute';
import { allLoadedTasks, getBotStore, loadBots, type BotStoreState } from './botStore';

/**
 * Where a conversation belongs in Bot mode: a Bot's main chat, a Bot task
 * (its session), or a branch under either. `botId` is the Bot that owns it.
 */
export type BotDestination =
  | { kind: 'main'; botId: string }
  | { kind: 'task'; botId: string; task: BotTaskRef }
  | { kind: 'branch'; botId: string; nodeId: string };

type BotDestinationLookup = (nodeId: string) => BotDestination | null;

let lookup: BotDestinationLookup | null = null;

/**
 * The one place that knows which conversations are a Bot's: the lane that
 * loads Bots and their tasks registers its lookup here. Until one is
 * registered no conversation is a Bot's and every destination is ordinary.
 * Returns what removes it.
 */
export function registerBotDestinationLookup(next: BotDestinationLookup): () => void {
  lookup = next;
  return () => { if (lookup === next) lookup = null; };
}

/**
 * Opens a Bot's conversation the Bot mode way (owner decision D13): a task
 * or a branch in the current host's right panel, whoever owns it; a main
 * chat as that Bot. False for any other conversation, which the caller opens
 * as before. Call it only while Bot mode is on screen.
 */
export function openBotConversation(nodeId: string, opts: { messageId?: string } = {}): boolean {
  const destination = lookup?.(nodeId) ?? null;
  if (!destination) return false;
  showBotDestination(destination, nodeId, opts.messageId);
  return true;
}

function showBotDestination(destination: BotDestination, nodeId: string, messageId?: string): void {
  if (destination.kind === 'main') dispatchBotRoute({ type: 'selectBot', botId: destination.botId });
  else if (destination.kind === 'task') dispatchBotRoute({ type: 'openTask', task: destination.task, ownerBotId: destination.botId });
  else dispatchBotRoute({ type: 'openBranch', nodeId: destination.nodeId, ownerBotId: destination.botId });
  // The pane carries the jump out once it shows the message, even when it mounts later.
  if (messageId) requestMessageJump(nodeId, messageId);
}

/**
 * The place Bot mode has for a conversation of its own: a live Bot's main
 * chat, a task's session, or a branch under either (owner 2026-12-18). The
 * backend says which it is, so a task this window has not read (an older
 * Done one) is found too. Null for an archived Bot's conversation, and when
 * the backend cannot be asked.
 */
async function ownBotDestination(nodeId: string): Promise<BotDestination | null> {
  try {
    const binding = await fetchBotNodeBinding(nodeId);
    if (!binding) return null;
    if (getBotStore().bots.status !== 'ready') await loadBots();
    if (!getBotStore().bots.bots.some((bot) => bot.id === binding.botId)) return null;
    if (binding.role === 'main') return { kind: 'main', botId: binding.botId };
    if (binding.role === 'branch') return { kind: 'branch', botId: binding.botId, nodeId };
    return binding.task ? { kind: 'task', botId: binding.botId, task: binding.task } : null;
  } catch {
    return null;
  }
}

/**
 * Opens a Bot's conversation from anywhere in Michi (a notification, Today,
 * a link, search; owner 2026-12-18): the Bots area comes on screen and shows
 * it as openBotConversation does, a task or a branch in the current host's
 * panel (D6, D13). `botId` is the conversation's own (ChatNodeState.botId):
 * with none, or for another machine's conversation (Bots live on this
 * window's backend), the answer is false at once and the caller opens it as
 * before. Otherwise the open is taken. Bot mode on screen answers from what
 * it has read, so a branch made a moment ago opens before the backend knows
 * it; else the backend is asked. A conversation Bot mode has no place for
 * (an archived Bot's, a failed read) goes to `ordinary`. Call it only while
 * Settings › Experimental › Bots is on.
 */
export function revealBotConversation(
  nodeId: string,
  opts: { botId: string | null | undefined; messageId?: string; ordinary: () => void },
): boolean {
  if (!opts.botId || entityConnectionId(nodeId) !== LOCAL_BACKEND_CONNECTION_ID) return false;
  const known = lookup?.(nodeId) ?? null;
  if (known) {
    navPageEvent.dispatch({ page: 'bots' });
    showBotDestination(known, nodeId, opts.messageId);
    return true;
  }
  void ownBotDestination(nodeId).then((destination) => {
    if (!destination) {
      opts.ordinary();
      return;
    }
    navPageEvent.dispatch({ page: 'bots' });
    showBotDestination(destination, nodeId, opts.messageId);
  });
  return true;
}

/**
 * A branch just made under a Bot's conversation (a selection's Branch, a
 * card's) opens at once where Bot mode shows a branch: the host's right
 * panel, the main chat staying, or a phone page (spec UI16). `botId` is its
 * parent's, which a branch inherits.
 */
export function openNewBotBranch(nodeId: string, botId: string): void {
  navPageEvent.dispatch({ page: 'bots' });
  showBotDestination({ kind: 'branch', botId, nodeId }, nodeId);
}

/**
 * Where a conversation belongs, from the Bots and tasks this window has
 * read: a Bot's main chat, a task's session, or a branch: a conversation
 * that hangs, through `parentOf`, under one of those. A conversation a task's
 * row lists that is none of these opens that task. Null when it is no Bot's.
 */
export function botDestinationIn(
  store: BotStoreState,
  nodeId: string,
  parentOf: (nodeId: string) => string | null | undefined = () => null,
): BotDestination | null {
  const tasks = allLoadedTasks(store);
  const botOf = (id: string) => store.bots.bots.find((entry) => entry.mainNodeId === id)?.id
    ?? tasks.find((entry) => entry.sessionNodeId === id)?.botId;
  const bot = store.bots.bots.find((entry) => entry.mainNodeId === nodeId);
  if (bot) return { kind: 'main', botId: bot.id };
  const session = tasks.find((entry) => entry.sessionNodeId === nodeId);
  if (session) return { kind: 'task', botId: session.botId, task: session.ref };
  const seen = new Set([nodeId]);
  for (let above = parentOf(nodeId); above && !seen.has(above); above = parentOf(above)) {
    seen.add(above);
    const botId = botOf(above);
    if (botId) return { kind: 'branch', botId, nodeId };
  }
  const listed = tasks.find((entry) => entry.conversationIds.includes(nodeId));
  return listed ? { kind: 'task', botId: listed.botId, task: listed.ref } : null;
}
