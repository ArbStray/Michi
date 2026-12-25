/**
 * Cross-machine reads and writes, target side (services/crossMachine/peerReads.ts, peerInbound.ts):
 *   GET  /api/peer/v1/capabilities  the handshake: protocol, machine id and name, operations
 *   POST /api/peer/v1/read          { op, machineId, callerConnectionId, args } → PeerReadResponseV1
 *   POST /api/peer/v1/write         PeerWriteRequestV1 → PeerWriteResponseV1 (P1)
 *   POST /api/peer/v1/request       PeerRequestStatusV1 → PeerWriteResponseV1: a write by its request id
 *   POST /api/peer/v1/replies       PeerRepliesRequestV1 → PeerRepliesResponseV1: the caller's reply queue
 *
 * And for this machine's own windows (not under /peer, so a phone may answer too):
 *   GET  /api/peer-approvals              the new threads other machines ask to start here
 *   POST /api/peer-approvals/:id/decision { decision: 'allow' | 'deny' }
 * Another machine's backend (VIA_HEADER desktop-peer) never answers one: its own request
 * follows this machine's approval setting.
 *
 * No new listener and no new credential: these routes sit behind every /api guard the
 * server mounts before them (the remote-access bearer token, the local origin guard, session
 * auth), exactly as the thread routes the renderer reads do. What they add is narrower than
 * those routes: reads of workspaces whose AI navigation is on, never a temporary chat; a
 * message to a started thread there; new work following this machine's approval setting.
 * A phone (deny-only VIA_HEADER) gets no /peer route: these are backend-to-backend.
 * Not mounted on a cloud (owner-scoped) backend, so a caller there sees an older Michi.
 */

import express from 'express';
import { isPeerReadOperation, type PeerReadRequestV1, type PeerRepliesRequestV1, type PeerRequestStatusV1 } from 'michi-shared';
import { isPhoneRequest, VIA_HEADER } from '../services/accessLog';
import { isCallerConnectionId, peerCapabilities, runPeerRead } from '../services/crossMachine/peerReads';
import { decidePeerApproval, listPeerApprovals, peerWriteStatus, pullPeerReplies, runPeerWrite } from '../services/crossMachine/peerInbound';
import { log } from '../services/logger';
import { resolvePeerApprovalItem } from '../services/companion/sources/michi';
import { getCrossMachineSettings, updateCrossMachineSettings } from '../services/crossMachine/settings';
import { requireUiRequest } from './middleware/uiToken';

const MACHINE_ID = /^[0-9a-f-]{36}$/;

