import { createContext, useContext } from 'react';

/**
 * How many times the phone drawer has opened. The drawer stays mounted once
 * it has opened (opening it again only slides it in), so what used to reset
 * when it mounted resets when this changes instead. 0 outside the drawer.
 */
export const PhoneDrawerOpensContext = createContext(0);

export function usePhoneDrawerOpens(): number {
  return useContext(PhoneDrawerOpensContext);
}

/**
 * Closes the phone drawer for a choice made inside it (hidden at once, the
 * page live again). Undefined outside the drawer.
 */
export const PhoneDrawerCloseContext = createContext<(() => void) | undefined>(undefined);

export function usePhoneDrawerClose(): (() => void) | undefined {
  return useContext(PhoneDrawerCloseContext);
}
