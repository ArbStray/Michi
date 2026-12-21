import type { Response } from 'express';
import { getNode, type NodeRow } from '../../repository/nodes';
import { getNodeSessionBinding } from '../../repository/ownership';

export class BotSettingsError extends Error {
  readonly code = 'bot_settings';
  constructor() { super('Change it in Bot settings'); }
}

export function assertChatSettingsEditable(node: NodeRow | null): void {
  if (node?.bot_id) throw new BotSettingsError();
}

export function refuseBotSettings(res: Response, identifier: string, userId?: string | null): boolean {
  const binding = getNodeSessionBinding(identifier, userId);
  if (!binding || !getNode(binding.nodeId)?.bot_id) return false;
  res.status(409).json({ error: 'Change it in Bot settings', code: 'bot_settings' });
  return true;
}

/** Session-open requests may repeat the persisted profile, but cannot choose another one. */
export function refuseBotSelection(res: Response, node: NodeRow, body: Record<string, unknown>, userId?: string | null): boolean {
  if (!node.bot_id) return false;
  const fields: Record<string, unknown> = {
    runtimeId: node.runtime_id, providerId: node.provider_id, modelId: node.model_id, model: node.model_id,
    reasoning: node.reasoning, permissionMode: node.permission_mode, approveForMe: node.permission_approve_for_me === 1,
  };
  const changed = Object.entries(fields).some(([key, value]) => body[key] !== undefined && (body[key] ?? null) !== (value ?? null));
  if (!changed && !body.agentDefinitionId && !body.modeId && body.manualModelSelection !== true) return false;
  return refuseBotSettings(res, node.id, userId);
}
