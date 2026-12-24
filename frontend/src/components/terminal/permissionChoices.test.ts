import { describe, expect, it } from 'vitest';
import type { PermissionOption } from 'michi-shared';
import { permissionChoiceWeight, permissionChoices, permissionDecisionLook, permissionDesktopChoices, permissionOptionLabel } from './permissionCopy';

const option = (kind: string, name = kind): PermissionOption => ({ optionId: kind, kind, name } as PermissionOption);
const kinds = (options: readonly PermissionOption[]) => options.map((o) => o.kind);

describe('an approval\'s choices on the desktop (owner 2026-12-23)', () => {
  it('puts Allow once first, then Deny, then the choices that last: a lasting decline before the grants', () => {
    // Claude and Codex send the allows first; ACP sends the declines first.
    expect(kinds(permissionDesktopChoices([option('allow_once'), option('reject_once')]))).toEqual(['allow_once', 'reject_once']);
    expect(kinds(permissionDesktopChoices([option('reject_once'), option('allow_once'), option('allow_always')])))
      .toEqual(['allow_once', 'reject_once', 'allow_always']);
    expect(kinds(permissionDesktopChoices([option('allow_session'), option('reject_always'), option('allow_always'), option('reject_once'), option('allow_once')])))
      .toEqual(['allow_once', 'reject_once', 'reject_always', 'allow_session', 'allow_always']);
    expect(kinds(permissionDesktopChoices([option('reject_once')]))).toEqual(['reject_once']);
    // A kind no place answers stays out, as in the phone's order.
    expect(kinds(permissionDesktopChoices([option('allow_once'), option('something_else')]))).toEqual(['allow_once']);
  });

  it('draws one primary, one secondary and the rest as small words', () => {
    expect(['allow_once', 'reject_once', 'allow_always', 'allow_session', 'reject_always'].map(permissionChoiceWeight))
      .toEqual(['primary', 'secondary', 'lasting', 'lasting', 'lasting']);
    expect(permissionDecisionLook('allow_once')).toEqual({ variant: 'primary', className: 't-permission-decision t-permission-decision--primary' });
    expect(permissionDecisionLook('reject_once')).toEqual({ variant: 'secondary', className: 't-permission-decision t-permission-decision--secondary' });
    expect(permissionDecisionLook('allow_always')).toEqual({ variant: 'ghost', className: 't-permission-decision t-permission-decision--lasting' });
  });

  it('says how far Always allow reaches, on the desktop only', () => {
    expect(permissionOptionLabel({}, option('allow_always', 'Always'), { desktop: true })).toBe('Always allow this tool in this chat');
    expect(permissionOptionLabel({}, option('allow_always', 'Always'))).toBe('Always allow this tool');
    // Michi's own prompts keep their names, and one named by the kind's label takes the desktop's words.
    expect(permissionOptionLabel({ source: 'michi_policy' }, option('allow_always', 'Send, and stop asking for this conversation'), { desktop: true }))
      .toBe('Send, and stop asking for this conversation');
    expect(permissionOptionLabel({ source: 'michi_policy' }, option('allow_always', 'Always allow this tool'), { desktop: true }))
      .toBe('Always allow this tool in this chat');
  });

  it('leaves the phone\'s order as it was: the declines, then the allows', () => {
    const { reject, allow } = permissionChoices([option('allow_once'), option('reject_once'), option('allow_always')]);
    expect(kinds([...reject, ...allow])).toEqual(['reject_once', 'allow_once', 'allow_always']);
  });
});
