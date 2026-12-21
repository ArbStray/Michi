import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  botTaskKey, type BotCreateInput, type BotListItem, type BotTaskDto, type BotTaskRef, type BotUpdateInput,
} from 'michi-shared';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { useNow } from '../../../hooks/useNow';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { botActionError } from '../../../services/api/bots';
import { openBotConversation } from '../../../state/bots/botDestination';
import { botBranchKey, dispatchBotRoute, useBotRoute, type BotPage } from '../../../state/bots/botRoute';
import {
  allLoadedTasks, archiveBotAction, createBotAction, findBotTask, getBotStore, loadBotLedger, loadBotTasks, loadBots, loadOlderBotLedger, markBotTaskDoneAction,
  stopBotTaskAction, updateBotAction, useBotLedger, useBotStore, useBotTasks, useBots,
} from '../../../state/bots/botStore';
import { conversationTitle } from '../../../state/branchAnchors';
import { useNodesSelector, useOptionalChatProjects } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { requestAllTasks } from '../../../state/pages/allTasksNav';
import { isBotTaskGoalMessage } from '../../../state/bots/selectors';
import { TranscriptHeaderMessageContext, type TranscriptHeaderMessage } from '../transcriptHeaderMessage';
import { isSystemWorkspace } from '../../../state/assistant/systemWorkspace';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { SkeletonList } from '../../ui/Loading';
import { BotAvatar } from './BotAvatar';
import { BotBranchDetail } from './BotBranchDetail';
import { BotConversation } from './BotConversation';
import type { BotModeSlots, BotTaskView } from './BotMode';
import { BotLedgerView } from './BotLedgerView';
import { BotList, orderBots } from './BotList';
import { BotReceiptContext, type BotReceiptHost } from './botReceipt';
import { BotSettings } from './BotSettings';
import { BotTaskDetail, type BotTaskSource } from './BotTaskDetail';
import { ownerWord, type BotFace, type BotFaceLookup, type BotSource } from './botTaskParts';
import { BotTasksPanel } from './BotTasksPanel';
import type { BotWorkspaceOption } from './botDraft';
import { NewBotForm } from './NewBotForm';

/**
 * What fills Bot mode: the Bot list, each Bot's main chat with its task
 * receipts, Tasks, a task with its Steps and session, a branch of any of
 * those conversations, the ledger, and the two forms. Data comes from the Bot store (state/bots/botStore.ts), which
 * the background feed keeps current; where each part goes is BotMode's.
 */

// ---------------------------------------------------------------- dialogs

type BotDialog = { kind: 'new' } | { kind: 'settings'; botId: string } | null;

let dialog: BotDialog = null;
const dialogListeners = new Set<() => void>();
const subscribeDialog = (listener: () => void) => { dialogListeners.add(listener); return () => { dialogListeners.delete(listener); }; };
const getDialog = () => dialog;

/** Opens New Bot or a Bot's settings; null closes it. One at a time per window. */
export function openBotDialog(next: BotDialog): void {
  dialog = next;
  for (const listener of [...dialogListeners]) listener();
}

// ---------------------------------------------------------------- shared reads

function faceOf(bot: Pick<BotListItem, 'name' | 'shape' | 'color'>): BotFace {
  return { name: bot.name, avatar: <BotAvatar shape={bot.shape} color={bot.color} size="sm" /> };
}

function useBotFace(): BotFaceLookup {
  const { bots } = useBots();
  return useMemo(() => {
    const faces = new Map(bots.map((bot) => [bot.id, faceOf(bot)]));
    return (botId: string) => faces.get(botId) ?? null;
  }, [bots]);
}

function useWorkspaceOptions(): BotWorkspaceOption[] {
  const projects = useOptionalChatProjects()?.projects;
  return useMemo(() => (projects ?? [])
    .filter((project) => !project.archivedAt && !isSystemWorkspace(project) && (!project.backendConnectionId || project.backendConnectionId === LOCAL_BACKEND_CONNECTION_ID))
    .map((project) => ({ id: project.id, name: project.name })), [projects]);
}

