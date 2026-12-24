import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ArtifactEntry, Project } from '../../state/chatTypes';
import type { FilePaneItem, FilesPaneItem } from '../../state/paneItems';
import { useChatActions, useChatProjects } from '../../state/chatStore';
import { usePaneShellStyle } from '../../hooks/usePaneShellStyle';
import { getElectron, type FileTreeEntry } from '../../lib/electronBridge';
import { artifactHostPath, isAbsoluteFilePath } from '../../lib/workspaceFilePath';
import { DocIcon, SearchIcon } from './icons';
import { DisclosureChevron } from './primitives';
import { isLocalProject, projectConnectionId, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { filePreviewKind } from '../../lib/filePreviewKind';
import { openUnpreviewableFile } from '../../services/openWorkspaceFile';
import { toast } from 'sonner';
import { useFirstAppearance } from './paneStatusMotion';
import { LoadingNote } from '../ui/Loading';
import { browseLocalFileDirectory } from '../../services/api/backendConnections';
import FilePane from './FilePane';
import { usePaneViewState } from './PaneViewState';

type DirectoryState =
  | { phase: 'loading'; entries: FileTreeEntry[] }
  | { phase: 'loaded'; entries: FileTreeEntry[] }
  | { phase: 'error'; entries: FileTreeEntry[]; message: string };

interface FileSelection {
  id: string;
  label: string;
  absolutePath?: string;
  artifactPath?: string;
}

function basename(value: string): string {
  return value.split('/').filter(Boolean).pop() ?? value;
}

export function workspaceRoots(project: Project | undefined): string[] {
  if (!project || !isLocalProject(project)) return [];
  const candidates = project.folders?.length
    ? project.folders.map((folder) => folder.path)
    : project.cwd ? [project.cwd] : [];
  return [...new Set(candidates.map((root) => root.replace(/\/$/, '')).filter(Boolean))];
}

export function resolveArtifactSelection(artifact: ArtifactEntry, project: Project | undefined): FileSelection | null {
  if (!artifact.filePath || artifact.type === 'link') return null;
  const id = `artifact:${artifact.id}`;
  // folders[0] is the cwd; a project without a cwd keeps its first folder.
  const cwd = project?.cwd ?? project?.folders?.[0]?.path;
  const absolutePath = project && isLocalProject(project) ? artifactHostPath(artifact, { cwd }) ?? undefined : undefined;
  if (absolutePath && isAbsoluteFilePath(artifact.filePath)) return { id, label: artifact.name, absolutePath };
  return { id, label: artifact.name, absolutePath, artifactPath: artifact.filePath };
}

function isTreeMatch(entry: FileTreeEntry, filter: string, directories: Record<string, DirectoryState>): boolean {
  if (!filter) return true;
  if (entry.name.toLocaleLowerCase().includes(filter)) return true;
  if (entry.kind !== 'directory') return false;
  return directories[entry.path]?.entries.some((child) => isTreeMatch(child, filter, directories)) ?? false;
}

function DirectoryError({ state, padding }: { state?: DirectoryState; padding: string }) {
  const fade = useFirstAppearance(state?.phase === 'error');
  if (state?.phase !== 'error') return null;
  return <div role="alert" data-pane-notice-arrived={fade || undefined} style={{ padding, color: 'var(--term-danger-text)', fontSize: 'var(--fs-xs)' }}>{state.message}</div>;
}

const TreeRow = memo(function TreeRow({
  entry,
  depth,
  directories,
  expanded,
  filter,
  selectedPath,
  onToggle,
  onSelect,
}: {
  entry: FileTreeEntry;
  depth: number;
  directories: Record<string, DirectoryState>;
  expanded: ReadonlySet<string>;
  filter: string;
  selectedPath?: string;
  onToggle: (path: string) => void;
  onSelect: (entry: FileTreeEntry) => void;
}) {
  if (!isTreeMatch(entry, filter, directories)) return null;
  const isDirectory = entry.kind === 'directory';
  const isExpanded = expanded.has(entry.path) || filter.length > 0;
  const state = directories[entry.path];
  return (
    <>
      <button
        type="button"
        onClick={() => isDirectory ? onToggle(entry.path) : onSelect(entry)}
        title={entry.path}
        className={selectedPath === entry.path ? 't-row-hover is-active' : 't-row-hover'}
        style={{
          width: '100%',
          minHeight: 27,
          display: 'grid',
          gridTemplateColumns: '16px minmax(0, 1fr)',
          alignItems: 'center',
          gap: 4,
          padding: `3px 7px 3px ${7 + depth * 14}px`,
          border: 0,
          background: selectedPath === entry.path ? 'var(--term-alt)' : 'transparent',
          color: selectedPath === entry.path ? 'var(--term-fg)' : 'var(--term-mid)',
          cursor: 'pointer',
          fontFamily: 'var(--ui-font)',
          fontSize: 'var(--fs-sm)',
          textAlign: 'left',
        }}
      >
        {isDirectory
          ? <DisclosureChevron open={isExpanded} style={{ color: 'var(--term-muted)', fontFamily: 'var(--font-mono)', textAlign: 'center' }} />
          : <span aria-hidden style={{ color: 'var(--term-muted)', fontFamily: 'var(--font-mono)', textAlign: 'center' }}>·</span>}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
      </button>
      {isDirectory && isExpanded ? (
        <div>
          {state?.phase === 'loading' ? <LoadingNote style={{ padding: `4px 8px 4px ${29 + depth * 14}px`, fontSize: 'var(--fs-xs)' }} label="Loading…" delayed slowAfterMs={false} /> : null}
          <DirectoryError state={state} padding={`4px 8px 4px ${29 + depth * 14}px`} />
          {state?.entries.map((child) => (
            <TreeRow
              key={child.path}
              entry={child}
              depth={depth + 1}
              directories={directories}
              expanded={expanded}
              filter={filter}
              selectedPath={selectedPath}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      ) : null}
    </>
  );
});

export default function FilesPane({ item, standalone = false }: { item: FilesPaneItem; standalone?: boolean }) {
  const { projects } = useChatProjects();
  const { focusPane } = useChatActions();
  const project = projects.find((candidate) => candidate.id === item.projectId);
  const roots = useMemo(() => workspaceRoots(project), [project]);
  const rootsKey = roots.join('\0');
  const { style: shellStyle, recede } = usePaneShellStyle(item.id, { dim: !standalone });
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({});
  const directoriesRef = useRef(directories);
  directoriesRef.current = directories;
  const loadingDirectoriesRef = useRef<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState('');
  const [selection, setSelection] = useState<FileSelection | null>(null);
  const viewState = usePaneViewState();
  const connection = project ? projectConnectionId(project) : LOCAL_BACKEND_CONNECTION_ID;
  const backend = project?.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID;
  const scope = JSON.stringify([item.id, item.createdAt, item.projectId, item.treeId ?? null, connection, backend, project?.cwd, roots]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const rootsRef = useRef(roots);
  rootsRef.current = roots;
  const restoredRef = useRef(false);
  function restoreScope() {
    const saved = standalone && viewState ? viewState.readFiles(scope) : undefined;
    return saved?.projectId === item.projectId && saved.backendConnectionId === backend
      && saved.roots.join('\0') === rootsKey && (saved.treeId ?? null) === (item.treeId ?? null) ? saved : undefined;
  }
  const [previewMode, setPreviewMode] = useState<'rendered' | 'source'>(() => (
    standalone && viewState && restoredRef.current ? viewState.readFiles(scope)?.viewMode ?? 'source' : 'source'
  ));
  const sawRestoredScope = useRef(false);
  const retained = useRef({ selection: null as FileSelection | null, expanded: new Set<string>(), filter: '', previewMode: 'source' as FilePaneItem['viewMode'], scope });
  retained.current = { selection, expanded, filter, previewMode, scope };
  useLayoutEffect(() => {
    return () => {
      const current = retained.current;
      if (!standalone || !viewState || !current.selection || !current.expanded.size || !sawRestoredScope.current) return;
      const [, , projectId, treeId, , backendConnectionId, , savedRoots] = JSON.parse(current.scope) as [string, number, string, string | null, string, string, string, string[]];
      viewState.writeFiles(current.scope, {
        projectId, treeId, backendConnectionId, roots: savedRoots,
        selectedFile: current.selection.artifactPath ?? current.selection.absolutePath,
        expanded: [...current.expanded], filter: current.filter, viewMode: current.previewMode,
      });
    };
  }, [standalone, viewState]);
  const browseDirectory = useCallback(async (directory: string) => {
    const electron = getElectron();
    const currentRoots = rootsRef.current;
    return electron?.listDirectory
      ? electron.listDirectory(directory, currentRoots)
      : (await browseLocalFileDirectory(directory)).entries.map(entry => ({ name: entry.name, path: entry.path, kind: entry.kind ?? 'directory' }));
  }, [rootsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDirectory = useCallback((directory: string) => {
    if (scopeRef.current !== scope || (standalone && !restoredRef.current)) return;
    if (loadingDirectoriesRef.current.has(directory)) return;
    loadingDirectoriesRef.current.add(directory);
    setDirectories(previous => ({ ...previous, [directory]: { phase: 'loading', entries: previous[directory]?.entries ?? [] } }));
    const currentScope = () => scopeRef.current === scope && (!standalone || restoredRef.current);
    void browseDirectory(directory).then(entries => {
      if (currentScope()) setDirectories(previous => ({ ...previous, [directory]: { phase: 'loaded', entries } }));
    }, error => {
      if (currentScope()) setDirectories(previous => ({ ...previous, [directory]: {
        phase: 'error', entries: previous[directory]?.entries ?? [], message: error instanceof Error ? error.message : 'Unable to list directory',
      } }));
    }).finally(() => {
      if (currentScope()) loadingDirectoriesRef.current.delete(directory);
    });
  }, [browseDirectory, scope, standalone]);

  const previousScope = useRef(scope);
  useLayoutEffect(() => {
    // If the same Files page changes workspace/backend, read the new scope before
    // rendering it. Returning to an earlier page is an ordinary mount.
    if (previousScope.current === scope) return;
    const previous = previousScope.current;
    const current = retained.current;
    previousScope.current = scope;
    restoredRef.current = true;
    loadingDirectoriesRef.current.clear();
    if (standalone && viewState && current.selection) {
      const [, , projectId, treeId, , backendConnectionId, , savedRoots] = JSON.parse(previous) as [string, number, string, string | null, string, string, string, string[]];
      viewState.writeFiles(previous, { projectId, treeId, backendConnectionId, roots: savedRoots,
        selectedFile: current.selection.artifactPath ?? current.selection.absolutePath,
        expanded: [...current.expanded], filter: current.filter, viewMode: current.previewMode });
    }
    const next = restoreScope();
    const selected = next?.selectedFile;
    setDirectories({});
    setExpanded(new Set(next ? next.expanded : roots));
    setSelection(selected ? { id: selected, label: basename(selected), absolutePath: selected } : null);
    setFilter(next?.filter ?? '');
    setPreviewMode(next?.viewMode ?? 'source');
  }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const next = restoreScope();
    const selected = next?.selectedFile;
    // Restore the tree before its directories are requested. Seen dirs must stay
    // expanded without waiting for earlier directory requests to finish.
    setDirectories({});
    setExpanded(new Set(next ? next.expanded : roots));
    setSelection(selected ? { id: selected, label: basename(selected), absolutePath: selected } : null);
    setFilter(next?.filter ?? '');
    setPreviewMode(next?.viewMode ?? 'source');
    sawRestoredScope.current = true;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    for (const directory of expanded) void loadDirectory(directory);
  }, [expanded, loadDirectory]);

  function selectFile(file: FileSelection) {
    if (standalone && !restoredRef.current) return;
    const path = file.artifactPath ?? file.absolutePath;
    if (!path) return;
    if (project && !filePreviewKind(path)) {
      void openUnpreviewableFile(path, project).catch(error => toast.error(error.message));
      return;
    }
    setPreviewMode(filePreviewKind(path) === 'markdown' || filePreviewKind(path) === 'html' ? 'rendered' : 'source');
    setSelection(file);
  }

  const toggleDirectory = useCallback((directory: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(directory)) next.delete(directory);
      else next.add(directory);
      return next;
    });
    void loadDirectory(directory);
  }, [loadDirectory]);

  const artifactSelections = useMemo(
    () => (project?.artifacts ?? []).flatMap((artifact) => {
      const resolved = resolveArtifactSelection(artifact, project);
      return resolved ? [resolved] : [];
    }),
    [project],
  );
  const previewIdentity = selection ? `files-preview:${item.projectId}:${selection.id}` : null;
  const selectedPath = selection?.artifactPath ?? selection?.absolutePath;
  const previewItem = useMemo<FilePaneItem | null>(() => {
    if (!project || !selection || !selectedPath || !previewIdentity) return null;
    return { id: previewIdentity, kind: 'file', projectId: project.id,
      treeId: standalone ? null : item.treeId ?? project.activeTreeId, title: selection.label,
      createdAt: 0, filePath: selectedPath, viewMode: previewMode };
  }, [item.treeId, previewIdentity, previewMode, project, selectedPath, selection, standalone]);

  const deferredFilter = useDeferredValue(filter);
  const normalizedFilter = deferredFilter.trim().toLocaleLowerCase();

  return (
    <div
      data-pane-id={item.id}
      data-pane-kind="files"
      className="terminal-pane"
      onMouseDown={standalone ? undefined : () => focusPane(item.id)}
      style={{ ...shellStyle, ...(standalone ? { flex: 1 } : {}) }}
    >
      <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(220px, 280px) minmax(0, 1fr)' }} aria-label="Workspace files">
        <aside style={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--term-line)' }}>
          <div style={{ height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', padding: '0 9px', borderBottom: '1px solid var(--term-line)' }}>
            <label className="ui-search ui-search--compact">
              <SearchIcon size="sm" style={{ flexShrink: 0 }} />
              <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter files…" aria-label="Filter files" />
            </label>
          </div>
          <div className="term-scrollbar" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '5px 0 14px' }}>
            {roots.length === 0 ? <div style={{ padding: '10px 12px', color: 'var(--term-muted)', fontSize: 'var(--fs-sm)' }}>
              <div>No workspace folders</div>
              <button type="button" className="t-text-btn" style={{ marginTop: 8 }} onClick={() => window.dispatchEvent(new CustomEvent('michi:open-workspace-manage', { detail: { projectId: item.projectId } }))}>Choose a folder</button>
            </div> : null}
            {roots.map((root) => (
              <section key={root} style={{ marginBottom: 7 }}>
                <button type="button" onClick={() => toggleDirectory(root)} title={root} className="t-row-hover" style={{ width: '100%', height: 28, display: 'grid', gridTemplateColumns: '17px minmax(0, 1fr)', alignItems: 'center', gap: 4, padding: '0 8px', border: 0, background: 'transparent', color: 'var(--term-fg)', fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-sm)', fontWeight: 600, textAlign: 'left', cursor: 'pointer' }}>
                  <DisclosureChevron open={expanded.has(root)} style={{ justifySelf: 'start', color: 'var(--term-muted)' }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{basename(root) || root}</span>
                </button>
                {expanded.has(root) ? (
                  <div>
                    {directories[root]?.phase === 'loading' ? <LoadingNote style={{ padding: '5px 12px 5px 29px', fontSize: 'var(--fs-xs)' }} label="Loading…" delayed slowAfterMs={false} /> : null}
                    <DirectoryError state={directories[root]} padding="5px 12px 5px 29px" />
                    {directories[root]?.entries.map((entry) => (
                      <TreeRow key={entry.path} entry={entry} depth={0} directories={directories} expanded={expanded} filter={normalizedFilter} selectedPath={selection?.artifactPath ?? selection?.absolutePath} onToggle={toggleDirectory} onSelect={(chosen) => selectFile({ id: chosen.path, label: chosen.name, absolutePath: chosen.path })} />
                    ))}
                  </div>
                ) : null}
              </section>
            ))}
            {artifactSelections.length > 0 ? (
              <section style={{ borderTop: '1px solid var(--term-line)', paddingTop: 6 }}>
                <div style={{ height: 25, display: 'flex', alignItems: 'center', padding: '0 9px', color: 'var(--term-muted)', fontSize: 'var(--fs-xs)', fontWeight: 600, letterSpacing: 'var(--ls-wide)' }}>ARTIFACTS</div>
                {artifactSelections.filter((artifact) => !normalizedFilter || artifact.label.toLocaleLowerCase().includes(normalizedFilter)).map((artifact) => (
                  <button key={artifact.id} type="button" onClick={() => selectFile(artifact)} title={artifact.absolutePath ?? artifact.artifactPath} className={selection?.id === artifact.id ? 't-row-hover is-active' : 't-row-hover'} style={{ width: '100%', minHeight: 28, display: 'grid', gridTemplateColumns: '20px minmax(0, 1fr)', alignItems: 'center', gap: 4, padding: '3px 9px', border: 0, background: selection?.id === artifact.id ? 'var(--term-alt)' : 'transparent', color: selection?.id === artifact.id ? 'var(--term-fg)' : 'var(--term-mid)', cursor: 'pointer', fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-sm)', textAlign: 'left' }}>
                    <span aria-hidden style={{ color: 'var(--term-accent)', textAlign: 'center' }}>▤</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{artifact.label}</span>
                  </button>
                ))}
              </section>
            ) : null}
          </div>
        </aside>
        {previewItem ? <FilePane key={previewItem.id} item={previewItem} standalone preview={standalone ? previewItem : undefined} onViewModeChange={standalone ? setPreviewMode : undefined} /> : (
          <div style={{ minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center', color: 'var(--term-muted)', textAlign: 'center' }}>
            <div>
              <DocIcon size={30} aria-hidden="true" className="t-empty-glyph" style={{ display: 'block', margin: '0 auto 12px' }} />
              <div style={{ color: 'var(--term-fg)', fontSize: 'var(--fs-lg)', fontWeight: 500 }}>Open file</div>
              <div style={{ marginTop: 5, fontSize: 'var(--fs-sm)' }}>Select a file from the workspace tree</div>
            </div>
          </div>
        )}
      </div>
      {recede}
    </div>
  );
}
