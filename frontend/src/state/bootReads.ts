import { prefetchAuthConfig } from '../services/authConfig';
import { prefetchLocalWorkspacesMeta } from '../services/api/persistence';
import { localFirstScreenNodeIds } from './paneStorage';
import { pagePreviewRoute } from '../lib/pagePreviewRoute';

// This is the entry's first dependency: start I/O before evaluating React and
// the app. Standalone windows never hydrate the workspace store.
if (typeof window !== 'undefined' && !pagePreviewRoute(window.location.search)
  && !(import.meta.env.DEV && new URLSearchParams(window.location.search).get('specimen') === 'native-blocks')) {
  const authConfig = prefetchAuthConfig();
  prefetchLocalWorkspacesMeta(authConfig, localFirstScreenNodeIds());
}
