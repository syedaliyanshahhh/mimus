import { readApiKey } from '@/src/server/connectors/apiKeyConnection';
import { markNeedsReauthIfRevoked } from '@/src/server/connectors/authErrors';

const API_BASE = 'https://public-api.granola.ai';

export class GranolaError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | undefined,
  ) {
    super(message);
  }
}

export async function granolaRequest<T>(
  apiKey: string,
  path: string,
  {
    method = 'GET',
    params = {},
    body,
  }: { method?: string; params?: Record<string, string>; body?: unknown } = {},
): Promise<T> {
  const url = new URL(path, API_BASE);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { code?: string };
    // Never log the body: it can hold note content.
    throw new GranolaError(
      `Granola API ${method} ${url.pathname} failed: ${response.status} (${error.code ?? 'no code'})`,
      response.status,
      error.code,
    );
  }
  return response.json() as Promise<T>;
}

export async function granolaRequestForAccount<T>(
  connectedAccountId: string,
  path: string,
  options?: Parameters<typeof granolaRequest>[2],
): Promise<T> {
  try {
    return await granolaRequest<T>(await readApiKey(connectedAccountId), path, options);
  } catch (err) {
    await markNeedsReauthIfRevoked(err, connectedAccountId);
    throw err;
  }
}

// Every page of a cursor-paginated list.
export async function* granolaPages<T>(
  connectedAccountId: string,
  path: string,
  key: string,
  params: Record<string, string>,
): AsyncGenerator<T[]> {
  let cursor: string | null = null;
  for (;;) {
    const page: Record<string, unknown> & { hasMore?: boolean; cursor?: string | null } =
      await granolaRequestForAccount(connectedAccountId, path, {
        params: { ...params, ...(cursor ? { cursor } : {}) },
      });
    yield (page[key] as T[]) ?? [];
    if (!page.hasMore || !page.cursor) return;
    cursor = page.cursor;
  }
}
