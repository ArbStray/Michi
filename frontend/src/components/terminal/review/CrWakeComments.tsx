import type { CrWakeSource, ReviewComment, ReviewThread } from 'michi-shared';
import { useReviewDataPort, useReviewSource } from './reviewDataPort';
import { useBoundReviewOpener } from './reviewChat';
import './review.css';

/* What a CR wake's unfolded source line lists: the new comments it names, each as its writer's
 * initials, where it sits (reconnect.ts:44) and its first sentence. Read when unfolded, from the CR
 * through the Review pane's own reads (reviewDataPort, shared with the pane), never from the message:
 * the agent's prompt names the comments by ref only. */

const initials = (login: string): string => (login.replace(/[^a-z0-9]/gi, '').slice(0, 2) || '?').toUpperCase();

/** A comment's first sentence as plain text: no markdown marks, links as their words. */
function firstSentence(body: string): string {
  const text = body
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const match = /^(.+?[.!?。！？])(?=\s|$)/.exec(text);
  return match ? match[1] : text;
}

function where(thread: ReviewThread): string | null {
  if (!thread.anchor) return null;
  const file = thread.anchor.path.slice(thread.anchor.path.lastIndexOf('/') + 1);
  return `${file}:${thread.anchor.startLine}`;
}

/** The wake's comments in the order it names them; refs the read does not hold are left out. */
function namedComments(threads: readonly ReviewThread[], refs: readonly string[]): Array<{ comment: ReviewComment; thread: ReviewThread }> {
  const byRef = new Map<string, { comment: ReviewComment; thread: ReviewThread }>();
  for (const thread of threads) for (const comment of thread.comments) byRef.set(comment.id, { comment, thread });
  return refs.flatMap((ref) => byRef.get(ref) ?? []);
}

/**
 * The comments list, or `fallback` (the prompt as sent) while the CR cannot be read here or holds
 * none of them. Each row opens the chat's Review at its file.
 */
export function CrWakeComments({ wake, fallback }: { wake: CrWakeSource; fallback: React.ReactNode }) {
  const port = useReviewDataPort();
  const refs = wake.comments ?? [];
  const source = { kind: 'cr' as const, crId: wake.cr };
  const load = useReviewSource(refs.length > 0 ? port : null, source, `cr:${wake.cr}`);
  const openReview = useBoundReviewOpener();
  if (refs.length === 0) return <>{fallback}</>;
  if (load.phase === 'loading') {
    return (
      <ul className="cr-wake-comments" aria-busy="true">
        {refs.slice(0, 3).map((ref) => <li key={ref} className="cr-wake-comment" data-pending><span className="review-crhead__rv" aria-hidden /><span className="cr-wake-comment__bar" /></li>)}
      </ul>
    );
  }
  const found = load.phase === 'loaded' ? namedComments(load.value.threads, refs) : [];
  if (found.length === 0) return <>{fallback}</>;
  return (
    <ul className="cr-wake-comments" data-testid="cr-wake-comments">
      {found.map(({ comment, thread }) => {
        const at = where(thread);
        const row = (
          <>
            <span className="review-crhead__rv" role="img" aria-label={comment.author}>{initials(comment.author)}</span>
            {at && <span className="cr-wake-comment__where">{at}</span>}
            <span className="cr-wake-comment__text">{firstSentence(comment.body)}</span>
          </>
        );
        return (
          <li key={comment.id} className="cr-wake-comment">
            {openReview
              ? (
                <button type="button" className="cr-wake-comment__open" onClick={() => openReview(source, { file: thread.anchor?.path ?? null })}>
                  {row}
                </button>
              )
              : row}
          </li>
        );
      })}
    </ul>
  );
}
