import { useEffect, useLayoutEffect } from 'react';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { prefersReducedMotion } from '../../../hooks/useReducedMotion';
import { botDestinationIn, registerBotDestinationLookup } from '../../../state/bots/botDestination';
import { dispatchBotRoute, useBotRoute } from '../../../state/bots/botRoute';
import { getBotStore, useBots } from '../../../state/bots/botStore';
import { useOptionalChatNodeReader } from '../../../state/chatStore';
import { usePrefs } from '../../../state/prefs';
import { BotMode } from './BotMode';
import { BotModeDialogs, firstBotId, useBotModeSlots } from './botModeSlots';

/**
 * Bot mode keeps a row of controls under the topbar, where the shell's notice
 * corner sits (ShellNotices, index.css): a caption with Tasks or Close at its
 * right end, on a phone also the head of Tasks or of a task. The notices and
 * toasts start below that row. Set on the root from here, as ShellNotices sets
 * --shell-notices-height, not by `:root:has(.bot-mode)` (PF-01).
 */
const NOTICES_CLEAR_PX = { desktop: 40, phone: 48 };

/** The Bots area's main column: Bot mode on this window's route, sized as the Dashboard's panes are. */
export default function BotModeContent({ onSearch }: { onSearch?: () => void }) {
  const route = useBotRoute();
  const phone = usePhoneLayout();
  const { prefs } = usePrefs();
  const slots = useBotModeSlots({ onSearch });
  const { bots, status } = useBots();
  // ⌘K, and a branch's row under a reply, open Bot conversations the Bot mode way while this area is on
  // screen (D13). A branch is found by the conversation it hangs under, as this window holds it.
  const readNode = useOptionalChatNodeReader();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--shell-notices-clear', `${phone ? NOTICES_CLEAR_PX.phone : NOTICES_CLEAR_PX.desktop}px`);
    return () => { root.style.removeProperty('--shell-notices-clear'); };
  }, [phone]);
  useEffect(() => registerBotDestinationLookup(
    (nodeId) => botDestinationIn(getBotStore(), nodeId, (id) => readNode?.(id)?.parentNodeId),
  ), [readNode]);
  // A host whose Bot is gone (archived) leaves; a desktop with none lands on the first Bot.
  useEffect(() => {
    if (status !== 'ready') return;
    if (route.hostBotId && !bots.some((bot) => bot.id === route.hostBotId)) dispatchBotRoute({ type: 'reset' });
    else if (!route.hostBotId && !phone) {
      const first = firstBotId(bots);
      if (first) dispatchBotRoute({ type: 'selectBot', botId: first });
    }
  }, [bots, phone, route.hostBotId, status]);
  return (
    <>
      <BotMode
        route={route}
        dispatch={dispatchBotRoute}
        phone={phone}
        slots={slots}
        layout={{
          widthMode: prefs.paneWidthMode,
          defaultPaneWidth: prefs.defaultPaneWidth,
          reduceMotion: prefersReducedMotion(prefs.reduceMotion),
          paneRules: prefs.paneRules,
        }}
      />
      <BotModeDialogs />
    </>
  );
}

/** The Bots area's sidebar: the Bot list, through the shell's `areaContent` slot. */
export function BotModeSidebar({ onSearch }: { onSearch?: () => void }) {
  return <>{useBotModeSlots({ onSearch }).botList}</>;
}