/** A conversation's name as this window holds it; null when it holds none. */
const titleIn = (nodes: Record<string, ChatNodeState>, nodeId: string | null): string | null => {
  const node = nodeId ? nodes[nodeId] : undefined;
  return node ? conversationTitle(node) : null;
};

/** What the panel's Back says: the list, or the task or branch, it returns to. */
function useBackLabel(page: BotPage | null): string {
  const store = useBotStore();
  const branchId = page?.kind === 'branch' ? page.nodeId : null;
  const branchTitle = useNodesSelector((nodes) => titleIn(nodes, branchId));
  // The panel's Back from a task or a branch opened in the main chat returns to its list (botRoute 'back').
  if (!page || page.kind === 'tasks' || page.kind === 'chat') return 'Tasks';
  if (page.kind === 'ledger') return 'Ledger';
  if (page.kind === 'branch') return branchTitle ?? 'Back';
  return findBotTask(store, page.task)?.title ?? 'Back';
}

// ---------------------------------------------------------------- slots

export function useBotModeSlots({ onSearch }: { onSearch?: () => void } = {}): BotModeSlots {
  const { bots, status } = useBots();
  // Every Bot's tasks, so a receipt, ⌘K and a handed-out task find theirs.
  useEffect(() => {
    for (const bot of bots) if (!getBotStore().tasks[bot.id]) void loadBotTasks(bot.id);
  }, [bots]);
  const empty = status === 'loading' || status === 'idle' ? null : 'No Bots yet';
  return useMemo<BotModeSlots>(() => ({
    botList: <BotListSlot onSearch={onSearch} />,
    mainChat: (botId) => <BotMainChat botId={botId} />,
    mainCaption: (botId) => <BotCaption botId={botId} />,
    task: (task, view) => <BotTaskSlot key={botTaskKey(task)} taskRef={task} view={view} />,
    taskCaption: (task) => <BotTaskCaption taskRef={task} />,
    branch: (nodeId, view) => <BotBranchSlot key={botBranchKey(nodeId)} nodeId={nodeId} view={view} />,
    tasks: (botId) => <BotTasksSlot botId={botId} onSearch={onSearch} />,
    ledger: (botId) => <BotLedgerSlot botId={botId} />,
    empty,
  }), [empty, onSearch]);
}

function BotListSlot({ onSearch }: { onSearch?: () => void }) {
  const { bots, status } = useBots();
  const route = useBotRoute();
  const now = useNow(30_000);
  return (
    <BotList bots={bots} currentBotId={route.hostBotId} status={status === 'idle' ? 'loading' : status} now={now}
      onSelect={(botId) => dispatchBotRoute({ type: 'selectBot', botId })}
      onSearch={() => onSearch?.()}
      onNewBot={() => openBotDialog({ kind: 'new' })}
      onRetry={() => { void loadBots(); }} />
  );
}

function BotCaption({ botId }: { botId: string }) {
  const bot = useBots().bots.find((entry) => entry.id === botId);
  if (!bot) return null;
  return (
    <span className="bot-mode__who">
      <BotAvatar shape={bot.shape} color={bot.color} size="sm" />
      <span className="bot-mode__who-name">{bot.name}</span>
    </span>
  );
}

function BotMainChat({ botId }: { botId: string }) {
  const { bots, status } = useBots();
  const store = useBotStore();
  const route = useBotRoute();
  const botFace = useBotFace();
  const bot = bots.find((entry) => entry.id === botId);
  const currentKey = route.panel?.kind === 'task' ? botTaskKey(route.panel.task) : null;
  const host = useMemo<BotReceiptHost>(() => ({
    hostBotId: botId,
    botFace,
    taskFor: (ref) => findBotTask(store, ref),
    currentKey,
    // G14: only the receipt (or the Tasks row) opens the task.
    onOpen: (task, ownerBotId) => dispatchBotRoute({ type: 'openTask', task, ownerBotId }),
  }), [botFace, botId, currentKey, store]);
  if (!bot) {
    return status === 'ready' ? null : <SkeletonList variant="side" label="Loading…" onRetry={() => { void loadBots(); }} />;
  }
  return (
    <BotReceiptContext.Provider value={host}>
      <BotConversation nodeId={bot.mainNodeId} />
    </BotReceiptContext.Provider>
  );
}

