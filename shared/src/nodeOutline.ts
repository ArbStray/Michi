/**
 * Outline reads of a workspace's structure.
 *
 * After a change made elsewhere a window re-reads the workspace, and of a
 * thread it already holds it only compares where the thread is and the few
 * facts below. `GET /workspaces/:id?meta=1&outline=<version>&nodes=id,id`
 * therefore answers with whole rows (`nodes`) for the threads named, and with
 * outline rows (`nodeOutlines`) for all the others: these columns, those that
 * hold no value left out. Every tree and edge still comes, so the window sees
 * everything a whole read shows it.
 *
 * An outline is not enough to add a thread: a window that meets one it does
 * not hold reads the workspace whole. A backend that predates this ignores
 * the parameters and answers whole.
 *
 * The version names the column set, which only grows: a backend answers a
 * version it does not know yet with whole rows, so a column a newer window
 * compares never reads as cleared. Raise it with every column added.
 */
export const NODE_OUTLINE_VERSION = 1;

export const NODE_OUTLINE_COLUMNS = [
  'id', 'tree_id', 'parent_node_id', 'title', 'created_at', 'deleted_at', 'deletion_group_id', 'trim_snapshot', 'pinned_at',
  // What the backend alone sets (the window's SERVER_OWNED_NODE_FIELDS). The next turn's selection is the pending
  // change, else the bound runtime's.
  'scheduled_only_job_id', 'origin', 'origin_job_id', 'bot_id', 'claimed_at',
  'pending_model_change', 'runtime_id', 'model_id', 'reasoning',
  // Whether the user's lists show it.
  'page_id', 'maintenance_job_id',
] as const;
export type NodeOutlineColumn = (typeof NODE_OUTLINE_COLUMNS)[number];

/** The most threads one outline read names: a longer list is a whole read. */
export const MAX_OUTLINE_WHOLE_NODES = 100;
