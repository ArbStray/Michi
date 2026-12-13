import { workspaceAccent } from './workspaceAccent';
import type { Project } from '../../state/chatTypes';
import { FolderIcon } from './icons';
import { WORKSPACE_ICON_SIZE } from './sidebarRowStyle';

interface Props {
  project: Project;
  /** Folder mode tints every workspace with its own accent; `active` makes that
   *  workspace the anchor (full opacity + faint fill) while the
   *  rest sit back at reduced opacity. */
  active?: boolean;
}

const SIZE = 16;

export default function WorkspaceIcon({ project, active = false }: Props) {
  const accent = workspaceAccent(project.id);

  // Every workspace gets its own accent-colored outline (hollow, so it stays
  // far quieter than the old filled letter-badges that read as rainbow noise).
  // The active workspace is the anchor: full opacity + a faint accent fill.
  // Inactive folders keep their hue but sit back at reduced opacity, so
  // identity and the active anchor both come through.
  return (
    <span
      aria-hidden
      style={{
        // Slot width == glyph width (15) so the folder has no internal
        // horizontal padding — its left edge is the slot left edge. The
        // WorkspaceRow then positions this slot so the glyph sits centered
        // between the sidebar edge and the workspace text, with the text
        // left-aligned to the thread rows below it. Keep math in sync there.
        width: WORKSPACE_ICON_SIZE, height: SIZE,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        color: accent, opacity: active ? 1 : 0.7, flexShrink: 0,
      }}
    >
      <FolderIcon size={WORKSPACE_ICON_SIZE} fill={active ? `${accent}22` : 'none'} />
    </span>
  );
}
