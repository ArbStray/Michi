import type { BotTaskDto } from 'michi-shared';
import { botServices, BotError, type BotCaller, type BotServices } from '../services/bots';
import { botReadExclusions, carryBotReadScope } from '../services/bots/readScope';
import { acceptBotTaskMessage, failBotTaskDelivery } from '../services/bots/taskLifecycle';
import { startUnderRestoreLock } from './requestedTurnStart';
import { threadMessagingDeps } from './threadMessageTool';
import { carrySenderTrust } from './threadMessageWakes';
import type { BotToolContext } from './botTools';
import { latestTurnId } from '../services/bots/nodeRows';

/** Also carries scope when a scoped main-chat turn opens ordinary child work. */
export function inheritedBotReadExclusions(caller: BotCaller, services: BotServices): string[] {
  return [...new Set([
    ...(services.registry.get(caller.ownerUserId, caller.botId)?.readExclusions ?? []),
    ...(services === botServices ? botReadExclusions(caller.nodeId, caller.turnId) : caller.carriedReadExclusions ?? []),
  ])];
}

export async function deliverBotTask(
  caller: BotCaller, task: BotTaskDto, text: string, id: string, ctx: BotToolContext, services: BotServices = botServices,
): Promise<void> {
  acceptBotTaskMessage(caller.ownerUserId, task.sessionNodeId, false, services.tasks);
  const previous = services === botServices ? latestTurnId(task.sessionNodeId) : undefined;
  const fail = (error: unknown) => {
    if (services === botServices) {
      const latest = latestTurnId(task.sessionNodeId);
      if (latest && latest !== id && latest !== previous) return;
    }
    failBotTaskDelivery(caller.ownerUserId, task.sessionNodeId, error, services.tasks);
  };
  try {
    const deps = ctx.messaging === undefined ? threadMessagingDeps() : ctx.messaging;
    if (!deps) throw new BotError('unavailable', 'Task session delivery is unavailable.');
    if (services === botServices) carryBotReadScope(task.sessionNodeId, '', inheritedBotReadExclusions(caller, services));
    const session = await deps.ensureSession({
      ownerUserId: caller.ownerUserId, workspaceId: task.ref.workspaceId, nodeId: task.sessionNodeId,
    });
    if (!session) throw new BotError('unavailable', 'The task session could not be restored.');
    const release = await deps.acquireRestoreLock(task.sessionNodeId);
    const start = startUnderRestoreLock(release, session, deps.isLiveSession, () => {
      carrySenderTrust(caller.nodeId, caller.turnId, { nodeId: task.sessionNodeId, turnId: id }, session.runtimeId);
      return deps.startTurn({
        chatId: session.id, nodeId: task.sessionNodeId, ownerUserId: caller.ownerUserId,
        turnId: id, text, displayText: text, session,
        userMetadata: { threadMessage: { fromNodeId: caller.nodeId, fromTitle: 'Bot', hop: 1 } },
      });
    });
    // A queue may reject after this tool returns. Runtime error outcomes are
    // handled by onTurnFinalized; a rejected start has no terminal event.
    void start.catch(fail);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        start.then(started => { void started.done.catch(() => {}); }),
        new Promise<void>(resolve => { timer = setTimeout(resolve, deps.startWaitMs); timer.unref?.(); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (error) {
    fail(error);
    if (error instanceof BotError) throw error;
    throw new BotError('unavailable', error instanceof Error ? error.message : 'The task turn could not start.');
  }
}
