import express from 'express';
import { AcpRegistryError, type AcpRegistryService } from '../agents/acpRegistryAgents';
import { requireLocalControlRequest } from './middleware/localControl';
import { log } from '../services/logger';

/**
 * ACP Registry agents (owner 2026-12-10), Settings' routes for phase 2:
 *
 *   GET    /acp-registry?refresh=1           the listing (installability, installed, updateAvailable)
 *   POST   /acp-registry/install {id, confirm} 202 { job }; 409 confirmation_required without confirm: true
 *   POST   /acp-registry/update {id, confirm?} 202 { job }; 409 confirmation_required when host or kind changed
 *   DELETE /acp-registry/agents/:id          removes it; its chats stay readable
 *   GET    /acp-registry/agents/:id/status   version, auth methods, ready / needs_sign_in / unavailable
 *   GET    /acp-registry/jobs/:id            an install's or update's progress, to poll
 *
 * The routes change software on this machine, so like self-update they take
 * the local Michi app or an authenticated remote session only. Opening the
 * listing runs the update check at most once a day; refresh=1 fetches the
 * index now (the user asked). Nothing installs or updates on its own.
 */
export function setupAcpRegistryRoutes(service: AcpRegistryService): express.Router {
  const router = express.Router();
  router.use('/acp-registry', requireLocalControlRequest, (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  const fail = (res: express.Response, error: unknown) => {
    if (error instanceof AcpRegistryError) {
      res.status(error.status).json({ error: error.message, code: error.code, ...error.body });
      return;
    }
    log.warn('http', 'ACP Registry request failed', { error: (error as Error).message });
    res.status(500).json({ error: (error as Error).message || 'The ACP Registry request failed' });
  };
  const agentId = (value: unknown): string | null =>
    typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value) ? value : null;

  router.get('/acp-registry', async (req, res) => {
    try { res.json(await service.list({ refresh: req.query.refresh === '1' || req.query.refresh === 'true' })); } catch (error) { fail(res, error); }
  });
  router.post('/acp-registry/install', (req, res) => {
    const id = agentId(req.body?.id);
    if (!id) { res.status(400).json({ error: 'id must be a registry agent id' }); return; }
    try { res.status(202).json({ job: service.install(id, req.body?.confirm) }); } catch (error) { fail(res, error); }
  });
  router.post('/acp-registry/update', (req, res) => {
    const id = agentId(req.body?.id);
    if (!id) { res.status(400).json({ error: 'id must be a registry agent id' }); return; }
    try { res.status(202).json({ job: service.update(id, req.body?.confirm) }); } catch (error) { fail(res, error); }
  });
  router.delete('/acp-registry/agents/:id', async (req, res) => {
    const id = agentId(req.params.id);
    if (!id) { res.status(400).json({ error: 'id must be a registry agent id' }); return; }
    try { await service.remove(id); res.json({ removed: true }); } catch (error) { fail(res, error); }
  });
  router.get('/acp-registry/agents/:id/status', (req, res) => {
    const id = agentId(req.params.id);
    if (!id) { res.status(400).json({ error: 'id must be a registry agent id' }); return; }
    try { res.json(service.status(id)); } catch (error) { fail(res, error); }
  });
  router.get('/acp-registry/jobs/:id', (req, res) => {
    const id = agentId(req.params.id);
    const job = id ? service.job(id) : null;
    if (!job) { res.status(404).json({ error: 'No install or update of that agent ran since Michi started', code: 'not_found' }); return; }
    res.json({ job });
  });
  return router;
}
