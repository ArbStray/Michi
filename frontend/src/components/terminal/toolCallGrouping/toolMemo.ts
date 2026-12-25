import type { ToolCallState } from '../../../state/chatTypes';

/**
 * One call's answers, kept with the fields its words are made of. Each helper
 * wrapped in memoByTool reads no other field of the call, so its answer holds
 * while these are the same: a call updated in place, or a streaming call's
 * input that grew, is asked again. A call to another machine is never kept
 * (namesAnotherMachine).
 */
interface Answers {
  title: string;
  kind: string | undefined;
  status: string;
  detail: string | undefined;
  inputJson: string | undefined;
  output: string | undefined;
  /** By helper, in the order memoByTool wrapped them. */
  values: unknown[];
}

// One record per call for every helper: a record each would hold the same six fields a dozen times.
const answers = new WeakMap<ToolCallState, Answers>();
let helpers = 0;
let memoOn = true;

/** @testonly Off, every memoised helper computes afresh: to compare its results with the kept ones. */
export function setToolMemo(on: boolean): void {
  memoOn = on;
}

function answersFor(tool: ToolCallState): Answers {
  const kept = answers.get(tool);
  if (
    kept
    && kept.title === tool.title
    && kept.kind === tool.kind
    && kept.status === tool.status
    && kept.detail === tool.detail
    && kept.inputJson === tool.inputJson
    && kept.output === tool.output
  ) return kept;
  const fresh: Answers = {
    title: tool.title, kind: tool.kind, status: tool.status,
    detail: tool.detail, inputJson: tool.inputJson, output: tool.output,
    values: [],
  };
  answers.set(tool, fresh);
  return fresh;
}

/**
 * A call that names another machine: its words hold that machine's and its
 * workspace's names (michiToolCopy), which the window may learn, or the user
 * change, after the call was first drawn.
 */
export function namesAnotherMachine(tool: ToolCallState): boolean {
  return !!tool.inputJson?.includes('remote:');
}

/**
 * A helper that derives something from one call, computed once per call:
 * a run's sentence, its icons, recoveries and step rows ask the same few
 * questions of every call (its kind, command, path, phrase), each answer
 * reading its input again. Kept per call object, so a call no longer shown
 * is collected with it. Callers only read the values.
 */
export function memoByTool<T>(compute: (tool: ToolCallState) => T): (tool: ToolCallState) => T {
  const helper = helpers++;
  return (tool) => {
    if (!memoOn || namesAnotherMachine(tool)) return compute(tool);
    const { values } = answersFor(tool);
    if (helper in values) return values[helper] as T;
    const value = compute(tool);
    values[helper] = value;
    return value;
  };
}