function BotTasksSlot({ botId, onSearch }: { botId: string; onSearch?: () => void }) {
  const entry = useBotTasks(botId);
  const bot = useBots().bots.find((item) => item.id === botId);
  const route = useBotRoute();
  const botFace = useBotFace();
  const now = useNow(30_000);
  if (!bot) return null;
  return (
    <BotTasksPanel
      bot={{ id: bot.id, name: bot.name, avatar: <BotAvatar shape={bot.shape} color={bot.color} size="sm" /> }}
      tasks={entry.tasks}
      outgoing={entry.outgoing}
      now={now}
      botFace={botFace}
      status={entry.status === 'idle' ? 'loading' : entry.status}
      onRetry={() => { void loadBotTasks(botId); }}
      currentTask={route.panel?.kind === 'task' ? route.panel.task : null}
      onOpenTask={(task) => dispatchBotRoute({ type: 'openTask', task })}
      onOpenPages={requestAllTasks}
      onSettings={() => openBotDialog({ kind: 'settings', botId })}
      onClose={() => dispatchBotRoute({ type: 'openPanel', panel: null })}
      onSearchOlder={onSearch}
    />
  );
}

/**
 * Where a task came from (#7): its Bot's main chat, or the conversation that
 * handed it over, by that conversation's title. A handoff names the
 * conversation it was dispatched from when the task recorded one
 * (parentMessage), else the one its result returns to.
 */
function useTaskSource(task: BotTaskDto | null): BotTaskSource | null {
  const { bots } = useBots();
  const store = useBotStore();
  const replyTo = task?.origin === 'handoff' ? task.replyTo : null;
  const sourceNodeId = replyTo ? task?.parentMessage?.nodeId ?? replyTo.nodeId : null;
  const nodeTitle = useNodesSelector((nodes) => (sourceNodeId ? nodes[sourceNodeId]?.title ?? null : null));
  if (!task) return null;
  if (replyTo) {
    const fromMain = bots.find((bot) => bot.id === replyTo.botId)?.mainNodeId === sourceNodeId;
    const parentTask = replyTo.task && sourceNodeId === replyTo.nodeId ? findBotTask(store, replyTo.task) : null;
    return { botId: replyTo.botId, parentTitle: fromMain ? null : nodeTitle || parentTask?.title || null };
  }
  return task.origin === 'bot' ? { botId: task.botId, parentTitle: null } : null;
}

