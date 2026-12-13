import type { DictationErrorCode } from 'michi-shared';
import { CloseIcon } from './icons';
import { microphoneSettingsAction } from '../../lib/electronBridge';
import { HoverTip } from '../ui/Popover';
import { Button } from '../ui/controls';
import { IconBtn } from './primitives';

export const dictationCopy: Record<DictationErrorCode, string> = {
  sign_in: 'Kiro sign-in expired · Run kiro-cli login',
  not_enabled: 'Dictation isn’t enabled for this account',
  mic_blocked: 'Microphone is blocked',
  connection_lost: 'Dictation stopped · connection lost',
  busy: 'Kiro is busy. Try again in a moment',
  too_long: 'Dictation stopped at 2 minutes',
  unavailable: 'Dictation is unavailable',
};
export function DictationNotice({ code, dismiss }: { code: DictationErrorCode; dismiss: () => void }) {
  const settings = code === 'mic_blocked' && microphoneSettingsAction();
  return <div className="dictation-notice" data-code={code}>
    <span role="status">{dictationCopy[code]}</span>
    {settings && <Button variant="ghost" onClick={settings}>Open settings</Button>}
    <HoverTip label="Dismiss dictation message"><IconBtn aria-label="Dismiss dictation message" onClick={dismiss}><CloseIcon size={14} /></IconBtn></HoverTip>
  </div>;
}
