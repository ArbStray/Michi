import { Router } from 'express';
import { isModelPickerPatch } from 'michi-shared';
import { requestOwnerUserId } from '../services/accessPolicy';
import { requireRequestAccess } from './middleware/sessionAccess';
import { modelPickerUsage, readModelPickerPreferences, writeModelPickerPreferences } from '../services/modelPicker';

export function setupModelPickerRoutes(): Router {
  const router = Router();
  router.use('/agent/model-picker', requireRequestAccess);
  router.get('/agent/model-picker', (req, res) => {
    const owner = requestOwnerUserId(req);
    res.json({ usage: modelPickerUsage(owner), preferences: readModelPickerPreferences(owner) });
  });
  router.put('/agent/model-picker', (req, res) => {
    if (!isModelPickerPatch(req.body)) return res.status(400).json({ error: 'Invalid model picker preferences' });
    return res.json(writeModelPickerPreferences(req.body, requestOwnerUserId(req)));
  });
  return router;
}
