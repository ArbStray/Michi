import React, { createContext, useContext, useMemo, useRef } from 'react';
import type { FilePaneItem, PaneItem, SourceLocation } from '../../state/paneItems';

export interface FileReadingPosition {
  scrollTop: number;
  scrollLeft: number;
  resolvedFilePath: string;
  modifiedAt: number;
  size: number;
  /** Reference identity distinguishes a fresh explicit navigation request. */
  sourceLocation?: SourceLocation;
}

export interface FilesEditorState {
  projectId: string;
  treeId?: string | null;
  backendConnectionId?: string;
  roots: string[];
  selectedFile?: string;
  expanded: string[];
  filter: string;
  viewMode: FilePaneItem['viewMode'];
}

interface PaneViewState {
  readFiles: (scope: string) => FilesEditorState | undefined;
  writeFiles: (scope: string, state: FilesEditorState) => void;
  read: (pane: PaneItem, identity: string) => FileReadingPosition | undefined;
  write: (pane: PaneItem, identity: string, position: FileReadingPosition) => void;
}

const PaneViewStateContext = createContext<PaneViewState | null>(null);

/** Pane lifetime owns docked file positions. The Files page has no pane
 * descriptor, so its bounded view-only state lives in this provider. */
export function PaneViewStateProvider({ items, children }: {
  items: Record<string, PaneItem>; children: React.ReactNode;
}) {
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const positions = useRef(new Map<string, { item: PaneItem; views: Map<string, FileReadingPosition> }>());
  const filesViews = useRef(new Map<string, FilesEditorState>());
  const filesPositions = useRef(new Map<string, Map<string, FileReadingPosition>>());
  const store = useMemo<PaneViewState>(() => ({
    read: (pane, identity) => {
      if (pane.id.startsWith('files-preview:')) return filesPositions.current.get(pane.id)?.get(identity);
      const entry = positions.current.get(pane.id);
      return entry?.item.createdAt === pane.createdAt ? entry.views.get(identity) : undefined;
    },
    write: (pane, identity, position) => {
      if (pane.id.startsWith('files-preview:')) {
        let views = filesPositions.current.get(pane.id);
        filesPositions.current.delete(pane.id);
        if (!views) views = new Map();
        filesPositions.current.set(pane.id, views);
        views.delete(identity); views.set(identity, position);
        while (views.size > 2) views.delete(views.keys().next().value!);
        while (filesPositions.current.size > 24) filesPositions.current.delete(filesPositions.current.keys().next().value!);
        return;
      }
      const item = itemsRef.current[pane.id];
      if (!item || item.kind !== 'file' || item.createdAt !== pane.createdAt) return;
      let entry = positions.current.get(pane.id);
      if (!entry || entry.item.createdAt !== item.createdAt) positions.current.set(pane.id, entry = { item, views: new Map() });
      entry.views.set(identity, position);
      while (entry.views.size > 2) entry.views.delete(entry.views.keys().next().value!);
    },
    readFiles: (scope) => {
      const state = filesViews.current.get(scope);
      if (state) {
        filesViews.current.delete(scope); filesViews.current.set(scope, state);
        return { ...state, expanded: [...state.expanded], roots: [...state.roots] };
      }
    },
    writeFiles: (scope, state) => {
      filesViews.current.delete(scope);
      if (state.expanded.length !== state.roots.length || state.selectedFile
        || state.filter || state.viewMode !== 'source') {
        filesViews.current.set(scope, { ...state, expanded: [...state.expanded], roots: [...state.roots] });
      }
      while (filesViews.current.size > 12) filesViews.current.delete(filesViews.current.keys().next().value!);
    },
  }), []);
  return <PaneViewStateContext.Provider value={store}>{children}</PaneViewStateContext.Provider>;
}

export function usePaneViewState() {
  return useContext(PaneViewStateContext);
}
