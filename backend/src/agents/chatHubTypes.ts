/**
 * ChatHub's public types (chatHub.ts re-exports every one of them): its
 * subscribers and cursors, the turns it starts, what it reports of them, and
 * the persistence port it writes them through.
 */
import type { ChatStreamEvent, DurableMessageMetadata, DurableTurnSnapshot } from "michi-shared";
import type { AgentSession, CancelAck, MaintenanceTurnContext, SkillTurnInvocation } from "./types";
import type { NormalizedEvent } from "../services/chatEvents";
import type { TurnChangeCollector } from '../services/turnChangeCollector';
import type { TurnWriteSnapshot } from '../services/turnStreamEvents';

export interface HubSubscriber {
  send(ev: ChatStreamEvent): void;
  close(): void;
}

/** Window-scoped feed; internal consumers remain self-turn-only by default. */
export interface BackgroundSubscriber {
  send(chatId: string, ev: ChatStreamEvent, selfInitiated?: boolean): void;
  includeForeground?: boolean;
  gap?(chatId: string, durableCursor: BackgroundCursor): void;
  close(): void;
  /** Undefined in desktop mode; fixed authenticated owner in cloud mode. */
  ownerUserId?: string | null;
}

export interface BackgroundCursor {
  turnId: string;
  seq: number;
}

export interface BackgroundSubscribeOptions {
  cursors?: Readonly<Record<string, BackgroundCursor>>;
  /** Latest owner-scoped SQLite cursor, used to distinguish idle from a gap. */
  durableCursors?: Readonly<Record<string, BackgroundCursor>>;
}

/** A node's completion facts (migration 0064), as a turn's `done` frame carries them. */
export interface NodeCompletionFacts {
  nodeCompletionSeq: number;
  nodeSeenCompletionSeq: number;
}

/** What a checkpoint wrote: the assistant row's bytes (coreCheckpointTurn), null for nothing. */
export interface CheckpointWritten {
  payloadBytes: number | null;
}

export interface TurnPersistence {
  begin(snapshot: DurableTurnSnapshot): void | Promise<void>;
  /** Called by the turn's checkpoint scheduler, which reads the snapshot only when it writes. */
  checkpoint(snapshot: TurnWriteSnapshot): void | CheckpointWritten | Promise<CheckpointWritten | void>;
  finalize(snapshot: TurnWriteSnapshot): void | Promise<void>;
  /**
   * The node's completion facts as committed, read once its turn finalized.
   * `done` carries them so a window counts exactly what the server counted;
   * without this (a test harness) the frame carries none.
   */
  completionFacts?(nodeId: string): NodeCompletionFacts | null;
  /**
   * Writes a turn that is already terminal (a posted message) as begin and
   * finalize in ONE transaction (turnPersistence.core coreBeginAndFinalizeTurn).
   * `existing`: the turn, or its message, was already there and nothing was
   * written. Optional so test harnesses that never post need not provide it;
   * postSelfMessage refuses to run without it.
   */
  beginAndFinalize?(snapshot: TurnWriteSnapshot): PostSelfMessageResult | Promise<PostSelfMessageResult>;
  /**
   * A Stop was asked of the running turn: recorded on its receipt before the
   * runtime settles, so a process that dies meanwhile leaves it stopped and
   * startup never continues it (repository recordStopRequested). Optional
   * for test harnesses.
   */
  stopRequested?(turnId: string): void;
}

export interface StartTurnArgs {
  chatId: string;
  nodeId: string;
  text: string;
  displayText?: string;
  enableKiroSidecarTitle?: boolean;
  /** Server-trusted one-shot request; no tools, requests or metadata. */
  quickAnswer?: true;
  userMetadata?: DurableMessageMetadata;
  session: AgentSession;
  turnId?: string;
  ownerUserId?: string | null;
  /** The text came from a person (the composer route), not from an agent. */
  humanOrigin?: boolean;
  /** The skill this message runs, resolved by the route; the runtime receives it as AgentTurnInput.skill. */
  skill?: SkillTurnInvocation;
}

export interface SidecarTitleRequest {
  session: AgentSession;
  nodeId: string;
  /** The user's message as displayed, without mention expansion or attachments. */
  userText: string;
  /** Quoted/selected text the user is replying to, giving the title its subject. */
  contextText?: string;
  /** The chat's owner: a runtime that resolves keys per user titles with theirs. */
  ownerUserId?: string | null;
}

/**
 * Produces a sidebar title while the main turn is still running. Resolves
 * `null` when the runtime has no cheap title path; the hub then relies on
 * the agent's own title sentinel.
 */
export type SidecarTitleGenerator = (request: SidecarTitleRequest) => Promise<string | null>;

export interface StartedTurn {
  turnId: string;
  assistantId: string;
  done: Promise<void>;
}