export function setupPeerRoutes(): express.Router {
  const router = express.Router();

  router.use('/cross-machine-settings', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers[VIA_HEADER] === 'desktop-peer') return res.status(403).json({ error: 'Only this machine\'s user changes its request settings' });
    next();
  });
  router.get('/cross-machine-settings', (_req, res) => res.json(getCrossMachineSettings()));
  router.patch('/cross-machine-settings', requireUiRequest(), (req, res) => {
    const requireApproval = req.body?.requireApproval;
    if (typeof requireApproval !== 'boolean') return res.status(400).json({ error: 'requireApproval must be true or false' });
    res.json(updateCrossMachineSettings(requireApproval));
  });

  router.use('/peer', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isPhoneRequest(req.headers)) return res.status(403).json({ error: 'Not available through phone access' });
    next();
  });

  router.get('/peer/v1/capabilities', (_req, res) => {
    res.json(peerCapabilities());
  });

  router.post('/peer/v1/read', async (req, res) => {
    const body = (req.body ?? {}) as Partial<PeerReadRequestV1>;
    if (!isPeerReadOperation(body.op)) return res.status(400).json({ error: 'Unknown read operation' });
    if (!isCallerConnectionId(body.callerConnectionId)) return res.status(400).json({ error: 'callerConnectionId is required' });
    // The caller recorded which machine this connection reaches; a request meant for another stops here.
    if (typeof body.machineId !== 'string' || body.machineId !== peerCapabilities().machineId) {
      return res.status(409).json({ error: 'This request is for another machine', code: 'machine_mismatch' });
    }
    try {
      res.json(await runPeerRead(body.callerConnectionId, body.op, body.args));
    } catch (error) {
      log.warn('http', 'peer read failed', { op: body.op, err: (error as Error).message });
      res.status(500).json({ error: 'The read failed on this machine.' });
    }
  });

  /** The envelope every P1 route shares: the caller's connection, and this machine as the one meant. */
  const envelope = (req: express.Request, res: express.Response): { callerConnectionId: string } | null => {
    const body = (req.body ?? {}) as { machineId?: unknown; callerConnectionId?: unknown };
    if (!isCallerConnectionId(body.callerConnectionId)) {
      res.status(400).json({ error: 'callerConnectionId is required' });
      return null;
    }
    if (typeof body.machineId !== 'string' || body.machineId !== peerCapabilities().machineId) {
      res.status(409).json({ error: 'This request is for another machine', code: 'machine_mismatch' });
      return null;
    }
    return { callerConnectionId: body.callerConnectionId };
  };

  router.post('/peer/v1/write', async (req, res) => {
    const checked = envelope(req, res);
    if (!checked) return;
    try {
      res.json(await runPeerWrite(checked.callerConnectionId, req.body));
    } catch (error) {
      log.warn('http', 'peer write failed', { err: (error as Error).message });
      res.status(500).json({ error: 'The write failed on this machine.' });
    }
  });

  router.post('/peer/v1/request', async (req, res) => {
    if (!envelope(req, res)) return;
    const body = req.body as Partial<PeerRequestStatusV1>;
    if (typeof body.fromMachineId !== 'string' || !MACHINE_ID.test(body.fromMachineId) || typeof body.requestId !== 'string') {
      return res.status(400).json({ error: 'fromMachineId and requestId are required' });
    }
    try {
      res.json(await peerWriteStatus(body.fromMachineId, body.requestId));
    } catch (error) {
      log.warn('http', 'peer request status failed', { err: (error as Error).message });
      res.status(500).json({ error: 'The request could not be read on this machine.' });
    }
  });

  router.post('/peer/v1/replies', (req, res) => {
    if (!envelope(req, res)) return;
    const body = req.body as Partial<PeerRepliesRequestV1>;
    if (typeof body.fromMachineId !== 'string' || !MACHINE_ID.test(body.fromMachineId)
      || typeof body.after !== 'number' || !Number.isSafeInteger(body.after) || body.after < 0) {
      return res.status(400).json({ error: 'fromMachineId and after are required' });
    }
    try {
      res.json({ events: pullPeerReplies(body.fromMachineId, body.after) });
    } catch (error) {
      log.warn('http', 'peer replies failed', { err: (error as Error).message });
      res.status(500).json({ error: 'The replies could not be read on this machine.' });
    }
  });

  // This machine's user answers the new threads other machines ask for.
  router.use('/peer-approvals', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers[VIA_HEADER] === 'desktop-peer') return res.status(403).json({ error: 'Only this machine\'s user answers it' });
    next();
  });

  router.get('/peer-approvals', (_req, res) => {
    res.json({ approvals: listPeerApprovals() });
  });

  router.post('/peer-approvals/:id/decision', async (req, res) => {
    const decision = (req.body as { decision?: unknown } | undefined)?.decision;
    if (decision !== 'allow' && decision !== 'deny') return res.status(400).json({ error: 'decision must be allow or deny' });
    try {
      const id = String(req.params.id);
      const result = await decidePeerApproval(id, decision);
      if (result.status === 'not_found') return res.status(404).json({ error: 'No such request' });
      // Answered now or before: Today's row for it goes now, not on a later poll.
      try { resolvePeerApprovalItem(id); } catch (error) { log.warn('http', 'peer approval item not resolved', { err: (error as Error).message }); }
      if (result.status === 'already') return res.status(409).json({ error: 'Already answered', state: result.state });
      res.json({ state: result.state });
    } catch (error) {
      log.warn('http', 'peer approval failed', { err: (error as Error).message });
      res.status(500).json({ error: 'The answer could not be recorded.' });
    }
  });

  return router;
}
