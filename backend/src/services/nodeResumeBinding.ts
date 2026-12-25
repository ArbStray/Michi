// The resume binding a node row stores, normalized one way for both writers (the main
// thread's repository and the DB worker) and for the route's skip-unchanged check.
// It takes the caller's handle and imports no database module, so the worker stays lean.
import type { DatabaseSync } from 'node:sqlite';

export interface ResumeBindingFields {
  acp_session_id: string;
  runtime_id: string;
  runtime_engine?: string | null;
  provider_id?: string | null;
  model_id?: string | null;
  reasoning?: string | null;
  resume_fingerprint?: string | null;
  current_mode_id?: string | null;
}

export function normalizeResumeBinding(nodeId: string, fields: ResumeBindingFields) {
  const externalSessionId = (fields.runtime_id === 'codex' || fields.runtime_id === 'claude') && fields.acp_session_id !== nodeId
    ? fields.acp_session_id : null;
  return {
    acp_session_id: fields.acp_session_id,
    external_session_id: externalSessionId,
    runtime_id: fields.runtime_id,
    runtime_engine: fields.runtime_id === 'kiro' ? fields.runtime_engine ?? 'v2' : null,
    provider_id: fields.provider_id ?? null,
    model_id: fields.model_id ?? null,
    reasoning: fields.reasoning ?? null,
    resume_fingerprint: fields.resume_fingerprint ?? null,
    current_mode_id: fields.current_mode_id ?? null,
  };
}

export function writeNodeResumeBinding(db: DatabaseSync, nodeId: string, fields: ResumeBindingFields): void {
  const binding = normalizeResumeBinding(nodeId, fields);
  // A resumed session may not report its mode. Keep the stored mode until the session supplies one;
  // another runtime's (or Kiro engine's) mode is not this session's.
  const result = db.prepare(`
    UPDATE nodes
       SET acp_session_id = ?,
           external_session_id = ?,
           runtime_id = ?,
           runtime_engine = ?,
           provider_id = ?,
           model_id = ?,
           reasoning = ?,
           resume_fingerprint = ?,
           current_mode_id = CASE WHEN runtime_id IS NULL
               OR (runtime_id = ? AND COALESCE(runtime_engine, 'v2') = COALESCE(?, 'v2'))
             THEN COALESCE(?, current_mode_id) ELSE ? END
     WHERE id = ?
  `).run(
    binding.acp_session_id,
    binding.external_session_id,
    binding.runtime_id,
    binding.runtime_engine,
    binding.provider_id,
    binding.model_id,
    binding.reasoning,
    binding.resume_fingerprint,
    binding.runtime_id,
    binding.runtime_engine,
    binding.current_mode_id,
    binding.current_mode_id,
    nodeId,
  );
  if (!result.changes) throw new Error(`Cannot persist resume binding: node ${nodeId} does not exist`);
}