/**
 * Read-only observation of a chat's most relevant turn, keyed by nodeId.
 * This is a LOCAL type owned by this task (P1-5) — the shared pane-inspection
 * DTO mapping happens elsewhere (P1-2), which maps this shape onto its own
 * contract rather than this file importing one.
 *
 * `inMemoryStatus` and `durableStatus` are DIFFERENT enums with DIFFERENT
 * meanings (see TurnLog.status vs DurableTurnSnapshot.status) — conflating
 * them is exactly how a failed commit gets reported as a success.
 * `inMemoryStatus` is this process's view of the TurnLog; `durableStatus` is
 * the last snapshot.status this process computed, which is NOT the same as
 * "committed to SQLite" — see lastPersistenceError and the restart note on
 * getSnapshot below.
 */
export interface ChatObservationSnapshot {
  chatId: string;
  nodeId: string;
  turnId: string;
  assistantId: string;
  /** TurnLog['status'] — this process's in-memory view of the turn. */
  inMemoryStatus: "active" | "ended" | "error";
  /** log.snapshot.status — the durable-shaped status as last computed by
   * applyTurnEvent in this process. NOT proof of a committed SQLite row;
   * see lastPersistenceError and the restart-honesty note on getSnapshot. */
  durableStatus: DurableTurnSnapshot["status"];
  stopReason?: string;
  error?: string;
  /** Structurally-copied DurableTurnSnapshot — safe for the caller to hold
   * and mutate without affecting ChatHub's own state. */
  snapshot: DurableTurnSnapshot;
  /** Last ASSIGNED seq for this turn (log.nextSeq - 1), in the same shape as
   * BackgroundCursor so a snapshot-then-subscribe handoff can use it as the
   * native watermark without inventing a second cursor shape. -1 when no
   * event has been assigned a seq yet. */
  cursor: { turnId: string; seq: number };
  startedAt: number;
  completedAt?: number;
  /** True when a permission or user-input card is currently unresolved.
   * Only a boolean + a human-readable reason are exposed — never the raw
   * ChatStreamEvent, which may carry permission options / executable
   * actions (design §10 forbids those from reaching an observer). */
  pendingInteraction: { waiting: false } | { waiting: true; reason: string };
  /** Wall-clock time cancel() was invoked for this turn, or null if no
   * cancellation has been requested. Cleared once the turn ends (naturally
   * or via force-finish) or is evicted before it started. */
  cancelRequestedAt: number | null;
  /** Set only by the existing finishWithPersistenceError path. IN-MEMORY
   * ONLY — see the doc-comment on TurnLog.lastPersistenceError. null does
   * NOT mean "committed successfully"; it only means this process never
   * recorded a persistence failure for this turn (which is also true for a
   * turn this process never saw at all, e.g. after a restart). */
  lastPersistenceError: { message: string; recoverable: boolean; occurredAt: number } | null;
  selfInitiated: boolean;
}

export interface StartSelfTurnArgs {
  chatId: string;
  nodeId: string;
  /**
   * Stops the runtime's own turn when the user presses Stop and no session
   * is attached (see session). Without either, Stop only force-finishes the
   * turn in Michi after the cancel timeout.
   */
  cancel?: () => Promise<CancelAck | void> | CancelAck | void;
  ownerUserId?: string | null;
  events: AsyncIterableIterator<NormalizedEvent>;
  /** The manager attaches the native owner so Stop also interrupts work
   * initiated while the runtime was idle. */
  session?: AgentSession;
}

export interface StartRequestedSelfTurnArgs {
  chatId: string;
  nodeId: string;
  ownerUserId?: string | null;
  turnId: string;
  text: string;
  session: AgentSession;
  /** When non-empty, the turn keeps a visible, persisted user message with
   * this text (cross-thread messages). Keep it equivalent to `text` so
   * history reconstruction matches what the runtime received. Retries with
   * the same turnId must pass the same value. */
  displayText?: string;
  userMetadata?: DurableMessageMetadata;
  /** Trusted, server-created maintenance plan bindings for an isolated scheduled session. */
  maintenanceContext?: MaintenanceTurnContext;
  /**
   * Asked once, when the turn's place in the chat's queue comes up, before
   * anything is saved: false withdraws it (the start rejects and nothing is
   * shown or sent). Not asked for a turn that already began.
   */
  shouldStart?: () => boolean;
  /**
   * DESIGN-v2 §3.2: no window ever sees the turn (TurnLog.private): it is
   * broadcast to nobody and left out of every replay. A Companion check-in
   * (W2-G1a) passes it; every turn of a check-in node is private anyway.
   */
  private?: true;
  /**
   * The turn's Michi Memory block as the caller built it, sent as it is
   * without asking the memory injector: a Companion check-in's resident pack
   * (contextBuilder consumer 'checkin', built as it starts); null for none.
   * Omitted: the injector's, as for any turn.
   */
  memoryContext?: string | null;
}

export interface StartedRequestedSelfTurn extends StartedTurn {
  existing: boolean;
}

/** A Stop for one turn (ChatHub.cancel): the running turn, or one that has not started. */
export interface CancelRequest {
  chatId: string;
  turnId: string;
}

/** A message a person steered into a turn (ChatHub.steer); always typed by a person. */
export interface FinalizedTurnSteer {
  messageId: string;
  text: string;
  quotedText: string | null;
  createdAt: number;
}

