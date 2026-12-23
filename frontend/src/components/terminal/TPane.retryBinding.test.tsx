/**
 * Retrying a failed turn must use the composer's current runtime binding,
 * the same values a fresh send would carry, so a model picked after the
 * failure takes effect. So must every other send and branch from the pane.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import * as api from '../../services/api';
import * as sessions from '../../services/api/sessions';
import TPane from './TPane';
import type { ChatNodeState } from '../../state/chatTypes';

if (typeof CSS === 'undefined') {
  (globalThis as any).CSS = {};
}
if (!(CSS as any).highlights) {
  (CSS as any).highlights = new Map();
}

// A failed turn keeps its reply's row, empty or partial: every failed turn in the owner's data.db has one.
const failedNode: ChatNodeState = {
  nodeId: 'n1', chatId: null, projectId: 'p1', kind: 'chat',
  title: 't', followUps: [], status: 'error',
  messages: [{ id: 'u1', role: 'user', text: 'hello', toolCalls: [] }, { id: 'a1', role: 'assistant', text: '', toolCalls: [] }],
};

// A Codex conversation while the global runtime is Kiro.
const boundNode: ChatNodeState = {
  nodeId: 'n1', chatId: 'n1', projectId: 'p1', kind: 'chat', title: 't', status: 'idle',
  runtimeId: 'codex', modelId: 'gpt-x', composerDraft: { value: 'typed draft', mentions: [] },
  followUps: ['What next?'], followUpsSourceMessageId: 'a1',
  messages: [
    { id: 'u1', role: 'user', text: 'hello', toolCalls: [] },
    { id: 'a1', role: 'assistant', text: 'hi', toolCalls: [] },
  ],
};
let node = failedNode;

let menus: { modelMenu: unknown; onSaveModel: (id: string) => unknown; onCloseModelMenu: () => void };
const retryLastTurn = vi.fn();
const sendMessage = vi.fn();
const createChildChat = vi.fn(() => Promise.resolve('child'));
// Taken: no turn runs on the pane's conversation.
const editAndResend = vi.fn(() => true);
const agentStatus = {
  runtime: 'kiro', label: 'Kiro', model: 'claude-opus-5.5', reasoning: 'high', hasRequiredKey: true,
  capabilities: { modes: true, permissions: true, models: true, providerModels: false, reasoning: true,
    supportedReasoningLevels: ['low', 'medium', 'high'], apiKeys: false, warmSessions: true, saveContext: true, spawnBranches: true },
  availableRuntimes: [] as { id: string; label: string; modes: boolean }[],
};

const mockProject = {
  id: 'p1', name: 'P', cwd: '/tmp/p1', chatIds: ['n1'], edges: [],
  trees: [{ id: 'tr1', rootNodeId: 'n1', createdAt: 0, lastActiveAt: 0 }],
  activeTreeId: 'tr1', artifacts: [], createdAt: 0,
};

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  const actions = () => ({
    createContext: () => {},
    focusPane: () => {},
    closePane: () => {},
    reorderPane: () => {},
    sendMessage,
    retryLastTurn,
    editAndResend,
    cancelStream: () => {},
    createChildChat,
    fanoutBranches: () => Promise.resolve(),
    setFocusedNodeId: () => {},
    switchAgent: () => Promise.resolve(),
    resolvePermission: () => {},
    addPendingComment: () => {},
    removePendingComment: () => {},
    clearPendingComments: () => {},
    queueMessage: () => {},
    steerMessage: async () => false,
    dequeueMessage: () => {},
    setComposerDraft: () => {},
    deleteContext: () => {},
  });
  const projects = () => ({
    activeProject: mockProject,
    availableModes: [],
    agentStatus,
    refreshAgentStatus: () => {},
  });
  const panes = () => ({
    focusedPane: 'n1',
    openPanes: ['n1'],
    focusNonce: 0,
    paneItems: {},
    viewMode: 'single' as const,
  });
  return {
    ...actual,
    useChatStore: () => ({ ...projects(), ...panes(), ...actions() }),
    useChatActions: () => actions(),
    useOptionalChatActions: () => actions(),
    useChatProjects: () => projects(),
    useChatPanes: () => panes(),
    useStructuralSelector: (selector: (nodes: Record<string, ChatNodeState>) => unknown) =>
      selector({ n1: node }),
    useChatNodesSnapshot: () => ({ n1: node }),
    useChatNode: () => node,
    chatLabel: () => '',
  };
});

vi.mock('../../state/prefs', async () => {
  const actual = await vi.importActual<any>('../../state/prefs');
  return {
    ...actual,
    usePrefs: () => ({
      prefs: {
        fontFamily: 'sans', showThoughts: false, terminalPalette: 'michi',
        terminalDensity: 'compact', focusDim: 0, quoteMaxLines: 2, enableFollowUps: true,
      },
    }),
  };
});

vi.mock('../SelectionActions', () => ({
  default: ({ onBranch }: { onBranch: (quote: string, prompt: string, anchorMessageId?: string) => void }) => (
    <button type="button" onClick={() => onBranch('quoted line', 'why?', 'a1')}>branch selection</button>
  ),
}));
vi.mock('../MentionEditor', () => ({
  // The editor as TipTap renders it: what focus lands on when the pane gives the composer focus.
  default: React.forwardRef((_props: any, _ref: any) => <div role="textbox" aria-label="Message" contentEditable suppressContentEditableWarning tabIndex={0} />),
}));
vi.mock('./PaneFind', () => ({ default: () => null }));
vi.mock('sonner', async (original) => ({ ...await original<typeof import('sonner')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock('./PermissionBanner', () => ({ default: () => null }));
vi.mock('../ContextMenu', () => ({ default: () => null }));
vi.mock('../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <span>{text}</span> }));

beforeEach(() => {
  node = failedNode;
  retryLastTurn.mockReset();
  sendMessage.mockReset();
  createChildChat.mockClear();
  editAndResend.mockReset();
  editAndResend.mockReturnValue(true);
});

describe('TPane retry binding', () => {
  it.each([undefined, 'failed-model'])('retries on the selected model with the failed turn’s index (session model %s)', (modelId) => {
    node = {
      ...failedNode, runtimeId: 'kiro', errorKind: 'provider_overloaded',
      sessionState: { runtimeId: 'kiro', modelId, availableModels: [
        { id: 'claude-opus-5.5', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' },
        { id: 'failed-model', label: 'Previous model' },
      ] },
      messages: [...boundNode.messages, { id: 'u2', role: 'user', text: 'again', toolCalls: [] },
        { id: 'a2', role: 'assistant', text: '', toolCalls: [] }],
    };
    render(<TPane nodeId="n1" />);
    fireEvent.click(screen.getByRole('button', { name: 'More recovery actions' }));
    expect(screen.queryByRole('menuitem', { name: modelId ? 'Retry on Previous model' : 'Retry on Opus' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: modelId ? 'Retry on Opus' : 'Retry on Previous model' })).toBeTruthy();
    expect(retryLastTurn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Retry on Sonnet' }));
    expect(retryLastTurn).toHaveBeenCalledExactlyOnceWith('n1', 2, {
      manualModelSelection: true, runtimeId: 'kiro', providerId: undefined, modelId: 'sonnet', reasoning: 'high',
    });
  });

  it('passes the resolved runtime, model and effort to retryLastTurn from the failure line, the one place that retries', () => {
    render(<TPane nodeId="n1" />);
    // The composer's plate stays Send on a failed turn: it holds no retry.
    expect(screen.queryByRole('button', { name: 'Retry last turn' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Send (Enter)' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('error-tail-retry'));
    expect(retryLastTurn).toHaveBeenCalledExactlyOnceWith('n1', 0, {
      manualModelSelection: false, runtimeId: 'kiro', providerId: undefined, modelId: 'claude-opus-5.5', reasoning: 'high',
    });
  });
});

describe('TPane saving a model', () => {
  it('fails in the open picker, which then saves no effort, and in a toast once it is closed', async () => {
    node = boundNode;
    let fail!: (error: Error) => void;
    vi.spyOn(sessions, 'saveChatModelSelection').mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    const error = new Error('Could not save the model');
    render(<TPane nodeId="n1" />);
    fireEvent.click(screen.getByRole('button', { name: /^Model settings: / }));
    expect(menus.modelMenu).toBeTruthy();
    let saved: unknown;
    act(() => { saved = menus.onSaveModel('gpt-y'); });
    await act(async () => { fail(error); await expect(saved).rejects.toBe(error); });
    expect(toast.error).not.toHaveBeenCalled();
    act(() => { saved = menus.onSaveModel('gpt-y'); });
    act(() => menus.onCloseModelMenu());
    await act(async () => { fail(error); await saved; });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Could not save the model');
  });
});

describe('TPane sends beside the composer with its binding', () => {
  const binding = { runtimeId: 'codex', modelId: 'gpt-x' };

  it('continues a follow-up on the composer binding and leaves the draft alone', () => {
    node = boundNode;
    render(<TPane nodeId="n1" />);
    fireEvent.click(screen.getByRole('button', { name: /Continue follow-up in current pane: What next\?/ }));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('n1', 'What next?',
      expect.objectContaining({ ...binding, displayText: 'What next?', keepDraft: true }));
  });

  it('branches a follow-up on the composer binding', () => {
    node = boundNode;
    render(<TPane nodeId="n1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Branch follow-up into new pane: What next?' }));
    expect(createChildChat).toHaveBeenCalledExactlyOnceWith('n1', 'What next?',
      expect.objectContaining(binding), { anchorMessageId: 'a1', focus: false });
  });

  it('branches a selection on the composer binding', () => {
    node = boundNode;
    render(<TPane nodeId="n1" />);
    fireEvent.click(screen.getByRole('button', { name: 'branch selection' }));
    expect(createChildChat).toHaveBeenCalledExactlyOnceWith('n1', expect.stringContaining('why?'),
      expect.objectContaining({ ...binding, quotedText: 'quoted line', displayText: 'why?' }), { anchorMessageId: 'a1', focus: false });
  });

  it('resends an edited message on the composer binding', () => {
    node = boundNode;
    render(<TPane nodeId="n1" />);
    fireEvent.click(screen.getByRole('button', { name: /^Edit and resend:/ }));
    fireEvent.change(document.querySelector('.user-edit-area')!, { target: { value: 'hello again' } });
    const resend = screen.getByRole('button', { name: /Resend/ });
    resend.focus();
    fireEvent.click(resend);
    expect(editAndResend).toHaveBeenCalledExactlyOnceWith('n1', 0, 'hello again', expect.objectContaining(binding));
    // The resend hides Edit while it runs: the composer has the keyboard.
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
  });

  it('keeps the edit open with its text when the store refuses it (a turn started meanwhile)', () => {
    node = boundNode;
    editAndResend.mockReturnValue(false);
    render(<TPane nodeId="n1" />);
    fireEvent.click(screen.getByRole('button', { name: /^Edit and resend:/ }));
    fireEvent.change(document.querySelector('.user-edit-area')!, { target: { value: 'hello again' } });
    fireEvent.click(screen.getByRole('button', { name: /Resend/ }));
    expect(editAndResend).toHaveBeenCalledOnce();
    // The field is still the live layer (a closed one lingers only as it fades out, marked leaving).
    expect((screen.getByRole('textbox', { name: 'Edit message' }) as HTMLTextAreaElement).value).toBe('hello again');
    expect(document.querySelector('.user-message-layer[data-leaving] .user-edit-area')).toBeNull();
  });
});

vi.mock('./PaneAgentMenus', () => ({ PaneAgentMenus: (props: typeof menus & { availableModes: api.SessionMode[]; onRetryAgentModes?: () => void }) => {
  menus = props;
  return <>{props.onRetryAgentModes && <button>Retry loading agents</button>}{props.availableModes.map(mode => <span key={mode.id}>{mode.name}</span>)}</>;
} }));

it('loads agents for a non-default Kiro pane with a transient empty snapshot', async () => {
  node = { ...boundNode, runtimeId: 'kiro', sessionState: { runtimeId: 'kiro', availableModes: [] } };
  agentStatus.runtime = 'codex';
  agentStatus.availableRuntimes = [{ id: 'kiro', label: 'Kiro', modes: true }];
  const list = vi.spyOn(api, 'listAgentModes').mockResolvedValue({ runtimeId: 'kiro', defaultModeId: null,
    availableModes: [{ id: 'reviewer', name: 'Workspace Reviewer' }] });
  try {
    render(<TPane nodeId="n1" />);
    await screen.findByText('Workspace Reviewer');
    expect(list).toHaveBeenCalledWith('p1', expect.any(AbortSignal), 'kiro');
  } finally {
    list.mockRestore();
    agentStatus.runtime = 'kiro';
    agentStatus.availableRuntimes = [];
  }
});

it('offers no catalog retry for an authoritative empty snapshot on another runtime', () => {
  node = { ...boundNode, sessionState: { runtimeId: 'codex', availableModes: [] } };
  agentStatus.availableRuntimes = [{ id: 'codex', label: 'Codex', modes: true }];
  try {
    render(<TPane nodeId="n1" />);
    expect(screen.queryByRole('button', { name: 'Retry loading agents' })).toBeNull();
  } finally {
    agentStatus.availableRuntimes = [];
  }
});
