import { randomUUID } from 'node:crypto';
import { BOT_LIMITS, clipCodePoints, codePoints, type BotStep, type BotTaskRef } from 'michi-shared';
import { getDb, runInTransaction } from '../db';
import { BotError, type BotStepService } from './contract';
import { requireTask, touchTask } from './tasks/store';

interface StepRecord {
  id: string; seq: number; text: string; result: string | null; status: BotStep['status'];
  request_id: string | null; closed_by: BotStep['closedBy']; created_at: number; updated_at: number;
}
const dto = (s: StepRecord): BotStep => ({
  id: s.id, seq: s.seq, text: s.text, result: s.result, status: s.status, requestId: s.request_id,
  closedBy: s.closed_by, createdAt: s.created_at, updatedAt: s.updated_at,
});
function textLimit(value: string, max: number, field: string): void {
  const n = codePoints(value);
  if (!value.trim() || n > max) throw new BotError('invalid', `${field} length ${n}; supply 1–${max} code points`);
}
function step(id: string): BotStep {
  return dto(getDb().prepare('SELECT * FROM task_steps WHERE id=?').get(id) as unknown as StepRecord);
}
function replay(ref: BotTaskRef, key: string): BotStep | null {
  if (!key.trim()) throw new BotError('invalid', 'sourceKey is required');
  const row = getDb().prepare(`SELECT s.* FROM task_steps s WHERE s.database_id=? AND s.row_id=?
    AND (s.source_key=? OR s.id=(SELECT step_id FROM bot_step_writes WHERE database_id=? AND row_id=? AND source_key=?))`)
    .get(ref.databaseId, ref.rowId, key, ref.databaseId, ref.rowId, key) as StepRecord | undefined;
  return row ? dto(row) : null;
}
function receipt(ref: BotTaskRef, key: string, id: string): void {
  getDb().prepare('INSERT INTO bot_step_writes(database_id,row_id,source_key,step_id) VALUES(?,?,?,?)')
    .run(ref.databaseId, ref.rowId, key, id);
}
function writable(owner: string, ref: BotTaskRef): void {
  const task = requireTask(owner, ref);
  if (!['running', 'asking_bot', 'waiting_user'].includes(task.state)) throw new BotError('invalid', 'Continue the task before recording a step');
}
function add(ref: BotTaskRef, text: string, result: string | null, sourceKey: string): BotStep {
  const id = `step-${randomUUID()}`, now = Date.now();
  getDb().prepare(`INSERT INTO task_steps(id,database_id,row_id,source_key,text,result,status,closed_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, ref.databaseId, ref.rowId, sourceKey, text, result,
      result === null ? 'running' : 'done', result === null ? null : 'system', now, now);
  receipt(ref, sourceKey, id);
  return step(id);
}
export const botSteps: BotStepService = {
  list(owner, ref) {
    requireTask(owner, ref);
    return (getDb().prepare('SELECT * FROM task_steps WHERE database_id=? AND row_id=? ORDER BY seq DESC')
      .all(ref.databaseId, ref.rowId) as unknown as StepRecord[]).map(dto);
  },
  start(owner, ref, input) {
    return runInTransaction(() => {
      requireTask(owner, ref);
      const prior = replay(ref, input.sourceKey); if (prior) return prior;
      writable(owner, ref);
      textLimit(input.text, BOT_LIMITS.stepText, 'text');
      if (getDb().prepare("SELECT 1 FROM task_steps WHERE database_id=? AND row_id=? AND status='waiting'")
        .get(ref.databaseId, ref.rowId)) throw new BotError('invalid', 'Answer the pending request before starting another step');
      getDb().prepare("UPDATE task_steps SET status='done',closed_by='system',updated_at=? WHERE database_id=? AND row_id=? AND status='running'")
        .run(Date.now(), ref.databaseId, ref.rowId);
      const made = add(ref, input.text, null, input.sourceKey);
      touchTask(owner, ref);
      return made;
    });
  },
  finish(owner, ref, input) {
    return runInTransaction(() => {
      requireTask(owner, ref);
      const prior = replay(ref, input.sourceKey); if (prior) return prior;
      writable(owner, ref);
      textLimit(input.result, BOT_LIMITS.stepResult, 'result');
      const current = this.list(owner, ref).find(s => s.status === 'running');
      if (!current) throw new BotError('invalid', 'No running step; call step_start before step_finish');
      getDb().prepare("UPDATE task_steps SET status='done',result=?,closed_by='bot',updated_at=? WHERE id=?")
        .run(input.result, Date.now(), current.id);
      receipt(ref, input.sourceKey, current.id);
      touchTask(owner, ref);
      return step(current.id);
    });
  },
  waitOn(owner, ref, requestId) {
    return runInTransaction(() => {
      writable(owner, ref);
      if (!requestId.trim()) throw new BotError('invalid', 'requestId is required');
      const steps = this.list(owner, ref);
      const prior = steps.find(s => s.requestId === requestId);
      if (prior) return prior;
      const waiting = steps.find(s => s.status === 'waiting');
      if (waiting) throw new BotError('invalid', 'A step already waits on another request');
      const current = steps.find(s => s.status === 'running');
      if (!current) return null;
      getDb().prepare("UPDATE task_steps SET status='waiting',request_id=?,updated_at=? WHERE id=?").run(requestId, Date.now(), current.id);
      touchTask(owner, ref);
      return step(current.id);
    });
  },
  answer(owner, ref, requestId, conclusion, by) {
    return runInTransaction(() => {
      const task = requireTask(owner, ref);
      if (!['running', 'asking_bot', 'waiting_user'].includes(task.state)) return null;
      const waiting = this.list(owner, ref).find(s => s.status === 'waiting' && s.requestId === requestId);
      if (!waiting) return null;
      getDb().prepare("UPDATE task_steps SET status='done',result=?,closed_by=?,updated_at=? WHERE id=?")
        .run(clipCodePoints(conclusion, BOT_LIMITS.stepResult), by, Date.now(), waiting.id);
      touchTask(owner, ref);
      return step(waiting.id);
    });
  },
  recordHandoffResult(owner, ref, input) {
    return runInTransaction(() => {
      requireTask(owner, ref);
      const prior = replay(ref, input.sourceKey); if (prior) return prior;
      writable(owner, ref);
      textLimit(input.text, BOT_LIMITS.stepText, 'text');
      textLimit(input.result, BOT_LIMITS.stepResult, 'result');
      const made = add(ref, input.text, input.result, input.sourceKey);
      touchTask(owner, ref);
      return made;
    });
  },
};
