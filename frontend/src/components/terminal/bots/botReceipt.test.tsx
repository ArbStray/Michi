import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ToolCallState } from '../../../state/chatTypes';
import { TurnReceipts } from '../TurnReceipts';
import { ToolCallGroup } from '../ToolCallGroup';
import { BotReceiptContext, parseBotTaskReceipt, type BotReceiptHost } from './botReceipt';
import { fixtureStep, fixtureTask } from './botTaskFixtures';

const ref = { workspaceId: 'w1', databaseId: 'tasks', rowId: 'fpk' };
const output = { task: ref, botId: 'builder', sessionNodeId: 'node-fpk', title: 'Fix phone keyboard' };

function tool(name: string, patch: Partial<ToolCallState> = {}): ToolCallState {
  return {
    id: `t-${name}`,
    title: `mcp__michi_internal__${name}`,
    status: 'completed',
    inputJson: JSON.stringify({ title: 'Fix phone keyboard', goal: '…' }),
    output: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(output) }] }),
    ...patch,
  };
}

function host(patch: Partial<BotReceiptHost> = {}): BotReceiptHost {
  return {
    hostBotId: 'builder',
    botFace: (id) => ({ name: id === 'builder' ? 'Builder' : 'Reviewer', avatar: <i /> }),
    taskFor: () => null,
    currentKey: null,
    onOpen: vi.fn(),
    ...patch,
  };
}

afterEach(cleanup);

describe('Bot task receipts in a main chat', () => {
  it('reads open_task, handoff and say_to_task results, finished ones only', () => {
    expect(parseBotTaskReceipt(tool('open_task'))).toEqual(output);
    expect(parseBotTaskReceipt(tool('handoff'))).toEqual(output);
    expect(parseBotTaskReceipt(tool('say_to_task'))).toEqual(output);
    expect(parseBotTaskReceipt(tool('open_task', { status: 'running' }))).toBeNull();
    expect(parseBotTaskReceipt(tool('list_tasks'))).toBeNull();
    expect(parseBotTaskReceipt(tool('open_task', { output: 'Task not found' }))).toBeNull();
  });

  it('shows one receipt per task under the reply with its live line, and opens the task only when clicked (G14)', () => {
    const onOpen = vi.fn();
    const live = fixtureTask('fpk', { title: 'Fix phone keyboard', steps: [fixtureStep({ text: '找原因', status: 'running' })] });
    render(
      <BotReceiptContext.Provider value={host({ onOpen, taskFor: () => live })}>
        <TurnReceipts tools={[tool('open_task'), tool('say_to_task')]} />
      </BotReceiptContext.Provider>,
    );
    const receipts = screen.getAllByRole('button', { name: /Fix phone keyboard/ });
    expect(receipts).toHaveLength(1);
    expect(receipts[0].textContent).toContain('找原因');
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(receipts[0]);
    expect(onOpen).toHaveBeenCalledWith(ref, 'builder');
  });

  it('draws no receipt outside a Bot main chat', () => {
    render(<TurnReceipts tools={[tool('open_task')]} />);
    expect(screen.queryByRole('button', { name: /Fix phone keyboard/ })).toBeNull();
  });

  it('leaves a finished task call’s row out of a Bot main chat, where its receipt stands for it', () => {
    const calls = [tool('open_task'), tool('open_task', { id: 't-run', status: 'running' })];
    const { container, unmount } = render(<ToolCallGroup tools={calls} />);
    const rows = container.textContent;
    unmount();
    render(<BotReceiptContext.Provider value={host()}><ToolCallGroup tools={[calls[0]]} /></BotReceiptContext.Provider>);
    expect(rows).not.toBe('');
    expect(document.body.textContent).toBe('');
    cleanup();
    // A call still running keeps its row.
    const { container: live } = render(<BotReceiptContext.Provider value={host()}><ToolCallGroup tools={[calls[1]]} /></BotReceiptContext.Provider>);
    expect(live.textContent).not.toBe('');
  });
});
