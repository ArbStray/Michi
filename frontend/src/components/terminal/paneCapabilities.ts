/**
 * What a pane leaves out when the conversation's settings are not the chat's
 * to change. Everything else stays: sending, history, message actions, the
 * selection toolbar. Message times default to the action rows; a pane can
 * instead show time groups between messages.
 *
 * A pane given capabilities is an ordinary conversation even when `embedded`
 * (outside the Dashboard's pane grid): it is not treated as the ⌘J
 * assistant's, so it keeps attachments, skills and branches. The ⌘J panel's
 * own pane (`spacesAssistant`) stays the assistant's with them.
 */
export interface PaneCapabilities {
  /**
   * false: no model picker and no "switch model" offers. A message then asks
   * for no runtime or model, so the conversation's own, as the backend set
   * them, are used.
   */
  model?: boolean;
  /** false: no agent chip, and the composer switches no agent. */
  agent?: boolean;
  /** false: no permission chip. */
  permission?: boolean;
  /**
   * 'selection': Branch is offered only for selected text. The composer's
   * Branch button and shortcut, `/branch`, `/fan`, a message's Branch and a
   * follow-up's Branch are left out.
   */
  branch?: 'all' | 'selection';
  /** 'between': time groups in the transcript, with no time in message actions. */
  messageTimes?: 'actions' | 'between';
}

/**
 * A Bot's conversation (Bot mode). Its model, permissions and the Bot itself
 * are changed in the Bot's settings, never in the chat (owner decision D1),
 * and Branch appears only from a text selection (D7). Times separate message
 * groups instead of appearing in action rows (owner 2026-12-18).
 */
export const BOT_PANE_CAPABILITIES: PaneCapabilities = { model: false, agent: false, permission: false, branch: 'selection', messageTimes: 'between' };

/**
 * The ⌘J panel's Chat, as a Bot's conversation (owner 2026-12-20): its model
 * is changed in Settings (Michi › Model › Conversations opens Runtime & model),
 * never in the chat, it shows no permission chip, and times separate message
 * groups. Branches and the agent chip are already off for the assistant.
 */
export const COMPANION_PANE_CAPABILITIES: PaneCapabilities = { model: false, permission: false, messageTimes: 'between' };
