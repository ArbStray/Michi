import { TURN_ERROR_CODES } from 'michi-shared';
import { getSavedTurn } from '../services/dbRepository';
import { BACKEND_RESTARTED_ERROR, BACKEND_RESTARTED_MESSAGE } from '../services/turnPersistence.recipes';
import { getTurnStreamReplay, turnStreamReplayState } from '../services/repository/turns';
import type { ChatHub, HubSubscriber } from '../agents/chatHub';

const NO_SUBSCRIBER: HubSubscriber = { send: () => {}, close: () => {} };

/**
 * Whether subscribeChatReplay will replay this foreground turn: ChatHub still
 * holds it, or data.db does (turnStreamReplayState). Checked before the route
 * commits its SSE headers, so a gap stays an actionable 410.
 */
export function chatReplayAvailable(hub: ChatHub, nodeId: string, turnId: string, userId?: string): boolean {
    const probe = hub.subscribeTurn(nodeId, turnId, NO_SUBSCRIBER, Number.MAX_SAFE_INTEGER);
    if (probe) {
        probe();
        return true;
    }
    if (hub.isSelfTurn(nodeId, turnId)) return false;
    return turnStreamReplayState(nodeId, turnId, userId) !== null;
}

/**
 * Replay one foreground turn from `fromSeq` (inclusive), after the route's
 * owner and workspace checks: from ChatHub's log while it holds the turn, then
 * from data.db once it was evicted or the process restarted. A stored replay
 * ends as the live stream did, then closes. Null when neither has it.
 */
export function subscribeChatReplay(
    hub: ChatHub, nodeId: string, turnId: string, sub: HubSubscriber, fromSeq: number, userId?: string,
): (() => void) | null {
    const memory = hub.subscribeTurn(nodeId, turnId, sub, fromSeq);
    if (memory) return memory;
    if (hub.isSelfTurn(nodeId, turnId)) return null;
    const replay = getTurnStreamReplay(nodeId, turnId, fromSeq, userId);
    if (!replay) return null;
    for (const event of replay.events) sub.send(event);
    if (replay.restarted) {
        // Startup recovery ended the turn without a frame: send the error the
        // live stream would have, unsequenced so no cursor moves past last_seq.
        sub.send({
            event: 'error',
            data: {
                chatId: nodeId, nodeId, turnId, assistantId: replay.turn.assistant_message_id,
                message: BACKEND_RESTARTED_MESSAGE, code: BACKEND_RESTARTED_ERROR,
                completedAt: replay.turn.completed_at ?? undefined,
            },
        });
    }
    sub.close();
    return () => {};
}

/** Called only after the route authorizes the chat; match the exact node/turn. */
export function chatReplayUnavailable(nodeId: string, turnId: string, selfTurn = false): { error: string; code: string } {
    // Not lost: the window's shared background feed delivers runtime self-turns.
    if (selfTurn) return { error: 'This reply arrives on the background feed.', code: 'turn_background_owned' };
    const turn = getSavedTurn(nodeId, turnId)?.turn;
    if (turn?.status === 'error' && turn.error === BACKEND_RESTARTED_ERROR) {
        return { error: BACKEND_RESTARTED_MESSAGE, code: BACKEND_RESTARTED_ERROR };
    }
    if (turn?.status === 'error' && turn.error) {
        return { error: turn.error, code: TURN_ERROR_CODES.replayUnavailable };
    }
    return {
        error: 'The live reply is no longer available. Reopen the conversation to check its saved state before retrying.',
        code: TURN_ERROR_CODES.replayUnavailable,
    };
}
