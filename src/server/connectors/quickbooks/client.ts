import { createServiceClient } from '@/src/db/service';
import { getValidAccessToken } from '@/src/server/connectors/accessToken';
import { refreshAndStoreTokens } from '@/src/server/connectors/quickbooks/oauth';

// Pinned so field shapes don't change under us when Intuit moves its default.
const MINOR_VERSION = '75';

// Access tokens last an hour; refresh with time left for a sync to finish.
const REFRESH_AFTER_MS = 50 * 60 * 1000;

function apiBase(): string {
  return process.env.QUICKBOOKS_ENVIRONMENT === 'production'
    ? 'https://quickbooks.api.intuit.com'
    : 'https://sandbox-quickbooks.api.intuit.com';
}

// GET-only by construction: nothing in Mimus can write to a customer's books.
// path is relative to /v3/company/{realmId}, e.g. '/query' or '/reports/ProfitAndLoss'.
export async function qboGet<T>(
  connectedAccountId: string,
  path: string,
  searchParams: Record<string, string> = {},
): Promise<T> {
  const { data: account, error } = await createServiceClient()
    .from('connected_accounts')
    .select('provider_team_id')
    .eq('id', connectedAccountId)
    .single();
  if (error) throw error;

  const accessToken = await getValidAccessToken(connectedAccountId, {
    refreshAfterMs: REFRESH_AFTER_MS,
    refresh: refreshAndStoreTokens,
  });

  const url = new URL(`${apiBase()}/v3/company/${account.provider_team_id}${path}`);
  for (const [key, value] of Object.entries({ ...searchParams, minorversion: MINOR_VERSION })) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  if (!response.ok) {
    // Intuit's rules: log the trace id for support, never the body (it can hold customer data).
    throw new Error(
      `QuickBooks API ${path} failed: ${response.status} (intuit_tid ${response.headers.get('intuit_tid') ?? 'none'})`,
    );
  }
  return response.json() as Promise<T>;
}
