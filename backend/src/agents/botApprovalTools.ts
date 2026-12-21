import { botApprovals } from '../services/bots/approvals';
import { botApprovalAnswers } from '../services/bots/approvalAnswers';
import { BotError, type BotCaller } from '../services/bots/contract';
import { BOT_APPROVAL_VERDICTS, type BotApprovalVerdict } from 'michi-shared';
import type { McpTextResult } from './tools/types';

export function judgeBotApproval(caller: BotCaller, args: Record<string, unknown>): McpTextResult {
  if (typeof args.request_id !== 'string' || typeof args.reason !== 'string'
    || !BOT_APPROVAL_VERDICTS.includes(args.verdict as BotApprovalVerdict)) {
    throw new BotError('invalid', 'request_id, verdict and reason are required.');
  }
  botApprovals.judge(caller, args.request_id, args.verdict as BotApprovalVerdict, args.reason, botApprovalAnswers);
  return { content: [{ type: 'text', text: 'ok' }] };
}
