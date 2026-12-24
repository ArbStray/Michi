import type { PermissionOption } from 'michi-shared';
import type { ChatMessage, PermissionRequest, ToolCallState } from '../../state/chatTypes';
import { inputField, toolCommand, toolPurpose } from './toolCallGrouping/toolInput';

/**
 * How a choice reads by its kind: the runtime's own names vary, so its
 * prompts read the same in every place that answers them (the permission
 * slot, the Needs you notice).
 */
const KIND_LABEL: Record<string, string> = {
  reject_once: 'Deny',
  reject_always: 'Never allow',
  allow_once: 'Allow once',
  allow_always: 'Always allow this tool',
  allow_session: 'Trust all tools for this session',
};

/**
 * The desktop's words where they differ (owner 2026-12-23): Always allow says
 * how far it reaches, so the banner needs no line under it to say so.
 */
const DESKTOP_KIND_LABEL: Record<string, string> = {
  allow_always: 'Always allow this tool in this chat',
};

/**
 * The button's words. Michi's own prompts (source michi_policy: Pi's tool
 * approvals and the single-use questions it asks, like a follow-up's "Don't
 * send / Send / Send, and stop asking for this conversation") name each
 * answer, so their name shows; a name that is only the kind's label in
 * other case keeps the label. A runtime's prompts read by kind. `desktop`
 * takes the desktop's words for a kind (DESKTOP_KIND_LABEL).
 */
export function permissionOptionLabel(permission: { source?: string }, option: PermissionOption, { desktop = false }: { desktop?: boolean } = {}): string {
  const base = KIND_LABEL[option.kind] ?? option.name;
  const label = (desktop && DESKTOP_KIND_LABEL[option.kind]) || base;
  if (permission.source !== 'michi_policy') return label;
  const name = typeof option.name === 'string' ? option.name.trim() : '';
  return name && name.toLowerCase() !== base.toLowerCase() ? name : label;
}

/**
 * How a choice is drawn on the desktop (owner 2026-12-23, mocks/michi-wait):
 * Allow once is the one primary button, Deny the secondary beside it, and
 * every choice that lasts (Always allow, Trust, Never allow) small words at
 * the row's end.
 */
export type PermissionChoiceWeight = 'primary' | 'secondary' | 'lasting';

export function permissionChoiceWeight(kind: string): PermissionChoiceWeight {
  if (kind === 'allow_once') return 'primary';
  if (kind === 'reject_once') return 'secondary';
  return 'lasting';
}

/** A desktop choice's Button variant and classes, by its weight (index.css, .t-permission-decision). */
export function permissionWeightLook(weight: PermissionChoiceWeight): { variant: 'primary' | 'secondary' | 'ghost'; className: string } {
  return {
    variant: weight === 'primary' ? 'primary' : weight === 'secondary' ? 'secondary' : 'ghost',
    className: `t-permission-decision t-permission-decision--${weight}`,
  };
}

/** A runtime's choice on the desktop, by its kind. */
export function permissionDecisionLook(kind: string): { variant: 'primary' | 'secondary' | 'ghost'; className: string } {
  return permissionWeightLook(permissionChoiceWeight(kind));
}

/**
 * Michi's own approval (UserInputApproval) in the same desktop order and
 * weights: its approving choice, its decline, then any other (send, and stop
 * asking) as the small words. The phone layout keeps the decline first.
 */
export function approvalDesktopChoices(approval: { approve: string; decline: string }, others: readonly string[] = []): Array<{ label: string; weight: PermissionChoiceWeight }> {
  return [
    { label: approval.approve, weight: 'primary' },
    { label: approval.decline, weight: 'secondary' },
    ...others.map((label) => ({ label, weight: 'lasting' as const })),
  ];
}

/**
 * A request's choices in the order the desktop shows them, the same at every
 * place that answers one (UX-AG-02): Allow once, Deny, then the choices that
 * last, a lasting decline before the lasting grants, each in the runtime's order. The phone layout keeps permissionChoices'
 * order, the declines first.
 */
export function permissionDesktopChoices<T extends Pick<PermissionOption, 'kind'>>(options: readonly T[]): T[] {
  const { reject, allow } = permissionChoices(options);
  const all = [...reject, ...allow];
  const rank = { primary: 0, secondary: 1, lasting: 2 } as const;
  return all.map((option, index) => ({ option, index }))
    .sort((a, b) => rank[permissionChoiceWeight(a.option.kind)] - rank[permissionChoiceWeight(b.option.kind)] || a.index - b.index)
    .map(({ option }) => option);
}

/**
 * A request's choices in the order every place that answers it shows them:
 * the refusals, then the allows, each in the runtime's order (Claude and
 * Codex send allow first).
 */
export function permissionChoices<T extends Pick<PermissionOption, 'kind'>>(options: readonly T[]): { reject: T[]; allow: T[] } {
  return {
    reject: options.filter((o) => o.kind === 'reject_once' || o.kind === 'reject_always'),
    allow: options.filter((o) => o.kind === 'allow_once' || o.kind === 'allow_always' || o.kind === 'allow_session'),
  };
}

/** The tool call a permission request is for: newest messages first, where a running turn's calls are. */
export function permissionTool(messages: readonly ChatMessage[], toolCallId: string | undefined): ToolCallState | undefined {
  if (!toolCallId) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const hit = messages[i].toolCalls?.find((call) => call.id === toolCallId);
    if (hit) return hit;
  }
  return undefined;
}

/** What a permission card says: the action first, then the exact command and folder (owner, 2026-11-24, Q03). */
export interface PermissionCopy {
  headline: string;
  detail?: string;
}

/** A home-directory prefix shown as ~, the way a terminal prompt shows it. */
export function tildePath(path: string): string {
  return path.replace(/^(?:\/Users|\/home|\/local\/home)\/[^/]+(?=\/|$)/, '~');
}

/**
 * The card's words. The agent's purpose (or a shell tool's own description)
 * leads; the runtime's title is then the command, shown with the folder it
 * runs in, so the action can be read at a glance and the command checked
 * before it runs. Without a purpose the title leads as before.
 */
export function permissionCopy(permission: Pick<PermissionRequest, 'title' | 'detail'>, tool: ToolCallState | undefined, cwd: string | undefined): PermissionCopy {
  const purpose = tool ? toolPurpose(tool) ?? inputField(tool, ['description'])?.trim() : undefined;
  const headline = purpose || permission.title;
  const command = (tool && toolCommand(tool)) || (purpose ? permission.title : undefined);
  const lines: string[] = [];
  if (command && command !== headline) {
    lines.push(`$ ${command}`);
    if (cwd) lines.push(`  in ${tildePath(cwd)}`);
  }
  // The runtime's detail labels the call's lines (`Description: …`, `Command: …`, permissionRequestEvent): one the card shows already is left out.
  const shown = (line: string) => {
    const bare = line.trim().replace(/^(?:Description|Command): /, '');
    return bare === headline || (!!command && lines.length > 0 && bare === command);
  };
  const extra = permission.detail?.split('\n').filter((line) => !shown(line)).join('\n').trim();
  if (extra && extra !== command && !lines.some((line) => line.includes(extra))) lines.push(extra);
  return { headline, detail: lines.length ? lines.join('\n') : undefined };
}
