import type { BotServices } from './contract';
import { botLedger } from './ledger';
import { botNodes, botRegistry } from './registry';
import { botSteps } from './steps';
import { botTasks } from './tasks';

export * from './contract';
export { botEvents, encodeBotsChangedEvent } from './events';
export { botWakes } from './wakes';

/** The real services; callers that test with fakes take a BotServices parameter defaulting to this. */
export const botServices: BotServices = { registry: botRegistry, nodes: botNodes, tasks: botTasks, steps: botSteps, ledger: botLedger };
