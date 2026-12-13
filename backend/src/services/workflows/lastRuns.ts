import type { WorkflowNodeDto, WorkflowTemplateLastRunV1 } from 'michi-shared';
import { getDb } from '../db';

/**
 * The latest ended run of each library template (scriptPlan.template), for
 * Settings › Workflows: one query over the owner's script runs, in one
 * workspace or all of them; runs still going are left out. Each run's steps
 * come from its phase nodes, with the agents counted under each.
 */

function summarizePhases(nodes: WorkflowNodeDto[]): WorkflowTemplateLastRunV1['phases'] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const counts = new Map<string, number>();
  for (const node of nodes) {
    if (node.kind !== 'agent') continue;
    const seen = new Set<string>();
    let parentId = node.parentId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) break;
      if (parent.kind === 'phase') counts.set(parent.id, (counts.get(parent.id) ?? 0) + 1);
      parentId = parent.parentId;
    }
  }
  return nodes.filter((node) => node.kind === 'phase')
    .sort((a, b) => (a.phaseIndex ?? 0) - (b.phaseIndex ?? 0))
    .map(({ id, title, status }) => ({
      title,
      status: status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'skipped' ? status : 'pending',
      agents: counts.get(id) ?? 0,
    }));
}

/** A run's stored nodes; none when the snapshot holds something else. */
function parseNodes(text: string | null): WorkflowNodeDto[] {
  try {
    const nodes: unknown = JSON.parse(text ?? '[]');
    return Array.isArray(nodes) ? nodes.filter((node): node is WorkflowNodeDto => !!node && typeof node === 'object' && typeof (node as WorkflowNodeDto).id === 'string') : [];
  } catch {
    return [];
  }
}

export function listTemplateLastRuns(owner: string, workspaceId: string | null): Map<string, WorkflowTemplateLastRunV1> {
  // Rank ids first so only the winning snapshots' nodes are fetched and decoded.
  const rows = getDb().prepare(`
    WITH templates AS (
      SELECT id, updated_at, json_extract(run_json, '$.scriptPlan.template.source') AS source,
             json_extract(run_json, '$.scriptPlan.template.name') AS name
      FROM workflow_runs
      WHERE owner_user_id = ? ${workspaceId === null ? '' : 'AND workspace_id = ?'}
        AND runtime = 'michi' AND status IN ('completed', 'failed', 'cancelled')
    ), ranked AS (
      SELECT id, source, name, row_number() OVER (PARTITION BY source, name ORDER BY updated_at DESC, id DESC) AS rank
      FROM templates WHERE source IS NOT NULL AND name IS NOT NULL
    )
    SELECT ranked.source, ranked.name, run.id, run.workspace_id, run.node_id, run.status, run.started_at, run.updated_at,
           json_extract(run.run_json, '$.nodes') AS nodes
    FROM ranked JOIN workflow_runs AS run ON run.id = ranked.id WHERE ranked.rank = 1
  `).all(owner, ...(workspaceId === null ? [] : [workspaceId])) as Array<{
    source: string; name: string; id: string; workspace_id: string | null; node_id: string | null;
    status: WorkflowTemplateLastRunV1['status']; started_at: number; updated_at: number; nodes: string | null;
  }>;
  return new Map(rows.map((row) => [`${row.source}:${row.name}`, {
    runId: row.id, workspaceId: row.workspace_id, nodeId: row.node_id, status: row.status,
    startedAt: row.started_at, endedAt: row.updated_at, phases: summarizePhases(parseNodes(row.nodes)),
  }]));
}
