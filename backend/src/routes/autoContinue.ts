import express from 'express';
import type { AutoContinue } from '../services/autoContinue';
import { requireNodeOwner } from './middleware/ownership';

const TURN_ID_MAX = 200;

/**
 * The continuation Michi waits to start for a conversation's failed turn
 * (services/autoContinue.ts), for its failed line. Owner-scoped like the
 * chat routes; neither reaches outside this machine.
 *
 *   GET  /nodes/:nodeId/auto-continue          -> { turnId, plan } | { plan: null }
 *   POST /nodes/:nodeId/auto-continue/decline  { turnId } -> { withdrawn: boolean }
 *
 * The GET answers once a sign-in check the failure started has answered, so
 * a window asking right after the failure sees a Auth pause. Decline is the
 * line's Don't resume: that turn is not continued by itself any more.
 */
export function setupAutoContinueRoutes(autoContinue: Pick<AutoContinue, 'planFor' | 'decline'>): express.Router {
  const router = express.Router();
  router.get('/nodes/:nodeId/auto-continue', requireNodeOwner, async (req, res) => {
    try {
      const waiting = await autoContinue.planFor(req.params.nodeId);
      res.json(waiting ?? { plan: null });
    } catch {
      res.status(500).json({ error: 'Unable to read the continuation' });
    }
  });
  router.post('/nodes/:nodeId/auto-continue/decline', requireNodeOwner, async (req, res) => {
    const turnId: unknown = req.body?.turnId;
    if (typeof turnId !== 'string' || !turnId || turnId.length > TURN_ID_MAX) {
      res.status(400).json({ error: 'turnId is required' });
      return;
    }
    try {
      res.json({ withdrawn: await autoContinue.decline(req.params.nodeId, turnId) });
    } catch {
      res.status(500).json({ error: 'Unable to withdraw the continuation' });
    }
  });
  return router;
}
