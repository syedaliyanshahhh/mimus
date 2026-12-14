import { getValidAccessToken } from '@/src/server/connectors/accessToken';
import { refreshAndStoreTokens } from '@/src/server/connectors/stripe/oauth';

const API_BASE = 'https://api.stripe.com';
// Access tokens last an hour; refresh with time left for a sync to finish.
const REFRESH_AFTER_MS = 50 * 60 * 1000;
const PAGE_SIZE = '100'; // Stripe's list maximum

// GET-only by construction, on top of the app's read-only permissions:
// nothing in Mimus can change a customer's Stripe account.
// path is e.g. '/v1/balance'; params are Stripe's bracketed query keys.
export async function stripeGet<T>(
  connectedAccountId: string,
  path: string,
  params: Record<string, string> = {},
): Promise<T> {
  const accessToken = await getValidAccessToken(connectedAccountId, {
    refreshAfterMs: REFRESH_AFTER_MS,
    refresh: refreshAndStoreTokens,
  });
  const url = new URL(path, API_BASE);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) {
    // Log Stripe's request id for support, never the body (it can hold customer data).
    throw new Error(
      `Stripe API ${path} failed: ${response.status} (request-id ${response.headers.get('request-id') ?? 'none'})`,
    );
  }
  return response.json() as Promise<T>;
}

// Every page of a Stripe list endpoint, one page at a time.
export async function* stripeList<T extends { id: string }>(
  connectedAccountId: string,
  path: string,
  params: Record<string, string> = {},
): AsyncGenerator<T[]> {
  let startingAfter: string | null = null;
  for (;;) {
    const page: { data: T[]; has_more: boolean } = await stripeGet(connectedAccountId, path, {
      ...params,
      limit: PAGE_SIZE,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    if (page.data.length) yield page.data;
    if (!page.has_more || !page.data.length) return;
    startingAfter = page.data[page.data.length - 1].id;
  }
}
