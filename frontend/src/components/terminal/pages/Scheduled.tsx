import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ClockIcon, CloseIcon, FolderIcon, MoreIcon, PlayIcon, PlusIcon, SearchIcon, SettingsIcon, SpinnerIcon, StopIcon } from '../icons';
import { CompanionGlyph } from '../companion/CompanionGlyph';
import { toast } from 'sonner';
import { AnimatePresence } from 'motion/react';
import { menuOpenKey } from '../../ContextMenu';
import { plural, type ScheduledJobDto, type ScheduledJobRunDto } from 'michi-shared';
import { useChatActions, useChatProjects } from '../../../state/chatStore';
import type { PageId } from '../../../state/commands';
import type { Project } from '../../../state/chatTypes';
import { pageBackground } from '../../../lib/pageBackground';
import { useNow } from '../../../hooks/useNow';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { workspaceAccent } from '../workspaceAccent';
import { isSystemWorkspace } from '../../../state/assistant/systemWorkspace';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { Button, Switch } from '../../ui/controls';
import { ErrorDetails } from '../../ui/ErrorDetails';
import { TrashIconButton } from './TrashControls';
import { GlyphSwap, LabelSwap } from '../agentBlockMotion';
import { requestSettings } from '../rail/settingsRequests';
import { SETTINGS_PAGES } from '../rail/settingsPages';
import { SearchHighlight } from '../../ui/SearchHighlight';
import { HoverTip } from '../../ui/Popover';
import {
  getScheduledJobSettings,
  cancelScheduledJobRun,
  deleteScheduledJob,
  listScheduledJobRuns,
  runScheduledJobNow,
  updateScheduledJob,
} from '../../../services/api/scheduledJobs';
import { entityConnectionId } from '../../../config/backendIdentity';
import { useScheduledJobs } from '../scheduled/useScheduledJobs';
import { useBackgroundService } from '../scheduled/useBackgroundService';
import { ScheduledJobEditor, formValueFromJob, type JobFormValue } from '../scheduled/ScheduledJobEditor';
import { ScheduledJobDetail, StatusDot } from '../scheduled/ScheduledJobDetail';
import { ScheduledRunPage } from '../scheduled/ScheduledRunPage';
import { ScheduledJobMenu } from '../scheduled/ScheduledJobMenu';
import { ScheduledBlockedExecutions } from '../scheduled/ScheduledBlockedExecutions';
import { openCompanionPanel } from '../../../state/companion/companionPanel';
import { useCompanionAssistant, useCompanionOff } from '../../../state/companion/companionStore';
import { useCompanionName } from '../../../state/companion/companionName';
import { publishCompanionScheduleWorkspace } from '../../../state/companion/companionScreen';
import { openScheduledHome, requestScheduledJobDetail, requestScheduledRun, useScheduledRoute } from '../scheduled/scheduledNav';
import { NEEDS_YOU_LABEL, RUN_STATUS_LABELS, defaultScheduleDraft, describeSchedule, needsYouReason, relativePastTime, runStatusTone } from '../scheduled/scheduleModel';
import { jobRowNote, runMarks } from '../scheduled/jobRowNote';
import { useScheduledJobRead } from '../../../state/scheduledRunNotice';
import { useMetaAgentOverview } from '../../../state/metaAgent/useMetaAgentOverview';
import { navPageEvent } from '../../../state/appEvents';
// Shared row, group, search and icon-button primitives.
import './Trash.css';
import './Scheduled.css';
import '../rail/rail.css';
import { backendConnectionIdForWorkspace, isLocalConnectionId, isLocalProject, LOCAL_BACKEND_CONNECTION_ID, projectConnectionId, remoteConnectionIdsOf } from '../../../config/backendConnections';
import { useVisibleRemoteRecoveryIssues } from '../../../state/remoteRecovery';
import { WorkspaceLocation, remoteMachineName } from '../../WorkspaceLocation';
import { useBackendConnections } from '../../../state/useBackendConnections';

