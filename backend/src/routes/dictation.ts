import express from 'express';
import { DICTATION_CHUNK_MAX_BYTES, isDictationLanguage, type DictationErrorCode, type DictationErrorResponse, type DictationStartResponse } from 'michi-shared';
import { DictationSessions } from '../services/dictation/dictationSessions';
import { createSseObserver } from '../services/httpSse';

function fail(res: express.Response, status: number, error: string, code: DictationErrorCode = 'unavailable') {
  res.status(status).json({ error, code } satisfies DictationErrorResponse);
}

function decodePcm(value: unknown) {
  if (typeof value !== 'string' || !value.length || value.length > 4 * Math.ceil(DICTATION_CHUNK_MAX_BYTES / 3)) return;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length <= DICTATION_CHUNK_MAX_BYTES && bytes.length % 2 === 0 && bytes.toString('base64') === value) return bytes;
}

export function setupDictationRoutes(sessions = new DictationSessions()) {
  const router = express.Router();
  router.use('/dictation', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.param('id', (_req, res, next, id: string) => {
    if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)) return fail(res, 400, 'Invalid dictation id');
    if (!sessions.get(id)) return fail(res, 404, 'Dictation session not found');
    next();
  });
  router.get('/dictation/status', (_req, res) => res.json(sessions.status()));
  router.post('/dictation', (req, res) => {
    const language = req.body?.language;
    if (language !== undefined && !isDictationLanguage(language)) return fail(res, 400, 'Unknown dictation language');
    const result = sessions.start(language);
    if (result.code) {
      const status = result.code === 'sign_in' ? 401 : result.code === 'not_enabled' ? 403 : 503;
      return fail(res, status, 'Could not start dictation', result.code);
    }
    res.json({ id: result.id } satisfies DictationStartResponse);
  });
  router.get('/dictation/:id/stream', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const observer = createSseObserver(res);
    observer.addCleanup(sessions.get(req.params.id)!.attach({
      send: event => { observer.write(`data: ${JSON.stringify(event)}\n\n`); },
      close: () => { observer.close(); res.end(); },
    }));
  });
  router.post('/dictation/:id/audio', (req, res) => {
    const pcm = decodePcm(req.body?.pcm);
    if (!pcm || !Number.isSafeInteger(req.body?.seq)) return fail(res, 400, 'Invalid audio chunk');
    const error = sessions.get(req.params.id)!.audio(req.body.seq, pcm);
    if (error === 'conflict') return fail(res, 409, 'Audio chunk is out of sequence or dictation has ended');
    if (error === 'too_long') return fail(res, 400, 'Dictation exceeded the audio limit', error);
    res.sendStatus(204);
  });
  router.post('/dictation/:id/end', (req, res) => { sessions.get(req.params.id)!.end(); res.sendStatus(204); });
  router.delete('/dictation/:id', (req, res) => { sessions.get(req.params.id)!.cancel(); res.sendStatus(204); });
  return router;
}
