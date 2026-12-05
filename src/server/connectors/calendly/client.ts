import { getValidAccessToken as getSharedValidAccessToken } from '@/src/server/connectors/accessToken';
import { refreshAndStoreTokens } from '@/src/server/connectors/calendly/oauth';

const API_BASE = 'https://api.calendly.com';

// Deliberately has no `method` parameter -- there is no way to construct
// a write call (POST/PATCH/DELETE against scheduled_events/invitees)
// through this function, by construction. This is what backs sync.ts's
// "no outbound write call exists in this module" guarantee: it isn't
// just that nothing currently calls a write endpoint, it's that nothing
// *can*, short of bypassing this module and calling fetch() directly.
export async function calendlyGet<T>(
  accessToken: string,
  path: string,
  searchParams?: Record<string, string>,
): Promise<T> {
  const url = new URL(path.startsWith('http') ? path : `${API_BASE}${path}`);
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new Error(`Calendly API request to ${path} failed: ${response.status}`);
  }
  return response.json() as Promise<T>;
}

// Calendly access tokens last two hours. Refreshing this long before
// expiry leaves a sync that starts with the token enough time to finish
// with it.
const REFRESH_AFTER_MS = 90 * 60 * 1000;

export async function getValidAccessToken(connectedAccountId: string): Promise<string> {
  return getSharedValidAccessToken(connectedAccountId, {
    refreshAfterMs: REFRESH_AFTER_MS,
    refresh: refreshAndStoreTokens,
  });
}
