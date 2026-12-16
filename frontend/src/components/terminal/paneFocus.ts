import { onScreenKeyboardUp } from '../../hooks/useKeyboardInset';

const COMPOSER_EDITOR ='.terminal-composer [role="textbox"][contenteditable="true"]';

/**
 * Where the keyboard goes when a control that edits the conversation closes
 * and nothing takes its place (states.md ST-10): the composer of the pane
 * that holds `within`. It is focused at once, in the commit that removes the
 * control (TipTap's own focus waits a frame, which leaves <body> focused in
 * between). False when that pane has no editable composer.
 */
export function focusPaneComposer(within: Element | null | undefined): boolean {
  const editor = within?.closest('.terminal-pane')?.querySelector<HTMLElement>(COMPOSER_EDITOR);
  if (!editor) return false;
  // With the on-screen keyboard up, let the browser reveal the composer: iOS
  // keeps the pan it made for the field that had the keyboard (a comment
  // sheet), which left the composer floating short of the keyboard.
  editor.focus({ preventScroll: !onScreenKeyboardUp() });
  return document.activeElement === editor;
}

/**
 * Opens the model picker of the pane that holds `within`, as a press on its
 * composer's model chip would (Switch model… on a failed line). False when
 * that pane shows no chip, or the chip is locked.
 */
export function openPaneModelPicker(within: Element | null | undefined): boolean {
  const trigger = within?.closest('.terminal-pane')?.querySelector<HTMLButtonElement>('.composer-model-trigger');
  if (!trigger || trigger.getAttribute('aria-disabled') === 'true') return false;
  trigger.click();
  return true;
}