type EditorState = { job: ScheduledJobDto | null; initial?: JobFormValue } | null;

/** "Create with agent": New job's conversational twin, in the agent's panel. */
export const CREATE_WITH_AGENT_LABEL = 'Create with agent';
// Scheduled's settings have one home, in Settings: this page links there, never a copy (UX-SE-03).
const SETTINGS_LINK_LABEL = `Settings › ${SETTINGS_PAGES.scheduled.label}`;
const NO_JOB_IDS: readonly string[] = [];
/** A run's status and time swap in place (LabelSwap) at the right edge of their column, the old and new value sharing one cell. */
const SWAP_END: React.CSSProperties = { justifyItems: 'end' };

/** The ": reason" ending of a `Couldn’t <verb> <object>` toast (ST-17), or nothing when the failure gave none. */
function failureReason(reason: unknown): string {
  return reason instanceof Error && reason.message ? `: ${reason.message}` : '';
}

/** A row reads its runs again when one starts or ends (and on run events), never on a poll. */
const NO_POLL = () => false;

export default function TerminalScheduled({ onNav }: { onNav?: (page: PageId) => void } = {}) {
  const { projects, activeProject, hydrated } = useChatProjects();
  const { revealBackendNode } = useChatActions();
  const connections = useBackendConnections();
  // Each machine runs its own jobs: this computer's and every remote connection's are listed.
  const remoteConnectionIds = useMemo(() => remoteConnectionIdsOf(projects.filter((project) => !project.deletedAt && !project.system)), [projects]);
  const { jobs: allJobs, machines, scheduler, loading, error, unavailable, refresh, upsert, remove } = useScheduledJobs(remoteConnectionIds);
  // An unreachable machine stays listed, dimmed, without what it last showed.
  const recoveryIssues = useVisibleRemoteRecoveryIssues();
  const offline = useMemo(() => new Set(recoveryIssues.map((issue) => issue.connectionId)), [recoveryIssues]);
  // Pages upkeep runs when conversations go quiet, not on a schedule, so it is not listed here (Q8). The backend
  // excludes its maintenance jobs; keep the ID filter for older backends.
  const metaAgent = useMetaAgentOverview();
  const managedIds = (metaAgent.kind === 'ready' ? metaAgent.overview.managedJobIds : null) ?? NO_JOB_IDS;
  const jobs = useMemo(() => {
    const managed = new Set(managedIds);
    return allJobs.filter((job) => !managed.has(job.id) && !offline.has(entityConnectionId(job.id)));
  }, [allJobs, managedIds, offline]);
  const service = useBackgroundService();
  const [query, setQuery] = useState('');
  const [openingEditor, setOpeningEditor] = useState(false);
  const [editor, setEditor] = useState<EditorState>(null);
  const scheduledRoute = useScheduledRoute();
  const detailId = scheduledRoute.kind === 'job' ? scheduledRoute.jobId : null;
  const detailRunId = scheduledRoute.kind === 'job' ? scheduledRoute.runId ?? null : null;
  const [menu, setMenu] = useState<{ jobId: string; anchor: HTMLButtonElement } | null>(null);
  const [busyJobs, setBusyJobs] = useState<Set<string>>(new Set());
  const now = useNow(30_000);
  const search = useRef<HTMLInputElement>(null);

  // The ⌘J assistant's hidden workspace is not a place to schedule work.
  const liveProjects = useMemo(
    () => projects.filter((project) => !project.deletedAt && !project.archivedAt && !isSystemWorkspace(project)),
    [projects],
  );
  const localProjects = useMemo(() => liveProjects.filter(isLocalProject), [liveProjects]);
  // A new job can go in any workspace whose machine answered with a scheduler.
  const schedulable = useMemo(() => {
    const ready = new Set(machines.filter((machine) => !machine.loading && !machine.unavailable && !offline.has(machine.connectionId))
      .map((machine) => machine.connectionId));
    return liveProjects.filter((project) => isLocalProject(project) ? !unavailable : ready.has(projectConnectionId(project)));
  }, [liveProjects, machines, offline, unavailable]);
  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project] as const)), [projects]);
  const defaultWorkspaceId = activeProject && schedulable.some((project) => project.id === activeProject.id)
    ? activeProject.id
    : (unavailable ? undefined : localProjects[0]?.id) ?? schedulable[0]?.id ?? '';
  // ⌘J's agent makes jobs on this computer only.
  const agentWorkspaceId = activeProject && localProjects.some((project) => project.id === activeProject.id)
    ? activeProject.id
    : localProjects[0]?.id ?? '';

  const needle = query.trim().toLocaleLowerCase();
  const filtered = useMemo(() => {
    if (!needle) return jobs;
    return jobs.filter((job) => job.name.toLocaleLowerCase().includes(needle) || job.prompt.toLocaleLowerCase().includes(needle));
  }, [jobs, needle]);
  const companionName = useCompanionName();
  // Machine by machine (this computer first), then workspace by workspace.
  const sections = useMemo(() => {
    const byWorkspace = new Map<string, ScheduledJobDto[]>();
    for (const job of filtered) {
      const list = byWorkspace.get(job.workspaceId) ?? [];
      list.push(job);
      byWorkspace.set(job.workspaceId, list);
    }
    const groups = [...byWorkspace.entries()]
      .map(([workspaceId, list]) => ({ workspaceId, project: projectById.get(workspaceId) ?? null, jobs: list.sort((a, b) => a.name.localeCompare(b.name)) }))
      .sort((a, b) => (a.project?.name ?? '~').localeCompare(b.project?.name ?? '~'));
    return machines.map((machine) => ({
      connectionId: machine.connectionId,
      offline: offline.has(machine.connectionId),
      groups: groups.filter((group) => entityConnectionId(group.jobs[0].id) === machine.connectionId),
    })).filter((section) => section.groups.length > 0 || (section.offline && !needle));
  }, [filtered, projectById, machines, offline, needle]);
  // Machines are named once another machine's jobs are listed too.
  const showMachines = sections.some((section) => !isLocalConnectionId(section.connectionId));
  const GroupHeading = showMachines ? 'h3' : 'h2';
  const blockedMachines = useMemo(() => new Set(machines.filter((machine) => machine.scheduler?.blockedExecutions?.length)
    .map((machine) => machine.connectionId)), [machines]);
  const blockedExecutions = useMemo(() => machines.flatMap((machine) => offline.has(machine.connectionId)
    ? [] : machine.scheduler?.blockedExecutions ?? []), [machines, offline]);

  const detailJob = detailId ? jobs.find((job) => job.id === detailId) ?? null : null;
  // A request for a maintenance job's details (an older notification) shows Pages, where upkeep reports how it goes.
  useEffect(() => {
    if (detailId && managedIds.includes(detailId)) {
      openScheduledHome();
      navPageEvent.dispatch({ page: 'spaces' });
    }
  }, [detailId, managedIds]);
  const menuJob = menu ? jobs.find((job) => job.id === menu.jobId) ?? null : null;

  const withBusy = async (job: ScheduledJobDto, verb: string, action: () => Promise<void>) => {
    setBusyJobs((current) => new Set(current).add(job.id));
    try {
      await action();
    } catch (reason) {
      toast.error(`Couldn’t ${verb} “${job.name}”${failureReason(reason)}`);
    } finally {
      setBusyJobs((current) => { const next = new Set(current); next.delete(job.id); return next; });
      void refresh();
    }
  };
  const runNow = (job: ScheduledJobDto) => withBusy(job, 'run', async () => {
    await runScheduledJobNow(job.id);
    toast.success(`Started “${job.name}”`);
  });
  const stop = (job: ScheduledJobDto) => withBusy(job, 'stop', async () => { await cancelScheduledJobRun(job.id); });
  const setEnabled = (job: ScheduledJobDto, enabled: boolean) => withBusy(job, enabled ? 'resume' : 'pause', async () => {
    upsert(await updateScheduledJob(job.id, { enabled }));
  });
  const removeJob = async (job: ScheduledJobDto) => {
    // Keep the menu's trigger enabled while confirming so dismissing the
    // dialog can return focus to it. Only the delete request makes the row busy.
    const confirmed = await confirmDialog({
      title: 'Delete scheduled job?',
      message: job.visibility === 'scheduled'
        ? `Delete “${job.name}”? Its runs’ threads, which show only in Scheduled, are deleted with it. Threads you moved to the workspace stay.`
        : `Delete “${job.name}”? Threads from earlier runs stay in their workspace.`,
      confirmLabel: 'Delete job',
    });
    if (!confirmed) return;
    await withBusy(job, 'delete', async () => {
      await deleteScheduledJob(job.id);
      remove(job.id);
      if (detailId === job.id) openScheduledHome();
    });
  };
  const createJob = async () => {
    setOpeningEditor(true);
    try {
      const defaults = await getScheduledJobSettings(backendConnectionIdForWorkspace(defaultWorkspaceId));
      setEditor({ job: null, initial: formValueFromJob(null, { workspaceId: defaultWorkspaceId, sessionMode: defaults.sessionMode }) });
    } catch (reason) {
      toast.error(`Couldn’t open a new job${failureReason(reason)}`);
    } finally {
      setOpeningEditor(false);
    }
  };
  const canCreateJob = schedulable.length > 0;
  const duplicate = (job: ScheduledJobDto) => {
    const initial = formValueFromJob(job, { workspaceId: defaultWorkspaceId });
    const schedule = job.schedule.kind === 'at' && job.schedule.at <= Date.now() ? defaultScheduleDraft() : initial.schedule;
    setEditor({ job: null, initial: { ...initial, name: `${job.name} copy`, schedule } });
  };
  const openRun = async (run: ScheduledJobRunDto) => {
    if (!run.nodeId) return;
    // A Scheduled-only run's thread opens here, not among the workspace's conversations.
    if (run.scheduledOnly) {
      requestScheduledRun(run.jobId, run.id);
      return;
    }
    const opened = await revealBackendNode(run.workspaceId, run.nodeId, run.treeId);
    if (!opened) toast.error('That thread is no longer available');
    else openScheduledHome();
  };
  const enableService = async () => {
    const confirmed = await confirmDialog({
      title: 'Keep Michi running in the background?',
      message: 'Michi’s backend will keep running after you quit the app and start when you log in, so scheduled jobs run on time. Open chats reconnect in a moment.',
      confirmLabel: 'Keep running',
    });
    if (confirmed) await service.setEnabled(true);
  };
  // setEnabled clears service.error before it starts, so the failure being
  // retried is kept here: its block, and focus on Retry, stay while it runs.
  const [retryingServiceError, setRetryingServiceError] = useState<string | null>(null);
  const retryService = async () => {
    setRetryingServiceError(service.error);
    try { await service.setEnabled(true); } finally { setRetryingServiceError(null); }
  };
  const retryingService = service.busy && retryingServiceError !== null;
  const serviceError = service.error ?? (retryingService ? retryingServiceError : null);

  const serviceRunning = !!service.status?.running || !!scheduler?.serviceMode;
  const total = jobs.length;
  const localTotal = useMemo(() => jobs.filter((job) => entityConnectionId(job.id) === LOCAL_BACKEND_CONNECTION_ID).length, [jobs]);
  const subtitle = serviceRunning
    ? 'Runs in the background, even when Michi is closed'
    : service.available ? 'Runs while Michi is open' : 'Runs while the Michi server is running';

  // "Create with agent" is New job's conversational twin: offered wherever New
  // job is, it opens the agent's one panel (DESIGN-v2 §1.2). Each message sent
  // from here tells the agent which workspace a new job goes in by default:
  // the one New job preselects (§1.3).
  const assistant = useCompanionAssistant();
  // Off (Q29), the agent's panel does not open: New job stays.
  const off = useCompanionOff();
  const agentAvailable = hydrated && !loading && !unavailable && localProjects.length > 0 && assistant.status !== 'unsupported' && !off;
  const scheduleWorkspaceId = agentAvailable ? agentWorkspaceId || null : null;
  useEffect(() => {
    publishCompanionScheduleWorkspace(scheduleWorkspaceId);
    return () => publishCompanionScheduleWorkspace(undefined);
  }, [scheduleWorkspaceId]);
  // The job belongs where it was made (Q14): the agent's one conversation, never a new one per job.
  const createWithAgent = () => openCompanionPanel({ tab: 'chat', focusComposer: true });

  // A run opens as its conversation, in place of the list.
  if (detailJob && detailRunId && !editor) {
    return (
      <div className="terminal-scheduled-run" style={{ background: pageBackground('scheduled') }}>
        <ScheduledRunPage key={detailRunId} job={detailJob} runId={detailRunId} now={now}
          onOpenJob={() => requestScheduledJobDetail(detailJob.id)} />
      </div>
    );
  }

  return (
    <>
      <div className="terminal-scheduled term-scrollbar" style={{ background: pageBackground('scheduled') }} aria-busy={loading || !hydrated}>
        <div className="sched-content">
          <header className="sched-heading">
            <div className="sched-heading-text">
              <div className="sched-heading-title"><h1>Scheduled</h1>{total > 0 && <span aria-label={plural(total, 'job')}>{total}</span>}</div>
              <p className="sched-subtitle"><ClockIcon aria-hidden="true" />{subtitle}</p>
            </div>
            <div className="sched-heading-actions" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {!unavailable && (
                <TrashIconButton icon={SettingsIcon} tooltip={SETTINGS_LINK_LABEL} aria-label={SETTINGS_LINK_LABEL}
                  onClick={() => requestSettings('scheduled')} />
              )}
              {agentAvailable && (
                <Button size="sm" onClick={createWithAgent}
                  title={`Describe a job to ${companionName}: what to do, where, and when`}>
                  <CompanionGlyph />{CREATE_WITH_AGENT_LABEL}
                </Button>
              )}
              {(total > 0 || loading || !hydrated || unavailable) && (
                <Button variant="primary" size="sm" disabled={!canCreateJob || openingEditor} onClick={() => void createJob()}>
                  <PlusIcon aria-hidden="true" />New job
                </Button>
              )}
            </div>
          </header>

          <ScheduledBlockedExecutions executions={blockedExecutions} jobs={jobs}
            workspaceName={(workspaceId) => projectById.get(workspaceId)?.name ?? 'Unavailable workspace'} now={now} onReleased={refresh} />

          {/* A failed start offers its own Retry (UX-CT-03), in place of this offer. */}
          {!serviceError && service.available && service.status?.supported && !service.status.running && localTotal > 0 && (
            <div className="sched-banner" role="note">
              <span>Jobs only run while Michi is open. Keep Michi running in the background so they run on schedule.</span>
              <Button busy={service.busy} busyLabel="Starting…" size="sm" onClick={() => { void enableService(); }}>
                Run in background
              </Button>
            </div>
          )}
          {serviceError && (
            <div className="sched-error">
              {/* A new alert element after each failed Retry, so it is announced again. */}
              <span key={retryingService ? 'retrying' : 'failed'} role={retryingService ? undefined : 'alert'}>Couldn’t run in background</span>
              <Button size="sm" variant="ghost" busy={retryingService} busyLabel="Retrying…" onClick={() => { void retryService(); }}>Retry</Button>
              <ErrorDetails text={serviceError} />
            </div>
          )}

          {total > 0 && (
            <div className="sched-toolbar">
              <label className="trash-search"><SearchIcon aria-hidden="true" />
                <input ref={search} type="search" aria-label="Search scheduled jobs" placeholder="Search jobs…"
                  value={query} onChange={(event) => setQuery(event.target.value)} />
                {query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); search.current?.focus(); }}><CloseIcon aria-hidden="true" /></button>}
              </label>
              <span className="sched-result-count" role="status">{needle ? plural(filtered.length, 'result') : ''}</span>
            </div>
          )}

          {error && (
            <div className="sched-error">
              <span role="alert">Couldn’t load scheduled jobs</span>
              <Button size="sm" variant="ghost" onClick={() => { void refresh(); }}>Retry</Button>
              <ErrorDetails text={error} />
            </div>
          )}

          {loading || !hydrated ? (
            <div className="sched-loading" role="status" aria-label="Loading scheduled jobs"><span /><span /><span /></div>
          ) : unavailable ? (
            <div className="sched-empty">
              <ClockIcon size={30} aria-hidden="true" />
              <h2>Scheduled jobs are not available</h2>
              <p>This Michi server does not run scheduled jobs.</p>
            </div>
          ) : <>
          {total === 0 ? (
            <div className="sched-empty">
              <ClockIcon size={30} aria-hidden="true" />
              <p>Run a prompt on a schedule.</p>
              {canCreateJob
                ? <Button variant="primary" size="sm" disabled={openingEditor} onClick={() => void createJob()}><PlusIcon aria-hidden="true" />New job</Button>
                : <Button size="sm" variant="ghost" onClick={() => onNav?.('workspaces')}>Create a workspace first</Button>}
            </div>
          ) : filtered.length === 0 ? (
            <div className="sched-empty">
              <SearchIcon size={30} aria-hidden="true" />
              <h2>No matching jobs</h2>
              <p>Nothing matches “{query.trim()}”.</p>
            </div>
          ) : null}
          {sections.map((section) => {
            const groups = section.groups.map((group) => (
              <section className="trash-group" key={group.workspaceId}>
                <GroupHeading className="trash-group-heading">
                  <FolderIcon aria-hidden="true" style={{ color: group.project ? workspaceAccent(group.project.id) : undefined }} />
                  <span className="trash-group-name">{group.project?.name ?? 'Unavailable workspace'}</span>
                  <span className="trash-group-count">{group.jobs.length}</span>
                </GroupHeading>
                <div className="trash-group-rows">
                  {group.jobs.map((job) => (
                    <JobRow key={job.id} job={job} now={now} query={query} busy={busyJobs.has(job.id)} runBlocked={blockedMachines.has(section.connectionId)}
                      machine={remoteMachineName(section.connectionId, connections)}
                      workspaceArchived={!!group.project?.archivedAt}
                      menuOpen={menu?.jobId === job.id}
                      onOpen={() => requestScheduledJobDetail(job.id)}
                      onRunNow={() => { void runNow(job); }}
                      onStop={() => { void stop(job); }}
                      onToggle={(enabled) => { void setEnabled(job, enabled); }}
                      onMenu={(anchor) => setMenu((current) => current?.jobId === job.id ? null : { jobId: job.id, anchor })} />
                  ))}
                </div>
              </section>
            ));
            if (!showMachines) return <React.Fragment key={section.connectionId}>{groups}</React.Fragment>;
            return (
              <section className="sched-machine" key={section.connectionId} data-offline={section.offline || undefined}>
                <h2 className="sched-machine-heading">
                  <WorkspaceLocation connectionId={section.connectionId} />
                  {section.offline && <span className="sched-machine-state">Offline</span>}
                </h2>
                {groups}
              </section>
            );
          })}
          </>}
        </div>

        <AnimatePresence>{menu && menuJob && (
          <ScheduledJobMenu key={menuOpenKey(menu)} anchor={menu.anchor} row={menu.anchor.closest<HTMLElement>('.sched-row')} paused={!menuJob.enabled || menuJob.autoPaused} onClose={() => setMenu(null)} actions={{
            onEdit: () => setEditor({ job: menuJob }),
            onRuns: () => requestScheduledJobDetail(menuJob.id),
            onToggle: () => { void setEnabled(menuJob, !menuJob.enabled || menuJob.autoPaused); },
            onDuplicate: () => duplicate(menuJob),
            onDelete: () => { void removeJob(menuJob); },
          }} />
        )}</AnimatePresence>
        {/* Closing fades each dialog out with the props it last had open;
            Edit hands the detail over to the editor in one cross-fade. */}
        <AnimatePresence>
          {detailJob && !editor && !detailRunId && (
            <ScheduledJobDetail key="detail" job={detailJob} now={now} busy={busyJobs.has(detailJob.id)} runBlocked={blockedMachines.has(entityConnectionId(detailJob.id))}
              workspaceName={projectById.get(detailJob.workspaceId)?.name ?? 'Unavailable workspace'}
              workspaceArchived={!!projectById.get(detailJob.workspaceId)?.archivedAt}
              onClose={() => openScheduledHome()}
              onEdit={() => setEditor({ job: detailJob })}
              onRunNow={() => { void runNow(detailJob); }}
              onCancelRun={() => { void stop(detailJob); }}
              onDelete={() => { void removeJob(detailJob); }}
              onOpenRun={(run) => { void openRun(run); }} />
          )}
        </AnimatePresence>
        <AnimatePresence>
          {editor && (
            <ScheduledJobEditor key="editor" job={editor.job} initial={editor.initial} projects={editorProjects(schedulable, editor.job, projectById)}
              defaultWorkspaceId={defaultWorkspaceId}
              onClose={() => setEditor(null)}
              onSaved={(saved) => {
                upsert(saved);
                setEditor(null);
                toast.success(editor.job ? 'Job saved' : `Scheduled “${saved.name}”`);
                void refresh();
              }} />
          )}
        </AnimatePresence>
      </div>
    </>
  );
}

