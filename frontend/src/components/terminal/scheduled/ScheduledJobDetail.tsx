import { useId, useState } from 'react';
import { ChatIcon, CheckIcon, ChevronRightIcon, ClockIcon, CloseIcon, EditIcon, PlayIcon, StopIcon, TrashIcon } from '../icons';
import type { ScheduledJobDto, ScheduledJobRunDto } from 'michi-shared';
import { ModalShell } from '../../ui/ModalShell';
import { Button } from '../../ui/controls';
import { FoldLine } from '../FoldLine';
import { listScheduledJobRuns } from '../../../services/api/scheduledJobs';
import { PERMISSION_CHOICES } from '../ComposerPermissionControl';
import { SCHEDULED_ONLY_KEPT_DAYS, SCHEDULED_ONLY_RETENTION } from 'michi-shared';
import { TrashIconButton } from '../pages/TrashControls';
import { useRuntimeLabel } from '../../../state/skillCatalog';
import { useScheduledJobRead } from '../../../state/scheduledRunNotice';
import {
  RUN_STATUS_LABELS,
  describeSchedule,
  formatDateTime,
  formatDuration,
  relativeTime,
  runStatusTone,
} from './scheduleModel';

/**
 * A run's status in the shapes of the status family (ST-19), so it reads
 * without colour (UX-ST-07): a dot, the failure's ×, a hollow ring for a
 * skipped run, the stopped square for cancellation or interruption.
 * A run that started late wears a ring around its mark.
 *
 * `summary` is the desktop list's one mark for a job's last run (owner
 * 2026-12-23): a muted ✓ for a run that went well, an amber dot for one that
 * failed, beside the words "Needs you". A job's own runs (its detail, a run's
 * page, the row's strip of recent runs) and the phone keep the dot and the ×.
 */
export function StatusDot({ status, skipped = false, late = false, summary = false }: {
  status: ScheduledJobRunDto['status'] | null; skipped?: boolean; late?: boolean; summary?: boolean;
}) {
  const tone = skipped ? 'muted' : runStatusTone(status);
  const failed = tone === 'error';
  const stopped = status === 'cancelled' || status === 'interrupted';
  const done = summary && tone === 'ok';
  const mark = skipped ? 'skipped' : failed ? (summary ? 'needs-you' : 'failed') : stopped ? 'stopped' : done ? 'done' : undefined;
  return (
    <span className={tone === 'active' ? 'sched-status-dot term-dot-i--run' : 'sched-status-dot'} data-tone={tone} data-mark={mark}
      data-late={late || undefined} aria-hidden="true">
      {failed && !summary && <CloseIcon size={8} />}
      {stopped && !skipped && <StopIcon size={11} filled />}
      {done && <CheckIcon size="sm" />}
    </span>
  );
}