function BotTaskSlot({ taskRef, view }: { taskRef: BotTaskRef; view: BotTaskView }) {
  const store = useBotStore();
  const route = useBotRoute();
  const phone = usePhoneLayout();
  const botFace = useBotFace();
  const { bots } = useBots();
  const task = findBotTask(store, taskRef);
  const source = useTaskSource(task);
  const back = useBackLabel(view.backPage);
  const [notice, setNotice] = useState<string | null>(null);
  // The lead shows the goal once (UI05): the session leaves out the message that delivered it.
  const goal = task?.goal ?? '';
  const goalInLead = useCallback<TranscriptHeaderMessage>((message) => isBotTaskGoalMessage({ goal }, message), [goal]);
  const run = useCallback((action: () => Promise<void>, failed: string) => {
    setNotice(null);
    action().catch((error: unknown) => setNotice(botActionError(error, failed)));
  }, []);
  const hostBotId = route.hostBotId ?? task?.botId ?? '';
  const loading = Object.values(store.tasks).some((entry) => entry.status === 'loading' || entry.status === 'idle')
    || bots.some((bot) => !store.tasks[bot.id]);
  if (!task) {
    return loading
      ? <SkeletonList variant="side" label="Loading task…" />
      : <p className="bot-tasks__empty">Task not found</p>;
  }
  const inPanel = view.placement === 'panel';
  const openSource = () => {
    // The reply that dispatched it, where the task recorded one: its conversation opens at that message.
    const parent = task.parentMessage;
    if (parent && openBotConversation(parent.nodeId, { messageId: parent.messageId })) return;
    if (task.replyTo && task.origin === 'handoff') {
      if (task.replyTo.task) dispatchBotRoute({ type: 'openTask', task: task.replyTo.task, ownerBotId: task.replyTo.botId });
      else if (!openBotConversation(task.replyTo.nodeId)) dispatchBotRoute({ type: 'selectBot', botId: task.replyTo.botId });
    } else {
      dispatchBotRoute({ type: 'selectBot', botId: task.botId });
    }
  };
  const approval = task.request?.kind === 'approval' ? task.request.approval : undefined;
  const judge = botFace(task.botId)?.name ?? 'Bot';
  const permissionNote = approval?.reason ? (
    <span className="bot-task-request-note">
      <strong>{judge}</strong>
      {approval.recommendation === 'recommend_allow' ? ' suggests Allow' : approval.recommendation === 'recommend_deny' ? ' suggests Deny' : ''}
      {': '}{approval.reason}
    </span>
  ) : null;
  return (
    <BotTaskDetail
      task={task}
      hostBotId={hostBotId}
      botFace={botFace}
      backLabel={back}
      onBack={inPanel ? () => dispatchBotRoute({ type: 'back' }) : undefined}
      onStop={() => run(() => stopBotTaskAction(task), 'Couldn’t stop.')}
      onMarkDone={() => run(() => markBotTaskDoneAction(task), 'Couldn’t mark done.')}
      onOpenBeside={inPanel && !phone ? () => dispatchBotRoute({ type: 'promoteTask', task: task.ref }) : undefined}
      onClose={inPanel ? () => dispatchBotRoute({ type: 'openPanel', panel: null }) : undefined}
      onOpenBot={(botId) => dispatchBotRoute({ type: 'selectBot', botId })}
      source={source}
      onOpenSource={source ? openSource : undefined}
      notice={notice}
      conversation={(lead) => (
        <TranscriptHeaderMessageContext.Provider value={goalInLead}>
          <BotConversation nodeId={task.sessionNodeId} header={lead} permissionNote={permissionNote} />
        </TranscriptHeaderMessageContext.Provider>
      )}
    />
  );
}

/**
 * A branch of a Bot's conversation, in the panel or on a phone page. Whose
 * it is and what it hangs under are the conversation's own: its Bot (a branch
 * inherits it), and the conversation above it, named as a task names its
 * source: the Bot's main chat, a task by its title, or a branch by its own.
 */
function BotBranchSlot({ nodeId, view }: { nodeId: string; view: BotTaskView }) {
  const store = useBotStore();
  const route = useBotRoute();
  const botFace = useBotFace();
  const { bots } = useBots();
  const back = useBackLabel(view.backPage);
  const title = useNodesSelector((nodes) => titleIn(nodes, nodeId));
  const botId = useNodesSelector((nodes) => nodes[nodeId]?.botId ?? null);
  const parentId = useNodesSelector((nodes) => nodes[nodeId]?.parentNodeId ?? null);
  const parentTitle = useNodesSelector((nodes) => titleIn(nodes, parentId));
  const inPanel = view.placement === 'panel';
  let source: BotSource | null = null;
  if (botId && parentId) {
    const fromMain = bots.some((bot) => bot.mainNodeId === parentId);
    const fromTask = allLoadedTasks(store).find((task) => task.sessionNodeId === parentId);
    source = { botId, parentTitle: fromMain ? null : fromTask?.title ?? parentTitle };
  }
  const openSource = () => {
    if (parentId && !openBotConversation(parentId) && botId) dispatchBotRoute({ type: 'selectBot', botId });
  };
  return (
    <BotBranchDetail
      title={title ?? 'Branch'}
      owner={botId && botId !== route.hostBotId ? { botId } : null}
      botFace={botFace}
      source={source}
      backLabel={back}
      onBack={inPanel ? () => dispatchBotRoute({ type: 'back' }) : undefined}
      onClose={inPanel ? () => dispatchBotRoute({ type: 'openPanel', panel: null }) : undefined}
      onOpenBot={(id) => dispatchBotRoute({ type: 'selectBot', botId: id })}
      onOpenSource={source ? openSource : undefined}
      conversation={(lead) => <BotConversation nodeId={nodeId} header={lead} />}
    />
  );
}

