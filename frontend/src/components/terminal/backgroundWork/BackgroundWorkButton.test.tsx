import React from 'react';
import { render, screen } from '@testing-library/react';
import { AgentRunStatus } from 'michi-shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundWorkIndicator } from '../../../state/backgroundWork';
import { useNodesSelector } from '../../../state/chatStore';
import { AgentRunGlyph, CheckIcon, ClockIcon, ErrorIcon, PauseIcon, RetryIcon, StopIcon } from '../icons';
import BackgroundWorkButton from './BackgroundWorkButton';

vi.mock('../../../state/chatStore', () => ({ useNodesSelector: vi.fn() }));

const running = { subagents: 3, workflows: 0 };
const cases: [string, Partial<BackgroundWorkIndicator>, React.ReactElement, string][] = [
  ['needs you before failed', { needsYouCount: 2, runStatus: AgentRunStatus.Failed }, <PauseIcon size={12} />, '2'],
  ['parent approval', { waiting: true, running }, <PauseIcon size={12} />, '1'],
  ['failed before running', { runStatus: AgentRunStatus.Failed, running }, <ErrorIcon size={12} />, ''],
  ['queued', { runStatus: AgentRunStatus.Queued }, <ClockIcon size={12} />, ''],
  ['preparing', { runStatus: AgentRunStatus.Preparing }, <ClockIcon size={12} />, ''],
  ['recovering', { runStatus: AgentRunStatus.Recovering }, <RetryIcon size={12} />, ''],
  ['running', { runStatus: AgentRunStatus.Running }, <AgentRunGlyph running />, ''],
  ['running count', { running }, <AgentRunGlyph running />, ''],
  ['done', {}, <CheckIcon size={12} />, ''],
  ['finished', { runStatus: 'finished' }, <CheckIcon size={12} />, ''],
  ['completed', { runStatus: AgentRunStatus.Completed }, <CheckIcon size={12} />, ''],
  ['cancelled', { runStatus: AgentRunStatus.Cancelled }, <StopIcon size={12} />, ''],
];

describe('Background work on a phone', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(cases)('shows one glyph for %s and counts only work needing you', (_name, patch, glyph, text) => {
    vi.stubGlobal('innerWidth', 390);
    vi.mocked(useNodesSelector).mockReturnValue({
      nodeId: 'n1', total: 4, waiting: false, running: { subagents: 0, workflows: 0 }, restrictedCount: 1, ...patch,
    } satisfies BackgroundWorkIndicator);
    render(<BackgroundWorkButton paneIds={['n1']} paneItems={{}} focusedId="n1" workspaceId="ws" />);
    const button = screen.getByRole('button', { name: /Restricted 1/ });
    expect(button.textContent).toBe(text);
    const icons = button.querySelectorAll('svg');
    expect(icons).toHaveLength(1);
    expect(icons[0].isEqualNode(render(glyph).container.querySelector('svg'))).toBe(true);
  });
});
