import express from 'express';
import {
  COMMAND_RUN_ERROR_CODES,
  COMMAND_RUN_ID_PATTERN,
  type CommandRunListResponse,
  type CommandRunStreamEvent,
} from 'michi-shared';
import { isPhoneRequest } from '../services/accessLog';
import { CommandRunError, type CommandRunHost } from '../services/commandRunHost';
import { createSseObserver } from '../services/httpSse';
import { terminalAccessDenial, TERMINAL_ACCESS_MESSAGES, TERMINAL_CLIENT_ID, type TerminalAccess } from './terminalAccess';

/** Uses the same API guards and Terminal setting as the interactive shell. */
export function setupCommandRunRoutes(host: CommandRunHost, access: TerminalAccess): express.Router {
  const router = express.Router();
  const fail = (res: express.Response, error: unknown) => {
    if (error instanceof CommandRunError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
    res.status(500).json({ error: (error as Error).message || 'Command run request failed' });
  };

  router.use('/command-runs', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && req.path === '/') return next();
    const reason = terminalAccessDenial(req, access);
    if (reason) {
      res.status(403).json({ error: TERMINAL_ACCESS_MESSAGES[reason], code: COMMAND_RUN_ERROR_CODES[reason] });
      return;
    }
    const client = req.method === 'GET' || req.method === 'DELETE' ? req.query.clientId : req.body?.clientId;
    if (typeof client !== 'string' || !TERMINAL_CLIENT_ID.test(client)) {
      fail(res, new CommandRunError(COMMAND_RUN_ERROR_CODES.invalid, 400, 'clientId is required'));
      return;
    }
    next();
  });

  router.param('id', (_req, res, next, id: string) => {
    if (!COMMAND_RUN_ID_PATTERN.test(id)) {
      fail(res, new CommandRunError(COMMAND_RUN_ERROR_CODES.invalid, 400, 'Invalid command run id'));
      return;
    }
    next();
  });

  router.get('/command-runs', (req, res) => {
    const reason = terminalAccessDenial(req, access);
    const body: CommandRunListResponse = reason
      ? { available: false, reason, message: TERMINAL_ACCESS_MESSAGES[reason], runs: [] }
      : { available: true, runs: host.list() };
    res.json(body);
  });

  router.post('/command-runs', (req, res) => {
    try { res.json(host.start(req.body)); } catch (error) { fail(res, error); }
  });

  router.get('/command-runs/:id/stream', (req, res) => {
    if (!host.get(req.params.id)) {
      fail(res, new CommandRunError(COMMAND_RUN_ERROR_CODES.notFound, 404, 'This command run is no longer available'));
      return;
    }
    const after = typeof req.query.after === 'string' && /^-?\d+$/.test(req.query.after) ? Number(req.query.after) : -1;
    const instance = typeof req.query.instance === 'string' ? req.query.instance : undefined;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const observer = createSseObserver(res);
    if (!observer.write(': connected\n\n')) return;
    const send = (event: CommandRunStreamEvent) => observer.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    try {
      observer.addCleanup(host.attach(req.params.id, {
        clientId: req.query.clientId as string,
        phone: isPhoneRequest(req.headers),
        send,
        close: () => { observer.close(); res.end(); },
      }, after, instance));
    } catch {
      send({ type: 'closed', reason: 'closed' });
      observer.close(); res.end();
      return;
    }
    observer.heartbeat(': keepalive\n\n', 15_000);
  });

  router.post('/command-runs/:id/stop', (req, res) => {
    try { host.stop(req.params.id); res.json({ ok: true }); } catch (error) { fail(res, error); }
  });

  router.delete('/command-runs/:id', (req, res) => {
    host.clear(req.params.id);
    res.json({ ok: true });
  });

  return router;
}
