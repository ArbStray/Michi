import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

declare const require: (id: string) => unknown;

const H = vi.hoisted(() => {
  const ReactMod = require('react') as typeof import('react');
  return {
    fetchArtifactContent: vi.fn(),
    getElectron: vi.fn(),
    updatePaneItem: vi.fn(),
    ChatNodeStoreContext: ReactMod.createContext<unknown>({ getNode: () => undefined }),
  };
});

const { webcrypto } = require('node:crypto') as { webcrypto: Crypto };

vi.mock('../../services/api', () => ({ fetchArtifactContent: H.fetchArtifactContent }));
vi.mock('../../lib/electronBridge', () => ({ getElectron: H.getElectron }));
vi.mock('../../hooks/usePaneShellStyle', () => ({ usePaneShellStyle: () => ({}) }));
vi.mock('../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div> }));
vi.mock('../SelectionActions', () => ({ default: () => null }));
vi.mock('../../state/chatStore', () => ({
  ChatNodeStoreContext: H.ChatNodeStoreContext,
  useChatStore: () => ({ focusedNodeId: null }),
  useChatProjects: () => ({ projects: [{
    id: 'p1',
    name: 'P1',
    cwd: '/repo',
    chatIds: [],
    edges: [],
    createdAt: 1,
    trees: [],
    activeTreeId: null,
  }] }),
  useChatActions: () => ({
    focusPane: vi.fn(), setFocusedNodeId: vi.fn(), updatePaneItem: H.updatePaneItem,
    createChildChat: vi.fn(), addPendingComment: vi.fn(), setComposerDraft: vi.fn(),
  }),
}));
vi.mock('../../state/prefs', () => ({ usePrefs: () => ({ prefs: { terminalPalette: 'dark' } }) }));

import FilePane from './FilePane';
import type { FilePaneItem } from '../../state/paneItems';

const ITEM: FilePaneItem = { id: 'pane:file:1', kind: 'file', projectId: 'p1', treeId: 't1', title: 'notes.md', createdAt: 1, filePath: '/repo/notes.md', viewMode: 'rendered' };

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  H.fetchArtifactContent.mockReset();
  // The read never lands: the notice's entrance does not depend on it.
  H.fetchArtifactContent.mockImplementation(() => new Promise(() => {}));
  H.getElectron.mockReset();
  H.getElectron.mockReturnValue(null);
  H.updatePaneItem.mockReset();
});

const notice = () => document.querySelector<HTMLElement>('.file-disk-notice');

describe('the File pane\'s disk notice', () => {
  it('arrives with its entrance only when the change lands while the pane is on screen, and never replays it', () => {
    const view = render(<FilePane item={ITEM} />);
    expect(notice()).toBeNull();
    // The agent edits the open file: the notice arrives.
    view.rerender(<FilePane item={{ ...ITEM, diskState: 'changed' }} />);
    expect(screen.getByRole('button', { name: /Changed on disk/ }).hasAttribute('data-fresh')).toBe(true);
    // Another render of the same notice (the pane re-rendering for any reason) keeps it as it is.
    view.rerender(<FilePane item={{ ...ITEM, diskState: 'changed', title: 'notes.md (edited)' }} />);
    expect(notice()!.hasAttribute('data-fresh')).toBe(true);
    // Then the file goes: a new notice, arriving too.
    view.rerender(<FilePane item={{ ...ITEM, diskState: 'removed' }} />);
    const removed = screen.getByText('Deleted on disk');
    expect(removed.textContent).toBe('Deleted on disk');
    // The mark before it is the drawn icon, kept out of the accessible name.
    expect(removed.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(removed.hasAttribute('data-fresh')).toBe(true);
    expect(removed.className).toContain('file-disk-notice--removed');
  });

  it('present when the pane mounts (a remount, a tree or page switch) it renders settled', () => {
    const view = render(<FilePane item={{ ...ITEM, diskState: 'changed' }} />);
    expect(screen.getByRole('button', { name: /Changed on disk/ }).hasAttribute('data-fresh')).toBe(false);
    view.unmount();
    render(<FilePane item={{ ...ITEM, diskState: 'removed' }} />);
    expect(notice()!.textContent).toBe('Deleted on disk');
    expect(notice()!.hasAttribute('data-fresh')).toBe(false);
  });
});
