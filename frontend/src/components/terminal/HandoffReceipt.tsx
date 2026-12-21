import React, { useId, useRef, useState } from 'react';
import { runtimeShortLabel, type HandoffReceipt as Receipt } from 'michi-shared';
import { FoldLine } from './FoldLine';
import { Reveal } from './agentBlockMotion';

const tokens = (count: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(count).toLowerCase();
const runtimeName = (id?: string) => id ? runtimeShortLabel(id) ?? id : undefined;

export const HandoffReceipt = React.memo(function HandoffReceipt({ receipt }: { receipt?: Receipt }) {
  const [open, setOpen] = useState(false);
  const openedByClick = useRef(false);
  const bodyId = useId();
  if (!receipt) return null;
  const runtime = [runtimeName(receipt.fromRuntime), runtimeName(receipt.toRuntime)].filter(Boolean).join(' → ');
  return (
    <div className="t-handoff-receipt">
      <FoldLine className="t-handoff-receipt__line" lead={<span aria-hidden="true">⇄</span>}
        open={open} controls={open ? bodyId : undefined}
        onToggle={() => { openedByClick.current = !open; setOpen(!open); }}>
        <span className="t-handoff-receipt__segment">Handed over</span>
        {runtime && <span className="t-handoff-receipt__segment">{runtime}</span>}
        <span className="t-handoff-receipt__segment">{receipt.carriedMessages} messages</span>
        <span className="t-handoff-receipt__segment">{tokens(receipt.tokensIncluded)} / {tokens(receipt.budgetTokens)} tokens</span>
      </FoldLine>
      <Reveal show={open} scrollOnOpen={openedByClick}>
        <dl id={bodyId} className="t-handoff-receipt__body">
          <dt>Carried</dt>
          <dd>{receipt.wasCut
            ? `${receipt.carriedMessages} messages · the first ${receipt.headMessages} and last ${receipt.tailMessages}, whole`
            : `${receipt.carriedMessages} of ${receipt.totalMessages} messages, whole`}</dd>
          {receipt.wasCut && <><dt>Cut</dt><dd>{receipt.cutMessages} in the middle → their turn summaries</dd></>}
          <dt>Not carried</dt><dd>tool calls and results (still in this chat)</dd>
          <dt>Budget</dt><dd>{receipt.budget.toLocaleString('en')} characters · about {tokens(receipt.budgetTokens)} tokens</dd>
          {receipt.wasCut && <><dt>Pointer</dt><dd>Omitted messages: read_node from {receipt.readNodeOffset}</dd></>}
        </dl>
      </Reveal>
    </div>
  );
});
