import type express from 'express';
import { isPhoneRequest } from '../services/accessLog';

export interface TerminalAccess {
  /** Signed-in or multi-user backends run no terminals. */
  hosted: boolean;
  /** Settings › Phone access › Terminal on this machine. */
  phoneAllowed(): boolean;
}

export const TERMINAL_CLIENT_ID = /^[a-zA-Z0-9_-]{1,80}$/;

export const TERMINAL_ACCESS_MESSAGES = {
  'phone-off': 'Terminals are off for phone access on this machine. Turn them on in Settings › Phone access › Terminal on your computer.',
  hosted: 'Terminals are not available on hosted Michi backends.',
} as const;

export function terminalAccessDenial(req: express.Request, access: TerminalAccess): 'hosted' | 'phone-off' | null {
  if (access.hosted) return 'hosted';
  if (isPhoneRequest(req.headers) && !access.phoneAllowed()) return 'phone-off';
  return null;
}
