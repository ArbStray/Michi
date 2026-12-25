/** /compare: ask several models, through the multi-model plan card. */
export const COMPARE_SKILL = `---
name: compare
description: Ask several models the same question, then write one synthesis. The agent first works out what to compare, then starts the workflow unless approval is required.
argument-hint: <question>
disable-model-invocation: true
---

The user wants several models to answer this, then a synthesis: $ARGUMENTS
If that is empty, use the question under discussion in this conversation.

If it is unclear what to compare, ask at most one short round of questions first.
Then call list_ready_models with purpose "compare" and propose_multi_model_plan. Choose models that suit the
question, give every branch the same self-contained prompt, and use Fork when a branch needs
this conversation, Fresh otherwise. Each branch can write files, run commands and publish under
this chat’s permissions. For file deliverables, ask each branch to include its absolute paths or
published links in its answer. A read-only synthesis step compares the answers; when that synthesis arrives in this chat, present it as it is. The tool result says whether the branches started or wait for Start on the plan card. End your turn after calling it.
If you have no propose_multi_model_plan tool here, say so in one sentence.
`;
