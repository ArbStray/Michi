import { Router } from 'express';
import { BOT_ROUTES, type BotCreateInput, type BotUpdateInput } from 'michi-shared';
import { botServices, BotError, type BotServices } from '../services/bots';
import { latestLiveWorkspaceId } from '../services/bots/nodeRows';
import { requestAgentOwner } from '../services/agentOwner';
import { getNodeSessionBinding } from '../services/repository/ownership';
import { pageBody, pageErrors, pageId, pageQuery, route } from './pageRouteKit';
import { setupBotTaskRoutes } from './botTasks';
import { requireRequestAccess } from './middleware/sessionAccess';

const CREATE_FIELDS = ['name', 'role', 'shape', 'color', 'runtime', 'permissionTier', 'memoryMode', 'memory', 'defaultWorkspaceId', 'readExclusions'];

export function setupBotRoutes(services: BotServices = botServices): Router {
  const router = Router();
  router.use(requireRequestAccess);
  router.get(BOT_ROUTES.list, route(async (req, res) => {
    pageQuery(req, []);
    const owner = requestAgentOwner(req.user?.id);
    const workspaceId = latestLiveWorkspaceId(owner);
    if (workspaceId) await services.registry.ensureBuiltin(owner, workspaceId);
    res.json({ bots: services.registry.list(owner) });
  }));
  router.post(BOT_ROUTES.list, route(async (req, res) => {
    const body = pageBody(req, CREATE_FIELDS);
    res.status(201).json({ bot: await services.registry.create(requestAgentOwner(req.user?.id), body as unknown as BotCreateInput) });
  }));
  router.patch(BOT_ROUTES.one, route((req, res) => {
    const body = pageBody(req, [...CREATE_FIELDS, 'expectRevision']);
    if (!Number.isSafeInteger(body.expectRevision) || (body.expectRevision as number) < 1) {
      throw new BotError('invalid', 'expectRevision must be a positive integer');
    }
    res.json({ bot: services.registry.update(requestAgentOwner(req.user?.id), pageId(req.params.botId, 'botId'), body as unknown as BotUpdateInput) });
  }));
  router.post(BOT_ROUTES.archive, route((req, res) => {
    pageBody(req, []);
    res.json({ bot: services.registry.archive(requestAgentOwner(req.user?.id), pageId(req.params.botId, 'botId')) });
  }));
  router.get(BOT_ROUTES.nodeBinding, route((req, res) => {
    pageQuery(req, []);
    const owner = requestAgentOwner(req.user?.id);
    const id = pageId(req.params.nodeId, 'nodeId');
    if (!getNodeSessionBinding(id, owner)) throw new BotError('not_found', 'Conversation not found');
    const binding = services.nodes.bindingForNode(id, owner);
    res.json({ binding: binding ? { botId: binding.botId, role: binding.role, task: binding.task } : null });
  }));
  router.use(setupBotTaskRoutes());
  router.use(pageErrors('Bot request failed', error => error instanceof BotError ? {
    status: { not_found: 404, forbidden: 403, conflict: 409, invalid: 400, layer: 400, unavailable: 503 }[error.code],
    code: error.code, message: error.message,
  } : null));
  return router;
}
