import React from 'react';
import { toast } from 'sonner';
import { useChatActions } from '../../state/chatStore';
import { HoverTip } from '../ui/Popover';
import { useCommandKey } from '../../state/keymapDisplay';
import { TOPBAR_TIP_DELAY_MS } from './TopbarIconButton';
import { NewPaneIcon } from './icons';

export default function PaneLauncher() {
  const commandKey = useCommandKey();
  const { openLauncherPane } = useChatActions();

  return (
    <HoverTip label="New pane" kbd={commandKey('pane.new')} delayMs={TOPBAR_TIP_DELAY_MS}>
      <button
        type="button"
        className="t-icon-btn topbar-icon-btn"
        aria-label="New pane"
        onClick={() => {
          try {
            openLauncherPane();
          } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Unable to open pane');
          }
        }}
        style={{
          width: 26,
          height: 26,
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties}
      >
        <NewPaneIcon />
      </button>
    </HoverTip>
  );
}
