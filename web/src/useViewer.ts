import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { loadCredentials, saveCredentials, forgetCredentials } from './credentials';
import type { Registration } from './types';

/**
 * The identity the page reads with. Watching needs a registered player like any other client, so the page
 * registers a throwaway "Viewer xxxxx" the first time and keeps the token in local storage. `renew` throws
 * the token away (it expired, say) and registers again.
 */
export function useViewer(): { viewer: Registration | null; error: string | null; renew: () => void } {
  const [viewer, setViewer] = useState<Registration | null>(loadCredentials);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (viewer) return;
    let cancelled = false;
    (async () => {
      // A name clash is possible but unlikely; try a few different names before giving up.
      for (let attempt = 0; attempt < 5 && !cancelled; attempt++) {
        try {
          const r = await api.register(`Viewer ${Math.random().toString(36).slice(2, 8)}`);
          if (cancelled) return;
          saveCredentials(r);
          setViewer(r);
          setError(null);
          return;
        } catch (e) {
          const err = e instanceof ApiError ? e : null;
          if (err && err.status === 422) continue; // name taken: pick another
          if (!cancelled) setError(err?.message ?? String(e));
          return;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [viewer]);

  const renew = useCallback(() => {
    forgetCredentials();
    setViewer(null);
  }, []);

  return { viewer, error, renew };
}
