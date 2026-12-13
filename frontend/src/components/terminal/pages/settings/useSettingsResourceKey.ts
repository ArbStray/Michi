import { useAuthSession } from '../../../../services/auth';
import { resourceKey } from '../../../../state/pages/resourceCache';

/** A remembered Settings read belongs to the signed-in user on the backend that answered it. */
export function useSettingsResourceKey(resource: string, backend: string, ...scope: Array<string | undefined>) {
  return resourceKey(resource, backend, useAuthSession()?.user.id, ...scope);
}
