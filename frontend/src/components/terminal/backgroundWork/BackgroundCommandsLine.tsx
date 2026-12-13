import { memo, useEffect, useMemo, useState } from 'react';
import { isBackgroundTaskRunning, type BackgroundTaskInfo } from 'michi-shared';
import { useReducedMotion } from '../../../hooks/useReducedMotion';
import { useNow } from '../../../hooks/useNow';
import { useBackgroundTasks } from '../../../state/workflowDomain';
import { LineGlyphSwap, RevealOnShow } from '../agentBlockMotion';
import { CheckIcon, ChevronRightIcon } from '../icons';
import { formatElapsedMs } from '../toolCallGrouping/toolDuration';
import { commandTitle } from './CommandCard';
import { openBackgroundWork } from './backgroundWorkEvents';
import './BackgroundCommandsLine.css';

/** How long a command that finished while the chat sat idle shows its check before the line goes. */
export const COMMAND_DONE_HOLD_MS = 1_200;

/**
 * The commands an agent left running in the background (Claude's
 * `run_in_background`, Monitor), as one line under the conversation's last
 * reply: the pane-title badge alone is easy to miss once the answer says
 * "I'll report when it finishes". Hidden while a turn streams, where the
 * activity line is the pane's one turn signal (UX-AG-03). A click opens the
 * Background work drawer on the command.
 */
// Memoized: the pane re-renders on every streamed chunk, when these props stay
// the same (PaneMessageList.renderPerf keeps the tail from re-rendering then).
export const BackgroundCommandsLine = memo(function BackgroundCommandsLine({ workspaceId, nodeId, streaming }: { workspaceId: string; nodeId: string; streaming: boolean }) {
  const tasks = useBackgroundTasks()(workspaceId, nodeId);
  return <BackgroundCommandsLineView nodeId={nodeId} tasks={tasks} streaming={streaming} />;
});

export function BackgroundCommandsLineView({ nodeId, tasks, streaming }: { nodeId: string; tasks: readonly BackgroundTaskInfo[]; streaming: boolean }) {
  const reduced = useReducedMotion();
  const running = useMemo(() => (streaming ? [] : tasks.filter(isBackgroundTaskRunning)), [tasks, streaming]);
  // What the line showed running, and the same commands once they all
  // completed while it showed them (no turn started meanwhile). A failed or
  // stopped command just leaves: the drawer keeps how it ended.
  const [previous, setPrevious] = useState(running);
  const [done, setDone] = useState<readonly BackgroundTaskInfo[] | null>(null);
  if (running !== previous) {
    setPrevious(running);
    const ended = previous.map(({ taskId }) => tasks.find(task => task.taskId === taskId));
    if (streaming || running.length) setDone(null);
    else if (ended.length) setDone(ended.every(task => task?.status === 'completed') ? ended as BackgroundTaskInfo[] : null);
  }
  useEffect(() => {
    if (!done) return undefined;
    const timer = window.setTimeout(() => setDone(null), COMMAND_DONE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [done]);

  const items = done ?? running;
  // Once an initially visible command has left, later commands arrive on screen.
  const [initialLine, setInitialLine] = useState(items.length > 0);
  // Only once this render's running/done hand-off has settled: in the pass where running empties, done is not set yet.
  if (initialLine && !items.length && running === previous) setInitialLine(false);
  const single = items.length === 1 ? items[0] : undefined;
  const now = useNow(1_000, !done && single?.startedAt !== undefined);


  const names = items.map(commandTitle);
  const lead = single ? names[0] : `${items.length} commands`;
  let rest = single ? '' : names.join(', ');
  if (single?.startedAt !== undefined) {
    const end = done ? single.endedAt : now;
    if (end !== undefined) rest = formatElapsedMs(Math.max(0, end - single.startedAt));
  }
  const label = single
    ? `${names[0]} ${done ? 'finished' : 'running'}. Show in Background work`
    : `${items.length} commands ${done ? 'finished' : 'running'}: ${names.join(', ')}. Show in Background work`;

  return (
    <RevealOnShow key={initialLine || reduced ? 'settled' : 'arrivals'} show={items.length > 0} enter={!reduced}>
      <div className="agent-line-run background-commands-line" data-testid="background-commands-line" data-state={done ? 'done' : 'running'}>
        <button
          type="button"
          className="agent-line"
          aria-haspopup="dialog"
          aria-label={label}
          onClick={() => openBackgroundWork({ nodeId, ...(single ? { focus: { kind: 'command' as const, taskId: single.taskId } } : {}) })}
        >
          <LineGlyphSwap glyph={done ? 'done' : 'running'} className="agent-line__ico" layerClassName="agent-line__glyph">
            {done
              ? <CheckIcon size="sm" className="background-commands-line__check" />
              : <span className="background-commands-line__dots">{items.slice(0, 2).map((task) => <span key={task.taskId} className="term-dot-i term-dot-i--run" />)}</span>}
          </LineGlyphSwap>
          <span className="agent-line__txt">
            <span className="agent-line__lead"><span className="agent-line__layer">{lead}</span></span>
            {rest && <span className="agent-line__rest background-commands-line__rest"><span className="agent-line__layer">{rest}</span></span>}
          </span>
          <span className="agent-line__frag" />
          <span className="agent-line__meta" />
          <ChevronRightIcon size="sm" className="agent-line__chev" aria-hidden />
        </button>
      </div>
    </RevealOnShow>
  );
}
