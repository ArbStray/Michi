import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { PermissionOption } from 'michi-shared';
import { APPROVAL_ARM_MS, approvalArm, useApprovalArm } from './approvalArm';
import PermissionBanner, { type BannerPermission } from './PermissionBanner';
import { ToolApprovalButtons } from './workflows/WorkflowApprovals';
import { AgentRunInteractionCard } from './agentRuns/AgentRunInteractions';

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock('../../hooks/usePhoneLayout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/usePhoneLayout')>()),
  usePhoneLayout: () => layout.phone,
}));

const options = [
  { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
  { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
] as PermissionOption[];
const request = (requestId: number): BannerPermission => ({ requestId, title: `Bash ${requestId}`, options });
const allow = () => screen.getByRole('button', { name: 'Allow once' });
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

// setupTests.ts turns the wait off for every other test; these keep the real one.
beforeEach(() => {
  approvalArm.ms = APPROVAL_ARM_MS;
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
});
afterEach(() => {
  approvalArm.ms = 0;
  layout.phone = false;
  vi.useRealTimers();
});

describe.each([false, true])('the approval bar waits before it answers (phone=%s)', (phone) => {
  beforeEach(() => { layout.phone = phone; });

  it('ignores a click that lands as the bar appears, a key press too, and answers one after the wait', () => {
    const onRespond = vi.fn();
    render(<PermissionBanner permission={request(1)} onRespond={onRespond} />);
    fireEvent.click(allow(), { detail: 1 });
    // A key press on the button arrives as a click with no count.
    fireEvent.click(allow(), { detail: 0 });
    later(APPROVAL_ARM_MS - 1);
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }), { detail: 1 });
    expect(onRespond).not.toHaveBeenCalled();
    later(1);
    fireEvent.click(allow(), { detail: 1 });
    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(onRespond).toHaveBeenCalledWith('once');
  });

  it('answers one request with a double click: its second click does not answer', () => {
    const onRespond = vi.fn();
    render(<PermissionBanner permission={request(1)} onRespond={onRespond} />);
    later(APPROVAL_ARM_MS);
    fireEvent.click(allow(), { detail: 1 });
    fireEvent.click(allow(), { detail: 2 });
    expect(onRespond).toHaveBeenCalledTimes(1);
  });

  it('waits again when the next request takes the place of the one answered', () => {
    const onRespond = vi.fn();
    const { rerender } = render(<PermissionBanner permission={request(1)} onRespond={onRespond} />);
    later(APPROVAL_ARM_MS);
    fireEvent.click(allow(), { detail: 1 });
    expect(onRespond).toHaveBeenCalledTimes(1);
    rerender(<PermissionBanner permission={request(2)} onRespond={onRespond} />);
    // A new click, not the double click's second: still too soon for the request that just arrived.
    fireEvent.click(allow(), { detail: 1 });
    expect(onRespond).toHaveBeenCalledTimes(1);
    later(APPROVAL_ARM_MS);
    fireEvent.click(allow(), { detail: 1 });
    expect(onRespond).toHaveBeenCalledTimes(2);
  });

  it('does not wait again while the same request is drawn again', () => {
    const onRespond = vi.fn();
    const { rerender } = render(<PermissionBanner permission={request(1)} onRespond={onRespond} />);
    later(APPROVAL_ARM_MS);
    rerender(<PermissionBanner permission={{ ...request(1), detail: 'npm test' }} onRespond={onRespond} />);
    fireEvent.click(allow(), { detail: 1 });
    expect(onRespond).toHaveBeenCalledTimes(1);
  });
});

describe('the approvals listed in a card wait the same way', () => {
  it('a workflow or multi-model approval', () => {
    const onAnswer = vi.fn();
    render(<ToolApprovalButtons approvalId="a1" choices={options} busy={false} onAnswer={onAnswer} />);
    fireEvent.click(allow(), { detail: 1 });
    later(APPROVAL_ARM_MS);
    fireEvent.click(allow(), { detail: 2 });
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(allow(), { detail: 1 });
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith('a1', 'once');
  });

  it('an Agent Run’s request', () => {
    const onRespond = vi.fn();
    const interaction = { id: 'i1', kind: 'permission', status: 'pending', request: { title: 'Bash', source: 'acp_permission' } } as never;
    render(<AgentRunInteractionCard interaction={interaction} onRespond={onRespond} />);
    fireEvent.click(allow(), { detail: 1 });
    later(APPROVAL_ARM_MS);
    fireEvent.click(allow(), { detail: 2 });
    expect(onRespond).not.toHaveBeenCalled();
    fireEvent.click(allow(), { detail: 1 });
    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(onRespond).toHaveBeenCalledWith(interaction, { decision: 'allow' });
  });
});

describe('useApprovalArm', () => {
  it('lets a request that was already there answer at once, and makes the one that replaces it wait', () => {
    const { result, rerender } = renderHook(({ id }) => useApprovalArm(id, false), { initialProps: { id: 'a' } });
    expect(result.current({ detail: 1 })).toBe(true);
    expect(result.current({ detail: 2 })).toBe(false);
    rerender({ id: 'b' });
    expect(result.current({ detail: 1 })).toBe(false);
    later(APPROVAL_ARM_MS);
    expect(result.current({ detail: 1 })).toBe(true);
  });
});
