// Public entry for the tool-call copy. The code lives in ./toolCallGrouping/, one module per
// concern; their helpers stay internal, and this file re-exports only the public surface.

export {
  isDenied,
  isFailedStatus,
  isHiddenInternalTool,
  isRunningStatus,
  isStoppedStatus,
  isTerminalStatus,
  toolErrorLine,
  toolExitCode,
} from './toolCallGrouping/toolStatus';
export { prettifyToolTitle, toolDisplayTitle } from './toolCallGrouping/toolTitle';
export { toolPurpose, toolRowDetail } from './toolCallGrouping/toolInput';
export type { SubagentToolInfo } from './toolCallGrouping/subagentTools';
export {
  delegationToolInfo,
  filterSubagentRelayedTools,
  isRedirected,
  subagentTitleMatches,
  subagentToolInfo,
} from './toolCallGrouping/subagentTools';
export { handsToAnotherMachine, toolKind } from './toolCallGrouping/toolKind';
export { summarizeWork } from './toolCallGrouping/toolSummary';
export {
  formatDurationMs,
  formatElapsedMs,
  spokenDurationMs,
  toolDurationMs,
  toolSpanMs,
} from './toolCallGrouping/toolDuration';
export type { PayloadSubject } from './toolCallGrouping/toolPayload';
export { formatToolPayload, payloadSubject } from './toolCallGrouping/toolPayload';
export type { PhraseVerb } from './toolCallGrouping/phraseText';
export { commandPhrase, isSimpleCommand, readablePattern } from './toolCallGrouping/commandPhrase';
export { toolPhrase, toolRecord } from './toolCallGrouping/toolPhrase';
export type { OutcomeIcon } from './toolCallGrouping/toolEffect';
export { changesState, findRecoveries, toolOutcomeIcon } from './toolCallGrouping/toolEffect';
export { stepDetail, stepName, stepView } from './toolCallGrouping/toolStep';
export type { OutcomePhrase } from './toolCallGrouping/toolOutcome';
export {
  capPhrases,
  joinSentence,
  sentenceOf,
  summarizeOutcome,
} from './toolCallGrouping/toolOutcome';
export { thoughtConclusion, thoughtPreview } from './toolCallGrouping/thoughtSentence';
