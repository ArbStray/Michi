/**
 * A chat card's own words (its chrome: Send, Skip, Submitted…). They are
 * English like the rest of Michi's UI, whatever language the agent wrote the
 * card in (the owner's decision, 2026-11-18); only what the agent wrote,
 * the title, labels, options and prompt, follows the conversation.
 */
export interface ChatBlockStrings {
  submit: string;
  vote: string;
  skip: string;
  sending: string;
  skipping: string;
  /** What a card says to assistive tech once its answer is the message below it. */
  submitted: string;
  /** Under an answer that waits for the running turn to end. */
  queued: string;
  skipped: string;
  answeredInChat: string;
  /** The link a card answered by a message in the chat shows; it scrolls to that message. */
  answeredInChatLink: string;
  /** The waiting chip of the ask card and a workflow's plan card (NeedsYouChip). */
  needsYou: string;
  /** An actions card's title: its buttons have none of their own. */
  nextStep: string;
  /** Under a question that takes several picks, and beside such a field's label. */
  pickAny: string;
  /** The control that shows the options a long list folds. */
  showMore: (count: number) => string;
  /** The tag on an option the agent marked "(Recommended)". */
  recommended: string;
  /** Under a card shown where it cannot be answered (a preview). */
  cantAnswer: string;
  /** The stored answer did not go out; Send again sends it. */
  sendFailed: string;
  sendAgain: string;
  /** Storing the answer failed, so nothing was sent; the controls stay. */
  saveFailed: string;
  skipFailed: string;
  /** Nothing was stored and the thread would not take the message. */
  sendFailedUnsaved: string;
  /** What a poll or choice card's footer says it sends. */
  sendsPick: string;
  sendsPicks: string;
  /** The sentence a pick sends in the person's name. */
  pickSentence: (question: string, picks: readonly string[]) => string;
  yes: string;
  no: string;
  /** The own answer's box: its name for assistive tech, and what it says while empty. */
  ownLabel: string;
  ownPlaceholder: string;
  /** An empty text field: nothing in a reply is required. */
  optional: string;
  /** A stepper's two buttons, by its field's label. */
  less: (label: string) => string;
  more: (label: string) => string;
  edit: string;
  cancel: string;
  /** An answer that filled nothing in. */
  noAnswers: string;
  datePlaceholder: string;
  timePlaceholder: string;
  badNumber: string;
  badTime: string;
}

export const CHAT_BLOCK_STRINGS: ChatBlockStrings = {
  submit: 'Send',
  vote: 'Vote',
  skip: 'Skip',
  sending: 'Sending…',
  skipping: 'Skipping…',
  submitted: 'Submitted',
  queued: 'Queued',
  skipped: 'Skipped',
  answeredInChat: 'Answered in chat',
  answeredInChatLink: 'Answered in chat ↓',
  needsYou: 'Needs you',
  nextStep: 'Next step',
  pickAny: 'Pick any',
  showMore: (count) => `Show ${count} more`,
  recommended: 'Recommended',
  cantAnswer: 'Can’t answer here',
  sendFailed: 'Couldn’t send. Your answer is saved.',
  sendAgain: 'Send again',
  saveFailed: 'Couldn’t save your answer, so it wasn’t sent. Try again.',
  skipFailed: 'Couldn’t skip. Try again.',
  sendFailedUnsaved: 'Couldn’t send. Try again.',
  sendsPick: 'Sends your pick',
  sendsPicks: 'Sends your picks',
  pickSentence: (question, picks) => `For “${question}” I pick: ${picks.join(', ')}`,
  yes: 'Yes',
  no: 'No',
  ownLabel: 'Other',
  ownPlaceholder: 'Other…',
  optional: 'Optional',
  less: (label) => `Decrease ${label}`,
  more: (label) => `Increase ${label}`,
  edit: 'Edit',
  cancel: 'Cancel',
  noAnswers: 'No answers',
  datePlaceholder: 'YYYY-MM-DD',
  timePlaceholder: 'HH:mm',
  badNumber: 'Enter a number',
  badTime: 'Use HH:mm, such as 09:30',
};
