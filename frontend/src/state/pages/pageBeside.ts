import { createContext, useContext } from 'react';
import type { OpenNativePageRoute } from './nativePageRoute';

export type OpenPageBeside = (page: OpenNativePageRoute & { title?: string }) => unknown;

/**
 * Opens a page in a pane beside the one this renders in (UX-IA-11). The
 * Dashboard provides it to its panes. Null where nothing sits beside: on a
 * phone, in the Michi panel, in Pages; a page opens as its own view there.
 */
export const PageBesideContext = createContext<OpenPageBeside | null>(null);

export function usePageBeside(): OpenPageBeside | null {
  return useContext(PageBesideContext);
}
