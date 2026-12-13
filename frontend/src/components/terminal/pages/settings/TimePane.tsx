import React, { useEffect, useMemo, useState } from 'react';
import type { TimeItemKind, TimeSpentItem, TimeSpentSnapshot } from 'michi-shared';
import { remoteConnectionIdsOf } from '../../../../config/backendConnections';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendIdentity';
import { fetchTimeSpent, TimeRoutesMissing } from '../../../../services/api/timeSpent';
import { useChatProjects } from '../../../../state/chatStore';
import { Segmented } from '../../../ui/Segmented';
import { useMinuteClock } from '../../content/home/useMinuteClock';
import {
  AgentIcon, CodeReviewIcon, DocIcon, FileIcon, FolderIcon, GlobeIcon, ImageIcon, TaskItemIcon, TerminalIcon, ThreadIcon, type IconComponent,
} from '../../icons';
import { SettingsSection } from './SettingsSection';
import { SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';
import './timePane.css';

/**
 * Settings › Time: how long the user had each thread, Page, mock or file in
 * front of them (state/timeSpent/timeTracker.ts counts it), today or over the
 * last 7 or 30 days, by item or by workspace; today also draws when. Each
 * backend keeps its own workspaces' time, so the page reads every connected one.
 */

type Range = 'today' | '7d' | '30d';
type Group = 'item' | 'workspace';
const RANGES = [{ value: 'today', label: 'Today' }, { value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }] as const;
const GROUPS = [{ value: 'item', label: 'Item' }, { value: 'workspace', label: 'Workspace' }] as const;
const ROWS = 12;
/** The first five items' colours (the chart series); the rest share the grey. */
const SERIES = ['var(--term-accent)', 'var(--term-chart-1)', 'var(--term-chart-2)', 'var(--term-chart-3)', 'var(--term-chart-4)'];
const REST = 'var(--term-chart-5)';
const HOUR = 60 * 60_000;

const KIND_ICONS: Record<TimeItemKind, IconComponent> = {
  thread: ThreadIcon, page: DocIcon, mock: ImageIcon, file: FileIcon, web: GlobeIcon,
  review: CodeReviewIcon, terminal: TerminalIcon, workflow: AgentIcon, today: TaskItemIcon,
};

/** Local midnight today, 6 days back or 29 days back. */
export function rangeStart(range: Range, now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  if (range === '7d') date.setDate(date.getDate() - 6);
  if (range === '30d') date.setDate(date.getDate() - 29);
  return date.getTime();
}

/** 42m, 1h 05m; under a minute, <1m. */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** Several backends' answers as one: an item two of them hold (a mock) adds up. */
export function mergeSnapshots(snapshots: readonly TimeSpentSnapshot[]): Pick<TimeSpentSnapshot, 'totalMs' | 'items' | 'spans'> {
  const items = new Map<string, TimeSpentItem>();
  for (const item of snapshots.flatMap((snapshot) => snapshot.items)) {
    const known = items.get(item.key);
    items.set(item.key, known ? { ...known, ms: known.ms + item.ms } : item);
  }
  return {
    totalMs: snapshots.reduce((sum, snapshot) => sum + snapshot.totalMs, 0),
    items: [...items.values()].sort((a, b) => b.ms - a.ms || a.title.localeCompare(b.title)),
    spans: snapshots.flatMap((snapshot) => snapshot.spans).sort((a, b) => a.start - b.start),
  };
}

type Merged = ReturnType<typeof mergeSnapshots>;
type Status =
  | { kind: 'loading' }
  | { kind: 'ready'; range: Range; merged: Merged; unreachable: number }
  | { kind: 'failed' };

interface Row {
  key: string;
  title: string;
  icon: IconComponent;
  ms: number;
  workspace: string | null;
  color: string;
}

export function TimePane() {
  const { projects } = useChatProjects();
  const [range, setRange] = useState<Range>('today');
  const [group, setGroup] = useState<Group>('item');
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const now = useMinuteClock(true);
  const connections = useMemo(() => [LOCAL_BACKEND_CONNECTION_ID, ...remoteConnectionIdsOf(projects)], [projects]);
  const connectionsKey = connections.join('\n');
  const names = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);

  // Read again each minute; the clock's first catch-up on mount stays in the same minute.
  const minute = Math.floor(now / 60_000);
  useEffect(() => {
    const controller = new AbortController();
    const to = Date.now();
    const from = rangeStart(range, to);
    void Promise.allSettled(connectionsKey.split('\n').map((id) => fetchTimeSpent(id, from, to, controller.signal))).then((results) => {
      if (controller.signal.aborted) return;
      const answered = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
      // A backend without the time routes counts nothing; one that failed is named below the list.
      const unreachable = results.filter((result) => result.status === 'rejected' && !(result.reason instanceof TimeRoutesMissing)).length;
      if (answered.length === 0 && unreachable > 0) setStatus({ kind: 'failed' });
      else setStatus({ kind: 'ready', range, merged: mergeSnapshots(answered), unreachable });
    });
    return () => controller.abort();
  }, [connectionsKey, range, minute, attempt]);

  const merged = status.kind === 'ready' ? status.merged : null;
  const colorOf = useMemo(() => {
    const ranked = new Map((merged?.items ?? []).slice(0, SERIES.length).map((item, i) => [item.key, SERIES[i]]));
    return (key: string) => ranked.get(key) ?? REST;
  }, [merged]);
  const rows = useMemo<Row[]>(() => {
    if (!merged) return [];
    if (group === 'item') {
      return merged.items.map((item) => ({
        key: item.key, title: item.title, icon: KIND_ICONS[item.kind] ?? FileIcon, ms: item.ms, color: colorOf(item.key),
        workspace: item.workspaceId ? names.get(item.workspaceId) ?? null : null,
      }));
    }
    const byWorkspace = new Map<string, Row>();
    for (const item of merged.items) {
      const key = item.workspaceId ?? '';
      const row = byWorkspace.get(key) ?? {
        key, title: item.workspaceId ? names.get(item.workspaceId) ?? 'Workspace' : 'Michi', icon: FolderIcon, ms: 0, workspace: null, color: 'var(--term-accent)',
      };
      row.ms += item.ms;
      byWorkspace.set(key, row);
    }
    return [...byWorkspace.values()].sort((a, b) => b.ms - a.ms);
  }, [merged, group, names, colorOf]);

  const shownRange = status.kind === 'ready' ? status.range : range;
  const longest = rows[0]?.ms ?? 0;
  const rest = rows.slice(ROWS);

  return (
    <SettingsSection title="Time" aside={merged && merged.totalMs > 0 ? <span className="time-pane__total">{formatDuration(merged.totalMs)}</span> : null}
      intro="While Michi is in front of you: the focused pane, until 3 minutes without input.">
      <div className="time-pane" aria-busy={status.kind === 'loading' || shownRange !== range || undefined}>
        <div className="time-pane__controls">
          <Segmented label="Time range" opts={RANGES} value={range} onChange={setRange} />
          <Segmented label="Group time by" opts={GROUPS} value={group} onChange={setGroup} />
        </div>
        {status.kind === 'loading' && <SettingsSkeleton rows={3} />}
        {status.kind === 'failed' && <SettingsErrorRow message="Couldn’t load time." onRetry={() => setAttempt((n) => n + 1)} />}
        {merged && merged.totalMs === 0 && <p className="settings-section__status">Nothing counted yet.</p>}
        {merged && shownRange === 'today' && merged.spans.length > 0 && (
          <Timeline spans={merged.spans} now={now} colorOf={group === 'item' ? colorOf : () => 'var(--term-accent)'} />
        )}
        {rows.length > 0 && (
          <ol className="time-pane__rows">
            {rows.slice(0, ROWS).map((row) => {
              const Icon = row.icon;
              return (
                <li key={row.key} className="time-row" title={row.title} style={{ '--time-color': row.color } as React.CSSProperties}>
                  <span className="time-row__icon"><Icon size={14} /></span>
                  <span className="time-row__name">
                    <span className="time-row__title">{row.title}</span>
                    {row.workspace && <span className="time-row__ws">{row.workspace}</span>}
                  </span>
                  <span className="time-row__bar" aria-hidden><i style={{ width: `${longest ? (row.ms / longest) * 100 : 0}%` }} /></span>
                  <span className="time-row__ms">{formatDuration(row.ms)}</span>
                </li>
              );
            })}
          </ol>
        )}
        {rest.length > 0 && <p className="settings-section__status">+{rest.length} more · {formatDuration(rest.reduce((sum, row) => sum + row.ms, 0))}</p>}
        {status.kind === 'ready' && status.unreachable > 0 && (
          <p className="settings-section__status">{status.unreachable === 1 ? 'One machine' : `${status.unreachable} machines`} didn’t answer; their time isn’t here.</p>
        )}
      </div>
    </SettingsSection>
  );
}

/** When each item was in front of the user today, from the first hour counted to now. */
function Timeline({ spans, now, colorOf }: { spans: Merged['spans']; now: number; colorOf: (key: string) => string }) {
  const start = Math.floor(spans[0].start / HOUR) * HOUR;
  const end = Math.max(start + 4 * HOUR, Math.ceil(now / HOUR) * HOUR);
  const at = (ms: number) => `${((ms - start) / (end - start)) * 100}%`;
  const step = end - start > 12 * HOUR ? 3 * HOUR : 2 * HOUR;
  const hours: number[] = [];
  for (let hour = start; hour <= end; hour += step) hours.push(hour);
  return (
    <div className="time-line">
      <div className="time-line__track" role="img" aria-label="When time was counted today">
        {spans.map((span) => (
          <i key={`${span.key}-${span.start}`} style={{ left: at(span.start), width: at(start + span.end - span.start), '--time-color': colorOf(span.key) } as React.CSSProperties} />
        ))}
      </div>
      <div className="time-line__hours" aria-hidden>
        {hours.map((hour) => <span key={hour} style={{ left: at(hour) }}>{new Date(hour).getHours()}:00</span>)}
      </div>
    </div>
  );
}
