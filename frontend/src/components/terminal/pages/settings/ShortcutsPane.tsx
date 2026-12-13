import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Segmented } from '../../../ui/Segmented';
import { DEFAULT_DICTATION_SHORTCUT, eventModifiers, formatDictationShortcut, modifierForCode, parseDictationShortcut, shortcutFromEvent, type DictationShortcut } from '../../../../lib/dictationShortcut';
import { isImeComposing } from '../../../../lib/ime';
import { kbd } from '../../../../lib/platform';
import { useCompanionName } from '../../../../state/companion/companionName';
import { useDigestEnabled, usePrefsContext } from '../../../../state/prefs';
import { SettingsRow, SettingsSection } from './SettingsSection';

/** `digest` bindings are listed only while Settings › Digest is on. */
type Binding = { keys: string; chords?: string[]; label: string; digest?: true };
type Group = { title: string; bindings: Binding[] };

function chord(...parts: string[]) {
  const name = parts[parts.length - 1];
  const codes: Record<string, string> = { enter: 'Enter', ',': 'Comma', '\\': 'Backslash' };
  const code = codes[name] ?? (/^[A-Z]$/.test(name) ? `Key${name}` : /^\d$/.test(name) ? `Digit${name}` : name);
  const chords = (parts.includes('mod') ? ['Meta', 'Ctrl'] : ['']).map(primary => {
    const mods = [primary, parts.includes('ctrl') && 'Ctrl', parts.includes('alt') && 'Alt', parts.includes('shift') && 'Shift'];
    return [...mods.filter(Boolean), code].join('+');
  });
  return { keys: kbd(...parts), chords };
}

/** Every shortcut by group; the agent's two (DESIGN-v2 §1.2) carry its name. */
export function shortcutGroups(name: string): Group[] {
  return [
    {
      title: 'Navigation',
      bindings: [
        { ...chord('mod', 'K'), label: 'Open command palette' },
        { ...chord('shift', 'mod', 'H'), label: 'Home' },
        { ...chord('mod', '1'), label: 'Dashboard' },
        { ...chord('mod', 'M'), label: 'Map' },
        { ...chord('mod', 'D'), label: 'Thread digest', digest: true },
        { ...chord('mod', 'O'), label: 'Workspaces' },
        { ...chord('mod', ','), label: 'Settings' },
        { ...chord('mod', 'J'), label: `Open ${name}` },
        { ...chord('shift', 'mod', 'J'), label: `${name}: Today` },
      ],
    },
    {
      title: 'Panes',
      bindings: [
        { ...chord('mod', 'W'), label: 'Close focused pane' },
        { ...chord('mod', 'T'), label: 'New thread' },
        { ...chord('shift', 'mod', 'T'), label: 'New blank branch from focused pane' },
        { ...chord('mod', '\\'), label: 'Open next chat not yet in a pane' },
        { ...chord('ctrl', 'Tab'), label: 'Cycle to next pane' },
        { ...chord('ctrl', 'shift', 'Tab'), label: 'Cycle to previous pane' },
      ],
    },
    {
      title: 'Composer',
      bindings: [
        { ...chord('enter'), label: 'Send message' },
        { ...chord('shift', 'enter'), label: 'New line; continues a list, quote or code block' },
        { ...chord('enter'), label: 'New line in a code block' },
        { ...chord('alt', 'enter'), label: 'Steer queued messages into the running reply' },
        { ...chord('mod', 'enter'), label: 'Send as a new branch' },
      ],
    },
    {
      title: 'Command palette',
      bindings: [
        { keys: '↑ ↓', label: 'Move highlight' },
        { ...chord('enter'), label: 'Run selected command' },
        { keys: 'Esc', label: 'Close palette' },
      ],
    },
    {
      // Typed in the composer, not pressed: kept apart from the shortcuts.
      title: 'Slash commands',
      bindings: [
        { keys: '/fanout a; b; c', label: 'Fan out into branches' },
        { keys: '/btw <msg>', label: 'Branch with this message' },
      ],
    },
  ];
}

