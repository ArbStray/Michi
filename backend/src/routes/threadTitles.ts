import { Router } from 'express';
import { isCheckinNodeId } from 'michi-shared';
import type { GenerateTitleOptions } from '../agents/types';
import { getNode, listMessages, type MessageRow } from '../services/dbRepository';
import { getAgentConfig } from '../services/agentConfig';
import { requestAgentOwnerOrNull } from '../services/agentOwner';
import { getRuntime } from '../agents/registry';
import { log } from '../services/logger';
import { requireNodeOwner } from './middleware/ownership';

/** What a chat is titled from: its user messages as shown, and the text the first one quotes. */
export interface ChatTitleSource {
  runtimeId: string;
  userText: string;
  contextText?: string;
}

function quotedTextOf(message: MessageRow): string | undefined {
  if (!message.metadata) return undefined;
  try {
    const quoted = (JSON.parse(message.metadata) as { quotedText?: unknown }).quotedText;
    return typeof quoted === 'string' && quoted.trim() ? quoted.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A chat's title source, the way a turn's sidecar title reads its message
 * (agents/chatTurnContext.ts `titleSourceOf`), over every user message so
 * far, oldest first: a title made again names what the chat became. Null
 * for a chat that is gone; `empty` for one with nothing the user wrote.
 */
export function chatTitleSource(nodeId: string, userId?: string): ChatTitleSource | null | 'empty' {
  const node = getNode(nodeId);
  if (!node || node.deleted_at) return null;
  const messages = listMessages(nodeId, userId).filter((message) => message.role === 'user' && message.content.trim());
  if (messages.length === 0) return 'empty';
  const contextText = quotedTextOf(messages[0]);
  return {
    runtimeId: node.runtime_id || getAgentConfig(userId).runtime,
    userText: messages.map((message) => message.content.trim()).join('\n\n'),
    ...(contextText ? { contextText } : {}),
  };
}

export interface ThreadTitleRouteDeps {
  source?: typeof chatTitleSource;
  /** The runtime's own title call; undefined when it has none. */
  generator?: (runtimeId: string) => ((options: GenerateTitleOptions) => Promise<string | null>) | undefined;
}

const runtimeGenerator: NonNullable<ThreadTitleRouteDeps['generator']> = (runtimeId) => {
  const runtime = getRuntime(runtimeId);
  return runtime?.generateTitle ? (options) => runtime.generateTitle!(options) : undefined;
};

/**
 * POST /nodes/:nodeId/title: a title for the chat made now, by the same
 * call that titles a new chat beside its first turn (each runtime's
 * generateTitle, on its title model). It answers `{ title }` and stores
 * nothing: the client saves it as it saves a rename, or keeps the one it has.
 */
export function setupThreadTitleRoutes(deps: ThreadTitleRouteDeps = {}): Router {
  const source = deps.source ?? chatTitleSource;
  const generator = deps.generator ?? runtimeGenerator;
  const router = Router();
  router.post('/nodes/:nodeId/title', requireNodeOwner, async (req, res) => {
    const { nodeId } = req.params;
    // Check-ins keep the title their job gives them.
    if (!nodeId || nodeId.length > 128 || isCheckinNodeId(nodeId)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const userId = req.user?.id;
    const found = source(nodeId, userId);
    if (!found) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (found === 'empty') {
      res.status(409).json({ error: 'Nothing to title yet', code: 'empty' });
      return;
    }
    const generate = generator(found.runtimeId);
    if (!generate) {
      res.status(409).json({ error: 'This chat’s runtime doesn’t make titles', code: 'unsupported' });
      return;
    }
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const title = (await generate({
        userText: found.userText,
        contextText: found.contextText,
        ownerUserId: requestAgentOwnerOrNull(userId),
        signal: controller.signal,
      }))?.trim();
      if (!title) {
        res.status(502).json({ error: 'Couldn’t make a title', code: 'no_title' });
        return;
      }
      res.json({ title });
    } catch (error) {
      log.warn('chat', 'title regeneration failed', { nodeId, runtimeId: found.runtimeId, error: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) res.status(502).json({ error: 'Couldn’t make a title', code: 'no_title' });
    }
  });
  return router;
}
