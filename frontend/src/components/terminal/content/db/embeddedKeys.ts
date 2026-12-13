/** A menu, a list or an open cell editor: it handles its own keys. */
export function handlesOwnKeys(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('[role="menu"], [role="listbox"], .michi-db-editor');
}
