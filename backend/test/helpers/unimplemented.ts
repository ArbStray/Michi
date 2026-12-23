import { BotError } from '../../src/services/bots/contract';

/** For test fakes: a service whose every call throws 'unavailable'. */
export function unimplemented<T extends object>(name: string): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      return () => { throw new BotError('unavailable', `${name}.${String(prop)} is not implemented yet`); };
    },
  });
}
