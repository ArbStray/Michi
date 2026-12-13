import { expect, it } from 'vitest';
import { remoteRuntimeNames } from './RemoteRuntimeSummary';

it('uses the shared short runtime names and preserves unknown ids', () => {
  expect(remoteRuntimeNames(['claude', 'crew', 'claude', 'custom'])).toEqual(['Claude', 'Kiro Crew', 'custom']);
});
