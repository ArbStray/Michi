import { createContext, useContext } from 'react';
import { BOT_RECEIPT_TOOLS, botTaskKey, parseBotReceiptOutput, type BotReceiptOutput, type BotTaskDto, type BotTaskRef } from 'michi-shared';
import type { ToolCallState } from '../../../state/chatTypes';
import { michiToolNamed, normalizeToolResultEnvelope } from '../../../lib/turnPageReceipt';
import { BotTaskReceipt } from './BotTaskReceipt';
import type { BotFaceLookup } from './botTaskParts';

/**
 * Task receipts in a Bot's main chat (UI03): what a reply's open_task,
 * handoff or say_to_task call returned, drawn as the task it names. Only a
 * main chat in Bot mode provides the host below; anywhere else the calls stay
 * ordinary tool rows. Opening a receipt opens its task beside the chat; the
 * dispatch itself opens nothing (G14).
 */
export interface BotReceiptHost {
  hostBotId: string;
  botFace: BotFaceLookup;
  /** The live task, once a list holds it. */
  taskFor: (ref: BotTaskRef) => BotTaskDto | null;
  /** The task open beside the chat, by botTaskKey. */
  currentKey: string | null;
  onOpen: (ref: BotTaskRef, ownerBotId: string) => void;
}

export const BotReceiptContext = createContext<BotReceiptHost | null>(null);

export const useBotReceiptHost = (): BotReceiptHost | null => useContext(BotReceiptContext);

const RECEIPT_TOOLS = [...BOT_RECEIPT_TOOLS];

/** The task a finished receipt tool call returned; null for any other call. */
export function parseBotTaskReceipt(tool: Pick<ToolCallState, 'status' | 'title' | 'inputJson' | 'output'>): BotReceiptOutput | null {
  if (tool.status !== 'completed' || !michiToolNamed(tool, RECEIPT_TOOLS)) return null;
  for (const value of normalizeToolResultEnvelope(tool.output)) {
    const receipt = parseBotReceiptOutput(value);
    if (receipt) return receipt;
  }
  return null;
}

export function BotReceiptRow({ host, receipt }: { host: BotReceiptHost; receipt: BotReceiptOutput }) {
  return (
    <div role="listitem">
      <BotTaskReceipt receipt={receipt} task={host.taskFor(receipt.task)} hostBotId={host.hostBotId} botFace={host.botFace}
        current={host.currentKey === botTaskKey(receipt.task)} onOpen={(ref) => host.onOpen(ref, receipt.botId)} />
    </div>
  );
}