function BotTaskCaption({ taskRef }: { taskRef: BotTaskRef }) {
  const store = useBotStore();
  const route = useBotRoute();
  const botFace = useBotFace();
  const task = findBotTask(store, taskRef);
  if (!task) return null;
  const owner = task.botId !== route.hostBotId ? botFace(task.botId) : null;
  return (
    <span className="bot-mode__who">
      <span className="bot-mode__who-name" title={task.title}>{task.title}</span>
      {owner && <span className="bot-mode__who-owner">· {ownerWord(owner.name)}</span>}
    </span>
  );
}

function BotLedgerSlot({ botId }: { botId: string }) {
  const entry = useBotLedger(botId);
  const bot = useBots().bots.find((item) => item.id === botId);
  const phone = usePhoneLayout();
  const now = useNow(30_000);
  if (!bot) return null;
  return (
    <BotLedgerView
      bot={bot}
      lines={entry.lines}
      cursorSeq={entry.cursorSeq}
      nextBefore={entry.nextBefore}
      status={entry.status === 'idle' ? 'loading' : entry.status}
      loadingOlder={entry.loadingOlder}
      now={now}
      onOpenSource={(line) => {
        if (line.task) dispatchBotRoute({ type: 'openTask', task: line.task, ownerBotId: line.botId });
        else if (line.nodeId) openBotConversation(line.nodeId, line.messageId ? { messageId: line.messageId } : {});
      }}
      onLoadOlder={(before) => { void loadOlderBotLedger(botId, before); }}
      onRetry={() => { void loadBotLedger(botId); }}
      onBack={phone ? undefined : () => dispatchBotRoute({ type: 'openPanel', panel: 'tasks' })}
    />
  );
}

// ---------------------------------------------------------------- forms

/** New Bot and Bot settings, mounted once by Bot mode's main area. */
export function BotModeDialogs() {
  const open = useSyncExternalStore(subscribeDialog, getDialog, getDialog);
  if (!open) return null;
  return open.kind === 'new' ? <NewBotDialog /> : <BotSettingsDialog key={open.botId} botId={open.botId} />;
}

const asError = (error: unknown, failed: string) => new Error(botActionError(error, failed));

function NewBotDialog() {
  const { bots } = useBots();
  const workspaces = useWorkspaceOptions();
  const activeProjectId = useOptionalChatProjects()?.activeProjectId ?? null;
  const create = async (input: BotCreateInput) => {
    let bot;
    try { bot = await createBotAction(input); } catch (error) { throw asError(error, 'Couldn’t create the Bot.'); }
    openBotDialog(null);
    dispatchBotRoute({ type: 'selectBot', botId: bot.id });
  };
  return <NewBotForm bots={bots} workspaces={workspaces} currentWorkspaceId={activeProjectId} onCreate={create} onClose={() => openBotDialog(null)} />;
}

function BotSettingsDialog({ botId }: { botId: string }) {
  const { bots } = useBots();
  const bot = bots.find((entry) => entry.id === botId) ?? null;
  const workspaces = useWorkspaceOptions();
  const others = useMemo(() => { const { builtin, others: rest } = orderBots(bots.filter((entry) => entry.id !== botId)); return [...builtin, ...rest]; }, [bots, botId]);
  if (!bot) return null;
  const save = async (input: BotUpdateInput) => {
    try { return await updateBotAction(botId, input); } catch (error) { throw asError(error, 'Couldn’t save.'); }
  };
  const archive = async () => {
    const ok = await confirmDialog({ title: `Archive ${bot.name}?`, message: 'Its chats and tasks stay.', confirmLabel: 'Archive' });
    if (!ok) return;
    try { await archiveBotAction(botId); } catch (error) { throw asError(error, 'Couldn’t archive.'); }
    openBotDialog(null);
  };
  return (
    <BotSettings bot={bot} otherBots={others} workspaces={workspaces} onSave={save}
      onClose={() => openBotDialog(null)}
      onOpenLedger={() => { openBotDialog(null); dispatchBotRoute({ type: 'openPanel', panel: 'ledger' }); }}
      onArchive={bot.builtin ? undefined : archive} />
  );
}

/** The first Bot a window lands on when it has none: Michi, then the others in order. */
export function firstBotId(bots: readonly BotListItem[]): string | null {
  const { builtin, others } = orderBots(bots);
  return builtin[0]?.id ?? others[0]?.id ?? null;
}
