import { Router, type Request } from 'express';
import { BOT_ROUTES, type BotTaskDto, type BotTaskRef } from 'michi-shared';
import { requestAgentOwner } from '../services/agentOwner';
import { BotError } from '../services/bots/contract';
import { botTasks } from '../services/bots/tasks';
import { botLedger } from '../services/bots/ledger';
import { liveBot } from '../services/bots/tasks/store';
import { pageBody, pageErrors, pageId, pageQuery, route } from './pageRouteKit';

/**
 * Bot tasks, Steps and ledger API (shared BOT_ROUTES: tasks, task, markDone,
 * stop, ledger). Lane B2 implements it; routes/bots.ts (lane B1) mounts it.
 */
export function setupBotTaskRoutes(): Router {
  const router = Router();
  const owner = (req: Request) => requestAgentOwner((req as Request & { user?: { id: string } }).user?.id);
  const bot = (req: Request) => liveBot(owner(req), pageId(req.params.botId, 'botId')).id;
  const integer = (value: unknown, name: string): number => {
    const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    if (!Number.isSafeInteger(n) || (n as number) < 1) throw new BotError('invalid', `Invalid ${name}`);
    return n as number;
  };
  const requireTask = (req: Request, source: Record<string, unknown>): BotTaskDto => {
    const botId = bot(req);
    const ref: BotTaskRef = { workspaceId: pageId(source.workspaceId, 'workspaceId'), databaseId: pageId(source.databaseId, 'databaseId'), rowId: pageId(req.params.rowId, 'rowId') };
    const task = botTasks.get(owner(req), ref);
    if (!task || task.botId !== botId) throw new BotError('not_found', 'Task not found');
    return task;
  };
  router.get(BOT_ROUTES.tasks, route((req, res) => {
    pageQuery(req, []);
    res.json(botTasks.listForBot(owner(req), bot(req)));
  }));
  router.get(BOT_ROUTES.task, route((req, res) => {
    pageQuery(req, ['workspaceId', 'databaseId']);
    res.json({ task: requireTask(req, req.query) });
  }));
  router.post(BOT_ROUTES.markDone, route((req, res) => {
    pageQuery(req, []);
    const body = pageBody(req, ['workspaceId', 'databaseId', 'expectRev']);
    const task = requireTask(req, body);
    res.json({ task: botTasks.markDone(owner(req), task.ref, {
      result: null, by: 'user', ...(body.expectRev === undefined ? {} : { expectRev: integer(body.expectRev, 'expectRev') }),
    }) });
  }));
  router.post(BOT_ROUTES.stop, route((req, res) => {
    pageQuery(req, []);
    const task = requireTask(req, pageBody(req, ['workspaceId', 'databaseId']));
    res.json({ task: botTasks.stop(owner(req), task.ref) });
  }));
  router.get(BOT_ROUTES.ledger, route((req, res) => {
    pageQuery(req, ['before', 'limit']);
    const botId = bot(req);
    res.json(botLedger.page(owner(req), botId, botId, {
      ...(req.query.before === undefined ? {} : { before: integer(req.query.before, 'before') }),
      ...(req.query.limit === undefined ? {} : { limit: integer(req.query.limit, 'limit') }),
    }));
  }));
  router.use(pageErrors('Bot task request failed', error => error instanceof BotError ? ({
    status: { not_found: 404, forbidden: 403, conflict: 409, invalid: 400, layer: 400, unavailable: 503 }[error.code],
    code: error.code, message: error.message,
  }) : null));
  return router;
}