/**
 * A turn reached its terminal state (ChatHub.onTurnFinalized): after its
 * done or error frame was committed and broadcast, or after its terminal
 * commit failed (persisted false; the turn's begin rows, and so the user's
 * message, were committed before the runtime saw it).
 */
export interface TurnFinalizedEvent {
  chatId: string;
  nodeId: string;
  turnId: string;
  workspaceId: string;
  /** As the route or server caller gave it; null on the desktop. */
  ownerUserId: string | null;
  /** A person typed userText in the composer (StartTurnArgs.humanOrigin). */
  humanOrigin: boolean;
  selfInitiated: boolean;
  /** The user message as displayed: '' when the turn has none. */
  userText: string;
  userMessageId: string | null;
  userMessageAt: number | null;
  /** Text the user selected and replied to. */
  quotedText: string | null;
  steers: FinalizedTurnSteer[];
  /** The visible reply. */
  assistantText: string;
  /** 'ended' after a committed done; 'error' after an error or a failed commit. */
  status: 'ended' | 'error';
  /** The durable outcome; 'error' when the terminal commit failed. */
  outcome: DurableTurnSnapshot['status'];
  /** False when the terminal commit failed. */
  persisted: boolean;
  /** The `done` frame's stop reason (end_turn, max_tokens, cancelled, …); null after an error. */
  stopReason: string | null;
  /** The failure as the turn row keeps it (BACKEND_RESTARTED_ERROR after a shutdown), and the error frame's code. */
  error: string | null;
  errorCode: string | null;
  /** The error frame's `resetsAt`: when the usage limit that refused the turn resets (epoch ms), as the provider said. */
  errorResetsAt: number | null;
  runtimeId: string | null;
  completedAt: number;
  /** The turn's assistant message, as saved. */
  assistantMessageId: string;
  /** What the turn's runtime reported it changed; absent when it reported nothing. */
  changes?: TurnChangeCollector;
}

/**
 * A message Michi posts into a conversation as a turn of its own, complete
 * before anyone sees it (DESIGN-v2 §3.3): a check-in's post (W2-G1a
 * services/companion/posts.ts) or first-run narration. It has no user
 * message and no runtime session.
 */
export interface PostSelfMessageArgs {
  /** The conversation: an assistant conversation that is not a check-in node (`main`). */
  chatId: string;
  nodeId: string;
  /**
   * The turn's id, which makes the post idempotent. A check-in's post is
   * `cmp-post-<runId>` (companionPostId) for turn and message alike; never a
   * check-in's own turn id (`cmp-<runId>`) nor a follow-up's (`cms-<runId>`).
   */
  turnId: string;
  /** The assistant message's id; defaults to turnId (first-run narration passes its `mna-*` id). */
  messageId?: string;
  /**
   * The message's text; FOLLOW-UP sentinels in it become the conversation's
   * chips (sent as a follow_ups frame). TITLE and BRANCH-OVERVIEW sentinels
   * are removed before anything is sent or stored (postVisibleText).
   */
  text: string;
  /**
   * The assistant message's stored metadata. `companionPost` (validated with
   * parseCompanionPostMetadata, stored as parsed) requires both ids to be
   * the post id of its run, and a post id requires it; any other field (such
   * as first-run narration's `metaAgentNarration`) is stored as given. Only
   * `companionPost` travels on the live turn_start (assistantMetadata).
   */
  metadata?: DurableMessageMetadata & Record<string, unknown>;
  /** The conversation's chips after the post, overriding any in the text. */
  followUps?: string[];
  /**
   * Recorded as the turn's untrusted source before it is written (turn_trust,
   * so memory extraction never follows it). A post defaults to
   * `{tool:'companion_post', detail:'checkin'}`; `runtimeId` defaults to 'michi'.
   * Never carried to the conversation's later turns (w4-fix D25).
   */
  untrusted?: { tool: string; detail?: string; runtimeId?: string };
  ownerUserId?: string | null;
  /**
   * Asked once, when the post's place in the conversation's queue comes up,
   * right before anything is written: false withdraws it (`withdrawn`). A
   * check-in's post goes out only while what its memory pack showed holds.
   */
  shouldPost?: () => boolean;
}

/**
 * `existing`: the turn (or its message) was already there; `withdrawn`:
 * shouldPost said no. Nothing was written or broadcast for either.
 */
export type PostSelfMessageResult = 'posted' | 'existing' | 'withdrawn';


/** What whenTurnSettled reports: the turn's committed terminal status, or null when unknown. */
export type SettledTurnStatus = Exclude<DurableTurnSnapshot['status'], 'active'>;

export interface DurableTurnIdentity {
  turnId: string;
  nodeId: string;
  assistantId: string;
  status: "active" | "completed" | "cancelled" | "error";
}

/**
 * Applies a conversation's pending model selection at its next prompt.
 * `hasPending` is synchronous so a turn without a selection starts exactly as
 * it did before: no extra await between the cancel check and send().
 */
export interface PrepareModelTurn {
  hasPending(nodeId: string): boolean;
  apply(nodeId: string, session: AgentSession, ownerUserId: string | null, isCurrent: () => boolean): Promise<{
    session: AgentSession;
    warning?: import('michi-shared').RuntimeWarning;
  }>;
}
