import type { HandoffReceipt } from 'michi-shared';
import type { AgentSession } from '../agents/types';

/** A receipt belongs to the rebuilt session, until its first user row commits. */
const pending = new WeakMap<AgentSession, HandoffReceipt>();

export function setSessionHandoffReceipt(session: AgentSession, receipt: HandoffReceipt): void {
  pending.set(session, { ...receipt, toRuntime: session.runtimeId });
}

export function sessionHandoffReceipt(session: AgentSession): HandoffReceipt | undefined {
  return pending.get(session);
}

export function clearSessionHandoffReceipt(session: AgentSession): void {
  pending.delete(session);
}