/** A new job's workspace on any machine; an edited job's on its own machine, its (now archived) workspace kept selectable. */
function editorProjects(choices: Project[], job: ScheduledJobDto | null, byId: Map<string, Project>): Project[] {
  if (!job) return choices;
  const machine = entityConnectionId(job.id);
  const same = choices.filter((project) => projectConnectionId(project) === machine);
  if (same.some((project) => project.id === job.workspaceId)) return same;
  const current = byId.get(job.workspaceId);
  return current ? [current, ...same] : same;
}

function JobRow({ job, now, query, busy, runBlocked, machine, workspaceArchived, menuOpen, onOpen, onRunNow, onStop, onToggle, onMenu }: {
  job: ScheduledJobDto;
  now: number;
  query: string;
  busy: boolean;
  runBlocked: boolean;
  /** The remote machine's name; null on this computer. */
  machine: string | null;
  workspaceArchived: boolean;
  menuOpen: boolean;
  onOpen: () => void;
  onRunNow: () => void;
  onStop: () => void;
  onToggle: (enabled: boolean) => void;
  onMenu: (anchor: HTMLButtonElement) => void;
}) {
  const { data: runs } = useScheduledJobRead(job.id, job.id, listScheduledJobRuns, 'Couldn’t load runs', {
    refreshKey: `${job.activeRunId ?? ''}:${job.lastRunAt ?? ''}`, pollWhile: NO_POLL,
  });
  const note = jobRowNote(job, runs?.[0] ?? null, now, workspaceArchived, machine);
  const marks = runs ? runMarks(job, runs) : null;
  const marksLabel = marks?.length ? `Recent runs: ${marks.map((mark) => mark.label).join(', ')}` : '';
  const metaId = useId();
  const running = !!job.activeRunId;
  const active = job.enabled && !job.autoPaused;
  const phone = usePhoneLayout();
  // On a phone a long press opens the row's ⋯ menu, as it does on a sidebar thread.
  return (
    <article className="trash-row sched-row" data-paused={!active || undefined} data-context-target={phone ? '' : undefined}
      onContextMenu={phone ? (event) => {
        event.preventDefault();
        const more = event.currentTarget.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
        if (more && !busy && !menuOpen) onMenu(more);
      } : undefined}>
      <button type="button" className="trash-row-open" aria-label={`Open ${job.name}`} aria-describedby={metaId} onClick={onOpen}>
        <span className="trash-row-icon">
          <GlyphSwap glyph={running ? 'running' : 'idle'} justify="center">
            {running ? <SpinnerIcon size="lg" className="sched-spin" aria-hidden="true" /> : <ClockIcon size="lg" aria-hidden="true" />}
          </GlyphSwap>
        </span>
        <span className="trash-row-content">
          <span className="trash-row-title"><SearchHighlight text={job.name} query={query} /></span>
          <span className="trash-row-meta" id={metaId} data-off={note.off || undefined}>
            <span className="sched-when">{describeSchedule(job.schedule)}</span>
            <HoverTip label={note.tip} disabled={!note.tip}>
              <span className="sched-next" data-tone={note.tone}>
                <span className="sched-next-sep" aria-hidden="true"> · </span>
                <span className="sched-note-wide">{note.text}</span>
                {note.short && <span className="sched-note-short">{note.short}</span>}
              </span>
            </HoverTip>
            {/* Interactive is the usual case and goes unsaid. */}
            {job.runMode === 'unattended' && <span><span aria-hidden="true"> · </span>Unattended</span>}
          </span>
        </span>
      </button>
      <div className="sched-last" title={job.lastError ?? undefined}>
        {running || job.lastStatus ? (
          <>
            {/* lastRunAt is stamped when a run starts, so an active run owns it. */}
            {(running || job.lastStatus) && (() => {
              const status = running ? 'running' : job.lastStatus!;
              const strip = !!marks && marks.length > 0;
              // The desktop names a failed last run by what it asks of the user (owner 2026-12-23); the job's detail says how it failed.
              const needsYou = !phone && !strip && runStatusTone(status) === 'error';
              const streak = !running && job.consecutiveFailures >= 2 ? ` ×${job.consecutiveFailures}` : '';
              return (
                <LabelSwap k={status} style={SWAP_END}>
                  <span className="sched-last-status" data-needs-you={needsYou ? '' : undefined}>
                    {strip ? (
                      <HoverTip label={marksLabel}>
                        <span className="sched-strip" role="img" aria-label={marksLabel}>
                          {marks.map((mark) => <StatusDot key={mark.key} status={mark.status} skipped={mark.skipped} late={mark.late} />)}
                        </span>
                      </HoverTip>
                    ) : (
                      <>
                        <StatusDot status={status} summary={!phone} />
                        {needsYou
                          ? <span>{NEEDS_YOU_LABEL}<span className="sr-only">: {needsYouReason(status)}</span>{streak}</span>
                          : <>{RUN_STATUS_LABELS[status]}{streak}</>}
                      </>
                    )}
                  </span>
                </LabelSwap>
              );
            })()}
            {job.lastRunAt && (() => {
              const time = relativePastTime(job.lastRunAt, now);
              return <LabelSwap k={time} style={SWAP_END}><span className="sched-last-time">{time}</span></LabelSwap>;
            })()}
          </>
        ) : <span className="sched-last-time">Never run</span>}
      </div>
      <div className="trash-row-actions">
        {running
          ? <TrashIconButton icon={StopIcon} tooltip="Stop run" aria-label={`Stop ${job.name}`} disabled={busy} onClick={onStop} />
          : <TrashIconButton icon={PlayIcon} tooltip="Run now" blockedReason={runBlocked ? 'Confirm the previous execution has stopped first' : undefined}
            aria-label={`Run ${job.name} now`} disabled={busy} onClick={onRunNow} />}
        <span className="sched-switch">
          <Switch on={active} disabled={busy} onChange={onToggle} aria-label={active ? `Pause ${job.name}` : `Resume ${job.name}`} />
        </span>
        <TrashIconButton icon={MoreIcon} tooltip="More actions" aria-label={`More actions for ${job.name}`}
          aria-haspopup="menu" aria-expanded={menuOpen} disabled={busy} onClick={(event) => onMenu(event.currentTarget)} />
      </div>
    </article>
  );
}
