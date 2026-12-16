/**
 * What the user message of a CR follow's wake turn records
 * (`DurableMessageMetadata.crWake`): Michi woke the chat because a CR it
 * follows changed (backend services/crFollow/). The message's text is the
 * prompt the agent got; windows draw its source line ("From CR-…"). It is
 * Michi's message, never the person's (pages/chatBlocks.ts
 * CHAT_SENT_BY_MICHI_KEYS).
 *
 * It names the comments by their REMOTE refs (r3p2) and the analyzers by id,
 * as the prompt does, never by their text: the source line reads the
 * comments themselves from the CR when it is unfolded.
 */
import { isCrId } from './review';
import { REMOTE_COMMENT_REF } from './reviewDrafts';

/** The changes a CR follow wakes its chat for. */
export const CR_WAKE_EVENT_KINDS = ['comment', 'analyzer', 'conflict', 'approved', 'mergeable'] as const;
export type CrWakeEventKind = (typeof CR_WAKE_EVENT_KINDS)[number];

/** Refs and analyzer ids a wake's metadata keeps at most (the prompt names as many). */
export const CR_WAKE_REFS_KEPT = 10;

export interface CrWakeSource {
  cr: string;
  /** The kinds of change this wake tells, in CR_WAKE_EVENT_KINDS order. */
  events: CrWakeEventKind[];
  /** The new comments' REMOTE refs (r3p2), at most CR_WAKE_REFS_KEPT; absent in wakes recorded before they were kept. */
  comments?: string[];
  /** How many new comments the wake tells, when more than `comments` names. */
  commentCount?: number;
  /** The required analyzers that failed, by id. */
  analyzers?: string[];
}


const ANALYZER_ID = /^[\w .:/@-]{1,80}$/;

export function parseCrWakeSource(value: unknown): CrWakeSource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { cr, events, comments, commentCount, analyzers } = value as Record<string, unknown>;
  if (!isCrId(cr)) return undefined;
  const listed = Array.isArray(events) ? events : [];
  const refs = Array.isArray(comments)
    ? comments.filter((ref): ref is string => typeof ref === 'string' && REMOTE_COMMENT_REF.test(ref)).slice(0, CR_WAKE_REFS_KEPT)
    : [];
  const ids = Array.isArray(analyzers)
    ? analyzers.filter((id): id is string => typeof id === 'string' && ANALYZER_ID.test(id)).slice(0, CR_WAKE_REFS_KEPT)
    : [];
  const count = typeof commentCount === 'number' && Number.isInteger(commentCount) && commentCount > refs.length ? commentCount : undefined;
  return {
    cr,
    events: CR_WAKE_EVENT_KINDS.filter((kind) => listed.includes(kind)),
    ...(refs.length > 0 ? { comments: refs } : {}),
    ...(count !== undefined ? { commentCount: count } : {}),
    ...(ids.length > 0 ? { analyzers: ids } : {}),
  };
}

// ── The CRs a chat follows, for its CR strip (GET /api/cr-follows) ──────────

/**
 * One CR a chat follows, as Michi last saw it: from the Companion's CR poll
 * (`cr:<id>:mine`) and the smart link cache, never a read of its own. Fields
 * nobody has read yet are null.
 */
export interface CrFollowStripEntry {
  cr: string;
  revision: number | null;
  title: string;
  /** Approvals met of those its reviewer rules ask for; null when not known. */
  approvals: { met: number; required: number } | null;
  /** Approved, when the count is not known. */
  approved: boolean;
  /** Required analyzers whose last run failed, by name. */
  failedChecks: string[];
  /** Reviewer threads waiting on the author's reply. */
  newComments: number;
}

export interface CrFollowsResponse {
  /** The chat's follows still watching, oldest first; merged or closed CRs are left out. */
  crs: CrFollowStripEntry[];
}