export function dictationShortcutConflict(key: string, groups: Group[]): string | null {
  const display = formatDictationShortcut(key);
  if (key === 'Ctrl+Space' || key === 'Ctrl+Alt+Space') return `${display} switches input sources.`;
  const binding = groups.flatMap(group => group.bindings).find(item => item.chords?.includes(key));
  if (binding) return `${display} is already used for “${binding.label}”.`;
  if (['Space', 'Enter', 'Escape', 'Tab'].includes(key)) return `${display} is reserved for typing or navigation.`;
  return parseDictationShortcut(key) ? null : 'Choose a modifier alone or hold a modifier with another key.';
}

function DictateRow({ groups }: { groups: Group[] }) {
  const context = usePrefsContext();
  const shortcut = context?.prefs.dictationShortcut ?? DEFAULT_DICTATION_SHORTCUT;
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  const single = useRef<string | null>(null);
  const display = formatDictationShortcut(shortcut.key);
  const save = (value: DictationShortcut) => {
    setError('');
    context?.setPref('dictationShortcut', value);
  };
  const finish = (key: string) => {
    setRecording(false);
    const conflict = dictationShortcutConflict(key, groups);
    if (conflict) setError(conflict);
    else save({ ...shortcut, key });
  };
  const record = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || isImeComposing(event)) return;
    if (event.code === 'Escape') { setRecording(false); return; }
    if (event.type === 'keyup') {
      if (single.current === event.code) finish(event.code);
    } else if (modifierForCode(event.code)) {
      single.current = eventModifiers(event.nativeEvent).length <= 1 ? event.code : null;
    } else finish(shortcutFromEvent(event.nativeEvent));
  };
  return <SettingsRow label="Dictate" control={<div className="settings-dictation-controls">
    <button type="button" className="t-text-btn settings-shortcut-row__keys"
      aria-label={recording ? 'Press keys…' : `Record dictation shortcut (${display})`} data-dictation-recording={recording || undefined}
      onClick={event => { event.currentTarget.focus(); single.current = null; setError(''); setRecording(true); }} onBlur={() => setRecording(false)}
      onKeyDown={record} onKeyUp={record}>
      {recording ? 'Press keys…' : (display.match(/[⌃⌥⇧⌘]|[^+ ⌃⌥⇧⌘]+/gu) ?? []).map(part => <kbd key={part}>{part}</kbd>)}
    </button>
    <Segmented<DictationShortcut['mode']> label="Dictation shortcut mode" opts={[{ label: 'Hold', value: 'hold' }, { label: 'Toggle', value: 'toggle' }]}
      value={shortcut.mode} onChange={mode => save({ ...shortcut, mode })} />
    <button type="button" className="t-text-btn" disabled={shortcut.key === DEFAULT_DICTATION_SHORTCUT.key && shortcut.mode === DEFAULT_DICTATION_SHORTCUT.mode}
      onClick={() => save(DEFAULT_DICTATION_SHORTCUT)}>Reset</button>
  </div>}>
    {error && <p className="settings-row__note" role="alert">{error}</p>}
  </SettingsRow>;
}

export function ShortcutsPane() {
  const name = useCompanionName();
  const digestEnabled = useDigestEnabled();
  const groups = shortcutGroups(name);
  return (
    <>
      {groups.map((g) => (
        <SettingsSection key={g.title} title={g.title}>
          {g.bindings.filter((b) => digestEnabled || !b.digest).map((b, i) => (
            <SettingsRow key={i} className="settings-shortcut-row" label={b.label}
              control={<span className="settings-shortcut-row__keys" aria-label={b.keys}>
                {(b.keys.startsWith('/') ? [b.keys] : b.keys.match(/[⌃⌥⇧⌘]|[^+ ⌃⌥⇧⌘]+/gu) ?? []).map((key) => <kbd key={key}>{key}</kbd>)}
              </span>} />
          ))}
          {g.title === 'Composer' && <DictateRow groups={groups} />}
        </SettingsSection>
      ))}
    </>
  );
}