export function ScheduledJobDetail({ job, workspaceName, workspaceArchived = false, now, busy, runBlocked = false, onClose, onEdit, onRunNow, onCancelRun, onDelete, onOpenRun }: {
  job: ScheduledJobDto;
  workspaceName: string;
  /** The backend skips the job's runs until the workspace is unarchived. */
  workspaceArchived?: boolean;
  now: number;
  busy: boolean;
  runBlocked?: boolean;
  onClose: () => void;
  onEdit: () => void;
  onRunNow: () => void;
  onCancelRun: () => void;
  onDelete: () => void;
  onOpenRun: (run: ScheduledJobRunDto) => void;
}) {
  const { data: runs, error } = useScheduledJobRead(job.id, job.id, listScheduledJobRuns, 'Could not load runs', {
    refreshKey: `${job.activeRunId ?? ''}:${job.lastRunAt ?? ''}`,
  });
  const runtime = useRuntimeLabel(job.workspaceId, job.runtimeId ?? undefined);
  const permission = PERMISSION_CHOICES.find((choice) => choice.mode === job.permissionMode)?.label ?? job.permissionMode;
  const next = workspaceArchived && job.enabled && !job.autoPaused ? 'Workspace archived'
    : job.nextRunAt
    ? `${formatDateTime(job.nextRunAt, now)} (${relativeTime(job.nextRunAt, now)})`
    : job.autoPaused ? 'Paused after repeated failures' : job.enabled ? 'No upcoming run' : 'Paused';
  // The job's settings and prompt wait under one line, below what it did.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  return (
    <ModalShell open onClose={onClose} title="Scheduled job" width={600} maxHeight="min(86vh, 820px)">
      <div className="sched-detail">
        <div className="sched-detail-scroll term-scrollbar">
          <div className="sched-detail-eyebrow"><ClockIcon aria-hidden="true" />{describeSchedule(job.schedule)}</div>
          <h2>{job.name}</h2>
          <dl>
            <dt>Next run</dt><dd>{next}</dd>
          </dl>
          {job.lastError && <p className="sched-detail-error" role="status">{job.lastError}</p>}
          <h3>Runs <span>{runs ? runs.length : ''}</span></h3>
          {error && <p className="sched-detail-error" role="alert">{error}</p>}
          {!runs && !error && <div className="sched-loading" role="status" aria-label="Loading runs"><span /><span /></div>}
          {runs && runs.length === 0 && <p className="sched-detail-empty">No runs yet. Use Run now to try it.</p>}
          {runs && runs.length > 0 && (
            <ul className="sched-runs">
              {runs.map((run) => (
                <li key={run.id}>
                  <button type="button" className="sched-run" disabled={!run.nodeId} onClick={() => onOpenRun(run)}
                    aria-label={`${RUN_STATUS_LABELS[run.status]} run from ${formatDateTime(run.startedAt, now)}${run.nodeId ? run.scheduledOnly ? ', open run' : ', open thread' : ''}`}>
                    <StatusDot status={run.status} />
                    <span className="sched-run-main">
                      <span className="sched-run-title">
                        {RUN_STATUS_LABELS[run.status]}
                        <span className="sched-run-meta">
                          {formatDateTime(run.startedAt, now)} · {formatDuration(run.startedAt, run.finishedAt, now)}{run.trigger === 'manual' ? ' · manual' : ''}
                        </span>
                      </span>
                      {(run.summary || run.error) && <span className="sched-run-summary">{run.status === 'succeeded' ? run.summary : run.error ?? run.summary}</span>}
                    </span>
                    {run.nodeId && <span className="sched-run-open"><ChatIcon aria-hidden="true" /><ChevronRightIcon aria-hidden="true" /></span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {job.visibility === 'scheduled' && (
            <p className="sched-detail-note">
              Runs open here, read-only. Michi keeps the latest {SCHEDULED_ONLY_RETENTION.maxRuns} runs from the past {SCHEDULED_ONLY_KEPT_DAYS} days,
              and always the latest {SCHEDULED_ONLY_RETENTION.minRuns}.
            </p>
          )}
          <div className="sched-detail-more">
            <FoldLine className="sched-detail-fold" lead={null} open={detailsOpen} onToggle={() => setDetailsOpen((open) => !open)}
              controls={detailsOpen ? detailsId : undefined}>
              Details
            </FoldLine>
            {detailsOpen && (
              <div id={detailsId}>
                <dl>
                  <dt>Workspace</dt><dd>{workspaceName}</dd>
                  <dt>Agent</dt><dd>{runtime ? [runtime, job.modelId].filter(Boolean).join(' · ') : 'Default from Settings'}</dd>
                  <dt>Run mode</dt><dd>{job.runMode === 'unattended' ? 'Unattended' : 'Interactive'}</dd>
                  <dt>Permissions</dt><dd>{permission}</dd>
                  <dt>Thread</dt><dd>{job.sessionMode === 'persistent' ? 'One ongoing thread' : 'New thread each run'}</dd>
                  <dt>Runs show</dt><dd>{job.visibility === 'scheduled' ? 'Only in Scheduled' : 'In the workspace'}</dd>
                  <dt>Notify</dt><dd>{job.notify ? 'When a run finishes' : 'Off'}</dd>
                </dl>
                <h3>Prompt</h3>
                <p className="sched-detail-prompt">{job.prompt}</p>
              </div>
            )}
          </div>
        </div>
        <footer>
          <div className="sched-detail-actions">
            {job.activeRunId
              ? <Button onClick={onCancelRun} disabled={busy}><StopIcon aria-hidden="true" />Stop run</Button>
              : <Button variant="primary" onClick={onRunNow} disabled={busy || runBlocked} title={runBlocked ? 'Confirm the previous execution has stopped first' : undefined}><PlayIcon aria-hidden="true" />Run now</Button>}
            <Button onClick={onEdit} disabled={busy}><EditIcon aria-hidden="true" />Edit</Button>
          </div>
          <TrashIconButton icon={TrashIcon} tooltip="Delete job" aria-label={`Delete ${job.name}`} className="trash-danger" disabled={busy} onClick={onDelete} />
        </footer>
      </div>
    </ModalShell>
  );
}
