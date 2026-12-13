import {
  SCHEDULED_JOB_AGENT_RUNS, SCHEDULED_JOB_AGENT_RUNS_DEFAULT, SCHEDULED_JOB_DEFAULTS, type ScheduledJobAgentRuns, type ScheduledJobSettings,
} from 'michi-shared';
import { getMichiConfigPaths } from '../configPaths';
import { readJsonConfig, updateJsonConfig } from '../jsonConfigStore';
import { JobValidationError } from './validation';

const { configPath } = getMichiConfigPaths();

export function getScheduledJobSettings(): ScheduledJobSettings {
  const stored = readJsonConfig(configPath)?.scheduledJobs;
  return {
    sessionMode: stored?.sessionMode === 'fresh' || stored?.sessionMode === 'persistent' ? stored.sessionMode : SCHEDULED_JOB_DEFAULTS.sessionMode,
    requireCreateApproval: stored?.requireCreateApproval === true,
    agentRuns: isAgentRuns(stored?.agentRuns) ? stored.agentRuns : SCHEDULED_JOB_AGENT_RUNS_DEFAULT,
  };
}

function isAgentRuns(value: unknown): value is ScheduledJobAgentRuns {
  return SCHEDULED_JOB_AGENT_RUNS.includes(value as ScheduledJobAgentRuns);
}

/** Saves the fields the body names; any other field is ignored. */
export function updateScheduledJobSettings(raw: unknown): ScheduledJobSettings {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const patch: Partial<ScheduledJobSettings> = {};
  if (body.sessionMode !== undefined) {
    if (body.sessionMode !== 'fresh' && body.sessionMode !== 'persistent') {
      throw new JobValidationError('Thread mode must be fresh or persistent');
    }
    patch.sessionMode = body.sessionMode;
  }
  if (body.requireCreateApproval !== undefined) {
    if (typeof body.requireCreateApproval !== 'boolean') {
      throw new JobValidationError('requireCreateApproval must be true or false');
    }
    patch.requireCreateApproval = body.requireCreateApproval;
  }
  if (body.agentRuns !== undefined) {
    if (!isAgentRuns(body.agentRuns)) throw new JobValidationError('agentRuns must be off, ask or allow');
    patch.agentRuns = body.agentRuns;
  }
  if (Object.keys(patch).length === 0) {
    throw new JobValidationError('Pass sessionMode, requireCreateApproval or agentRuns');
  }
  updateJsonConfig(configPath, (existing) => ({
    ...existing, scheduledJobs: { ...existing.scheduledJobs, ...patch },
  }));
  return getScheduledJobSettings();
}

/** Whether an agent must ask before creating a job; an unreadable config asks. */
export function scheduledJobCreateNeedsApproval(): boolean {
  try {
    return getScheduledJobSettings().requireCreateApproval;
  } catch {
    return true;
  }
}

/** Subagents in scheduled jobs' turns (ScheduledJobAgentRuns); an unreadable config is off. */
export function scheduledJobAgentRuns(): ScheduledJobAgentRuns {
  try {
    return getScheduledJobSettings().agentRuns;
  } catch {
    return 'off';
  }
}
