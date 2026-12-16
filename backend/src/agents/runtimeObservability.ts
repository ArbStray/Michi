import type { RuntimeObservability } from 'michi-runtime';
import { log, type Stage } from '../services/logger';
import * as perf from '../services/perf';
import * as startupTrace from '../services/startupTrace';
import * as streamProbe from '../services/streamProbe';

/** Michi's observability port, also used by the in-process Pi mapper. */
export const runtimeObservability: RuntimeObservability = {
  log: (level, scope, msg, data) => log[level](scope as Stage, msg, data),
  perf: {
    now: () => perf.now(),
    mark: (...args) => perf.mark(...args),
    measure: (...args) => perf.measure(...args),
  },
  startupMark: (...args) => startupTrace.startupMark(...args),
  streamProbe: {
    enabled: () => streamProbe.BACKEND_STREAM_PROBE_ENABLED,
    write: (row) => streamProbe.writeBackendStreamProbe(row),
  },
  // kiro-cli.log is the only child log; every ACP child writes there.
  childStderr: (_runtimeId, chunk) => log.acpStderr(chunk),
};
